import type { FastifyInstance } from 'fastify';
import {
  TASK_TYPE_INFO,
  TASK_STATUSES,
  createTaskRequestSchema,
  z,
  type Task,
} from '@syncflow/shared';
import { requirePermission } from '../auth/plugin.js';
import { cancelTask, enqueue, requeueTasks } from '../queue/core.js';
import {
  InvalidPayloadError,
  QueueLimitError,
  QueueNotFoundError,
  UnknownTaskTypeError,
} from '../queue/errors.js';
import { iso, parseOr400 } from './util.js';

interface TaskRow {
  id: number;
  queue_id: number;
  queue_name: string;
  type: string;
  payload: unknown;
  priority: number;
  status: Task['status'];
  run_at: Date;
  attempts: number;
  max_attempts: number;
  timeout_seconds: number;
  idempotency_key: string | null;
  locked_by: string | null;
  lease_expires_at: Date | null;
  cancel_requested: boolean;
  result: unknown;
  last_error: string | null;
  created_by: string;
  created_at: Date;
  updated_at: Date;
  finished_at: Date | null;
}

export const TASK_SELECT = `SELECT t.id, t.queue_id, q.name AS queue_name, t.type, t.payload, t.priority, t.status, t.run_at,
  t.attempts, t.max_attempts, t.timeout_seconds, t.idempotency_key, t.locked_by, t.lease_expires_at, t.cancel_requested,
  t.result, t.last_error, t.created_by, t.created_at, t.updated_at, t.finished_at
  FROM tasks t JOIN queues q ON q.id = t.queue_id AND q.org_id = t.org_id`;

export const toTask = (r: TaskRow): Task => ({
  id: r.id,
  queue: r.queue_name,
  queueId: r.queue_id,
  type: r.type,
  payload: r.payload,
  priority: r.priority,
  status: r.status,
  runAt: iso(r.run_at)!,
  attempts: r.attempts,
  maxAttempts: r.max_attempts,
  timeoutSeconds: r.timeout_seconds,
  idempotencyKey: r.idempotency_key,
  lockedBy: r.locked_by,
  leaseExpiresAt: iso(r.lease_expires_at),
  cancelRequested: r.cancel_requested,
  result: r.result ?? null,
  lastError: r.last_error,
  createdBy: r.created_by,
  createdAt: iso(r.created_at)!,
  updatedAt: iso(r.updated_at)!,
  finishedAt: iso(r.finished_at),
});

const listQuery = z.object({
  status: z.enum([...TASK_STATUSES, 'scheduled']).optional(),
  queue: z.string().max(63).optional(),
  type: z.string().max(80).optional(),
  q: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  /** Devolve tarefas com id menor que este valor. */
  before: z.coerce.number().int().positive().optional(),
});

const idParam = z.object({ id: z.coerce.number().int().positive() });
const retryBody = z.object({ ids: z.array(z.number().int().positive()).min(1).max(100) });

