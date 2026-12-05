import { useState } from 'react';
import { can } from '@syncflow/shared';
import { api } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { useAuth } from '../auth/useAuth';
import { Badge, Button, Card, Loading, ErrorState, EmptyState } from '../components/ui';
import { Link } from '../router/router';
import { formatDateTime } from '../lib/format';
import { RUN_STATUS_LABEL, RUN_STATUS_TONE } from '../lib/labels';

/** Falhas de execução (runs failed/timed_out/abandoned), com reprocessamento controlado. */
export function FailuresPage() {
  const { user } = useAuth();
  const failures = useAsync(() => api.failures(), []);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canWrite = user ? can(user.role, 'tasks:write') : false;

  if (failures.status === 'loading') return <Loading />;
  if (failures.status === 'error')
    return <ErrorState error={failures.error} onRetry={failures.reload} />;

  const toggle = (id: number) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  async function retry() {
    setError(null);
    setBusy(true);
    try {
      const res = await api.retryTasks([...selected]);
      setSelected(new Set());
      failures.reload();
      if (res.skipped.length > 0)
        setError(
          `${res.skipped.length} tarefa(s) não puderam ser reprocessadas (já ativas ou concluídas).`,
        );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao reprocessar.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Falhas</h1>
          <p className="text-sm text-fg-muted">
            Últimas 100 execuções que falharam, estouraram o tempo ou foram abandonadas.
          </p>
        </div>
        {canWrite && selected.size > 0 && (
          <Button size="sm" loading={busy} onClick={() => void retry()}>
            Reprocessar {selected.size} tarefa(s)
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {failures.data.failures.length === 0 && (
        <EmptyState title="Nenhuma falha recente">
          Quando uma execução falhar, ela aparece aqui com o motivo.
        </EmptyState>
      )}
      {failures.data.failures.length > 0 && (
        <Card className="overflow-x-auto p-0" tabIndex={0}>
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-fg-muted">
                <th className="px-3 py-2">
                  <span className="sr-only">Selecionar</span>
                </th>
                <th className="px-3 py-2">Tarefa</th>
                <th className="px-3 py-2">Tipo</th>
                <th className="px-3 py-2">Fila</th>
                <th className="px-3 py-2">Tentativa</th>
                <th className="px-3 py-2">Motivo</th>
                <th className="px-3 py-2">Erro</th>
                <th className="px-3 py-2">Quando</th>
              </tr>
            </thead>
            <tbody>
              {failures.data.failures.map((f) => (
                <tr key={f.runId} className="border-b border-border last:border-0">
                  <td className="px-3 py-2">
                    {canWrite && (
                      <input
                        type="checkbox"
                        aria-label={`Selecionar tarefa ${f.taskId}`}
                        checked={selected.has(f.taskId)}
                        onChange={() => toggle(f.taskId)}
                      />
                    )}
                  </td>
                  <td className="px-3 py-2 tabular-nums">
                    <Link href={`/tarefas/${f.taskId}`} className="text-primary underline">
                      #{f.taskId}
                    </Link>
                    {f.taskStatus === 'dead' && (
                      <Badge tone="danger" className="ml-1">
                        DLQ
                      </Badge>
                    )}
                  </td>
                  <td className="px-3 py-2">{f.taskType}</td>
                  <td className="px-3 py-2">{f.queue}</td>
                  <td className="px-3 py-2 tabular-nums">{f.attempt}</td>
                  <td className="px-3 py-2">
                    <Badge tone={RUN_STATUS_TONE[f.status] ?? 'neutral'}>
                      {RUN_STATUS_LABEL[f.status] ?? f.status}
                    </Badge>
                  </td>
                  <td className="max-w-64 truncate px-3 py-2 text-fg-muted" title={f.error ?? ''}>
                    {f.error ?? '-'}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-fg-muted">
                    {f.finishedAt ? formatDateTime(f.finishedAt) : '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
