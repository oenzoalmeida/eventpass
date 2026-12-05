import { buildApp } from './app.js';
import { loadEnv } from './env.js';
import { openDb } from './db/index.js';
import { EmbeddedWorker } from './worker/embedded.js';
import { ensureDemoOrg, purgeDemoTasks } from './demo.js';

// Servidor HTTP da API (e do painel compilado). Em geral os workers são processos separados
// (worker/main.ts); com EMBEDDED_WORKER=true a API também executa tarefas sob demanda.
const env = loadEnv();
const { db, applied } = await openDb(env);

if (env.DEMO_PUBLIC) await ensureDemoOrg(db, env.DEMO_PASSWORD);

const embedded = env.EMBEDDED_WORKER
  ? new EmbeddedWorker({
      db,
      concurrency: env.EMBEDDED_WORKER_CONCURRENCY,
      idleSeconds: env.EMBEDDED_WORKER_IDLE_SECONDS,
    })
  : null;

const app = await buildApp(env, db, { onWork: embedded ? () => embedded.kick() : undefined });
if (applied.length) app.log.info({ applied }, 'migrações aplicadas');

let purge: NodeJS.Timeout | undefined;
if (env.DEMO_PUBLIC) {
  const run = () =>
    purgeDemoTasks(db, env.DEMO_RETENTION_HOURS).catch((err) =>
      app.log.error(err, 'falha ao limpar a demonstração'),
    );
  await run();
  purge = setInterval(run, 3600_000);
  purge.unref();
}
// Recupera tarefas pendentes ou abandonadas de uma execução anterior.
embedded?.kick();

const shutdown = async () => {
  if (purge) clearInterval(purge);
  await embedded?.close();
  await app.close();
  await db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

try {
  await app.listen({ port: env.API_PORT, host: env.API_HOST });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
