import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { passwordSchema, z } from '@syncflow/shared';
import { loadEnv } from '../env.js';
import { openDb } from '../db/index.js';
import { hashPassword } from '../auth/password.js';

/**
 * Cria uma organização com seu proprietário (ou redefine a senha dele).
 * A senha vem do terminal ou de ADMIN_PASSWORD, nunca de argumento de linha de comando.
 * Uso: npm run admin:create -w @syncflow/api
 */
const { db } = await openDb(loadEnv());
const rl = createInterface({ input: stdin, output: stdout });
const email = z
  .string()
  .trim()
  .toLowerCase()
  .email()
  .parse(process.env.ADMIN_EMAIL ?? (await rl.question('E-mail do proprietário: ')));
const name = (process.env.ADMIN_NAME ?? (await rl.question('Nome: '))).trim() || email;
const orgName =
  (process.env.ORG_NAME ?? (await rl.question('Nome da organização: '))).trim() ||
  'Minha organização';
const pwd = process.env.ADMIN_PASSWORD ?? (await rl.question('Senha (mín. 12 caracteres): '));
rl.close();

const password = passwordSchema.safeParse(pwd);
if (!password.success) {
  console.error(password.error.issues[0]?.message);
  process.exit(1);
}
const slug =
  orgName
    .toLowerCase()
    .normalize('NFD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 38) || 'org';
const hash = await hashPassword(password.data);
await db.transaction(async (tx) => {
  const existing = await tx.get<{ id: number }>('SELECT id FROM users WHERE email = ?', [email]);
  if (existing) {
    await tx.run(
      'UPDATE users SET password_hash = ?, must_change_password = TRUE, name = ? WHERE id = ?',
      [hash, name, existing.id],
    );
    await tx.run('DELETE FROM sessions WHERE user_id = ?', [existing.id]);
    return;
  }
  const org = await tx.get<{ id: number }>(
    'INSERT INTO organizations (slug, name) VALUES (?, ?) ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id',
    [slug, orgName],
  );
  await tx.run(
    `INSERT INTO users (org_id, email, name, password_hash, role, must_change_password) VALUES (?, ?, ?, ?, 'owner', TRUE)`,
    [org!.id, email, name, hash],
  );
  await tx.run(
    `INSERT INTO queues (org_id, name, description) VALUES (?, 'default', 'Fila padrão') ON CONFLICT DO NOTHING`,
    [org!.id],
  );
});
console.log(`Proprietário ${email} pronto (troca de senha obrigatória no primeiro acesso).`);
await db.close();
