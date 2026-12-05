import type { FastifyInstance } from 'fastify';
import type { HealthResponse } from '@syncflow/shared';

import type { Env } from '../env.js';
import { DEMO_USERS } from '../demo.js';

export function healthRoutes(env: Env) {
  return async (app: FastifyInstance) => {
    /** Configuração pública da tela de login. Só traz dados quando a demonstração pública está ativa. */
    app.get('/api/public-config', async () => ({
      demo: env.DEMO_PUBLIC
        ? {
            accounts: DEMO_USERS.map((u) => ({ email: u.email, role: u.role })),
            password: env.DEMO_PASSWORD,
            retentionHours: env.DEMO_RETENTION_HOURS,
          }
        : null,
    }));
    await healthRoutesInner(app);
  };
}

async function healthRoutesInner(app: FastifyInstance) {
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
