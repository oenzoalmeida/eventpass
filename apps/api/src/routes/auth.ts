import type { FastifyInstance } from 'fastify';
import { changePasswordRequestSchema, loginRequestSchema } from '@syncflow/shared';
import { getDummyHash, hashPassword, verifyPassword } from '../auth/password.js';
import {
  SESSION_COOKIE,
  createSession,
  deleteSession,
  findUserByEmail,
  toProfile,
} from '../auth/sessions.js';
import { requireAuth } from '../auth/plugin.js';
import type { Env } from '../env.js';
import { parseOr400 } from './util.js';

export function authRoutes(env: Env) {
  return async (app: FastifyInstance) => {
    const cookieOpts = {
      path: '/',
      httpOnly: true,
      sameSite: 'strict' as const,
      secure: env.COOKIE_SECURE,
    };

    app.post(
      '/api/auth/login',
      { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } },
      async (request, reply) => {
        const body = parseOr400(loginRequestSchema, request.body, reply);
        if (!body) return;
        const row = await findUserByEmail(app.db, body.email);
        // Sempre verifica um hash, mesmo sem conta, para o tempo não revelar e-mails cadastrados.
        const ok = await verifyPassword(
          body.password,
          row?.password_hash ?? (await getDummyHash()),
        );
        if (!row || !ok || row.disabled) {
          return reply
            .code(401)
            .send({ error: 'invalid_credentials', message: 'E-mail ou senha incorretos.' });
        }
        const { token, expiresAt } = await createSession(app.db, row.id, env.SESSION_TTL_HOURS);
        reply.setCookie(SESSION_COOKIE, token, { ...cookieOpts, expires: expiresAt });
        return { user: toProfile(row) };
      },
    );

    app.post('/api/auth/logout', async (request, reply) => {
      const token = request.cookies[SESSION_COOKIE];
      if (token) await deleteSession(app.db, token);
      reply.clearCookie(SESSION_COOKIE, cookieOpts);
      return reply.code(204).send();
    });

    app.get('/api/auth/me', { preHandler: requireAuth }, async (request, reply) => {
      if (!request.principal?.user)
        return reply.code(401).send({ error: 'unauthorized', message: 'Sessão necessária.' });
      return { user: request.principal.user };
    });

    app.post('/api/auth/change-password', { preHandler: requireAuth }, async (request, reply) => {
      const user = request.principal?.user;
      if (!user)
        return reply.code(401).send({ error: 'unauthorized', message: 'Sessão necessária.' });
      const body = parseOr400(changePasswordRequestSchema, request.body, reply);
      if (!body) return;
      const row = await app.db.get<{ password_hash: string }>(
        'SELECT password_hash FROM users WHERE id = ?',
        [user.id],
      );
      if (!row || !(await verifyPassword(body.currentPassword, row.password_hash))) {
        return reply
          .code(401)
          .send({ error: 'invalid_credentials', message: 'Senha atual incorreta.' });
      }
      await app.db.run(
        'UPDATE users SET password_hash = ?, must_change_password = FALSE WHERE id = ?',
        [await hashPassword(body.newPassword), user.id],
      );
      await app.db.run('DELETE FROM sessions WHERE user_id = ?', [user.id]);
      const { token, expiresAt } = await createSession(app.db, user.id, env.SESSION_TTL_HOURS);
      reply.setCookie(SESSION_COOKIE, token, { ...cookieOpts, expires: expiresAt });
      return { user: { ...user, mustChangePassword: false } };
    });
  };
}
