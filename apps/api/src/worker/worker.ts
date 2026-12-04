import { hostname } from 'node:os';
import { randomBytes } from 'node:crypto';
import type { PgClient } from '../db/pg.js';
import {
  LimitedQueues,
  appendLog,
  claim,
  complete,
  fail,
  heartbeat,
  markWorkerStopped,
  reap,
  ageQueuedTasks,
  validatePayload,
  type ClaimedTask,
} from '../queue/core.js';
import type { BackoffOptions } from '../queue/backoff.js';
import { PermanentError } from '../queue/errors.js';
import { defaultHandlers, type HandlerRegistry } from './handlers.js';

export const WORKER_VERSION = '0.1.0';

export interface WorkerOptions {
  db: PgClient;
  id?: string;
  /** Tarefas simultâneas neste processo. */
  concurrency?: number;
  /** Intervalo de sondagem quando a fila está vazia (NOTIFY acorda antes). */
  pollMs?: number;
  heartbeatMs?: number;
  /** Se o worker some, as tarefas dele voltam à fila depois deste tempo. */
  leaseSeconds?: number;
  reapMs?: number;
  graceSeconds?: number;
  backoff?: BackoffOptions;
  handlers?: HandlerRegistry;
  /** Escuta LISTEN/NOTIFY para reduzir a latência de início. */
  listen?: boolean;
  log?: (entry: Record<string, unknown>) => void;
}

type AbortWhy = 'timeout' | 'cancel' | 'lost' | 'shutdown';

interface Active {
  task: ClaimedTask;
  controller: AbortController;
  why?: AbortWhy;
}

/**
 * Worker: vários slots assíncronos reivindicam tarefas, executam o handler com
 * AbortSignal (timeout, cancelamento, perda de lease), enviam heartbeat e recuperam
 * tarefas abandonadas por outros workers. Podem existir quantos processos se quiser;
 * a coordenação é feita só pelo PostgreSQL.
 */
export class Worker {
  readonly id: string;
  readonly opts: Required<Omit<WorkerOptions, 'db' | 'id' | 'backoff' | 'log'>> &
    Pick<WorkerOptions, 'backoff'>;
  private db: PgClient;
  private logSink: (entry: Record<string, unknown>) => void;
  private active = new Map<number, Active>();
  private running = false;
  private draining = false;
  private timers: NodeJS.Timeout[] = [];
  private wakers = new Set<() => void>();
  private slots: Promise<void>[] = [];
  private limited = new LimitedQueues(1000);
  private unlisten?: () => Promise<void>;
  private lastHeartbeatOk = Date.now();
  processed = 0;
  failed = 0;

  constructor(options: WorkerOptions) {
    this.db = options.db;
    this.id = options.id ?? `${hostname()}-${process.pid}-${randomBytes(3).toString('hex')}`;
    this.opts = {
      concurrency: options.concurrency ?? 4,
      pollMs: options.pollMs ?? 500,
      heartbeatMs: options.heartbeatMs ?? 5000,
      leaseSeconds: options.leaseSeconds ?? 20,
      reapMs: options.reapMs ?? 5000,
      graceSeconds: options.graceSeconds ?? 10,
      backoff: options.backoff,
      handlers: options.handlers ?? defaultHandlers,
      listen: options.listen ?? true,
    };
    this.logSink = options.log ?? ((e) => console.log(JSON.stringify(e)));
  }

  private log(
    level: 'debug' | 'info' | 'warn' | 'error',
    msg: string,
    extra: Record<string, unknown> = {},
  ) {
    this.logSink({ ts: new Date().toISOString(), level, msg, worker: this.id, ...extra });
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    await this.beat();
    if (this.opts.listen) {
      try {
        const sub = await this.db.raw().listen('syncflow_tasks', () => this.wake());
        this.unlisten = () => sub.unlisten();
      } catch (err) {
        this.log('warn', 'LISTEN indisponível; usando somente sondagem', { error: String(err) });
      }
    }
    this.timers.push(setInterval(() => void this.beat(), this.opts.heartbeatMs));
    const reapLoop = () => {
      const jitter = this.opts.reapMs * (0.75 + Math.random() * 0.5);
      this.timers.push(
        setTimeout(async () => {
          await this.reapOnce();
          if (this.running) reapLoop();
        }, jitter),
      );
    };
    reapLoop();
    for (let i = 0; i < this.opts.concurrency; i++) this.slots.push(this.slot());
    this.log('info', 'worker iniciado', {
      concurrency: this.opts.concurrency,
      leaseSeconds: this.opts.leaseSeconds,
    });
  }

