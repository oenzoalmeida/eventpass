import type { FastifyInstance } from 'fastify';
import { z, type MetricsOverview } from '@syncflow/shared';
import { requirePermission } from '../auth/plugin.js';
import { parseOr400 } from './util.js';

const query = z.object({ window: z.coerce.number().int().min(5).max(10_080).default(60) });

const pct = (v: number | null | undefined) => (v == null ? null : Math.round(v * 10) / 10);

export async function metricsRoutes(app: FastifyInstance) {
  app.get(
    '/api/metrics/overview',
    { preHandler: requirePermission('tasks:read') },
    async (request, reply) => {
      const q = parseOr400(query, request.query, reply);
      if (!q) return;
      const orgId = request.principal!.orgId;
      const win = q.window;

      const totals = await app.db.get<MetricsOverview['totals']>(
        `SELECT count(*) FILTER (WHERE status = 'queued' AND run_at <= now())::int AS queued,
              count(*) FILTER (WHERE status = 'queued' AND run_at > now())::int AS scheduled,
              count(*) FILTER (WHERE status = 'running')::int AS running,
              count(*) FILTER (WHERE status = 'succeeded')::int AS succeeded,
              count(*) FILTER (WHERE status = 'dead')::int AS dead,
              count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled
       FROM tasks WHERE org_id = ?`,
        [orgId],
      );

      const w = await app.db.get<{
        completed: number;
        failed: number;
        timed_out: number;
        abandoned: number;
        wait50: number | null;
        wait95: number | null;
        wait99: number | null;
        run50: number | null;
        run95: number | null;
        run99: number | null;
      }>(
        `SELECT count(*) FILTER (WHERE status = 'succeeded')::int AS completed,
              count(*) FILTER (WHERE status = 'failed')::int AS failed,
              count(*) FILTER (WHERE status = 'timed_out')::int AS timed_out,
              count(*) FILTER (WHERE status = 'abandoned')::int AS abandoned,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY wait_ms) FILTER (WHERE status = 'succeeded') AS wait50,
              percentile_cont(0.95) WITHIN GROUP (ORDER BY wait_ms) FILTER (WHERE status = 'succeeded') AS wait95,
              percentile_cont(0.99) WITHIN GROUP (ORDER BY wait_ms) FILTER (WHERE status = 'succeeded') AS wait99,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE status = 'succeeded') AS run50,
              percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE status = 'succeeded') AS run95,
              percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE status = 'succeeded') AS run99
       FROM task_runs WHERE org_id = ? AND finished_at > now() - make_interval(mins => ?)`,
        [orgId, win],
      );

      // Séries em até ~60 pontos.
      const bucket = Math.max(1, Math.ceil(win / 60));
      const series = await app.db.all<{
        t: Date;
        succeeded: number;
        failed: number;
        enqueued: number;
      }>(
        `WITH b AS (SELECT generate_series(date_bin(make_interval(mins => ?), now() - make_interval(mins => ?), TIMESTAMPTZ '2000-01-01'),
                                          now(), make_interval(mins => ?)) AS t),
            r AS (SELECT date_bin(make_interval(mins => ?), finished_at, TIMESTAMPTZ '2000-01-01') AS t,
                         count(*) FILTER (WHERE status = 'succeeded')::int AS succeeded,
                         count(*) FILTER (WHERE status IN ('failed', 'timed_out', 'abandoned'))::int AS failed
                  FROM task_runs WHERE org_id = ? AND finished_at > now() - make_interval(mins => ?) GROUP BY 1),
            e AS (SELECT date_bin(make_interval(mins => ?), created_at, TIMESTAMPTZ '2000-01-01') AS t, count(*)::int AS enqueued
                  FROM tasks WHERE org_id = ? AND created_at > now() - make_interval(mins => ?) GROUP BY 1)
       SELECT b.t, COALESCE(r.succeeded, 0) AS succeeded, COALESCE(r.failed, 0) AS failed, COALESCE(e.enqueued, 0) AS enqueued
       FROM b LEFT JOIN r ON r.t = b.t LEFT JOIN e ON e.t = b.t ORDER BY b.t`,
        [bucket, win + bucket, bucket, bucket, orgId, win + bucket, bucket, orgId, win + bucket],
      );

      const byType = await app.db.all<{
        type: string;
        completed: number;
        failed: number;
        p95: number | null;
      }>(
        `SELECT t.type, count(*) FILTER (WHERE r.status = 'succeeded')::int AS completed,
              count(*) FILTER (WHERE r.status IN ('failed', 'timed_out', 'abandoned'))::int AS failed,
              percentile_cont(0.95) WITHIN GROUP (ORDER BY r.duration_ms) FILTER (WHERE r.status = 'succeeded') AS p95
       FROM task_runs r JOIN tasks t ON t.id = r.task_id AND t.org_id = r.org_id
       WHERE r.org_id = ? AND r.finished_at > now() - make_interval(mins => ?) GROUP BY t.type ORDER BY 2 DESC`,
        [orgId, win],
      );

      const workers = await app.db.get<{ active: number; offline: number }>(
        `SELECT count(*) FILTER (WHERE status = 'active')::int AS active, count(*) FILTER (WHERE status = 'offline')::int AS offline
       FROM workers WHERE last_heartbeat_at > now() - interval '1 day'`,
      );

      const finished = w!.completed + w!.failed + w!.timed_out + w!.abandoned;
      const body: MetricsOverview = {
        windowMinutes: win,
        generatedAt: new Date().toISOString(),
        totals: totals!,
        window: {
          completed: w!.completed,
          failedRuns: w!.failed,
          timedOutRuns: w!.timed_out,
          abandonedRuns: w!.abandoned,
          successRate: finished ? Math.round((w!.completed / finished) * 1000) / 10 : null,
          throughputPerMinute: Math.round((w!.completed / win) * 100) / 100,
          waitMs: { p50: pct(w!.wait50), p95: pct(w!.wait95), p99: pct(w!.wait99) },
          runMs: { p50: pct(w!.run50), p95: pct(w!.run95), p99: pct(w!.run99) },
        },
        series: series.map((s) => ({
          t: s.t.toISOString(),
          succeeded: s.succeeded,
          failed: s.failed,
          enqueued: s.enqueued,
        })),
        byType: byType.map((b) => ({
          type: b.type,
          completed: b.completed,
          failedRuns: b.failed,
          runP95Ms: pct(b.p95),
        })),
        workers: workers!,
      };
      return body;
    },
  );
}
