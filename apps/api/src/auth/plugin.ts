import type { FastifyReply, FastifyRequest } from 'fastify';
import { can, type Permission, type Role, type UserProfile } from '@syncflow/shared';
import { SESSION_COOKIE, findSessionUser } from './sessions.js';
import { findApiKey } from './api-keys.js';
import type { DbClient } from '../db/client.js';

/** Quem está chamando: um usuário com sessão ou uma chave de API. Sempre carrega a organização. */
export interface Principal {
  kind: 'user' | 'apikey';
  orgId: number;
  role: Role;
  /** Identificador legível gravado em created_by e nos eventos de auditoria. */
  actor: string;
  user?: UserProfile;
  apiKeyId?: number;
}

declare module 'fastify' {
  interface FastifyRequest {
    principal: Principal | null;
  }
  interface FastifyInstance {
    db: DbClient;
  }
}

/** preHandler global: resolve o principal pela sessão (cookie) ou por `Authorization: Bearer sf_…`. */
export function loadPrincipal(db: DbClient) {
  return async (request: FastifyRequest) => {
    request.principal = null;
    const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.authorization ?? '');
    if (bearer) {
      const key = await findApiKey(db, bearer[1]!);
      if (key) {
        request.principal = {
          kind: 'apikey',
          orgId: key.org_id,
          role: key.role,
          actor: `apikey:${key.id}`,
          apiKeyId: key.id,
        };
      }
      return;
    }
    const token = request.cookies[SESSION_COOKIE];
    const user = token ? await findSessionUser(db, token) : null;
    if (user)
      request.principal = {
        kind: 'user',
        orgId: user.orgId,
        role: user.role,
        actor: `user:${user.id}`,
        user,
      };
  };
}

const PASSWORD_CHANGE_ALLOWED = new Set([
  '/api/auth/change-password',
  '/api/auth/logout',
  '/api/auth/me',
]);

/** Exige autenticação e, opcionalmente, uma permissão. */
export function requirePermission(permission?: Permission) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const p = request.principal;
    if (!p)
      return reply
        .code(401)
        .send({ error: 'unauthorized', message: 'Faça login ou envie uma chave de API.' });
    const path = (request.raw.url ?? '').split('?')[0] ?? '';
    if (p.user?.mustChangePassword && !PASSWORD_CHANGE_ALLOWED.has(path)) {
      return reply.code(403).send({
        error: 'password_change_required',
        message: 'Defina uma nova senha para continuar.',
      });
    }
    if (permission && !can(p.role, permission)) {
      return reply
        .code(403)
        .send({ error: 'forbidden', message: 'Seu papel não permite esta ação.' });
    }
  };
}

export const requireAuth = requirePermission();
