import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import type { FastifyError } from 'fastify';
import type { Env } from './env.js';
import type { DbClient } from './db/client.js';
import { purgeExpiredSessions } from './auth/sessions.js';
import { loadPrincipal } from './auth/plugin.js';
import { healthRoutes } from './routes/health.js';
import { authRoutes } from './routes/auth.js';
import { taskRoutes } from './routes/tasks.js';
import { queueRoutes } from './routes/queues.js';
import { workerRoutes } from './routes/workers.js';
import { metricsRoutes } from './routes/metrics.js';
import { orgRoutes } from './routes/org.js';
import { buildOpenApi } from './openapi.js';
import { serveWeb } from './static.js';

export interface BuildAppOptions {
  /** Chamado depois que uma requisição bem-sucedida cria ou reenfileira tarefas. */
  onWork?: () => void;
}

/** Rotas que alteram credenciais compartilhadas; ficam bloqueadas na demonstração pública. */
const DEMO_BLOCKED: Array<[string, RegExp]> = [
  ['POST', /^\/api\/auth\/change-password$/],
  ['POST', /^\/api\/org\/users$/],
  ['PATCH', /^\/api\/org\/users\/[^/]+$/],
  ['POST', /^\/api\/org\/api-keys$/],
  ['DELETE', /^\/api\/org\/api-keys\/[^/]+$/],
];

export async function buildApp(env: Env, db: DbClient, options: BuildAppOptions = {}) {
  const app = Fastify({
    logger: env.NODE_ENV === 'test' ? false : { level: 'info' },
    trustProxy: env.NODE_ENV === 'production',
    bodyLimit: 64 * 1024,
  });

  app.decorate('db', db);
  app.decorateRequest('principal', null);

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        'img-src': ["'self'", 'data:'],
        'connect-src': ["'self'"],
      },
    },
  });
  await app.register(cors, { origin: env.WEB_ORIGIN, credentials: true });
  await app.register(cookie);
  // Teto geral por IP; rotas sensíveis (login, criação de tarefas) têm limites próprios, mais baixos.
  await app.register(rateLimit, {
    global: true,
    max: Number(process.env.RATE_LIMIT_PER_MINUTE ?? 1200),
    timeWindow: '1 minute',
    allowList: (req) => req.url === '/api/health',
  });

  // Bloqueia requisições que alteram estado sem JSON: com cookie SameSite=Strict,
  // isso fecha a porta para CSRF via formulários HTML de outros sites.
  app.addHook('onRequest', async (request, reply) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) {
      const type = request.headers['content-type'] ?? '';
      const hasBody = Number(request.headers['content-length'] ?? 0) > 0;
      if (hasBody && !type.startsWith('application/json')) {
        return reply
          .code(415)
          .send({ error: 'unsupported_media_type', message: 'Envie os dados em JSON.' });
      }
    }
  });
  if (env.DEMO_PUBLIC) {
    app.addHook('onRequest', async (request, reply) => {
      const path = request.url.split('?')[0]!;
      if (DEMO_BLOCKED.some(([m, re]) => m === request.method && re.test(path))) {
        return reply.code(403).send({
          error: 'disabled_in_demo',
          message: 'Esta ação está desativada na demonstração pública.',
        });
      }
    });
  }
  if (options.onWork) {
    const onWork = options.onWork;
    app.addHook('onResponse', async (request, reply) => {
      const path = request.url.split('?')[0]!;
      if (
        request.method === 'POST' &&
        (path === '/api/tasks' || path === '/api/tasks/retry') &&
        reply.statusCode < 400
      )
        onWork();
    });
  }
  app.addHook('preHandler', loadPrincipal(db));
  // Erros transientes (ex.: conexão Postgres) retornam o mesmo contrato
  // {error, message} das respostas de erro intencionais, com log do causador.
  app.setErrorHandler((err: FastifyError, request, reply) => {
    // Erros esperados do framework seguem o mesmo contrato pt-BR das respostas
    // intencionais: o frontend mostra `message` diretamente para o usuário.
    if (err.statusCode === 429) {
      return reply.code(429).send({
        error: 'rate_limited',
        message: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.',
      });
    }
    if (err.statusCode === 400) {
      return reply.code(400).send({
        error: 'invalid_request',
        message: 'Requisição inválida. Verifique os dados enviados.',
      });
    }
    if (err.statusCode === 413) {
      return reply.code(413).send({
        error: 'payload_too_large',
        message: 'Os dados enviados são grandes demais.',
      });
    }
    // Demais erros do framework (ex.: 415 de mídia) seguem o fluxo padrão.
    if (err.statusCode && err.statusCode !== 500) throw err;
    request.log.error(err, 'erro não tratado');
    return reply
      .code(500)
      .send({ error: 'internal_error', message: 'Erro interno. Tente novamente.' });
  });

  const purge = setInterval(() => {
    purgeExpiredSessions(db).catch((err) => app.log.error(err, 'falha ao limpar sessões'));
  }, 3600_000);
  purge.unref();
  app.addHook('onClose', async () => clearInterval(purge));

  await app.register(healthRoutes(env));
  await app.register(authRoutes(env));
  await app.register(taskRoutes);
  await app.register(queueRoutes);
  await app.register(workerRoutes);
  await app.register(metricsRoutes);
  await app.register(orgRoutes);
  const openapi = buildOpenApi('0.1.0');
  app.get('/api/openapi.json', async () => openapi);
  if (env.WEB_DIST) await serveWeb(app, env.WEB_DIST);

  return app;
}
