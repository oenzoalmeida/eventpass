/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- script de medição; resultados de consultas tratados como válidos
/**
 * Experimentos reproduzíveis do SyncFlow (Postgres real, sem simulação do banco).
 *   E1  corrida de estratégias de claim (ingênua vs FOR UPDATE vs SKIP LOCKED)
 *   E2  escalabilidade: 1/2/4 processos worker × volumes, tarefas de E/S e de CPU
 *   E3  kill -9 no meio do processamento: efeito idempotente vs não idempotente
 *   E4  inanição: fluxo contínuo de prioridade 100 vs tarefas de prioridade 0, com e sem envelhecimento
 * Uso: DATABASE_URL=... npx tsx src/bench/bench.ts e1|e2io|e2cpu|e3|e4 [--out arquivo.json]
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import { connect } from '../db/index.js';
import { migratePostgres } from '../db/pg.js';
import { loadEnv } from '../env.js';
import { ageQueuedTasks, claim, complete } from '../queue/core.js';

const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://syncflow:syncflow@localhost:5432/syncflow';
const db = connect(loadEnv({ DATABASE_URL, NODE_ENV: 'test' }), 16);
const sql = db.raw();
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function reset(): Promise<number> {
  await migratePostgres(db);
  await db.run(
    'TRUNCATE task_logs, task_events, task_runs, tasks, demo_ledger, api_keys, sessions, users, queues, workers, organizations RESTART IDENTITY CASCADE',
  );
  const [org] =
    await sql`INSERT INTO organizations (slug, name) VALUES ('bench', 'Bench (dados de teste)') RETURNING id`;
  await sql`INSERT INTO queues (org_id, name) VALUES (${org.id}, 'default')`;
  return org.id as number;
}

async function bulkInsert(
  orgId: number,
  n: number,
  type: string,
  payload: unknown,
  extra = {},
): Promise<void> {
  const [q] = await sql`SELECT id FROM queues WHERE org_id = ${orgId} AND name = 'default'`;
  await sql`INSERT INTO tasks (org_id, queue_id, type, payload, created_by, timeout_seconds, max_attempts)
            SELECT ${orgId}, ${q.id}, ${type}, ${sql.json(payload)}, 'bench', 120, ${(extra as { maxAttempts?: number }).maxAttempts ?? 3} FROM generate_series(1, ${n})`;
}

function stats(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, xs.length - 1));
  return {
    n: xs.length,
    mean: +mean.toFixed(1),
    sd: +sd.toFixed(1),
    min: s[0],
    max: s[s.length - 1],
  };
}

function env() {
  return {
    node: process.version,
    os: `${os.type()} ${os.release()}`,
    cpus: os.cpus().length,
    cpuModel: os.cpus()[0]?.model,
    memGB: +(os.totalmem() / 1e9).toFixed(1),
    postgres: 'Postgres embutido (embedded-postgres), mesma máquina, sem rede',
    note: 'Banco, workers e gerador de carga disputam as mesmas CPUs.',
  };
}

// --------------------------------------------------------------------------- E1
async function e1() {
  const N = 2000;
  const CLAIMERS = 8;
  const out: Record<string, unknown>[] = [];
  for (const strategy of ['naive', 'for-update', 'skip-locked'] as const) {
    const reps: { ms: number; claims: number; distinct: number }[] = [];
    for (let rep = 0; rep < 3; rep++) {
      const orgId = await reset();
      await bulkInsert(orgId, N, 'demo.echo', { message: 'x' });
      const claimed: number[][] = Array.from({ length: CLAIMERS }, () => []);
      const t0 = performance.now();
      await Promise.all(
        claimed.map(async (mine, i) => {
          for (;;) {
            if (strategy === 'skip-locked') {
              const c = await claim(db, `w${i}`, { leaseSeconds: 30 });
              if (!c) return;
              mine.push(c.id);
            } else if (strategy === 'naive') {
              // Leitura e escrita separadas, sem trava: duas conexões podem escolher a mesma linha.
              const [r] =
                await sql`SELECT id FROM tasks WHERE status = 'queued' ORDER BY id LIMIT 1`;
              if (!r) return;
              await sql`UPDATE tasks SET status = 'running', locked_by = ${'w' + i}, locked_at = now(), lease_expires_at = now() + interval '30 seconds', attempts = attempts + 1 WHERE id = ${r.id}`;
              mine.push(r.id);
            } else {
              const id = await sql.begin(async (tx) => {
                const [r] =
                  await tx`SELECT id FROM tasks WHERE status = 'queued' ORDER BY id LIMIT 1 FOR UPDATE`;
                if (!r) return null;
                // Quem esperou a trava relê a linha: se já não está queued, o WHERE a descarta.
                const u =
                  await tx`UPDATE tasks SET status = 'running', locked_by = ${'w' + i}, locked_at = now(), lease_expires_at = now() + interval '30 seconds', attempts = attempts + 1 WHERE id = ${r.id} AND status = 'queued' RETURNING id`;
                return u.length ? (u[0].id as number) : -1;
              });
              if (id === null) return;
              if (id > 0) mine.push(id);
            }
          }
        }),
      );
      const ms = performance.now() - t0;
      const all = claimed.flat();
      reps.push({ ms, claims: all.length, distinct: new Set(all).size });
    }
    out.push({
      strategy,
      tasks: N,
      claimers: CLAIMERS,
      duplicateClaims: reps.map((r) => r.claims - r.distinct),
      unclaimedByLoopEnd: reps.map((r) => N - r.distinct),
      tasksPerSecond: stats(reps.map((r) => (r.distinct / r.ms) * 1000)),
      elapsedMs: stats(reps.map((r) => r.ms)),
    });
  }
  return out;
}

// --------------------------------------------------------------------------- E2
async function spawnWorker(id: string, concurrency: number): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/worker/main.ts'], {
    cwd: new URL('../..', import.meta.url).pathname,
    env: {
      ...process.env,
      DATABASE_URL,
      NODE_ENV: 'test',
      WORKER_ID: id,
      WORKER_CONCURRENCY: String(concurrency),
      WORKER_POLL_MS: '100',
      WORKER_HEARTBEAT_MS: '1000',
      WORKER_LEASE_SECONDS: '20',
      WORKER_REAP_MS: '5000',
      LOG_LEVEL: 'error',
    },
    stdio: 'ignore',
  });
  return child;
}

async function waitWorkers(n: number) {
  for (let i = 0; i < 200; i++) {
    const [r] =
      await sql`SELECT count(*)::int AS c FROM workers WHERE last_heartbeat_at > now() - interval '10 seconds'`;
    if (r.c >= n) return;
    await delay(150);
  }
  throw new Error('workers não registraram');
}

async function e2(kind: 'io' | 'cpu') {
  const volumes = kind === 'io' ? [300, 1200] : [100, 300];
  const type = kind === 'io' ? 'demo.sleep' : 'demo.cpu';
  const payload = kind === 'io' ? { ms: 50 } : { iterations: 20000 };
  const concurrency = kind === 'io' ? 8 : 2;
  const out: Record<string, unknown>[] = [];
  for (const volume of volumes) {
    for (const workers of [1, 2, 4]) {
      const times: number[] = [];
      for (let rep = 0; rep < 2; rep++) {
        const orgId = await reset();
        const procs = await Promise.all(
          Array.from({ length: workers }, (_, i) => spawnWorker(`b-${i}`, concurrency)),
        );
        try {
          await waitWorkers(workers);
          const t0 = performance.now();
          await bulkInsert(orgId, volume, type, payload);
          for (;;) {
            const [r] =
              await sql`SELECT count(*) FILTER (WHERE status = 'succeeded')::int AS ok, count(*) FILTER (WHERE status IN ('dead','failed'))::int AS bad FROM tasks`;
            if (r.bad > 0) throw new Error('tarefas falharam no benchmark');
            if (r.ok === volume) break;
            await delay(50);
          }
          times.push(performance.now() - t0);
        } finally {
          for (const p of procs) p.kill('SIGKILL');
          await delay(300);
        }
      }
      const s = stats(times);
      out.push({
        kind,
        type,
        payload,
        volume,
        workerProcesses: workers,
        concurrencyPerWorker: concurrency,
        elapsedMs: s,
        tasksPerSecond: +((volume / s.mean) * 1000).toFixed(1),
      });
    }
  }
  return out;
}

// --------------------------------------------------------------------------- E3
async function e3() {
  const N = 40;
  const out: Record<string, unknown>[] = [];
  for (const kind of ['demo.naive.credit', 'demo.ledger.credit'] as const) {
    const orgId = await reset();
    const [q] = await sql`SELECT id FROM queues WHERE org_id = ${orgId}`;
    for (let i = 0; i < N; i++) {
      const payload =
        kind === 'demo.ledger.credit'
          ? { account: `acc-${i}`, amountCents: 100, effectKey: `fx-${i}`, holdAfterMs: 1500 }
          : { account: `acc-${i}`, amountCents: 100, holdAfterMs: 1500 };
      await sql`INSERT INTO tasks (org_id, queue_id, type, payload, created_by, timeout_seconds, max_attempts) VALUES (${orgId}, ${q.id}, ${kind}, ${sql.json(payload)}, 'bench', 120, 3)`;
    }
    const victim = await spawnWorker('e3-victim', 8);
    await waitWorkers(1);
    for (let i = 0; i < 100; i++) {
      const [r] = await sql`SELECT count(*)::int AS c FROM demo_ledger`;
      if (r.c >= 8) break;
      await delay(50);
    }
    const effectsAtKill = (await sql`SELECT count(*)::int AS c FROM demo_ledger`)[0].c as number;
    const runningAtKill = (
      await sql`SELECT count(*)::int AS c FROM tasks WHERE status = 'running'`
    )[0].c as number;
    victim.kill('SIGKILL');
    const tKill = performance.now();
    const rescuer = await spawnWorker('e3-rescuer', 8);
    let recoveredMs = -1;
    try {
      for (let i = 0; i < 1200; i++) {
        const [r] =
          await sql`SELECT count(*) FILTER (WHERE status = 'succeeded')::int AS ok FROM tasks`;
        if (r.ok === N) {
          recoveredMs = performance.now() - tKill;
          break;
        }
        await delay(100);
      }
    } finally {
      rescuer.kill('SIGKILL');
      await delay(300);
    }
    const [l] =
      await sql`SELECT count(*)::int AS rows, count(DISTINCT account)::int AS accounts, COALESCE(sum(amount_cents),0)::int AS cents FROM demo_ledger`;
    const [t] =
      await sql`SELECT count(*) FILTER (WHERE status = 'succeeded')::int AS ok, count(*) FILTER (WHERE attempts > 1)::int AS retried FROM tasks`;
    out.push({
      handler: kind,
      tasks: N,
      runningAtKill,
      effectsCommittedBeforeKill: effectsAtKill,
      tasksSucceeded: t.ok,
      tasksDeliveredMoreThanOnce: t.retried,
      ledgerRows: l.rows,
      expectedLedgerRows: N,
      duplicatedEffects: l.rows - l.accounts,
      allTasksRecovered: recoveredMs > 0,
      msFromKillToAllSucceeded: recoveredMs > 0 ? Math.round(recoveredMs) : null,
    });
  }
  return out;
}

// --------------------------------------------------------------------------- E4
/**
 * Um único consumidor processa 1 tarefa por rodada. A cada rodada chegam 2 tarefas de
 * prioridade 100 (carga acima da capacidade) e 30 tarefas de prioridade 0 já estavam na fila.
 * Cada rodada representa 60 s de relógio: o relógio é acelerado deslocando run_at/aged_at
 * das tarefas em fila 60 s para o passado (o SQL de envelhecimento é o de produção).
 */
