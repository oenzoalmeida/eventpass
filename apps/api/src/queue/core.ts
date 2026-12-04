import { TASK_TYPE_SCHEMAS, type TaskType } from '@syncflow/shared';
import type { DbClient } from '../db/client.js';
import { backoffMs, type BackoffOptions } from './backoff.js';
import {
  InvalidPayloadError,
  QueueLimitError,
  QueueNotFoundError,
  UnknownTaskTypeError,
} from './errors.js';

/**
 * Núcleo da fila persistente em PostgreSQL.
 *
 * Garantias (detalhadas em docs/syncflow/):
 *  - Exclusão mútua na reivindicação: `FOR UPDATE SKIP LOCKED` dentro de um único
 *    comando; duas transações nunca recebem a mesma linha.
 *  - Fencing: toda conclusão/falha confere (id, worker, tentativa). Um worker que
 *    perdeu a tarefa (lease expirou e ela foi reatribuída) não consegue sobrescrever o estado.
 *  - Entrega at-least-once: uma tarefa pode executar mais de uma vez (queda do worker
 *    depois do efeito e antes de registrar a conclusão). Efeitos devem ser idempotentes.
 */

export interface ClaimedTask {
  id: number;
  orgId: number;
  queueId: number;
  type: string;
  payload: unknown;
  priority: number;
  attempt: number;
  maxAttempts: number;
  timeoutSeconds: number;
  /** Espera em fila, em ms (do horário agendado até a reivindicação). */
  waitMs: number;
}

export interface ClaimOptions {
  leaseSeconds: number;
}

export interface EnqueueInput {
  queue: string;
  type: string;
  payload?: unknown;
  priority?: number;
  runAt?: string | Date;
  maxAttempts?: number;
  timeoutSeconds?: number;
  idempotencyKey?: string;
  createdBy: string;
  /** Limite de tarefas em fila da organização; omitido = sem limite. */
  maxQueued?: number;
}

export interface EnqueueResult {
  id: number;
  deduplicated: boolean;
}

// postgres.js serializa o parâmetro conforme o tipo jsonb da coluna: passar o valor, não uma string JSON (evita codificação dupla).
const json = (v: unknown) => (v ?? null) as never;

export function validatePayload(type: string, payload: unknown): Record<string, unknown> {
  const schema = (TASK_TYPE_SCHEMAS as Record<string, (typeof TASK_TYPE_SCHEMAS)[TaskType]>)[type];
  if (!schema) throw new UnknownTaskTypeError(type);
  const parsed = schema.safeParse(payload ?? {});
  if (!parsed.success) {
    const issues: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.join('.') || 'payload';
      (issues[key] ??= []).push(issue.message);
    }
    throw new InvalidPayloadError(type, issues);
  }
  return parsed.data as Record<string, unknown>;
}

