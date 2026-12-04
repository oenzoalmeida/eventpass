import { randomBytes } from 'node:crypto';
import type { DbClient } from '../db/client.js';
import { sha256 } from './sessions.js';

export const API_KEY_PREFIX = 'sf_';

/** Gera `sf_<prefixo>_<segredo>`. O segredo completo só é mostrado uma vez; o banco guarda o hash. */
export async function createApiKey(
  db: DbClient,
  orgId: number,
  userId: number | null,
  name: string,
  role: 'operator' | 'viewer',
) {
  const secret = `${API_KEY_PREFIX}${randomBytes(4).toString('hex')}_${randomBytes(24).toString('base64url')}`;
  const prefix = secret.slice(0, API_KEY_PREFIX.length + 8);
  const row = await db.get<{ id: number }>(
    `INSERT INTO api_keys (org_id, name, prefix, key_hash, role, created_by) VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
    [orgId, name, prefix, sha256(secret), role, userId],
  );
  return { id: row!.id, secret, prefix };
}

export async function findApiKey(db: DbClient, secret: string) {
  if (!secret.startsWith(API_KEY_PREFIX)) return null;
  const row = await db.get<{
    id: number;
    org_id: number;
    role: 'operator' | 'viewer';
    name: string;
  }>(`SELECT id, org_id, role, name FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL`, [
    sha256(secret),
  ]);
  if (row)
    void db.run('UPDATE api_keys SET last_used_at = now() WHERE id = ?', [row.id]).catch(() => {});
  return row;
}
