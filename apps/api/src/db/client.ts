/**
 * Interface assíncrona de acesso ao PostgreSQL (implementada em pg.ts).
 * As consultas usam placeholders `?`, convertidos para `$1, $2…`.
 * Evite o operador jsonb `?` nas consultas: use jsonb_exists().
 */
export interface RunResult {
  /** Id da primeira linha retornada (quando a instrução usa RETURNING id). */
  insertId?: number;
  rowCount: number;
}

export interface DbClient {
  get<T = unknown>(sql: string, params?: unknown[]): Promise<T | null>;
  all<T = unknown>(sql: string, params?: unknown[]): Promise<T[]>;
  run(sql: string, params?: unknown[]): Promise<RunResult>;
  /** Trava consultiva de transação (pg_advisory_xact_lock); só vale dentro de `transaction`. */
  lock(key: number | string): Promise<void>;
  transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Converte placeholders `?` para `$1, $2…`, ignorando literais entre aspas. */
export function toPgPlaceholders(sql: string): string {
  let out = '';
  let n = 0;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]!;
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += ch;
      while (i + 1 < sql.length) {
        out += sql[++i];
        if (sql[i] === quote) break;
      }
    } else if (ch === '?') {
      out += `$${++n}`;
    } else {
      out += ch;
    }
  }
  return out;
}