  /** Para de reivindicar, espera as tarefas em andamento até `graceMs` e libera as restantes. */
  async stop(graceMs = 25_000): Promise<void> {
    if (!this.running) return;
    this.draining = true;
    this.log('info', 'worker drenando', { running: this.active.size });
    this.wake();
    const deadline = Date.now() + graceMs;
    while (this.active.size > 0 && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 50));
    for (const a of this.active.values()) this.abort(a, 'shutdown');
    await Promise.allSettled(this.slots);
    this.running = false;
    for (const t of this.timers) {
      clearInterval(t);
      clearTimeout(t);
    }
    await this.unlisten?.().catch(() => {});
    await markWorkerStopped(this.db, this.id).catch(() => {});
    this.log('info', 'worker parado', { processed: this.processed, failed: this.failed });
  }

  get runningCount(): number {
    return this.active.size;
  }

  private wake() {
    for (const w of this.wakers) w();
    this.wakers.clear();
  }

  private idle(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const wakers = this.wakers;
      const t = setTimeout(done, ms * (0.8 + Math.random() * 0.4));
      function done() {
        clearTimeout(t);
        wakers.delete(done);
        resolve();
      }
      wakers.add(done);
    });
  }

  private async slot(): Promise<void> {
    while (this.running && !this.draining) {
      let task: ClaimedTask | null = null;
      try {
        task = await claim(
          this.db,
          this.id,
          { leaseSeconds: this.opts.leaseSeconds },
          this.limited,
        );
      } catch (err) {
        this.log('error', 'falha ao reivindicar tarefa', { error: String(err) });
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      if (!task) {
        await this.idle(this.opts.pollMs);
        continue;
      }
      await this.execute(task);
    }
  }

  private abort(a: Active, why: AbortWhy) {
    if (a.why) return;
    a.why = why;
    a.controller.abort(new Error(`abortada: ${why}`));
  }

  private async execute(task: ClaimedTask): Promise<void> {
    const entry: Active = { task, controller: new AbortController() };
    this.active.set(task.id, entry);
    const timer = setTimeout(() => this.abort(entry, 'timeout'), task.timeoutSeconds * 1000);
    const started = Date.now();
    const ctx = {
      task,
      signal: entry.controller.signal,
      db: this.db,
      log: (
        level: 'debug' | 'info' | 'warn' | 'error',
        message: string,
        fields: Record<string, unknown> = {},
      ) => {
        this.log(level, message, {
          taskId: task.id,
          orgId: task.orgId,
          attempt: task.attempt,
          type: task.type,
          ...fields,
        });
        return appendLog(this.db, task, level, message, fields).catch(() => {});
      },
    };
    try {
      await ctx.log('info', 'execução iniciada', {
        waitMs: Math.round(task.waitMs),
        queueId: task.queueId,
      });
      const handler = this.opts.handlers[task.type];
      if (!handler) throw new PermanentError(`tipo de tarefa sem handler: ${task.type}`);
      let payload: Record<string, unknown>;
      try {
        payload = validatePayload(task.type, task.payload);
      } catch (err) {
        throw new PermanentError(String((err as Error).message));
      }
      const result = await handler(payload, ctx);
      if (entry.why === 'lost') return void (await this.discard(task, 'lost'));
      const accepted = await complete(this.db, task, this.id, result ?? null);
      if (accepted) {
        this.processed++;
        await ctx.log('info', 'execução concluída', { durationMs: Date.now() - started });
      } else {
        await this.discard(task, 'rejeitada pelo banco');
      }
    } catch (err) {
      await this.handleError(entry, err, Date.now() - started);
    } finally {
      clearTimeout(timer);
      this.active.delete(task.id);
    }
  }

  private async discard(task: ClaimedTask, why: string) {
    this.log('warn', 'resultado descartado: o worker não é mais dono da tarefa', {
      taskId: task.id,
      why,
    });
  }

  private async handleError(entry: Active, err: unknown, durationMs: number) {
    const { task } = entry;
    const message = err instanceof Error ? err.message : String(err);
    if (entry.why === 'lost') return this.discard(task, 'lost');
    const permanent = err instanceof PermanentError;
    const kind =
      entry.why === 'timeout' ? 'timed_out' : entry.why === 'cancel' ? 'cancelled' : 'failed';
    const error =
      entry.why === 'timeout'
        ? `tempo limite de ${task.timeoutSeconds}s excedido`
        : entry.why === 'shutdown'
          ? 'worker desligado durante a execução'
          : entry.why === 'cancel'
            ? 'cancelada por solicitação'
            : message;
    this.failed++;
    try {
      const res = await fail(
        this.db,
        task,
        this.id,
        { error, kind, retryable: !permanent },
        this.opts.backoff,
      );
      this.log(res.accepted && res.status === 'queued' ? 'warn' : 'error', 'execução falhou', {
        taskId: task.id,
        attempt: task.attempt,
        outcome: res.status ?? 'rejeitada',
        error,
        durationMs,
      });
      await appendLog(this.db, task, 'error', error, {
        outcome: res.status ?? 'rejected',
        durationMs,
      }).catch(() => {});
    } catch (dbErr) {
      // Sem banco para registrar a falha: o lease expira e o reaper recupera a tarefa.
      this.log('error', 'não foi possível registrar a falha; o reaper recuperará a tarefa', {
        taskId: task.id,
        error: String(dbErr),
      });
    }
  }

  private async beat(): Promise<void> {
    try {
      const res = await heartbeat(this.db, {
        workerId: this.id,
        hostname: hostname(),
        pid: process.pid,
        version: WORKER_VERSION,
        concurrency: this.opts.concurrency,
        status: this.draining ? 'draining' : 'active',
        leaseSeconds: this.opts.leaseSeconds,
        runningTasks: [...this.active.values()].map((a) => ({
          id: a.task.id,
          attempt: a.task.attempt,
        })),
        processedCount: this.processed,
        failedCount: this.failed,
      });
      this.lastHeartbeatOk = Date.now();
      for (const o of res.owned) {
        const a = this.active.get(o.id);
        if (a && o.cancelRequested) this.abort(a, 'cancel');
      }
      for (const id of res.lost) {
        const a = this.active.get(id);
        if (a) this.abort(a, 'lost');
      }
    } catch (err) {
      this.log('warn', 'heartbeat falhou', { error: String(err) });
      // Auto-fencing: sem renovar o lease por mais que ele dura, outro worker pode ter assumido as tarefas.
      if (Date.now() - this.lastHeartbeatOk > this.opts.leaseSeconds * 1000) {
        for (const a of this.active.values()) this.abort(a, 'lost');
      }
    }
  }

  private async reapOnce(): Promise<void> {
    try {
      const res = await reap(this.db, {
        graceSeconds: this.opts.graceSeconds,
        offlineAfterSeconds: this.opts.leaseSeconds,
        backoff: this.opts.backoff,
      });
      const aged = await ageQueuedTasks(this.db, {
        afterSeconds: Number(process.env.AGING_AFTER_SECONDS ?? 300),
        step: Number(process.env.AGING_STEP ?? 5),
        maxBoost: Number(process.env.AGING_MAX_BOOST ?? 100),
      });
      if (aged > 0) this.log('info', 'prioridade envelhecida', { tasks: aged });
      for (const r of res.reaped)
        this.log('warn', 'tarefa recuperada', {
          taskId: r.id,
          reason: r.reason,
          outcome: r.outcome,
        });
    } catch (err) {
      this.log('warn', 'reaper falhou', { error: String(err) });
    }
  }
}
