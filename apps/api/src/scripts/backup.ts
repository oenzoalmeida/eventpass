import { spawn } from 'node:child_process';
import { loadEnv } from '../env.js';

/**
 * Backup lógico via pg_dump (precisa estar instalado). Grava um dump compactado
 * em ./backups/syncflow-<data>.dump. Nunca reutiliza bancos de outros projetos.
 * Uso: npm run db:backup -w @syncflow/api
 */
const env = loadEnv();
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const dir = new URL('../../backups/', import.meta.url).pathname;
const file = `${dir}syncflow-${stamp}.dump`;

await new Promise<void>((resolve, reject) => {
  const mkdir = spawn('mkdir', ['-p', dir], { stdio: 'inherit' });
  mkdir.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`mkdir saiu com ${c}`))));
});

const child = spawn('pg_dump', ['--format=custom', `--file=${file}`, env.DATABASE_URL], {
  stdio: 'inherit',
});
child.on('exit', (code) => {
  if (code === 0) {
    console.log(`Backup gravado em ${file}`);
    process.exit(0);
  }
  console.error(`pg_dump saiu com código ${code}`);
  process.exit(code ?? 1);
});
