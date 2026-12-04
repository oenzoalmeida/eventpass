import type { FastifyInstance } from 'fastify';
import {
  createQueueRequestSchema,
  updateQueueRequestSchema,
  z,
  type Queue,
} from '@syncflow/shared';
import { requirePermission } from '../auth/plugin.js';
import { parseOr400 } from './util.js';

interface QueueRow {
  id: number;
  name: string;
  description: string;
  concurrency_limit: number | null;
  paused: boolean;
  default_max_attempts: number;
  default_timeout_seconds: number;
  queued: number;
  scheduled: number;
  running: number;
  succeeded: number;
  dead: number;
  cancelled: number;
  oldest_age: number | null;
}

const SELECT = `SELECT q.id, q.name, q.description, q.concurrency_limit, q.paused, q.default_max_attempts, q.default_timeout_seconds,
  count(t.id) FILTER (WHERE t.status = 'queued' AND t.run_at <= now())::int AS queued,
  count(t.id) FILTER (WHERE t.status = 'queued' AND t.run_at > now())::int AS scheduled,
  count(t.id) FILTER (WHERE t.status = 'running')::int AS running,
  count(t.id) FILTER (WHERE t.status = 'succeeded')::int AS succeeded,
  count(t.id) FILTER (WHERE t.status = 'dead')::int AS dead,
  count(t.id) FILTER (WHERE t.status = 'cancelled')::int AS cancelled,
  (extract(epoch FROM (now() - min(t.run_at) FILTER (WHERE t.status = 'queued' AND t.run_at <= now()))))::float8 AS oldest_age
  FROM queues q LEFT JOIN tasks t ON t.queue_id = q.id AND t.org_id = q.org_id
  WHERE q.org_id = ?`;

const toQueue = (r: QueueRow): Queue => ({
  id: r.id,
  name: r.name,
  description: r.description,
  concurrencyLimit: r.concurrency_limit,
  paused: r.paused,
  defaultMaxAttempts: r.default_max_attempts,
  defaultTimeoutSeconds: r.default_timeout_seconds,
  counts: {
    queued: r.queued,
    scheduled: r.scheduled,
    running: r.running,
    succeeded: r.succeeded,
    dead: r.dead,
    cancelled: r.cancelled,
  },
  oldestQueuedAgeSeconds: r.oldest_age,
});

export async function queueRoutes(app: FastifyInstance) {
  const read = { preHandler: requirePermission('tasks:read') };
  const write = { preHandler: requirePermission('queues:write') };

  app.get('/api/queues', read, async (request) => {
    const rows = await app.db.all<QueueRow>(`${SELECT} GROUP BY q.id ORDER BY q.name`, [
      request.principal!.orgId,
    ]);
    return { queues: rows.map(toQueue) };
  });

  app.post('/api/queues', write, async (request, reply) => {
    const body = parseOr400(createQueueRequestSchema, request.body, reply);
    if (!body) return;
    const orgId = request.principal!.orgId;
    const row = await app.db.get<{ id: number }>(
      `INSERT INTO queues (org_id, name, description, concurrency_limit, default_max_attempts, default_timeout_seconds)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (org_id, name) DO NOTHING RETURNING id`,
      [
        orgId,
        body.name,
        body.description,
        body.concurrencyLimit,
        body.defaultMaxAttempts,
        body.defaultTimeoutSeconds,
      ],
    );
    if (!row)
      return reply
        .code(409)
        .send({ error: 'queue_exists', message: 'Já existe uma fila com esse nome.' });
    const created = await app.db.get<QueueRow>(`${SELECT} AND q.id = ? GROUP BY q.id`, [
      orgId,
      row.id,
    ]);
    return reply.code(201).send({ queue: toQueue(created!) });
  });

  app.patch('/api/queues/:id', write, async (request, reply) => {
    const params = parseOr400(
      z.object({ id: z.coerce.number().int().positive() }),
      request.params,
      reply,
    );
    const body = params && parseOr400(updateQueueRequestSchema, request.body, reply);
    if (!params || !body) return;
    const orgId = request.principal!.orgId;
    const sets: string[] = [];
    const values: unknown[] = [];
    const add = (col: string, v: unknown) => {
      sets.push(`${col} = ?`);
      values.push(v);
    };
    if (body.description !== undefined) add('description', body.description);
    if (body.concurrencyLimit !== undefined) add('concurrency_limit', body.concurrencyLimit);
    if (body.paused !== undefined) add('paused', body.paused);
    if (body.defaultMaxAttempts !== undefined) add('default_max_attempts', body.defaultMaxAttempts);
    if (body.defaultTimeoutSeconds !== undefined)
      add('default_timeout_seconds', body.defaultTimeoutSeconds);
    if (sets.length === 0)
      return reply.code(400).send({ error: 'validation_error', message: 'Nada para atualizar.' });
    const res = await app.db.run(
      `UPDATE queues SET ${sets.join(', ')} WHERE id = ? AND org_id = ?`,
      [...values, params.id, orgId],
    );
    if (res.rowCount === 0)
      return reply.code(404).send({ error: 'not_found', message: 'Fila não encontrada.' });
    if (body.paused === false) await app.db.run(`SELECT pg_notify('syncflow_tasks', '')`);
    const row = await app.db.get<QueueRow>(`${SELECT} AND q.id = ? GROUP BY q.id`, [
      orgId,
      params.id,
    ]);
    return { queue: toQueue(row!) };
  });
}
