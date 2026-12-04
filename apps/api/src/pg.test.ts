/**
 * Testes de integração contra um PostgreSQL de verdade (DATABASE_URL).
 * Cobrem concorrência de claim, backoff, timeout, lease/heartbeat, recuperação
 * de tarefas abandonadas (inclusive com kill -9 de um worker real), cancelamento,
 * reprocessamento, idempotência, isolamento entre organizações, RBAC e chaves de API.
 *
 * Rode com: DATABASE_URL=postgres://syncflow:syncflow@localhost:5432/syncflow npm run test:pg
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { loadEnv } from './env.js';
import { connect, migratePostgres } from './db/index.js';
import type { PgClient } from './db/pg.js';
import { hashPassword } from './auth/password.js';
import {
  enqueue,
  claim,
  complete,
  fail,
  reap,
  cancelTask,
  requeueTasks,
  ageQueuedTasks,
  heartbeat,
} from './queue/core.js';
import { QueueLimitError } from './queue/errors.js';
import { Worker } from './worker/worker.js';

const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://syncflow:syncflow@localhost:5432/syncflow';

let db: PgClient;
let app: FastifyInstance;
let seq = 0;

beforeAll(async () => {
  db = connect(loadEnv({ DATABASE_URL, NODE_ENV: 'test' }), 8);
  await migratePostgres(db);
  // Banco de teste dedicado: começa vazio para as contagens serem exatas.
  await db.run(
    'TRUNCATE task_logs, task_events, task_runs, tasks, demo_ledger, api_keys, sessions, users, queues, workers, organizations RESTART IDENTITY CASCADE',
  );
  app = await buildApp(loadEnv({ DATABASE_URL, NODE_ENV: 'test' }), db);
}, 30_000);

beforeEach(async () => {
  // Cada teste parte de uma fila vazia: o claim é global entre organizações por desenho.
  await db.run(
    'TRUNCATE task_logs, task_events, task_runs, tasks, demo_ledger RESTART IDENTITY CASCADE',
  );
});

afterAll(async () => {
  await app.close();
  await db.close();
});

// ---------------------------------------------------------------------------
// Auxiliares
// ---------------------------------------------------------------------------

async function createOrg(role: 'owner' | 'admin' | 'operator' | 'viewer' = 'owner') {
  const slug = `t${Date.now().toString(36)}-${++seq}`;
  const [org] =
    await db.raw()`INSERT INTO organizations (slug, name) VALUES (${slug}, ${'Org ' + slug}) RETURNING id`;
  const email = `user-${slug}@test.dev`;
  const hash = await hashPassword('senha-de-teste-123');
  const [user] =
    await db.raw()`INSERT INTO users (org_id, email, name, password_hash, role) VALUES (${org.id}, ${email}, 'Teste', ${hash}, ${role}) RETURNING id`;
  await db.raw()`INSERT INTO queues (org_id, name) VALUES (${org.id}, 'default') ON CONFLICT DO NOTHING`;
  return { orgId: org.id as number, userId: user.id as number, email, slug };
}

async function login(email: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password: 'senha-de-teste-123' },
  });
  expect(res.statusCode).toBe(200);
  const cookie = res.cookies.find((c) => c.name === 'sf_session');
  expect(cookie).toBeDefined();
  return `${cookie!.name}=${cookie!.value}`;
}

async function waitFor(
  cond: () => Promise<boolean>,
  timeoutMs = 15_000,
  stepMs = 100,
): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await cond()) return;
    if (Date.now() - start > timeoutMs) throw new Error('condição não atingida no prazo');
    await delay(stepMs);
  }
}

async function taskStatus(id: number): Promise<string> {
  const [r] = await db.raw()`SELECT status FROM tasks WHERE id = ${id}`;
  return r.status as string;
}

// ---------------------------------------------------------------------------
// Fila: concorrência, backoff, lease, cancelamento, idempotência
// ---------------------------------------------------------------------------

describe('fila (Postgres real)', () => {
  it('claim é exclusivo sob concorrência: cada tarefa vai para um único worker', async () => {
    const { orgId } = await createOrg();
    const ids: number[] = [];
    for (let i = 0; i < 20; i++) {
      ids.push(
        (
          await enqueue(db, orgId, {
            queue: 'default',
            type: 'demo.echo',
            payload: { message: `m${i}` },
            createdBy: 'test',
          })
        ).id,
      );
    }
    const claimed: number[] = [];
    await Promise.all(
      Array.from({ length: 8 }, async (_, w) => {
        for (;;) {
          const t = await claim(db, `w${w}`, { leaseSeconds: 30 });
          if (!t) return;
          claimed.push(t.id);
        }
      }),
    );
    expect(new Set(claimed).size).toBe(20);
    expect([...claimed].sort((a, b) => a - b)).toEqual([...ids].sort((a, b) => a - b));
  });

  it('falha com retentativa aplica backoff crescente; esgotadas as tentativas, vai para a DLQ', async () => {
    const { orgId } = await createOrg();
    const t = await enqueue(db, orgId, {
      queue: 'default',
      type: 'demo.echo',
      payload: { message: 'x' },
      maxAttempts: 2,
      createdBy: 'test',
    });
    const c1 = (await claim(db, 'w1', { leaseSeconds: 30 }))!;
    const f1 = await fail(
      db,
      c1,
      'w1',
      { error: 'falhou', kind: 'failed', retryable: true },
      { baseMs: 1000, random: () => 0 },
    );
    expect(f1).toMatchObject({ accepted: true, status: 'queued' });
    let [row] =
      await db.raw()`SELECT attempts, run_at > now() AS future FROM tasks WHERE id = ${t.id}`;
    expect(row.attempts).toBe(1);
    expect(row.future).toBe(true);

    // Simula a espera: traz run_at para agora e falha de novo (última tentativa).
    await db.raw()`UPDATE tasks SET run_at = now() WHERE id = ${t.id}`;
    const c2 = (await claim(db, 'w1', { leaseSeconds: 30 }))!;
    const f2 = await fail(db, c2, 'w1', {
      error: 'falhou de novo',
      kind: 'failed',
      retryable: true,
    });
    expect(f2).toMatchObject({ accepted: true, status: 'dead' });
    [row] = await db.raw()`SELECT status FROM tasks WHERE id = ${t.id}`;
    expect(row.status).toBe('dead');
  });

  it('falha permanente vai direto para a DLQ', async () => {
    const { orgId } = await createOrg();
    await enqueue(db, orgId, {
      queue: 'default',
      type: 'demo.echo',
      payload: { message: 'x' },
      maxAttempts: 5,
      createdBy: 'test',
    });
    const c = (await claim(db, 'w1', { leaseSeconds: 30 }))!;
    const f = await fail(db, c, 'w1', { error: 'definitivo', kind: 'failed', retryable: false });
    expect(f.status).toBe('dead');
  });

  it('tarefa abandonada (lease vencido) volta à fila pelo reaper, com a execução marcada', async () => {
    const { orgId } = await createOrg();
    const t = await enqueue(db, orgId, {
      queue: 'default',
      type: 'demo.echo',
      payload: { message: 'x' },
      createdBy: 'test',
    });
    const c = (await claim(db, 'w-sumiu', { leaseSeconds: 30 }))!;
    await db.raw()`UPDATE tasks SET lease_expires_at = now() - interval '1 second' WHERE id = ${t.id}`;
    const r = await reap(db, { graceSeconds: 0 });
    expect(r.reaped.map((x) => x.id)).toContain(t.id);
    expect(await taskStatus(t.id)).toBe('queued');
    const [run] =
      await db.raw()`SELECT status FROM task_runs WHERE task_id = ${t.id} AND attempt = ${c.attempt}`;
    expect(run.status).toBe('abandoned');
  });

  it('fencing: quem perdeu o lease não consegue mais concluir a tarefa', async () => {
    const { orgId } = await createOrg();
    const t = await enqueue(db, orgId, {
      queue: 'default',
      type: 'demo.echo',
      payload: { message: 'x' },
      createdBy: 'test',
    });
    const c1 = (await claim(db, 'w1', { leaseSeconds: 30 }))!;
    await db.raw()`UPDATE tasks SET lease_expires_at = now() - interval '1 second' WHERE id = ${t.id}`;
    await reap(db, { graceSeconds: 0 });
    await db.raw()`UPDATE tasks SET run_at = now() WHERE id = ${t.id}`; // pula o backoff
    const c2 = (await claim(db, 'w2', { leaseSeconds: 30 }))!;
    expect(c2.id).toBe(t.id);
    expect(await complete(db, c1, 'w1', {})).toBe(false); // worker antigo, cercado
    expect(await complete(db, c2, 'w2', { ok: 1 })).toBe(true);
  });

  it('fencing do heartbeat: tentativa antiga não renova o lease de uma nova tentativa', async () => {
    const { orgId } = await createOrg();
    const t = await enqueue(db, orgId, {
      queue: 'default',
      type: 'demo.echo',
      payload: { message: 'x' },
      createdBy: 'test',
    });
    const hb = (attempt: number) => ({
      workerId: 'w1',
      hostname: 'h',
      pid: 1,
      version: 't',
      concurrency: 1,
      status: 'active' as const,
      leaseSeconds: 600,
      runningTasks: [{ id: t.id, attempt }],
      processedCount: 0,
      failedCount: 0,
    });
    const c1 = (await claim(db, 'w1', { leaseSeconds: 30 }))!;
    expect(c1.attempt).toBe(1);
    await db.raw()`UPDATE tasks SET lease_expires_at = now() - interval '1 second' WHERE id = ${t.id}`;
    await reap(db, { graceSeconds: 0 });
    await db.raw()`UPDATE tasks SET run_at = now() WHERE id = ${t.id}`;
    // O MESMO worker reivindica de novo: tentativa 2.
    const c2 = (await claim(db, 'w1', { leaseSeconds: 30 }))!;
    expect(c2.id).toBe(t.id);
    expect(c2.attempt).toBe(2);
    const [before] = await db.raw()`SELECT lease_expires_at AS l FROM tasks WHERE id = ${t.id}`;
    // Execução antiga (tentativa 1) ainda viva: o heartbeat dela é rejeitado e não mexe no lease.
    const old = await heartbeat(db, hb(1));
    expect(old.owned).toEqual([]);
    expect(old.lost).toEqual([t.id]);
    const [after] = await db.raw()`SELECT lease_expires_at AS l FROM tasks WHERE id = ${t.id}`;
    expect(new Date(after.l).getTime()).toBe(new Date(before.l).getTime());
    // A tentativa atual (2) renova normalmente.
    const cur = await heartbeat(db, hb(2));
    expect(cur.owned.map((o) => o.id)).toEqual([t.id]);
    expect(cur.lost).toEqual([]);
    const [renewed] = await db.raw()`SELECT lease_expires_at AS l FROM tasks WHERE id = ${t.id}`;
    expect(new Date(renewed.l).getTime()).toBeGreaterThan(new Date(before.l).getTime() + 100_000);
  });

  it('cancela tarefa na fila e sinaliza cancelamento em execução', async () => {
    const { orgId } = await createOrg();
    const a = await enqueue(db, orgId, {
      queue: 'default',
      type: 'demo.echo',
      payload: { message: 'a' },
      createdBy: 'test',
    });
    expect(await cancelTask(db, orgId, a.id, 'test')).toBe('cancelled');
    const b = await enqueue(db, orgId, {
      queue: 'default',
      type: 'demo.echo',
      payload: { message: 'b' },
      createdBy: 'test',
    });
    const c = (await claim(db, 'w1', { leaseSeconds: 30 }))!;
    expect(c.id).toBe(b.id);
    expect(await cancelTask(db, orgId, b.id, 'test')).toBe('cancel_requested');
    const f = await fail(db, c, 'w1', { error: 'cancelada', kind: 'cancelled', retryable: false });
    expect(f.status).toBe('cancelled');
    // Tarefa concluída não pode ser cancelada.
    expect(await cancelTask(db, orgId, a.id, 'test')).toBe('not_cancellable');
  });

  it('reprocessa (DLQ → fila) de forma controlada', async () => {
    const { orgId } = await createOrg();
    const t = await enqueue(db, orgId, {
      queue: 'default',
      type: 'demo.echo',
      payload: { message: 'x' },
      maxAttempts: 1,
      createdBy: 'test',
    });
    const c = (await claim(db, 'w1', { leaseSeconds: 30 }))!;
    await fail(db, c, 'w1', { error: 'morreu', kind: 'failed', retryable: true });
    expect(await taskStatus(t.id)).toBe('dead');
    const requeued = await requeueTasks(db, orgId, [t.id], 'test');
    expect(requeued).toEqual([t.id]);
    expect(await taskStatus(t.id)).toBe('queued');
  });

  it('idempotencyKey repetida devolve a mesma tarefa', async () => {
    const { orgId } = await createOrg();
    const key = `k-${Date.now()}`;
    const a = await enqueue(db, orgId, {
      queue: 'default',
      type: 'demo.echo',
      payload: { message: 'x' },
      idempotencyKey: key,
      createdBy: 'test',
    });
    const b = await enqueue(db, orgId, {
      queue: 'default',
      type: 'demo.echo',
      payload: { message: 'x' },
      idempotencyKey: key,
      createdBy: 'test',
    });
    expect(b.id).toBe(a.id);
    expect(b.deduplicated).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Worker real em processo: execução, timeout, ledger idempotente
// ---------------------------------------------------------------------------

describe('worker (em processo, Postgres real)', () => {
  it('executa tarefas, registra logs e respeita timeout', async () => {
    const { orgId } = await createOrg();
    const ok = await enqueue(db, orgId, {
      queue: 'default',
      type: 'demo.echo',
      payload: { message: 'vai' },
      createdBy: 'test',
    });
    const slow = await enqueue(db, orgId, {
      queue: 'default',
      type: 'demo.sleep',
      payload: { ms: 5000 },
      timeoutSeconds: 1,
      maxAttempts: 1,
      createdBy: 'test',
    });

    const worker = new Worker({
      db,
      id: `w-test-${++seq}`,
      concurrency: 2,
      pollMs: 80,
      heartbeatMs: 400,
      leaseSeconds: 10,
      reapMs: 1000,
      listen: false,
    });
    await worker.start();
    try {
      await waitFor(async () => (await taskStatus(ok.id)) === 'succeeded');
      await waitFor(async () => (await taskStatus(slow.id)) === 'dead', 20_000);
    } finally {
      await worker.stop(2000);
    }
    const [run] = await db.raw()`SELECT status FROM task_runs WHERE task_id = ${slow.id}`;
    expect(run.status).toBe('timed_out');
    const logs = await db.raw()`SELECT count(*)::int AS n FROM task_logs WHERE task_id = ${ok.id}`;
    expect(logs[0].n).toBeGreaterThan(0);
  }, 30_000);

  it('crédito com chave de efeito não duplica mesmo entregue duas vezes', async () => {
    const { orgId } = await createOrg();
    const key = `fx-${Date.now()}`;
    const account = `acc-${seq}`;
    for (let i = 0; i < 2; i++) {
      await enqueue(db, orgId, {
        queue: 'default',
        type: 'demo.ledger.credit',
        payload: { account, amountCents: 500, effectKey: key },
        createdBy: 'test',
      });
    }
    const worker = new Worker({
      db,
      id: `w-test-${++seq}`,
      concurrency: 2,
      pollMs: 80,
      heartbeatMs: 400,
      leaseSeconds: 10,
      reapMs: 1000,
      listen: false,
    });
    await worker.start();
    try {
      await waitFor(async () => {
        const [r] =
          await db.raw()`SELECT count(*)::int AS n FROM tasks WHERE org_id = ${orgId} AND status = 'succeeded'`;
        return r.n === 2;
      });
    } finally {
      await worker.stop(2000);
    }
    const [ledger] =
      await db.raw()`SELECT count(*)::int AS n, COALESCE(sum(amount_cents), 0)::int AS total FROM demo_ledger WHERE account = ${account}`;
    expect(ledger.n).toBe(1);
    expect(ledger.total).toBe(500);
  }, 30_000);
});

// ---------------------------------------------------------------------------
// Envelhecimento de prioridade e limites de consumo
// ---------------------------------------------------------------------------

describe('envelhecimento de prioridade e limites', () => {
  it('sem envelhecimento a prioridade alta passa na frente; com envelhecimento a tarefa antiga alcança e passa', async () => {
    const { orgId } = await createOrg();
    const old = await enqueue(db, orgId, {
      queue: 'default',
      type: 'demo.echo',
      payload: { message: 'antiga' },
      priority: 0,
      createdBy: 'test',
    });
    await db.raw()`UPDATE tasks SET run_at = now() - interval '2 hours' WHERE id = ${old.id}`;
    const fresh = await enqueue(db, orgId, {
      queue: 'default',
      type: 'demo.echo',
      payload: { message: 'nova' },
      priority: 100,
      createdBy: 'test',
    });

    // Ainda sem envelhecer: a de prioridade 100 é a primeira.
    expect(await ageQueuedTasks(db, { afterSeconds: 0 })).toBe(0); // 0 desativa
    // Dois passos de 50 levam a prioridade 0 a 100, e o run_at mais antigo desempata.
    for (let i = 0; i < 2; i++) {
      await db.raw()`UPDATE tasks SET aged_at = now() - interval '1 hour' WHERE id = ${old.id}`;
      expect(
        await ageQueuedTasks(db, { afterSeconds: 1, step: 50, maxBoost: 100 }),
      ).toBeGreaterThanOrEqual(1);
    }
    const [row] = await db.raw()`SELECT priority, priority_boost FROM tasks WHERE id = ${old.id}`;
    expect(row.priority).toBe(100);
    expect(row.priority_boost).toBe(100);
    const first = (await claim(db, 'w1', { leaseSeconds: 30 }))!;
    expect(first.id).toBe(old.id);
    const second = (await claim(db, 'w1', { leaseSeconds: 30 }))!;
    expect(second.id).toBe(fresh.id);
  });

  it('o aumento respeita o teto maxBoost e não passa de 100', async () => {
    const { orgId } = await createOrg();
    const t = await enqueue(db, orgId, {
      queue: 'default',
      type: 'demo.echo',
      payload: { message: 'x' },
      priority: 40,
      createdBy: 'test',
    });
    await db.raw()`UPDATE tasks SET run_at = now() - interval '2 hours' WHERE id = ${t.id}`;
    for (let i = 0; i < 5; i++) {
      await db.raw()`UPDATE tasks SET aged_at = now() - interval '1 hour' WHERE id = ${t.id}`;
      await ageQueuedTasks(db, { afterSeconds: 1, step: 10, maxBoost: 25 });
    }
    const [row] = await db.raw()`SELECT priority, priority_boost FROM tasks WHERE id = ${t.id}`;
    expect(row.priority_boost).toBe(25);
    expect(row.priority).toBe(65);
  });

  it('limite de tarefas em fila por organização', async () => {
    const a = await createOrg();
    const b = await createOrg();
    for (let i = 0; i < 2; i++)
      await enqueue(db, a.orgId, {
        queue: 'default',
        type: 'demo.echo',
        payload: { message: 'x' },
        createdBy: 'test',
        maxQueued: 2,
      });
    await expect(
      enqueue(db, a.orgId, {
        queue: 'default',
        type: 'demo.echo',
        payload: { message: 'x' },
        createdBy: 'test',
        maxQueued: 2,
      }),
    ).rejects.toBeInstanceOf(QueueLimitError);
    // Outra organização não é afetada.
    await expect(
      enqueue(db, b.orgId, {
        queue: 'default',
        type: 'demo.echo',
        payload: { message: 'x' },
        createdBy: 'test',
        maxQueued: 2,
      }),
    ).resolves.toBeDefined();
  });

  it('API: corpo grande e tipo desconhecido são rejeitados; comando arbitrário não existe', async () => {
    const { email } = await createOrg();
    const cookie = await login(email);
    const headers = { cookie, 'content-type': 'application/json' };
    const big = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers,
      payload: JSON.stringify({
        queue: 'default',
        type: 'demo.echo',
        payload: { message: 'x'.repeat(200_000) },
      }),
    });
    expect(big.statusCode).toBe(413);
    for (const type of ['shell', 'exec', 'demo.shell', 'node']) {
      const r = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers,
        payload: { queue: 'default', type, payload: { cmd: 'id' } },
      });
      expect(r.statusCode).toBe(400);
    }
    // Campos extras no payload de um tipo válido são descartados, nunca executados.
    const ok = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers,
      payload: {
        queue: 'default',
        type: 'demo.echo',
        payload: { message: 'oi', command: 'rm -rf /' },
      },
    });
    expect(ok.statusCode).toBe(201);
    const [t] = await db.raw()`SELECT payload FROM tasks ORDER BY id DESC LIMIT 1`;
    expect(t.payload).toEqual({ message: 'oi' });
    // Limites do tipo: iterações acima do máximo, espera acima do máximo.
    const cpu = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers,
      payload: { queue: 'default', type: 'demo.cpu', payload: { iterations: 50_000_000 } },
    });
    expect(cpu.statusCode).toBe(400);
    const slp = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers,
      payload: { queue: 'default', type: 'demo.sleep', payload: { ms: 10_000_000 } },
    });
    expect(slp.statusCode).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// kill -9 de um processo worker de verdade: o reaper recupera a tarefa
// ---------------------------------------------------------------------------

describe('recuperação após morte abrupta (kill -9)', () => {
  it('tarefa de um worker morto volta à fila e é concluída por outro worker', async () => {
    const { orgId } = await createOrg();
    const t = await enqueue(db, orgId, {
      queue: 'default',
      type: 'demo.sleep',
      payload: { ms: 3000 },
      timeoutSeconds: 60,
      maxAttempts: 2,
      createdBy: 'test',
    });

    const child: ChildProcess = spawn(process.execPath, ['--import', 'tsx', 'src/worker/main.ts'], {
      cwd: new URL('..', import.meta.url).pathname,
      env: {
        ...process.env,
        DATABASE_URL,
        NODE_ENV: 'test',
        WORKER_ID: `w-kill-${seq}`,
        WORKER_POLL_MS: '100',
        WORKER_HEARTBEAT_MS: '500',
        WORKER_LEASE_SECONDS: '3',
        WORKER_REAP_MS: '60000', // o reaper deste worker não ajuda: ele vai morrer
      },
      stdio: 'ignore',
    });
    try {
      await waitFor(async () => (await taskStatus(t.id)) === 'running', 20_000);
      child.kill('SIGKILL'); // morte abrupta: sem SIGTERM, sem drenagem
      await waitFor(async () => {
        const [r] =
          await db.raw()`SELECT lease_expires_at < now() AS expired FROM tasks WHERE id = ${t.id}`;
        return r.expired === true;
      }, 15_000);
      const r = await reap(db, { graceSeconds: 0 });
      expect(r.reaped.map((x) => x.id)).toContain(t.id);

      const survivor = new Worker({
        db,
        id: `w-survivor-${seq}`,
        concurrency: 1,
        pollMs: 80,
        heartbeatMs: 400,
        leaseSeconds: 15,
        reapMs: 1000,
        listen: false,
      });
      await survivor.start();
      try {
        await waitFor(async () => (await taskStatus(t.id)) === 'succeeded', 30_000);
      } finally {
        await survivor.stop(2000);
      }
      const runs =
        await db.raw()`SELECT status FROM task_runs WHERE task_id = ${t.id} ORDER BY attempt`;
      expect(runs.map((x: { status: string }) => x.status)).toEqual(['abandoned', 'succeeded']);
    } finally {
      if (!child.killed) child.kill('SIGKILL');
    }
  }, 90_000);
});

// ---------------------------------------------------------------------------
// API: isolamento entre organizações, RBAC, chaves de API, validação
// ---------------------------------------------------------------------------

describe('API (isolamento, RBAC, chaves, validação)', () => {
  it('uma organização não enxerga as tarefas da outra', async () => {
    const a = await createOrg();
    const b = await createOrg();
    const tb = await enqueue(db, b.orgId, {
      queue: 'default',
      type: 'demo.echo',
      payload: { message: 'segredo' },
      createdBy: 'test',
    });
    const cookie = await login(a.email);

    const detail = await app.inject({
      method: 'GET',
      url: `/api/tasks/${tb.id}`,
      headers: { cookie },
    });
    expect(detail.statusCode).toBe(404);

    const list = await app.inject({ method: 'GET', url: '/api/tasks', headers: { cookie } });
    expect(list.statusCode).toBe(200);
    expect(list.json().tasks.map((t: { id: number }) => t.id)).not.toContain(tb.id);

    const logs = await app.inject({
      method: 'GET',
      url: `/api/tasks/${tb.id}/logs`,
      headers: { cookie },
    });
    expect(logs.statusCode).toBe(404);

    const cancel = await app.inject({
      method: 'POST',
      url: `/api/tasks/${tb.id}/cancel`,
      headers: { cookie },
    });
    expect(cancel.statusCode).toBe(404);
  });

  it('papéis: leitor só lê; operador não gerencia usuários', async () => {
    const viewer = await createOrg('viewer');
    const vc = await login(viewer.email);
    const get = await app.inject({ method: 'GET', url: '/api/tasks', headers: { cookie: vc } });
    expect(get.statusCode).toBe(200);
    const post = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: vc },
      payload: { queue: 'default', type: 'demo.echo', payload: { message: 'x' } },
    });
    expect(post.statusCode).toBe(403);

    const op = await createOrg('operator');
    const oc = await login(op.email);
    const users = await app.inject({
      method: 'GET',
      url: '/api/org/users',
      headers: { cookie: oc },
    });
    expect(users.statusCode).toBe(403);
  });

  it('chave de API autentica, respeita o papel e revogação derruba o acesso', async () => {
    const { email } = await createOrg();
    const cookie = await login(email);
    const created = await app.inject({
      method: 'POST',
      url: '/api/org/api-keys',
      headers: { cookie },
      payload: { name: 'ci', role: 'viewer' },
    });
    expect(created.statusCode).toBe(201);
    const { id, secret } = created.json();

    const ok = await app.inject({
      method: 'GET',
      url: '/api/tasks',
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(ok.statusCode).toBe(200);
    // Chave de leitor não escreve.
    const forbidden = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { authorization: `Bearer ${secret}` },
      payload: { queue: 'default', type: 'demo.echo', payload: { message: 'x' } },
    });
    expect(forbidden.statusCode).toBe(403);

    const revoke = await app.inject({
      method: 'DELETE',
      url: `/api/org/api-keys/${id}`,
      headers: { cookie },
    });
    expect(revoke.statusCode).toBe(204);
    const after = await app.inject({
      method: 'GET',
      url: '/api/tasks',
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(after.statusCode).toBe(401);
  });

  it('valida tipo desconhecido e payload inválido', async () => {
    const { email } = await createOrg();
    const cookie = await login(email);
    const unknown = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie },
      payload: { queue: 'default', type: 'demo.rm-rf', payload: {} },
    });
    expect(unknown.statusCode).toBe(400);

    const bad = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie },
      payload: { queue: 'default', type: 'demo.sleep', payload: { ms: -5 } },
    });
    expect(bad.statusCode).toBe(400);

    const anon = await app.inject({ method: 'GET', url: '/api/tasks' });
    expect(anon.statusCode).toBe(401);
  });
});
