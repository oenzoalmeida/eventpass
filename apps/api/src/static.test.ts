import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { loadEnv } from './env.js';
import type { DbClient } from './db/client.js';

/** Este teste não toca o banco: sem cookie nem Bearer, nenhuma consulta acontece. */
const dbSemConsulta: DbClient = {
  get: () => Promise.reject(new Error('este teste não deveria consultar o banco')),
  all: () => Promise.reject(new Error('este teste não deveria consultar o banco')),
  run: () => Promise.reject(new Error('este teste não deveria consultar o banco')),
  lock: () => Promise.reject(new Error('este teste não deveria consultar o banco')),
  transaction: () => Promise.reject(new Error('este teste não deveria consultar o banco')),
  close: () => Promise.resolve(),
};

let app: FastifyInstance;
afterEach(async () => app.close());

describe('servindo o frontend', () => {
  it('entrega o index.html para rotas da SPA e 404 JSON para /api', async () => {
    const dist = mkdtempSync(join(tmpdir(), 'sf-web-'));
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>SyncFlow</title>');
    app = await buildApp(loadEnv({ NODE_ENV: 'test', WEB_DIST: dist }), dbSemConsulta);

    const page = await app.inject({ method: 'GET', url: '/tarefas' });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('SyncFlow');
    expect(page.headers['content-security-policy']).toContain("default-src 'self'");

    const privateRoutes = ['/filas', '/workers', '/tarefas/42?origem=teste'];
    for (const url of privateRoutes) {
      const privatePage = await app.inject({ method: 'GET', url });
      expect(privatePage.statusCode).toBe(200);
      expect(privatePage.headers['x-robots-tag']).toBe('noindex, nofollow, noarchive');
      expect(privatePage.headers['cache-control']).toBe('no-store');
    }

    const api = await app.inject({ method: 'GET', url: '/api/nao-existe' });
    expect(api.statusCode).toBe(404);
    expect(api.json().error).toBe('not_found');
  });
});