/** Enfileira uma tarefa. Com idempotencyKey repetida na mesma organização, devolve a tarefa existente. */
export async function enqueue(
  db: DbClient,
  orgId: number,
  input: EnqueueInput,
): Promise<EnqueueResult> {
  const payload = validatePayload(input.type, input.payload);
  return db.transaction(async (tx) => {
    // Limite flexível por organização (a contagem não é serializada: pode ser excedida por poucas
    // tarefas sob envio simultâneo; o objetivo é conter abuso, não impor uma cota exata).
    if (input.maxQueued !== undefined) {
      const c = await tx.get<{ n: number }>(
        `SELECT count(*)::int AS n FROM tasks WHERE org_id = ? AND status = 'queued'`,
        [orgId],
      );
      if ((c?.n ?? 0) >= input.maxQueued) throw new QueueLimitError(input.maxQueued);
    }
    const queue = await tx.get<{
      id: number;
      default_max_attempts: number;
      default_timeout_seconds: number;
    }>(
      'SELECT id, default_max_attempts, default_timeout_seconds FROM queues WHERE org_id = ? AND name = ?',
      [orgId, input.queue],
    );
    if (!queue) throw new QueueNotFoundError(input.queue);
    const inserted = await tx.get<{ id: number }>(
      `INSERT INTO tasks (org_id, queue_id, type, payload, priority, run_at, max_attempts, timeout_seconds, idempotency_key, created_by)
       VALUES (?, ?, ?, ?::jsonb, ?, COALESCE(?::timestamptz, now()), ?, ?, ?, ?)
       ON CONFLICT (org_id, idempotency_key) DO NOTHING
       RETURNING id`,
      [
        orgId,
        queue.id,
        input.type,
        json(payload),
        input.priority ?? 50,
        input.runAt ? new Date(input.runAt).toISOString() : null,
        input.maxAttempts ?? queue.default_max_attempts,
        input.timeoutSeconds ?? queue.default_timeout_seconds,
        input.idempotencyKey ?? null,
        input.createdBy,
      ],
    );
    if (!inserted) {
      const existing = await tx.get<{ id: number }>(
        'SELECT id FROM tasks WHERE org_id = ? AND idempotency_key = ?',
        [orgId, input.idempotencyKey],
      );
      return { id: existing!.id, deduplicated: true };
    }
    await tx.run(
      `INSERT INTO task_events (org_id, task_id, kind, actor, data) VALUES (?, ?, 'created', ?, ?::jsonb)`,
      [orgId, inserted.id, input.createdBy, json({ type: input.type, queue: input.queue })],
    );
    await tx.run(`SELECT pg_notify('syncflow_tasks', ?)`, [String(queue.id)]);
    return { id: inserted.id, deduplicated: false };
  });
}

// ---------------------------------------------------------------------------
// Reivindicação
// ---------------------------------------------------------------------------

interface ClaimRow {
  id: number;
  org_id: number;
  queue_id: number;
  type: string;
  payload: unknown;
  priority: number;
  attempts: number;
  max_attempts: number;
  timeout_seconds: number;
  wait_ms: number;
}

/**
 * Um único comando faz tudo de forma atômica: escolhe a melhor tarefa elegível
 * (prioridade desc, horário, id), trava a linha com SKIP LOCKED, marca como running,
 * abre o registro de execução e grava o evento. `queueFilter` restringe as filas.
 */
function claimSql(queueFilter: string): string {
  return `
WITH candidate AS (
  SELECT t.id
  FROM tasks t JOIN queues q ON q.id = t.queue_id
  WHERE t.status = 'queued' AND t.run_at <= now() AND NOT q.paused AND ${queueFilter}
  ORDER BY t.priority DESC, t.run_at, t.id
  LIMIT 1
  FOR UPDATE OF t SKIP LOCKED
), claimed AS (
  UPDATE tasks t
  SET status = 'running', attempts = t.attempts + 1, locked_by = ?, locked_at = now(),
      lease_expires_at = now() + make_interval(secs => ?), cancel_requested = FALSE, updated_at = now()
  FROM candidate
  WHERE t.id = candidate.id
  RETURNING t.id, t.org_id, t.queue_id, t.type, t.payload, t.priority, t.attempts, t.max_attempts, t.timeout_seconds,
            (extract(epoch FROM (now() - t.run_at)) * 1000)::float8 AS wait_ms
), run AS (
  INSERT INTO task_runs (org_id, task_id, attempt, worker_id, wait_ms)
  SELECT org_id, id, attempts, ?, GREATEST(0, wait_ms)::int FROM claimed
), ev AS (
  INSERT INTO task_events (org_id, task_id, kind, actor, data)
  SELECT org_id, id, 'claimed', ?, jsonb_build_object('attempt', attempts) FROM claimed
)
SELECT * FROM claimed`;
}

const CLAIM_UNLIMITED = claimSql('q.concurrency_limit IS NULL');
const CLAIM_ONE_QUEUE = claimSql('t.queue_id = ?');

function toClaimed(row: ClaimRow | null): ClaimedTask | null {
  if (!row) return null;
  return {
    id: row.id,
    orgId: row.org_id,
    queueId: row.queue_id,
    type: row.type,
    payload: row.payload,
    priority: row.priority,
    attempt: row.attempts,
    maxAttempts: row.max_attempts,
    timeoutSeconds: row.timeout_seconds,
    waitMs: Math.max(0, row.wait_ms),
  };
}

