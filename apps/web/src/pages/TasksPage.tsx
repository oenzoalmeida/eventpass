import { useState, type FormEvent } from 'react';
import { TASK_STATUSES, can } from '@syncflow/shared';
import { api, type Task } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { useAuth } from '../auth/useAuth';
import { Badge, Button, Card, Input, Loading, ErrorState, EmptyState } from '../components/ui';
import { Link } from '../router/router';
import { formatDateTime } from '../lib/format';
import { STATUS_TONE, statusLabel } from '../lib/labels';

const STATUS_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: 'Todos os status' },
  { value: 'queued', label: 'Na fila' },
  { value: 'scheduled', label: 'Agendadas' },
  ...TASK_STATUSES.filter((s) => s !== 'queued').map((s) => ({ value: s, label: statusLabel(s) })),
];

export function TasksPage() {
  const { user } = useAuth();
  const [status, setStatus] = useState('');
  const [queue, setQueue] = useState('');
  const [q, setQ] = useState('');
  const [before, setBefore] = useState<number | undefined>();
  const [applied, setApplied] = useState<{ status: string; queue: string; q: string }>({
    status: '',
    queue: '',
    q: '',
  });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [actionError, setActionError] = useState<string | null>(null);

  const queues = useAsync(() => api.queues(), []);
  const list = useAsync(
    () =>
      api.tasks({
        status: (applied.status || undefined) as never,
        queue: applied.queue || undefined,
        q: applied.q || undefined,
        before,
        limit: 50,
      }),
    [applied, before],
  );

  const canWrite = user ? can(user.role, 'tasks:write') : false;

  function applyFilters(e: FormEvent) {
    e.preventDefault();
    setBefore(undefined);
    setApplied({ status, queue, q });
  }

  const toggle = (id: number) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  async function retrySelected() {
    setActionError(null);
    try {
      await api.retryTasks([...selected]);
      setSelected(new Set());
      list.reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Falha ao reprocessar.');
    }
  }

  async function cancelTask(id: number) {
    setActionError(null);
    try {
      await api.cancelTask(id);
      list.reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Falha ao cancelar.');
    }
  }

  const retryable = (t: Task) => t.status === 'dead' || t.status === 'cancelled';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-2xl font-bold">Tarefas</h1>
        <div className="flex gap-2">
          {canWrite && selected.size > 0 && (
            <Button variant="secondary" size="sm" onClick={() => void retrySelected()}>
              Reprocessar {selected.size} selecionada(s)
            </Button>
          )}
          {canWrite && (
            <Link
              href="/tarefas/nova"
              className="rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-fg hover:bg-primary-hover"
            >
              Nova tarefa
            </Link>
          )}
        </div>
      </div>

      <form onSubmit={applyFilters} className="flex flex-wrap items-end gap-2" aria-label="Filtros">
        <label className="text-sm">
          <span className="mb-1 block text-xs text-fg-muted">Status</span>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="h-9 rounded-lg border border-border bg-surface px-2 text-sm"
          >
            {STATUS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-xs text-fg-muted">Fila</span>
          <select
            value={queue}
            onChange={(e) => setQueue(e.target.value)}
            className="h-9 rounded-lg border border-border bg-surface px-2 text-sm"
          >
            <option value="">Todas as filas</option>
            {queues.status === 'success' &&
              queues.data.map((f) => (
                <option key={f.id} value={f.name}>
                  {f.name}
                </option>
              ))}
          </select>
        </label>
        <Input
          label="Busca"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="id, tipo, chave…"
          className="h-9"
        />
        <Button type="submit" size="sm">
          Filtrar
        </Button>
      </form>

      {actionError && (
        <p role="alert" className="text-sm text-danger">
          {actionError}
        </p>
      )}

      {list.status === 'loading' && <Loading />}
      {list.status === 'error' && <ErrorState error={list.error} onRetry={list.reload} />}
      {list.status === 'success' && list.data.tasks.length === 0 && (
        <EmptyState title="Nenhuma tarefa">Ajuste os filtros ou crie uma nova tarefa.</EmptyState>
      )}
      {list.status === 'success' && list.data.tasks.length > 0 && (
        <Card className="overflow-x-auto p-0" tabIndex={0}>
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-fg-muted">
                <th className="px-3 py-2">
                  <span className="sr-only">Selecionar</span>
                </th>
                <th className="px-3 py-2">Id</th>
                <th className="px-3 py-2">Tipo</th>
                <th className="px-3 py-2">Fila</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Prioridade</th>
                <th className="px-3 py-2">Tentativas</th>
                <th className="px-3 py-2">Criada em</th>
                <th className="px-3 py-2">
                  <span className="sr-only">Ações</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.tasks.map((t) => (
                <tr
                  key={t.id}
                  className="border-b border-border last:border-0 hover:bg-surface-muted/60"
                >
                  <td className="px-3 py-2">
                    {canWrite && retryable(t) && (
                      <input
                        type="checkbox"
                        aria-label={`Selecionar tarefa ${t.id}`}
                        checked={selected.has(t.id)}
                        onChange={() => toggle(t.id)}
                      />
                    )}
                  </td>
                  <td className="px-3 py-2 tabular-nums">
                    <Link href={`/tarefas/${t.id}`} className="text-primary underline">
                      #{t.id}
                    </Link>
                  </td>
                  <td className="px-3 py-2">{t.type}</td>
                  <td className="px-3 py-2">{t.queue}</td>
                  <td className="px-3 py-2">
                    <Badge tone={STATUS_TONE[t.status]}>{statusLabel(t.status)}</Badge>
                    {t.cancelRequested && t.status === 'running' && (
                      <Badge tone="warning" className="ml-1">
                        cancelando
                      </Badge>
                    )}
                  </td>
                  <td className="px-3 py-2 tabular-nums">{t.priority}</td>
                  <td className="px-3 py-2 tabular-nums">
                    {t.attempts}/{t.maxAttempts}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-fg-muted">
                    {formatDateTime(t.createdAt)}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {canWrite && (t.status === 'queued' || t.status === 'running') && (
                      <Button variant="ghost" size="sm" onClick={() => void cancelTask(t.id)}>
                        Cancelar
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {list.status === 'success' && (
        <div className="flex justify-between text-sm">
          <Button
            variant="secondary"
            size="sm"
            disabled={!before}
            onClick={() => setBefore(undefined)}
          >
            Primeira página
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={!list.data.nextBefore}
            onClick={() => list.data.nextBefore && setBefore(list.data.nextBefore)}
          >
            Próxima página
          </Button>
        </div>
      )}
    </div>
  );
}
