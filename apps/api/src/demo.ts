import type { PgClient } from './db/pg.js';
import { hashPassword } from './auth/password.js';

export const DEMO_ORG_SLUG = 'demo';
export const DEMO_USERS = [
  { email: 'operador@demo.test', name: 'Operador', role: 'operator' },
  { email: 'leitor@demo.test', name: 'Leitor', role: 'viewer' },
] as const;

/**
 * Cria (se faltar) a organização de demonstração pública: vazia, com a fila padrão e duas
 * contas públicas (operador e leitor). Nenhuma tarefa, execução ou métrica é inserida:
 * tudo que aparece no painel vem das operações feitas pelos visitantes.
 */
export async function ensureDemoOrg(db: PgClient, password: string): Promise<{ orgId: number }> {
  const sql = db.raw();
  const [org] = await sql`
    INSERT INTO organizations (slug, name, is_demo) VALUES (${DEMO_ORG_SLUG}, 'Demonstração SyncFlow', TRUE)
    ON CONFLICT (slug) DO UPDATE SET is_demo = TRUE
    RETURNING id`;
  const orgId = Number(org!.id);
  const hash = await hashPassword(password);
  for (const u of DEMO_USERS) {
    await sql`
      INSERT INTO users (org_id, email, name, password_hash, role, must_change_password)
      VALUES (${orgId}, ${u.email}, ${u.name}, ${hash}, ${u.role}, FALSE)
      ON CONFLICT (email) DO UPDATE SET password_hash = ${hash}, disabled = FALSE, role = ${u.role}`;
  }
  await sql`INSERT INTO queues (org_id, name, description) VALUES
    (${orgId}, 'default', 'Fila padrão'),
    (${orgId}, 'relatorios', 'Tarefas pesadas, com concorrência limitada a 2')
    ON CONFLICT (org_id, name) DO NOTHING`;
  await sql`UPDATE queues SET concurrency_limit = 2 WHERE org_id = ${orgId} AND name = 'relatorios'`;
  return { orgId };
}

/** Apaga tarefas da organização de demonstração mais antigas que `hours` (histórico e logs vão junto). */
export async function purgeDemoTasks(db: PgClient, hours: number): Promise<number> {
  const r = await db.run(
    `DELETE FROM tasks
      WHERE org_id IN (SELECT id FROM organizations WHERE is_demo)
        AND status <> 'running'
        AND created_at < now() - make_interval(hours => ?)`,
    [hours],
  );
  return r.rowCount;
}
