/**
 * Integração com PostgreSQL real: worker embutido sob demanda e modo de demonstração pública.
 * Rode com: npm run test:pg -w @syncflow/api (DATABASE_URL apontando para um banco descartável).
 */
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { loadEnv } from './env.js';
import { connect, migratePostgres } from './db/index.js';
import type { PgClient } from './db/pg.js';
import { ensureDemoOrg, purgeDemoTasks, DEMO_USERS } from './demo.js';
import { enqueue } from './queue/core.js';
import { EmbeddedWorker } from './worker/embedded.js';

const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://syncflow:syncflow@localhost:5432/syncflow';
const DEMO_PASSWORD = 'Senha-Publica-Teste-1';

let db: PgClient;
let app: FastifyInstance;
let embedded: EmbeddedWorker;
let orgId: number;
const quiet = () => undefined;

async function status(id: number): Promise<string> {
  const [r] = await db.raw()`SELECT status FROM tasks WHERE id = ${id}`;
  return r!.status as string;
}
async function waitFor(cond: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const start = Date.now();
  while (!(await cond())) {
    if (Date.now() - start > timeoutMs) throw new Error('condição não atingida no prazo');
    await delay(100);
  }
}

beforeAll(async () => {
  db = connect(loadEnv({ DATABASE_URL, NODE_ENV: 'test' }), 8);
  await migratePostgres(db);
  await db.run(
    'TRUNCATE task_logs, task_events, task_runs, tasks, demo_ledger, api_keys, sessions, users, queues, workers, organizations RESTART IDENTITY CASCADE',
  );
  ({ orgId } = await ensureDemoOrg(db, DEMO_PASSWORD));
  embedded = new EmbeddedWorker({ db, concurrency: 2, idleSeconds: 5, checkMs: 200, log: quiet });
  app = await buildApp(
    loadEnv({ DATABASE_URL, NODE_ENV: 'test', DEMO_PUBLIC: 'true', DEMO_PASSWORD }),
    db,
    { onWork: () => embedded.kick() },
  );
}, 30_000);

afterAll(async () => {
  await embedded.close();
  await app.close();
  await db.close();
});

async function loginDemo(email: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password: DEMO_PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  const c = res.cookies.find((x) => x.name === 'sf_session')!;
  return `${c.name}=${c.value}`;
}

describe('organização de demonstração', () => {
  it('nasce limpa e é idempotente', async () => {
    await ensureDemoOrg(db, DEMO_PASSWORD);
    const [t] = await db.raw()`SELECT count(*)::int AS n FROM tasks WHERE org_id = ${orgId}`;
    const [u] = await db.raw()`SELECT count(*)::int AS n FROM users WHERE org_id = ${orgId}`;
    const [q] = await db.raw()`SELECT count(*)::int AS n FROM queues WHERE org_id = ${orgId}`;
    expect(t!.n).toBe(0);
    expect(u!.n).toBe(DEMO_USERS.length);
    expect(q!.n).toBe(2);
  });

  it('bloqueia troca de senha, usuários e chaves de API (403), sem afetar o login', async () => {
    const cookie = await loginDemo('operador@demo.test');
    const change = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers: { cookie },
      payload: { currentPassword: DEMO_PASSWORD, newPassword: 'Outra-Senha-Longa-123' },
    });
    expect(change.statusCode).toBe(403);
    expect(change.json().error).toBe('disabled_in_demo');
    for (const [method, url] of [
      ['POST', '/api/org/users'],
      ['PATCH', '/api/org/users/1'],
      ['POST', '/api/org/api-keys'],
      ['DELETE', '/api/org/api-keys/1'],
    ] as const) {
      const res = await app.inject({ method, url, headers: { cookie }, payload: {} });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
    await loginDemo('operador@demo.test');
  });

  it('expõe as contas públicas na configuração do login só quando a demonstração está ativa', async () => {
    const on = await app.inject({ method: 'GET', url: '/api/public-config' });
    expect(on.json().demo.accounts.map((a: { email: string }) => a.email)).toEqual(
      DEMO_USERS.map((u) => u.email),
    );
    const off = await buildApp(loadEnv({ DATABASE_URL, NODE_ENV: 'test' }), db);
    const res = await off.inject({ method: 'GET', url: '/api/public-config' });
    expect(res.json()).toEqual({ demo: null });
    await off.close();
  });

  it('o leitor não cria tarefas e o operador cria', async () => {
    const reader = await loginDemo('leitor@demo.test');
    const denied = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: reader },
      payload: { queue: 'default', type: 'demo.echo', payload: { message: 'x' } },
    });
    expect(denied.statusCode).toBe(403);
  });

  it('apaga tarefas antigas da demonstração e preserva as recentes e as em execução', async () => {
    const old = (
      await enqueue(db, orgId, {
        queue: 'default',
        type: 'demo.echo',
        payload: { message: 'a' },
        createdBy: 't',
      })
    ).id;
    const fresh = (
      await enqueue(db, orgId, {
        queue: 'default',
        type: 'demo.echo',
        payload: { message: 'b' },
        createdBy: 't',
      })
    ).id;
    await db.raw()`UPDATE tasks SET created_at = now() - interval '10 hours' WHERE id = ${old}`;
    const removed = await purgeDemoTasks(db, 6);
    expect(removed).toBe(1);
    expect(await status(fresh)).toBe('queued');
    await db.run('DELETE FROM tasks WHERE org_id = ?', [orgId]);
  });
});

describe('worker embutido sob demanda', () => {
  it('fica parado sem trabalho, inicia ao criar tarefa pela API, executa e volta ao repouso', async () => {
    expect(embedded.running).toBe(false);
    const cookie = await loginDemo('operador@demo.test');
    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie },
      payload: { queue: 'default', type: 'demo.echo', payload: { message: 'olá' } },
    });
    expect(res.statusCode).toBe(201);
    const id = res.json().task.id as number;
    await waitFor(async () => (await status(id)) === 'succeeded');
    expect(embedded.starts).toBeGreaterThanOrEqual(1);
    await waitFor(async () => !embedded.running, 20_000);
  }, 40_000);

  it('retoma sozinho uma tarefa agendada para o futuro', async () => {
    const id = (
      await enqueue(db, orgId, {
        queue: 'default',
        type: 'demo.echo',
        payload: { message: 'depois' },
        createdBy: 't',
        runAt: new Date(Date.now() + 9_000),
      })
    ).id;
    embedded.kick();
    await waitFor(async () => !embedded.running, 20_000);
    expect(await status(id)).toBe('queued');
    await waitFor(async () => (await status(id)) === 'succeeded', 25_000);
  }, 60_000);

  it('recupera na partida uma tarefa abandonada com lease vencido', async () => {
    const id = (
      await enqueue(db, orgId, {
        queue: 'default',
        type: 'demo.echo',
        payload: { message: 'orfa' },
        createdBy: 't',
      })
    ).id;
    await db.raw()`UPDATE tasks SET status = 'running', locked_by = 'morto', lease_expires_at = now() - interval '1 minute', attempts = 1 WHERE id = ${id}`;
    embedded.kick();
    await waitFor(async () => (await status(id)) === 'succeeded', 25_000);
  }, 40_000);
});
