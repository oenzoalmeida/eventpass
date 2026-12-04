import { createHash, randomBytes } from 'node:crypto';
import type { Role, UserProfile } from '@syncflow/shared';
import type { DbClient } from '../db/client.js';

export const SESSION_COOKIE = 'sf_session';

export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

export async function createSession(db: DbClient, userId: number, ttlHours: number) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + ttlHours * 3600_000);
  await db.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', [
    sha256(token),
    userId,
    expiresAt.toISOString(),
  ]);
  return { token, expiresAt };
}

interface UserRow {
  id: number;
  email: string;
  name: string;
  role: Role;
  org_id: number;
  org_name: string;
  org_slug: string;
  org_is_demo: boolean;
  must_change_password: boolean;
}

export const toProfile = (r: UserRow): UserProfile => ({
  id: r.id,
  email: r.email,
  name: r.name,
  role: r.role,
  orgId: r.org_id,
  orgName: r.org_name,
  orgSlug: r.org_slug,
  orgIsDemo: r.org_is_demo,
  mustChangePassword: r.must_change_password,
});

const USER_COLUMNS = `u.id, u.email, u.name, u.role, u.org_id, o.name AS org_name, o.slug AS org_slug,
  o.is_demo AS org_is_demo, u.must_change_password`;

export async function findSessionUser(db: DbClient, token: string): Promise<UserProfile | null> {
  const row = await db.get<UserRow>(
    `SELECT ${USER_COLUMNS} FROM sessions s
     JOIN users u ON u.id = s.user_id JOIN organizations o ON o.id = u.org_id
     WHERE s.token_hash = ? AND s.expires_at > now() AND NOT u.disabled`,
    [sha256(token)],
  );
  return row ? toProfile(row) : null;
}

export async function findUserByEmail(db: DbClient, email: string) {
  return db.get<UserRow & { password_hash: string; disabled: boolean }>(
    `SELECT ${USER_COLUMNS}, u.password_hash, u.disabled FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.email = ?`,
    [email],
  );
}

export async function deleteSession(db: DbClient, token: string): Promise<void> {
  await db.run('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
}

export async function purgeExpiredSessions(db: DbClient): Promise<void> {
  await db.run('DELETE FROM sessions WHERE expires_at <= now()');
}
