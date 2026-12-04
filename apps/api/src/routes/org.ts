import type { FastifyInstance } from 'fastify';
import {
  createApiKeyRequestSchema,
  createUserRequestSchema,
  updateUserRequestSchema,
  z,
} from '@syncflow/shared';
import { requirePermission } from '../auth/plugin.js';
import { createApiKey } from '../auth/api-keys.js';
import { hashPassword } from '../auth/password.js';
import { iso, parseOr400 } from './util.js';

const idParam = z.object({ id: z.coerce.number().int().positive() });

export async function orgRoutes(app: FastifyInstance) {
  const users = { preHandler: requirePermission('users:manage') };
  const keys = { preHandler: requirePermission('keys:manage') };

  app.get('/api/org/users', users, async (request) => {
    const rows = await app.db.all<{
      id: number;
      email: string;
      name: string;
      role: string;
      disabled: boolean;
      created_at: Date;
    }>(
      'SELECT id, email, name, role, disabled, created_at FROM users WHERE org_id = ? ORDER BY id',
      [request.principal!.orgId],
    );
    return {
      users: rows.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        role: u.role,
        disabled: u.disabled,
        createdAt: iso(u.created_at)!,
      })),
    };
  });

  app.post('/api/org/users', users, async (request, reply) => {
    const body = parseOr400(createUserRequestSchema, request.body, reply);
    if (!body) return;
    const row = await app.db.get<{ id: number }>(
      `INSERT INTO users (org_id, email, name, password_hash, role, must_change_password) VALUES (?, ?, ?, ?, ?, TRUE)
       ON CONFLICT (email) DO NOTHING RETURNING id`,
      [
        request.principal!.orgId,
        body.email,
        body.name,
        await hashPassword(body.temporaryPassword),
        body.role,
      ],
    );
    if (!row)
      return reply
        .code(409)
        .send({ error: 'email_in_use', message: 'Este e-mail já está em uso.' });
    return reply.code(201).send({ id: row.id });
  });

  app.patch('/api/org/users/:id', users, async (request, reply) => {
    const params = parseOr400(idParam, request.params, reply);
    const body = params && parseOr400(updateUserRequestSchema, request.body, reply);
    if (!params || !body) return;
    const p = request.principal!;
    if (p.user?.id === params.id)
      return reply
        .code(400)
        .send({ error: 'self_change', message: 'Você não pode alterar a si mesmo.' });
    const target = await app.db.get<{ role: string }>(
      'SELECT role FROM users WHERE id = ? AND org_id = ?',
      [params.id, p.orgId],
    );
    if (!target)
      return reply.code(404).send({ error: 'not_found', message: 'Usuário não encontrado.' });
    if (target.role === 'owner')
      return reply
        .code(403)
        .send({ error: 'forbidden', message: 'O proprietário não pode ser alterado.' });
    // Um administrador não promove ninguém acima de si: owner nunca é atribuível pela API (esquema já exclui).
    await app.db.run(
      'UPDATE users SET role = COALESCE(?, role), disabled = COALESCE(?::boolean, disabled) WHERE id = ? AND org_id = ?',
      [body.role ?? null, body.disabled ?? null, params.id, p.orgId],
    );
    if (body.disabled) await app.db.run('DELETE FROM sessions WHERE user_id = ?', [params.id]);
    return { ok: true };
  });

  app.get('/api/org/api-keys', keys, async (request) => {
    const rows = await app.db.all<{
      id: number;
      name: string;
      prefix: string;
      role: 'operator' | 'viewer';
      created_at: Date;
      last_used_at: Date | null;
      revoked_at: Date | null;
    }>(
      'SELECT id, name, prefix, role, created_at, last_used_at, revoked_at FROM api_keys WHERE org_id = ? ORDER BY id DESC',
      [request.principal!.orgId],
    );
    return {
      keys: rows.map((k) => ({
        id: k.id,
        name: k.name,
        prefix: k.prefix,
        role: k.role,
        createdAt: iso(k.created_at)!,
        lastUsedAt: iso(k.last_used_at),
        revokedAt: iso(k.revoked_at),
      })),
    };
  });

  app.post('/api/org/api-keys', keys, async (request, reply) => {
    const body = parseOr400(createApiKeyRequestSchema, request.body, reply);
    if (!body) return;
    const p = request.principal!;
    const active = await app.db.get<{ n: number }>(
      'SELECT count(*)::int AS n FROM api_keys WHERE org_id = ? AND revoked_at IS NULL',
      [p.orgId],
    );
    if ((active?.n ?? 0) >= 50)
      return reply.code(409).send({
        error: 'api_key_limit',
        message: 'Limite de 50 chaves de API ativas. Revogue alguma antes de criar outra.',
      });
    const key = await createApiKey(app.db, p.orgId, p.user?.id ?? null, body.name, body.role);
    // O segredo aparece apenas nesta resposta.
    return reply.code(201).send({ id: key.id, prefix: key.prefix, secret: key.secret });
  });

  app.delete('/api/org/api-keys/:id', keys, async (request, reply) => {
    const params = parseOr400(idParam, request.params, reply);
    if (!params) return;
    const res = await app.db.run(
      'UPDATE api_keys SET revoked_at = now() WHERE id = ? AND org_id = ? AND revoked_at IS NULL',
      [params.id, request.principal!.orgId],
    );
    if (res.rowCount === 0)
      return reply.code(404).send({ error: 'not_found', message: 'Chave não encontrada.' });
    return reply.code(204).send();
  });
}
