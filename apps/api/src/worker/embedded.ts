import type { PgClient } from '../db/pg.js';
import { Worker } from './worker.js';

export interface EmbeddedWorkerOptions {
  db: PgClient;
  concurrency: number;
  /** Segundos sem trabalho pendente antes de o worker parar e o banco poder dormir. */
  idleSeconds: number;
  /** Intervalo da verificação de ociosidade, em ms. */
  checkMs?: number;
  log?: (entry: Record<string, unknown>) => void;
}

const MAX_TIMER_MS = 12 * 3600_000;

/**
 * Worker embutido sob demanda. Usa a mesma classe Worker dos processos separados
 * (claim com SKIP LOCKED, lease, heartbeat com fencing, backoff, reaper), mas só fica
 * ativo enquanto existe trabalho: `kick()` o inicia e, depois de `idleSeconds` sem tarefas
 * em execução nem tarefas prontas para rodar, ele para. Se restarem tarefas agendadas
 * para o futuro (agendamento ou backoff), um temporizador chama `kick()` no horário.
 * Assim um banco que dorme por inatividade (Neon Free) só acorda quando há motivo.
 */
export class EmbeddedWorker {
  private worker: Worker | null = null;
  private starting: Promise<void> | null = null;
  private idleSince: number | null = null;
  private checker: NodeJS.Timeout | null = null;
  private wakeTimer: NodeJS.Timeout | null = null;
  private closed = false;
  /** Quantas vezes o worker foi iniciado (útil em testes e métricas). */
  starts = 0;

  constructor(private readonly opts: EmbeddedWorkerOptions) {}

  get running(): boolean {
    return this.worker !== null;
  }

  /** Garante que o worker esteja ativo. Seguro para chamar a cada requisição que cria trabalho. */
  kick(): void {
    if (this.closed) return;
    this.idleSince = null;
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = null;
    }
    if (this.worker || this.starting) return;
    this.starting = this.startWorker()
      .catch((err) =>
        this.log('error', 'falha ao iniciar o worker embutido', { error: String(err) }),
      )
      .finally(() => {
        this.starting = null;
      });
  }

  private async startWorker(): Promise<void> {
    const worker = new Worker({
      db: this.opts.db,
      id: `embedded-${process.pid}-${this.starts + 1}`,
      concurrency: this.opts.concurrency,
      pollMs: 1000,
      listen: false,
      log: this.opts.log,
    });
    await worker.start();
    this.worker = worker;
    this.starts += 1;
    this.checker = setInterval(() => void this.check(), this.opts.checkMs ?? 5000);
  }

  private async hasWork(): Promise<boolean> {
    const row = await this.opts.db.get<{ n: number }>(
      `SELECT count(*)::int AS n FROM tasks
        WHERE status = 'running'
           OR (status = 'queued' AND run_at <= now() + interval '5 seconds')`,
    );
    return (row?.n ?? 0) > 0;
  }

  private async nextScheduledMs(): Promise<number | null> {
    const row = await this.opts.db.get<{ ms: number | null }>(
      `SELECT (EXTRACT(EPOCH FROM (min(run_at) - now())) * 1000)::float8 AS ms
         FROM tasks WHERE status = 'queued'`,
    );
    return row?.ms == null ? null : Math.max(0, row.ms);
  }

  private async check(): Promise<void> {
    if (!this.worker || this.closed) return;
    try {
      if (await this.hasWork()) {
        this.idleSince = null;
        return;
      }
      this.idleSince ??= Date.now();
      if (Date.now() - this.idleSince < this.opts.idleSeconds * 1000) return;
      await this.pause();
    } catch (err) {
      this.log('warn', 'verificação de ociosidade falhou', { error: String(err) });
    }
  }

  private async pause(): Promise<void> {
    const worker = this.worker;
    if (!worker) return;
    if (this.checker) clearInterval(this.checker);
    this.checker = null;
    this.worker = null;
    this.idleSince = null;
    await worker.stop();
    this.log('info', 'worker embutido em repouso');
    const next = await this.nextScheduledMs().catch(() => null);
    if (next !== null && !this.closed) {
      this.wakeTimer = setTimeout(() => this.kick(), Math.min(next + 500, MAX_TIMER_MS));
      this.wakeTimer.unref();
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    if (this.checker) clearInterval(this.checker);
    await this.starting;
    const worker = this.worker;
    this.worker = null;
    if (worker) await worker.stop();
  }

  private log(level: string, msg: string, extra: Record<string, unknown> = {}) {
    (this.opts.log ?? ((e) => console.log(JSON.stringify(e))))({
      ts: new Date().toISOString(),
      level,
      msg,
      ...extra,
    });
  }
}
