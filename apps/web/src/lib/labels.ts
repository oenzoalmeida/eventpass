import type { TaskStatus } from '@syncflow/shared';
import { TASK_STATUS_LABEL } from '@syncflow/shared';

type Tone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger';

export const STATUS_TONE: Record<TaskStatus, Tone> = {
  queued: 'primary',
  running: 'warning',
  succeeded: 'success',
  dead: 'danger',
  cancelled: 'neutral',
};

export const statusLabel = (s: TaskStatus) => TASK_STATUS_LABEL[s] ?? s;

export const RUN_STATUS_LABEL: Record<string, string> = {
  running: 'executando',
  succeeded: 'concluída',
  failed: 'falhou',
  timed_out: 'timeout',
  abandoned: 'abandonada',
  cancelled: 'cancelada',
};

export const RUN_STATUS_TONE: Record<string, Tone> = {
  running: 'warning',
  succeeded: 'success',
  failed: 'danger',
  timed_out: 'danger',
  abandoned: 'warning',
  cancelled: 'neutral',
};

export const formatMs = (ms: number | null | undefined): string => {
  if (ms == null) return '-';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s`;
  return `${(ms / 60_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} min`;
};

export const formatAge = (seconds: number | null | undefined): string => {
  if (seconds == null) return '-';
  if (seconds < 60) return `${Math.round(seconds)} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h`;
  return `${Math.floor(seconds / 86400)} d`;
};
