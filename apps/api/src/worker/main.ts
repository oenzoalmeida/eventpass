import { z } from '@syncflow/shared';
import { connect } from '../db/index.js';
import { loadEnv } from '../env.js';
import { migratePostgres } from '../db/pg.js';
import { Worker } from './worker.js';

/** Processo worker. Rode quantos quiser: `npm run worker -w @syncflow/api` ou `docker compose up --scale worker=4`. */
const cfg = z
  .object({
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(4),
    WORKER_POLL_MS: z.coerce.number().int().min(50).default(500),
    WORKER_HEARTBEAT_MS: z.coerce.number().int().min(500).default(5000),
    WORKER_LEASE_SECONDS: z.coerce.number().int().min(3).default(20),
    WORKER_REAP_MS: z.coerce.number().int().min(500).default(5000),
    WORKER_ID: z.string().optional(),
  })
  .parse(process.env);

const env = loadEnv();
const db = connect(env, cfg.WORKER_CONCURRENCY + 4);
if (env.DB_AUTO_MIGRATE) await migratePostgres(db);

const worker = new Worker({
  db,
  id: cfg.WORKER_ID,
  concurrency: cfg.WORKER_CONCURRENCY,
  pollMs: cfg.WORKER_POLL_MS,
  heartbeatMs: cfg.WORKER_HEARTBEAT_MS,
  leaseSeconds: cfg.WORKER_LEASE_SECONDS,
  reapMs: cfg.WORKER_REAP_MS,
});

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  await worker.stop();
  await db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await worker.start();