async function e4Run(aging: boolean) {
  const orgId = await reset();
  const [q] = await sql`SELECT id FROM queues WHERE org_id = ${orgId} AND name = 'default'`;
  const LOW = 30;
  const ROUNDS = 400;
  await sql`INSERT INTO tasks (org_id, queue_id, type, payload, priority, created_by, timeout_seconds, max_attempts)
            SELECT ${orgId}, ${q.id}, 'demo.echo', '{"message":"baixa"}'::jsonb, 0, 'bench', 120, 3 FROM generate_series(1, ${LOW})`;
  const lowIds = new Set(
    (await sql`SELECT id FROM tasks WHERE priority = 0`).map((r) => Number(r.id)),
  );
  const doneAt = new Map<number, number>();
  for (let round = 1; round <= ROUNDS; round++) {
    await sql`INSERT INTO tasks (org_id, queue_id, type, payload, priority, created_by, timeout_seconds, max_attempts)
              SELECT ${orgId}, ${q.id}, 'demo.echo', '{"message":"alta"}'::jsonb, 100, 'bench', 120, 3 FROM generate_series(1, 2)`;
    await sql`UPDATE tasks SET run_at = run_at - interval '60 seconds', aged_at = COALESCE(aged_at, run_at) - interval '60 seconds' WHERE status = 'queued'`;
    if (aging) await ageQueuedTasks(db, { afterSeconds: 300, step: 5, maxBoost: 100 });
    const c = await claim(db, 'e4', { leaseSeconds: 30 });
    if (c) {
      await complete(db, c, 'e4', {});
      if (lowIds.has(c.id)) doneAt.set(c.id, round);
    }
  }
  const waits = [...doneAt.values()].sort((a, b) => a - b);
  const [left] =
    await sql`SELECT count(*)::int AS n FROM tasks WHERE status = 'queued' AND priority < 100 AND id = ANY(${[...lowIds]})`;
  return {
    aging,
    rounds: ROUNDS,
    low_priority_tasks: LOW,
    low_completed: waits.length,
    low_still_queued: waits.length === LOW ? 0 : LOW - waits.length,
    first_low_completed_at_round: waits[0] ?? null,
    last_low_completed_at_round: waits.length === LOW ? waits[waits.length - 1] : null,
    median_wait_rounds: waits.length ? waits[Math.floor(waits.length / 2)] : null,
    note_unfinished_query: left.n,
  };
}
async function e4() {
  return [await e4Run(false), await e4Run(true)];
}

const which = process.argv[2];
const outIdx = process.argv.indexOf('--out');
const result =
  which === 'e1'
    ? await e1()
    : which === 'e2io'
      ? await e2('io')
      : which === 'e2cpu'
        ? await e2('cpu')
        : which === 'e3'
          ? await e3()
          : which === 'e4'
            ? await e4()
            : null;
if (!result) throw new Error('uso: bench.ts e1|e2io|e2cpu|e3|e4 [--out arquivo]');
const doc = {
  experiment: which,
  date: new Date().toISOString(),
  environment: env(),
  results: result,
};
if (outIdx > 0) writeFileSync(process.argv[outIdx + 1], JSON.stringify(doc, null, 2));
console.log(JSON.stringify(doc, null, 2));
await db.close();
