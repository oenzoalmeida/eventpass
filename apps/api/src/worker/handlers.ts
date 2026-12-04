import { createHash } from 'node:crypto';
import { setImmediate as nextTick } from 'node:timers/promises';
import { TASK_TYPE_SCHEMAS, type TaskType } from '@syncflow/shared';
import type { DbClient } from '../db/client.js';
import type { ClaimedTask } from '../queue/core.js';
import { PermanentError } from '../queue/errors.js';

export interface HandlerContext {
  task: ClaimedTask;
  /** Dispara em timeout, cancelamento, perda de lease ou desligamento do worker. */
  signal: AbortSignal;
  db: DbClient;
  log: (
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    fields?: Record<string, unknown>,
  ) => Promise<void>;
}

export type Handler = (payload: Record<string, unknown>, ctx: HandlerContext) => Promise<unknown>;
export type HandlerRegistry = Record<string, Handler>;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

type Payload<T extends TaskType> = ReturnType<(typeof TASK_TYPE_SCHEMAS)[T]['parse']>;

/**
 * Tipos de tarefa disponíveis. A lista é fechada: o usuário escolhe um tipo e informa
 * um payload validado por zod; nenhum comando ou código enviado pelo usuário é executado.
 */
export const defaultHandlers: HandlerRegistry = {
  'demo.echo': async (p) => {
    const { message } = p as Payload<'demo.echo'>;
    return { echo: message };
  },

  'demo.sleep': async (p, ctx) => {
    const { ms } = p as Payload<'demo.sleep'>;
    await sleep(ms, ctx.signal);
    return { sleptMs: ms };
  },

  'demo.cpu': async (p, ctx) => {
    const { iterations, seed } = p as Payload<'demo.cpu'>;
    let digest = createHash('sha256').update(seed).digest();
    for (let i = 0; i < iterations; i++) {
      digest = createHash('sha256').update(digest).digest();
      // Cede o laço de eventos a cada bloco: heartbeat, cancelamento e timeout continuam funcionando.
      if (i % 5000 === 4999) {
        await nextTick();
        if (ctx.signal.aborted) throw ctx.signal.reason;
      }
    }
    return { iterations, digest: digest.toString('hex').slice(0, 16) };
  },

  'demo.flaky': async (p, ctx) => {
    const { failUntilAttempt, permanent, message } = p as Payload<'demo.flaky'>;
    if (permanent) throw new PermanentError(message);
    if (ctx.task.attempt <= failUntilAttempt)
      throw new Error(`${message} (tentativa ${ctx.task.attempt})`);
    return { succeededOnAttempt: ctx.task.attempt };
  },

  'demo.report': async (p, ctx) => {
    const { windowMinutes } = p as Payload<'demo.report'>;
    // Lê apenas dados da organização dona da tarefa.
    const rows = await ctx.db.all<{ status: string; n: number }>(
      `SELECT status, count(*)::int AS n FROM tasks
       WHERE org_id = ? AND created_at > now() - make_interval(mins => ?) GROUP BY status`,
      [ctx.task.orgId, windowMinutes],
    );
    return { windowMinutes, byStatus: Object.fromEntries(rows.map((r) => [r.status, r.n])) };
  },

  'demo.ledger.credit': async (p, ctx) => {
    const { account, amountCents, effectKey, holdAfterMs } = p as Payload<'demo.ledger.credit'>;
    // Idempotência do efeito: a chave única (org_id, effect_key) transforma reentregas em no-op.
    const res = await ctx.db.run(
      `INSERT INTO demo_ledger (org_id, effect_key, account, amount_cents, task_id, attempt)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (org_id, effect_key) WHERE effect_key IS NOT NULL DO NOTHING`,
      [ctx.task.orgId, effectKey, account, amountCents, ctx.task.id, ctx.task.attempt],
    );
    if (holdAfterMs > 0) await sleep(holdAfterMs, ctx.signal);
    return { applied: res.rowCount === 1, effectKey };
  },

  'demo.naive.credit': async (p, ctx) => {
    const { account, amountCents, holdAfterMs } = p as Payload<'demo.naive.credit'>;
    // Sem chave de efeito: se a tarefa for entregue duas vezes, o crédito é lançado duas vezes.
    await ctx.db.run(
      `INSERT INTO demo_ledger (org_id, account, amount_cents, task_id, attempt) VALUES (?, ?, ?, ?, ?)`,
      [ctx.task.orgId, account, amountCents, ctx.task.id, ctx.task.attempt],
    );
    if (holdAfterMs > 0) await sleep(holdAfterMs, ctx.signal);
    return { applied: true };
  },
};