/** Cache curto das filas com limite de concorrência (evita uma consulta extra por reivindicação). */
export class LimitedQueues {
  private ids: number[] = [];
  private at = 0;
  constructor(private ttlMs = 1000) {}
  async get(db: DbClient): Promise<number[]> {
    if (Date.now() - this.at > this.ttlMs) {
      this.ids = (
        await db.all<{ id: number }>(
          'SELECT id FROM queues WHERE concurrency_limit IS NOT NULL AND NOT paused',
        )
      ).map((r) => r.id);
      this.at = Date.now();
    }
    return this.ids;
  }
}

/**
 * Reivindica a próxima tarefa elegível, ou devolve null.
 *
 * Filas sem limite usam o caminho rápido (um comando). Filas com `concurrency_limit`
 * passam por uma trava consultiva por fila: a contagem de execuções em andamento só é
 * confiável se reivindicações da mesma fila forem serializadas, e a trava é liberada no
 * commit, de modo que a próxima transação já enxerga a execução recém-criada.
 * Consequência documentada: a prioridade é estrita dentro de cada fila; entre filas,
 * as sem limite são atendidas antes das com limite.
 */
export async function claim(
  db: DbClient,
  workerId: string,
  opts: ClaimOptions,
  limited: LimitedQueues = new LimitedQueues(0),
): Promise<ClaimedTask | null> {
  const fast = await db.get<ClaimRow>(CLAIM_UNLIMITED, [
    workerId,
    opts.leaseSeconds,
    workerId,
    workerId,
  ]);
  if (fast) return toClaimed(fast);

  const ids = await limited.get(db);
  // Ordem aleatória: nenhuma fila limitada fica sistematicamente por último.
  for (const queueId of [...ids].sort(() => Math.random() - 0.5)) {
    const row = await db.transaction(async (tx) => {
      await tx.lock(`syncflow:queue:${queueId}`);
      const q = await tx.get<{ concurrency_limit: number; running: number }>(
        `SELECT q.concurrency_limit,
                (SELECT count(*) FROM tasks r WHERE r.queue_id = q.id AND r.status = 'running')::int AS running
         FROM queues q WHERE q.id = ?`,
        [queueId],
      );
      if (!q || q.running >= q.concurrency_limit) return null;
      return tx.get<ClaimRow>(CLAIM_ONE_QUEUE, [
        queueId,
        workerId,
        opts.leaseSeconds,
        workerId,
        workerId,
      ]);
    });
    if (row) return toClaimed(row);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Conclusão, falha, heartbeat
// ---------------------------------------------------------------------------

export type FailureKind = 'failed' | 'timed_out' | 'cancelled';

export interface FailureInput {
  error: string;
  kind: FailureKind;
  retryable: boolean;
}

export type FailureOutcome = 'accepted' | 'rejected';

/** Marca como concluída. Retorna false se o worker perdeu a tarefa (fencing). */
export async function complete(
  db: DbClient,
  task: ClaimedTask,
  workerId: string,
  result: unknown,
): Promise<boolean> {
  const row = await db.get<{ n: number }>(
    `WITH upd AS (
       UPDATE tasks SET status = 'succeeded', result = ?::jsonb, finished_at = now(), locked_by = NULL,
              lease_expires_at = NULL, last_error = NULL, updated_at = now()
       WHERE id = ? AND status = 'running' AND locked_by = ? AND attempts = ?
       RETURNING id, org_id, attempts
     ), run AS (
       UPDATE task_runs r SET status = 'succeeded', finished_at = now(), result = ?::jsonb,
              duration_ms = (extract(epoch FROM (now() - r.started_at)) * 1000)::int
       FROM upd WHERE r.id = (SELECT max(id) FROM task_runs WHERE task_id = upd.id AND attempt = upd.attempts)
     ), ev AS (
       INSERT INTO task_events (org_id, task_id, kind, actor, data)
       SELECT org_id, id, 'succeeded', ?, jsonb_build_object('attempt', attempts) FROM upd
     )
     SELECT count(*)::int AS n FROM upd`,
    [json(result), task.id, workerId, task.attempt, json(result), workerId],
  );
  return (row?.n ?? 0) === 1;
}

/**
 * Registra uma falha. Decide no próprio comando entre: cancelada (se havia pedido de
 * cancelamento), reagendada com backoff (se retentável e há tentativas) ou falha definitiva.
 */
export async function fail(
  db: DbClient,
  task: ClaimedTask,
  workerId: string,
  failure: FailureInput,
  backoff: BackoffOptions = {},
): Promise<{ accepted: boolean; status?: 'queued' | 'dead' | 'cancelled' }> {
  const delayMs = backoffMs(task.attempt, backoff);
  const error = failure.error.slice(0, 2000);
  const row = await db.get<{ status: 'queued' | 'dead' | 'cancelled' }>(
    `WITH cur AS (
       SELECT id, cancel_requested, attempts, max_attempts FROM tasks
       WHERE id = ? AND status = 'running' AND locked_by = ? AND attempts = ? FOR UPDATE
     ), upd AS (
       UPDATE tasks t SET
         status = CASE WHEN cur.cancel_requested OR ? = 'cancelled' THEN 'cancelled'
                       WHEN ?::boolean AND cur.attempts < cur.max_attempts THEN 'queued' ELSE 'dead' END,
         run_at = CASE WHEN NOT cur.cancel_requested AND ? <> 'cancelled' AND ?::boolean AND cur.attempts < cur.max_attempts
                       THEN now() + make_interval(secs => ?::float8 / 1000.0) ELSE t.run_at END,
         finished_at = CASE WHEN cur.cancel_requested OR ? = 'cancelled' OR NOT ?::boolean OR cur.attempts >= cur.max_attempts
                       THEN now() ELSE NULL END,
         locked_by = NULL, lease_expires_at = NULL, last_error = ?, updated_at = now()
       FROM cur WHERE t.id = cur.id
       RETURNING t.id, t.org_id, t.attempts, t.status
     ), run AS (
       UPDATE task_runs r SET status = CASE WHEN upd.status = 'cancelled' THEN 'cancelled' ELSE ? END,
              finished_at = now(), error = ?,
              duration_ms = (extract(epoch FROM (now() - r.started_at)) * 1000)::int
       FROM upd WHERE r.id = (SELECT max(id) FROM task_runs WHERE task_id = upd.id AND attempt = upd.attempts)
     ), ev AS (
       INSERT INTO task_events (org_id, task_id, kind, actor, data)
       SELECT org_id, id,
              CASE upd.status WHEN 'queued' THEN 'retry_scheduled' WHEN 'dead' THEN 'dead' ELSE 'cancelled' END,
              ?, jsonb_build_object('attempt', attempts, 'error', ?::text, 'failure', ?::text, 'retryInMs', ?::int)
       FROM upd
     )
     SELECT status FROM upd`,
    [
      task.id,
      workerId,
      task.attempt,
      failure.kind,
      failure.retryable,
      failure.kind,
      failure.retryable,
      delayMs,
      failure.kind,
      failure.retryable,
      error,
      failure.kind,
      error,
      workerId,
      error,
      failure.kind,
      delayMs,
    ],
  );
  return row ? { accepted: true, status: row.status } : { accepted: false };
}

export interface HeartbeatInput {
  workerId: string;
  hostname: string;
  pid: number;
  version: string;
  concurrency: number;
  status: 'active' | 'draining';
  leaseSeconds: number;
  /** Tarefas em execução neste worker, com a tentativa (token de fencing) de cada uma. */
  runningTasks: Array<{ id: number; attempt: number }>;
  processedCount: number;
  failedCount: number;
}

export interface HeartbeatResult {
  /** Tarefas que o worker ainda possui, com pedido de cancelamento. */
  owned: Array<{ id: number; cancelRequested: boolean }>;
  /** Tarefas que o worker acha que tem, mas foram reatribuídas (perdeu o lease). */
  lost: number[];
}

/** Registra presença do worker e renova o lease das tarefas dele. */
export async function heartbeat(db: DbClient, hb: HeartbeatInput): Promise<HeartbeatResult> {
  await db.run(
    `INSERT INTO workers (id, hostname, pid, version, concurrency, status, last_heartbeat_at, processed_count, failed_count)
     VALUES (?, ?, ?, ?, ?, ?, now(), ?, ?)
     ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, last_heartbeat_at = now(),
       processed_count = EXCLUDED.processed_count, failed_count = EXCLUDED.failed_count, stopped_at = NULL`,
    [
      hb.workerId,
      hb.hostname,
      hb.pid,
      hb.version,
      hb.concurrency,
      hb.status,
      hb.processedCount,
      hb.failedCount,
    ],
  );
  if (hb.runningTasks.length === 0) return { owned: [], lost: [] };
  // A posse exige worker E tentativa: uma execução antiga (tentativa N) não renova o lease
  // de uma nova tentativa (N+1) da mesma tarefa, ainda que o mesmo worker a tenha reivindicado de novo.
  const rows = await db.all<{ id: number; cancel_requested: boolean }>(
    `UPDATE tasks t SET lease_expires_at = now() + make_interval(secs => ?)
     FROM unnest(?::bigint[], ?::int[]) AS r(id, attempt)
     WHERE t.id = r.id AND t.attempts = r.attempt AND t.status = 'running' AND t.locked_by = ?
     RETURNING t.id, t.cancel_requested`,
    [
      hb.leaseSeconds,
      hb.runningTasks.map((r) => r.id),
      hb.runningTasks.map((r) => r.attempt),
      hb.workerId,
    ],
  );
  const owned = rows.map((r) => ({ id: r.id, cancelRequested: r.cancel_requested }));
  const ownedIds = new Set(owned.map((o) => o.id));
  return { owned, lost: hb.runningTasks.map((r) => r.id).filter((id) => !ownedIds.has(id)) };
}

export async function markWorkerStopped(db: DbClient, workerId: string): Promise<void> {
  await db.run(`UPDATE workers SET status = 'stopped', stopped_at = now() WHERE id = ?`, [
    workerId,
  ]);
}

// ---------------------------------------------------------------------------
// Recuperação de tarefas abandonadas
// ---------------------------------------------------------------------------

export interface ReapResult {
  reaped: Array<{
    id: number;
    reason: 'abandoned' | 'timed_out';
    outcome: 'queued' | 'dead' | 'cancelled';
  }>;
  workersMarkedOffline: number;
}

export interface ReapOptions {
  /** Folga além de timeout_seconds antes de forçar a recuperação de um handler que não aborta. */
  graceSeconds?: number;
  /** Sem heartbeat há mais que isso = worker offline. */
  offlineAfterSeconds?: number;
  backoff?: BackoffOptions;
}

/**
 * Recupera tarefas "running" cujo lease expirou (worker morreu ou travou) ou cujo
 * tempo limite estourou sem o worker reagir. A tentativa conta como consumida, o que
 * limita o dano de uma "poison pill" que derruba o worker toda vez.
 * Seguro para rodar em vários workers ao mesmo tempo: SKIP LOCKED divide o trabalho.
 */
export async function reap(db: DbClient, opts: ReapOptions = {}): Promise<ReapResult> {
  const grace = opts.graceSeconds ?? 10;
  const reaped: ReapResult['reaped'] = [];
  await db.transaction(async (tx) => {
    const stale = await tx.all<{
      id: number;
      org_id: number;
      attempts: number;
      max_attempts: number;
      locked_by: string;
      cancel_requested: boolean;
      lease_expired: boolean;
    }>(
      `SELECT id, org_id, attempts, max_attempts, locked_by, cancel_requested, (lease_expires_at < now()) AS lease_expired
       FROM tasks
       WHERE status = 'running'
         AND (lease_expires_at < now() OR locked_at + make_interval(secs => timeout_seconds + ?) < now())
       ORDER BY lease_expires_at
       LIMIT 100
       FOR UPDATE SKIP LOCKED`,
      [grace],
    );
    for (const t of stale) {
      const reason = t.lease_expired ? 'abandoned' : 'timed_out';
      const outcome = t.cancel_requested
        ? 'cancelled'
        : t.attempts < t.max_attempts
          ? 'queued'
          : 'dead';
      const delayMs = backoffMs(t.attempts, opts.backoff);
      const error =
        reason === 'abandoned'
          ? `worker ${t.locked_by} deixou de enviar heartbeat; tarefa recuperada`
          : `tempo limite excedido sem resposta do worker ${t.locked_by}`;
      await tx.run(
        `UPDATE tasks SET status = ?, run_at = CASE WHEN ? = 'queued' THEN now() + make_interval(secs => ?::float8 / 1000.0) ELSE run_at END,
                finished_at = CASE WHEN ? = 'queued' THEN NULL ELSE now() END,
                locked_by = NULL, lease_expires_at = NULL, last_error = ?, updated_at = now()
         WHERE id = ?`,
        [outcome, outcome, delayMs, outcome, error, t.id],
      );
      await tx.run(
        `UPDATE task_runs SET status = ?, finished_at = now(), error = ?,
                duration_ms = (extract(epoch FROM (now() - started_at)) * 1000)::int
         WHERE id = (SELECT max(id) FROM task_runs WHERE task_id = ? AND attempt = ?)`,
        [outcome === 'cancelled' ? 'cancelled' : reason, error, t.id, t.attempts],
      );
      await tx.run(
        `INSERT INTO task_events (org_id, task_id, kind, actor, data) VALUES (?, ?, 'reaped', 'reaper', ?::jsonb)`,
        [
          t.org_id,
          t.id,
          json({ attempt: t.attempts, reason, outcome, workerId: t.locked_by, error }),
        ],
      );
      reaped.push({ id: t.id, reason, outcome });
    }
  });
  const off = await db.run(
    `UPDATE workers SET status = 'offline'
     WHERE status IN ('active', 'draining') AND last_heartbeat_at < now() - make_interval(secs => ?)`,
    [opts.offlineAfterSeconds ?? 20],
  );
  return { reaped, workersMarkedOffline: off.rowCount };
}

// ---------------------------------------------------------------------------
// Cancelamento e reprocessamento
// ---------------------------------------------------------------------------

export type CancelResult = 'cancelled' | 'cancel_requested' | 'not_cancellable' | 'not_found';

/** Fila: cancela na hora. Executando: pede cancelamento; o worker aborta no próximo heartbeat. */
export async function cancelTask(
  db: DbClient,
  orgId: number,
  taskId: number,
  actor: string,
): Promise<CancelResult> {
  return db.transaction(async (tx) => {
    const t = await tx.get<{ status: string }>(
      'SELECT status FROM tasks WHERE id = ? AND org_id = ? FOR UPDATE',
      [taskId, orgId],
    );
    if (!t) return 'not_found';
    if (t.status === 'queued') {
      await tx.run(
        `UPDATE tasks SET status = 'cancelled', finished_at = now(), updated_at = now() WHERE id = ?`,
        [taskId],
      );
      await tx.run(
        `INSERT INTO task_events (org_id, task_id, kind, actor) VALUES (?, ?, 'cancelled', ?)`,
        [orgId, taskId, actor],
      );
      return 'cancelled';
    }
    if (t.status === 'running') {
      await tx.run(`UPDATE tasks SET cancel_requested = TRUE, updated_at = now() WHERE id = ?`, [
        taskId,
      ]);
      await tx.run(
        `INSERT INTO task_events (org_id, task_id, kind, actor) VALUES (?, ?, 'cancel_requested', ?)`,
        [orgId, taskId, actor],
      );
      return 'cancel_requested';
    }
    return 'not_cancellable';
  });
}

/**
 * Reprocessamento controlado: só tarefas em falha definitiva ou canceladas, só da
 * organização do chamador, no máximo 100 por chamada, com evento de auditoria.
 * Zera o contador de tentativas (o histórico de execuções permanece).
 */
export async function requeueTasks(
  db: DbClient,
  orgId: number,
  ids: number[],
  actor: string,
): Promise<number[]> {
  if (ids.length === 0) return [];
  const unique = [...new Set(ids)].slice(0, 100);
  return db.transaction(async (tx) => {
    const rows = await tx.all<{ id: number }>(
      `UPDATE tasks SET status = 'queued', attempts = 0, run_at = now(), finished_at = NULL, cancel_requested = FALSE,
              updated_at = now()
       WHERE org_id = ? AND id = ANY(?::bigint[]) AND status IN ('dead', 'cancelled')
       RETURNING id`,
      [orgId, unique],
    );
    for (const r of rows) {
      await tx.run(
        `INSERT INTO task_events (org_id, task_id, kind, actor) VALUES (?, ?, 'requeued', ?)`,
        [orgId, r.id, actor],
      );
    }
    if (rows.length) await tx.run(`SELECT pg_notify('syncflow_tasks', '')`);
    return rows.map((r) => r.id);
  });
}

export async function appendLog(
  db: DbClient,
  task: Pick<ClaimedTask, 'id' | 'orgId' | 'attempt'>,
  level: 'debug' | 'info' | 'warn' | 'error',
  message: string,
  fields: Record<string, unknown> = {},
): Promise<void> {
  await db.run(
    'INSERT INTO task_logs (org_id, task_id, attempt, level, message, fields) VALUES (?, ?, ?, ?, ?, ?::jsonb)',
    [task.orgId, task.id, task.attempt, level, message.slice(0, 2000), json(fields)],
  );
}

export interface AgingOptions {
  /** Espera, em segundos, entre aumentos de prioridade de uma mesma tarefa. 0 desativa. */
  afterSeconds?: number;
  /** Quanto a prioridade sobe a cada passo. */
  step?: number;
  /** Aumento total máximo sobre a prioridade original (a prioridade nunca passa de 100). */
  maxBoost?: number;
  /** Máximo de tarefas atualizadas por chamada. */
  batch?: number;
}

/**
 * Envelhecimento de prioridade. Cada tarefa elegível que espera há mais de `afterSeconds`
 * (desde o último aumento ou, na primeira vez, desde `run_at`) sobe `step` pontos, até `maxBoost`.
 * Com empates em 100, vale a ordem de `run_at`: a tarefa mais antiga passa na frente, então
 * nenhuma tarefa espera para sempre sob carga contínua. Seguro para vários workers (SKIP LOCKED).
 * Devolve quantas tarefas subiram.
 */
export async function ageQueuedTasks(db: DbClient, opts: AgingOptions = {}): Promise<number> {
  const after = opts.afterSeconds ?? 300;
  if (after <= 0) return 0;
  const step = opts.step ?? 5;
  const maxBoost = opts.maxBoost ?? 100;
  const res = await db.run(
    `UPDATE tasks t
        SET priority = t.priority + LEAST(?::int, ?::int - t.priority_boost, 100 - t.priority),
            priority_boost = t.priority_boost + LEAST(?::int, ?::int - t.priority_boost, 100 - t.priority),
            aged_at = now(), updated_at = now()
      WHERE t.id IN (
        SELECT id FROM tasks
         WHERE status = 'queued' AND run_at <= now() - make_interval(secs => ?::int)
           AND COALESCE(aged_at, run_at) <= now() - make_interval(secs => ?::int)
           AND priority < 100 AND priority_boost < ?::int
         ORDER BY COALESCE(aged_at, run_at)
         LIMIT ?::int
         FOR UPDATE SKIP LOCKED)`,
    [step, maxBoost, step, maxBoost, after, after, maxBoost, opts.batch ?? 500],
  );
  return res.rowCount;
}
