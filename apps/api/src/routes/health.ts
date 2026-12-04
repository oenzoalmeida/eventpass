import type { FastifyInstance } from 'fastify';
import type { HealthResponse } from '@syncflow/shared';

export async function healthRoutes(app: FastifyInstance) {
  app.get('/api/health', async (_req, reply): Promise<HealthResponse | void> => {
    const ok = await app.db.get('SELECT 1 AS ok').then(
      () => true,
      () => false,
    );
    const body: HealthResponse = {
      status: 'ok',
      service: 'syncflow-api',
      version: '0.1.0',
      time: new Date().toISOString(),
      database: ok ? 'ok' : 'down',
    };
    if (!ok) return reply.code(503).send(body);
    return body;
  });
}