export async function taskRoutes(app: FastifyInstance) {
  const read = { preHandler: requirePermission('tasks:read') };
  const write = { preHandler: requirePermission('tasks:write') };

  app.get('/api/task-types', read, async () => ({ types: TASK_TYPE_INFO }));

  app.get('/api/tasks', read, async (request, reply) => {
    const q = parseOr400(listQuery, request.query, reply);
    if (!q) return;
    const orgId = request.principal!.orgId;
    const where = ['t.org_id = ?'];
    const params: unknown[] = [orgId];
    if (q.status === 'scheduled') where.push(`t.status = 'queued' AND t.run_at > now()`);
    else if (q.status === 'queued') where.push(`t.status = 'queued' AND t.run_at <= now()`);
    else if (q.status) {
      where.push('t.status = ?');
      params.push(q.status);
    }
    if (q.queue) {
      where.push('q.name = ?');
      params.push(q.queue);
    }
    if (q.type) {
      where.push('t.type = ?');
      params.push(q.type);
    }
    if (q.q) {
      if (/^\d+$/.test(q.q)) {
        where.push('t.id = ?');
        params.push(Number(q.q));
      } else {
        where.push(`(t.type ILIKE ? OR t.idempotency_key ILIKE ? OR t.last_error ILIKE ?)`);
        const like = `%${q.q.replace(/[%_\\]/g, '\\$&')}%`;
        params.push(like, like, like);
      }
    }
    if (q.before) {
      where.push('t.id < ?');
      params.push(q.before);
    }
    const rows = await app.db.all<TaskRow>(
      `${TASK_SELECT} WHERE ${where.join(' AND ')} ORDER BY t.id DESC LIMIT ?`,
      [...params, q.limit + 1],
    );
    const page = rows.slice(0, q.limit).map(toTask);
    return { tasks: page, nextBefore: rows.length > q.limit ? page[page.length - 1]!.id : null };
  });

  const maxQueued = Number(process.env.ORG_MAX_QUEUED_TASKS ?? 10_000);
  app.post(
    '/api/tasks',
    {
      ...write,
      config: {
        rateLimit: {
          max: Number(process.env.TASK_CREATE_PER_MINUTE ?? 300),
          timeWindow: '1 minute',
          keyGenerator: (req: { principal: { actor: string } | null; ip: string }) =>
            req.principal?.actor ?? req.ip,
        },
      },
    },
    async (request, reply) => {
      const body = parseOr400(createTaskRequestSchema, request.body, reply);
      if (!body) return;
      const p = request.principal!;
      try {
        const res = await enqueue(app.db, p.orgId, { ...body, createdBy: p.actor, maxQueued });
        const row = await app.db.get<TaskRow>(`${TASK_SELECT} WHERE t.id = ? AND t.org_id = ?`, [
          res.id,
          p.orgId,
        ]);
        return reply
          .code(res.deduplicated ? 200 : 201)
          .send({ task: toTask(row!), deduplicated: res.deduplicated });
      } catch (err) {
        if (err instanceof QueueNotFoundError)
          return reply.code(404).send({ error: 'queue_not_found', message: err.message });
        if (err instanceof InvalidPayloadError)
          return reply
            .code(400)
            .send({ error: 'invalid_payload', message: err.message, issues: err.issues });
        if (err instanceof UnknownTaskTypeError)
          return reply.code(400).send({ error: 'unknown_task_type', message: err.message });
        if (err instanceof QueueLimitError)
          return reply.code(429).send({ error: 'queue_limit_reached', message: err.message });
        throw err;
      }
    },
  );

  app.get('/api/tasks/:id', read, async (request, reply) => {
    const params = parseOr400(idParam, request.params, reply);
    if (!params) return;
    const orgId = request.principal!.orgId;
    const row = await app.db.get<TaskRow>(`${TASK_SELECT} WHERE t.id = ? AND t.org_id = ?`, [
      params.id,
      orgId,
    ]);
    if (!row)
      return reply.code(404).send({ error: 'not_found', message: 'Tarefa não encontrada.' });
    const runs = await app.db.all<{
      id: number;
      attempt: number;
      worker_id: string;
      started_at: Date;
      finished_at: Date | null;
      status: string;
      error: string | null;
      duration_ms: number | null;
      wait_ms: number | null;
    }>(
      `SELECT id, attempt, worker_id, started_at, finished_at, status, error, duration_ms, wait_ms FROM task_runs
       WHERE task_id = ? AND org_id = ? ORDER BY id`,
      [params.id, orgId],
    );
    const events = await app.db.all<{
      id: number;
      ts: Date;
      kind: string;
      actor: string;
      data: unknown;
    }>(
      `SELECT id, ts, kind, actor, data FROM task_events WHERE task_id = ? AND org_id = ? ORDER BY id`,
      [params.id, orgId],
    );
    return {
      task: toTask(row),
      runs: runs.map((r) => ({
        id: r.id,
        attempt: r.attempt,
        workerId: r.worker_id,
        startedAt: iso(r.started_at)!,
        finishedAt: iso(r.finished_at),
        status: r.status,
        error: r.error,
        durationMs: r.duration_ms,
        waitMs: r.wait_ms,
      })),
      events: events.map((e) => ({
        id: e.id,
        ts: iso(e.ts)!,
        kind: e.kind,
        actor: e.actor,
        data: e.data,
      })),
    };
  });

  app.get('/api/tasks/:id/logs', read, async (request, reply) => {
    const params = parseOr400(idParam, request.params, reply);
    if (!params) return;
    const owned = await app.db.all<{ id: number }>(
      'SELECT id FROM tasks WHERE id = ? AND org_id = ?',
      [params.id, request.principal!.orgId],
    );
    if (owned.length === 0)
      return reply.code(404).send({ error: 'not_found', message: 'Tarefa não encontrada.' });
    const rows = await app.db.all<{
      id: number;
      ts: Date;
      attempt: number;
      level: string;
      message: string;
      fields: unknown;
    }>(
      `SELECT id, ts, attempt, level, message, fields FROM task_logs WHERE task_id = ? AND org_id = ? ORDER BY id LIMIT 500`,
      [params.id, request.principal!.orgId],
    );
    return {
      logs: rows.map((r) => ({
        id: r.id,
        ts: iso(r.ts)!,
        attempt: r.attempt,
        level: r.level,
        message: r.message,
        fields: r.fields,
      })),
    };
  });

  app.post('/api/tasks/:id/cancel', write, async (request, reply) => {
    const params = parseOr400(idParam, request.params, reply);
    if (!params) return;
    const p = request.principal!;
    const result = await cancelTask(app.db, p.orgId, params.id, p.actor);
    if (result === 'not_found')
      return reply.code(404).send({ error: 'not_found', message: 'Tarefa não encontrada.' });
    if (result === 'not_cancellable')
      return reply.code(409).send({
        error: 'not_cancellable',
        message: 'A tarefa já terminou e não pode ser cancelada.',
      });
    return { result };
  });

  app.post('/api/tasks/retry', write, async (request, reply) => {
    const body = parseOr400(retryBody, request.body, reply);
    if (!body) return;
    const p = request.principal!;
    const requeued = await requeueTasks(app.db, p.orgId, body.ids, p.actor);
    return { requeued, skipped: body.ids.filter((id) => !requeued.includes(id)) };
  });

  app.get('/api/failures', read, async (request) => {
    const rows = await app.db.all<{
      run_id: number;
      task_id: number;
      type: string;
      queue_name: string;
      attempt: number;
      worker_id: string;
      status: string;
      error: string | null;
      finished_at: Date | null;
      task_status: Task['status'];
    }>(
      `SELECT r.id AS run_id, r.task_id, t.type, q.name AS queue_name, r.attempt, r.worker_id, r.status, r.error,
              r.finished_at, t.status AS task_status
       FROM task_runs r JOIN tasks t ON t.id = r.task_id AND t.org_id = r.org_id
       JOIN queues q ON q.id = t.queue_id
       WHERE r.org_id = ? AND r.status IN ('failed', 'timed_out', 'abandoned') ORDER BY r.id DESC LIMIT 100`,
      [request.principal!.orgId],
    );
    return {
      failures: rows.map((r) => ({
        runId: r.run_id,
        taskId: r.task_id,
        taskType: r.type,
        queue: r.queue_name,
        attempt: r.attempt,
        workerId: r.worker_id,
        status: r.status,
        error: r.error,
        finishedAt: iso(r.finished_at),
        taskStatus: r.task_status,
      })),
    };
  });
}
