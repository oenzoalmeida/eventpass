import type { FastifyInstance } from 'fastify';
import { requirePermission } from '../auth/plugin.js';
import { iso } from './util.js';

export async function workerRoutes(app: FastifyInstance) {
  app.get('/api/workers', { preHandler: requirePermission('tasks:read') }, async (request) => {
    const orgId = request.principal!.orgId;
    const workers = await app.db.all<{
      id: string;
      hostname: string;
      pid: number;
      version: string;
      concurrency: number;
      status: string;
      started_at: Date;
      last_heartbeat_at: Date;
      age: number;
      processed_count: number;
      failed_count: number;
    }>(
      `SELECT id, hostname, pid, version, concurrency, status, started_at, last_heartbeat_at,
              extract(epoch FROM (now() - last_heartbeat_at))::float8 AS age, processed_count, failed_count
       FROM workers WHERE last_heartbeat_at > now() - interval '1 day' ORDER BY (status = 'active') DESC, started_at DESC LIMIT 100`,
    );
    // Tarefas em execução: detalhes só das da própria organização; das outras, apenas a contagem.
    const mine = await app.db.all<{
      locked_by: string;
      id: number;
      type: string;
      queue_name: string;
    }>(
      `SELECT t.locked_by, t.id, t.type, q.name AS queue_name FROM tasks t JOIN queues q ON q.id = t.queue_id
       WHERE t.status = 'running' AND t.org_id = ?`,
      [orgId],
    );
    const others = await app.db.all<{ locked_by: string; n: number }>(
      `SELECT locked_by, count(*)::int AS n FROM tasks WHERE status = 'running' AND org_id <> ? GROUP BY locked_by`,
      [orgId],
    );
    const otherBy = new Map(others.map((o) => [o.locked_by, o.n]));
    return {
      workers: workers.map((w) => ({
        id: w.id,
        hostname: w.hostname,
        pid: w.pid,
        version: w.version,
        concurrency: w.concurrency,
        status: w.status,
        startedAt: iso(w.started_at)!,
        lastHeartbeatAt: iso(w.last_heartbeat_at)!,
        heartbeatAgeSeconds: w.age,
        processedCount: w.processed_count,
        failedCount: w.failed_count,
        runningTasks: mine
          .filter((m) => m.locked_by === w.id)
          .map((m) => ({ id: m.id, type: m.type, queue: m.queue_name })),
        runningOther: otherBy.get(w.id) ?? 0,
      })),
    };
  });
}
