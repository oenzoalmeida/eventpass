import { loadEnv } from '../env.js';
import { openDb } from '../db/index.js';
import type { PgClient } from '../db/pg.js';
import { hashPassword } from '../auth/password.js';
import { enqueue } from '../queue/core.js';
import { Worker } from '../worker/worker.js';

/**
 * Semeia dados de demonstração CLARAMENTE FICTÍCIOS em uma organização marcada
 * (organizations.is_demo = TRUE) e processa as tarefas com um worker real em
 * processo, para que histórico, logs, execuções e métricas sejam resultado de
 * execuções de verdade — nada é inventado direto no banco.
 *
 * Idempotente: rodar de novo não duplica usuários, filas nem tarefas
 * (idempotencyKey fixa por item da semente).
 *
 * Uso: npm run db:seed   (variáveis: SEED_DEMO_PASSWORD, SEED_SKIP_RUN=1)
 */
const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD ?? 'syncflow-demo-2026';
const RUN_WORKER = process.env.SEED_SKIP_RUN !== '1';

const { db } = await openDb(loadEnv());
const sql = (db as PgClient).raw();

const [orgRaw] = await sql`
  INSERT INTO organizations (slug, name, is_demo) VALUES ('demo', 'Demonstração SyncFlow', TRUE)
  ON CONFLICT (slug) DO UPDATE SET is_demo = TRUE
  RETURNING id`;
const org = orgRaw!;

const hash = await hashPassword(DEMO_PASSWORD);
const users: Array<[string, string, string]> = [
  ['dono@demo.syncflow.dev', 'Débora Dona (fictício)', 'owner'],
  ['ana@demo.syncflow.dev', 'Ana Admin (fictício)', 'admin'],
  ['otto@demo.syncflow.dev', 'Otto Operador (fictício)', 'operator'],
  ['vera@demo.syncflow.dev', 'Vera Visualizadora (fictício)', 'viewer'],
];
for (const [email, name, role] of users) {
  await sql`
    INSERT INTO users (org_id, email, name, password_hash, role, must_change_password)
    VALUES (${org.id}, ${email}, ${name}, ${hash}, ${role}, FALSE)
    ON CONFLICT (email) DO NOTHING`;
}

await sql`INSERT INTO queues (org_id, name, description) VALUES
  (${org.id}, 'default', 'Fila padrão'),
  (${org.id}, 'relatorios', 'Relatórios e tarefas pesadas (concorrência limitada)'),
  (${org.id}, 'criticos', 'Tarefas prioritárias')
  ON CONFLICT (org_id, name) DO NOTHING`;
await sql`UPDATE queues SET concurrency_limit = 2 WHERE org_id = ${org.id} AND name = 'relatorios'`;

const enqueued: number[] = [];
const put = async (
  queue: string,
  type: string,
  payload: unknown,
  opts: { priority?: number; key: string; runAt?: Date; maxAttempts?: number },
) => {
  const t = await enqueue(db, org.id, {
    queue,
    type,
    payload,
    priority: opts.priority,
    runAt: opts.runAt,
    maxAttempts: opts.maxAttempts,
    idempotencyKey: `seed:${opts.key}`,
    createdBy: 'seed',
  });
  enqueued.push(t.id);
};

for (let i = 1; i <= 12; i++)
  await put(
    'default',
    'demo.echo',
    { message: `mensagem fictícia ${i}` },
    { key: `echo-${i}`, priority: 50 },
  );
for (let i = 1; i <= 6; i++)
  await put('default', 'demo.sleep', { ms: 300 + i * 100 }, { key: `sleep-${i}` });
for (let i = 1; i <= 4; i++)
  await put(
    'relatorios',
    'demo.cpu',
    { iterations: 200_000 * i, seed: `semente-${i}` },
    { key: `cpu-${i}` },
  );
await put('relatorios', 'demo.report', { windowMinutes: 120 }, { key: 'report-1', priority: 30 });
// Flaky que se recupera na 3ª tentativa: evidencia retentativa com backoff.
await put(
  'default',
  'demo.flaky',
  { failUntilAttempt: 2, message: 'falha transitória fictícia' },
  { key: 'flaky-recupera', maxAttempts: 5 },
);
// Flaky permanente: termina na dead-letter queue.
await put(
  'default',
  'demo.flaky',
  { permanent: true, message: 'falha permanente fictícia' },
  { key: 'flaky-morre', maxAttempts: 3 },
);
// Créditos com chave de efeito: reprocessamento não duplica lançamento.
for (let i = 1; i <= 5; i++)
  await put(
    'criticos',
    'demo.ledger.credit',
    { account: `conta-${i}`, amountCents: 1000 * i, effectKey: `seed-credito-${i}` },
    { key: `credito-${i}`, priority: 10 },
  );
// Agendadas para o futuro próximo: aparecem como "agendadas" no painel.
await put(
  'default',
  'demo.echo',
  { message: 'tarefa agendada fictícia' },
  { key: 'agendada-1', runAt: new Date(Date.now() + 45 * 60_000) },
);

console.log(`Semente: org demo #${org.id}, ${users.length} usuários, ${enqueued.length} tarefas.`);

if (RUN_WORKER) {
  const worker = new Worker({
    db: db as PgClient,
    id: 'seed-worker',
    concurrency: 4,
    pollMs: 150,
    heartbeatMs: 1000,
    reapMs: 1000,
    leaseSeconds: 10,
  });
  await worker.start();
  const deadline = Date.now() + 90_000;
  for (;;) {
    const [pendingRaw] = await sql`
      SELECT count(*)::int AS n FROM tasks
      WHERE org_id = ${org.id} AND status IN ('queued', 'running') AND run_at <= now()`;
    if (pendingRaw!.n === 0 || Date.now() > deadline) break;
    await new Promise((r) => setTimeout(r, 400));
  }
  await worker.stop();
  const [statsRaw] = await sql`
    SELECT
      count(*) FILTER (WHERE status = 'succeeded')::int AS ok,
      count(*) FILTER (WHERE status = 'dead')::int AS dead,
      count(*) FILTER (WHERE status = 'queued')::int AS queued
    FROM tasks WHERE org_id = ${org.id}`;
  console.log(
    `Execução da semente: ${statsRaw!.ok} concluídas, ${statsRaw!.dead} na DLQ, ${statsRaw!.queued} agendadas/pendentes.`,
  );
}

await db.close();
process.exit(0);
