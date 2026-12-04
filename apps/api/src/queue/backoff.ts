export interface BackoffOptions {
  baseMs?: number;
  capMs?: number;
  /** Fonte de aleatoriedade em [0,1); injetável para testes determinísticos. */
  random?: () => number;
}

/**
 * Backoff exponencial com "equal jitter": metade do atraso exponencial é fixa e a
 * outra metade é sorteada. O jitter evita que muitas tarefas que falharam juntas
 * voltem juntas (thundering herd). `attempt` é o número da tentativa que acabou de falhar (1, 2, 3…).
 */
export function backoffMs(attempt: number, opts: BackoffOptions = {}): number {
  const base = opts.baseMs ?? 1_000;
  const cap = opts.capMs ?? 300_000;
  const random = opts.random ?? Math.random;
  const exp = Math.min(cap, base * 2 ** Math.max(0, attempt - 1));
  return Math.round(exp / 2 + random() * (exp / 2));
}
