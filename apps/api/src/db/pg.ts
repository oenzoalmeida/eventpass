import postgres, { type Sql } from 'postgres';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toPgPlaceholders, type DbClient, type RunResult } from './client.js';

export const migrationsDir = () =>
  join(dirname(fileURLToPath(import.meta.url)), '../../migrations');

export interface PostgresOptions {
  ssl?: boolean;
  /** Tamanho máximo do pool. */
  max?: number;
  /** Prepared statements. Desligue atrás de poolers em modo transação. */
  prepare?: boolean;
}

/** BIGINT (OID 20) volta como number: ids e contagens do SyncFlow cabem em 2^53. */
const bigintAsNumber = {
  bigint: { to: 20, from: [20], parse: Number, serialize: (v: unknown) => String(v) },
};

/** Cliente PostgreSQL (postgres.js). Aceita uma conexão `Sql` existente para uso em transações. */
export class PgClient implements DbClient {
  protected sql: Sql;

  constructor(urlOrSql: string | Sql, opts: PostgresOptions = {}) {
    this.sql =
      typeof urlOrSql === 'string'
        ? postgres(urlOrSql, {
            ssl: opts.ssl ?? false,
            prepare: opts.prepare ?? true,
            max: opts.max ?? 10,
            idle_timeout: 20,
            connect_timeout: 10,
            onnotice: () => {},
            types: bigintAsNumber,
          })
        : urlOrSql;
  }

  /** Conexão bruta (migrações com múltiplas instruções, LISTEN/NOTIFY). */
  raw(): Sql {
    return this.sql;
  }

  async get<T>(sql: string, params: unknown[] = []): Promise<T | null> {
    const rows = (await this.sql.unsafe(toPgPlaceholders(sql), params as never[])) as unknown[];
    return (rows[0] as T) ?? null;
  }

  async all<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.sql.unsafe(toPgPlaceholders(sql), params as never[])) as unknown as T[];
  }

  async run(sql: string, params: unknown[] = []): Promise<RunResult> {
    const rows = (await this.sql.unsafe(
      toPgPlaceholders(sql),
      params as never[],
    )) as unknown as Array<{
      id?: number;
    }> & { count?: number };
    return { insertId: rows[0]?.id, rowCount: rows.count ?? rows.length };
  }

  async lock(key: number | string): Promise<void> {
    const k = typeof key === 'number' ? key : Math.abs(hash(key)) % 2 ** 31;
    await this.sql`SELECT pg_advisory_xact_lock(${k}::bigint)`;
  }

  async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    return this.sql.begin(async (tx) => fn(new PgTxClient(tx as never))) as unknown as Promise<T>;
  }

  async close(): Promise<void> {
    await this.sql.end({ timeout: 5 });
  }
}

class PgTxClient extends PgClient {
  constructor(tx: Sql) {
    super(tx);
  }
  override async close(): Promise<void> {
    // commit/rollback pertencem ao sql.begin
  }
}

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
}

export function listMigrations(dir: string = migrationsDir()): string[] {
  return readdirSync(dir)
    .filter((f) => /^\d+_.+\.sql$/.test(f))
    .sort();
}

/** Aplica os arquivos NNN_nome.sql ainda não registrados, um por transação. */
export async function migratePostgres(
  client: PgClient,
  dir: string = migrationsDir(),
): Promise<string[]> {
  await client.run(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  // Evita corrida entre dois processos subindo ao mesmo tempo.
  const ran: string[] = [];
  await client.transaction(async (tx) => {
    await tx.lock('syncflow:migrate');
    const applied = new Set(
      (await tx.all<{ name: string }>('SELECT name FROM schema_migrations')).map((r) => r.name),
    );
    for (const file of listMigrations(dir)) {
      if (applied.has(file)) continue;
      await (tx as PgClient).raw().unsafe(readFileSync(join(dir, file), 'utf8'));
      await tx.run('INSERT INTO schema_migrations (name) VALUES (?)', [file]);
      ran.push(file);
    }
  });
  return ran;
}
