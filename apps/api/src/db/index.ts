import type { Env } from '../env.js';
import { PgClient, listMigrations, migratePostgres } from './pg.js';

export type { DbClient } from './client.js';
export { PgClient, migratePostgres };

export function connect(
  env: Pick<Env, 'DATABASE_URL' | 'DATABASE_SSL' | 'DB_POOL_MAX'>,
  max?: number,
): PgClient {
  return new PgClient(env.DATABASE_URL, { ssl: env.DATABASE_SSL, max: max ?? env.DB_POOL_MAX });
}

/**
 * Abre o banco. Com DB_AUTO_MIGRATE aplica as migrações; sem ele apenas verifica
 * que o schema está na versão do código e falha com instrução clara se não estiver.
 */
export async function openDb(env: Env): Promise<{ db: PgClient; applied: string[] }> {
  const db = connect(env);
  if (env.DB_AUTO_MIGRATE) return { db, applied: await migratePostgres(db) };
  const rows = await db
    .all<{ name: string }>('SELECT name FROM schema_migrations')
    .catch(() => null);
  const applied = new Set((rows ?? []).map((r) => r.name));
  const missing = listMigrations().filter((f) => !applied.has(f));
  if (missing.length) {
    await db.close();
    throw new Error(
      `Migrações pendentes (${missing.join(', ')}). Rode "npm run db:migrate" ou defina DB_AUTO_MIGRATE=true.`,
    );
  }
  return { db, applied: [] };
}
