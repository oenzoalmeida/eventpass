import { api } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { Badge, Card, Loading, ErrorState, EmptyState } from '../components/ui';
import { Link } from '../router/router';
import { formatDateTime } from '../lib/format';
import { formatAge } from '../lib/labels';

const WORKER_TONE: Record<string, 'success' | 'warning' | 'neutral'> = {
  active: 'success',
  draining: 'warning',
  stopped: 'neutral',
  offline: 'neutral',
};

const WORKER_LABEL: Record<string, string> = {
  active: 'ativo',
  draining: 'drenando',
  stopped: 'parado',
  offline: 'offline',
};

export function WorkersPage() {
  const workers = useAsync(() => api.workers(), []);

  if (workers.status === 'loading') return <Loading />;
  if (workers.status === 'error')
    return <ErrorState error={workers.error} onRetry={workers.reload} />;

  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between">
        <h1 className="text-2xl font-bold">Workers</h1>
        <p className="text-xs text-fg-muted">
          Atualize a página para ver os heartbeats mais recentes.
        </p>
      </div>
      {workers.data.length === 0 && (
        <EmptyState title="Nenhum worker registrado">
          Suba um worker com <code>npm run worker</code> (veja o README) para processar as filas.
        </EmptyState>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {workers.data.map((w) => (
          <Card key={w.id}>
            <div className="flex items-center justify-between">
              <p className="font-mono text-sm font-semibold">{w.id}</p>
              <Badge tone={WORKER_TONE[w.status] ?? 'neutral'}>
                {WORKER_LABEL[w.status] ?? w.status}
              </Badge>
            </div>
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-fg-muted">
              <div>
                <dt className="inline">Host:</dt>{' '}
                <dd className="inline">
                  {w.hostname}:{w.pid}
                </dd>
              </div>
              <div>
                <dt className="inline">Versão:</dt> <dd className="inline">{w.version}</dd>
              </div>
              <div>
                <dt className="inline">Concorrência:</dt>{' '}
                <dd className="inline tabular-nums">{w.concurrency}</dd>
              </div>
              <div>
                <dt className="inline">Heartbeat:</dt>{' '}
                <dd className="inline tabular-nums">há {formatAge(w.heartbeatAgeSeconds)}</dd>
              </div>
              <div>
                <dt className="inline">Processadas:</dt>{' '}
                <dd className="inline tabular-nums">{w.processedCount}</dd>
              </div>
              <div>
                <dt className="inline">Falhas:</dt>{' '}
                <dd className="inline tabular-nums">{w.failedCount}</dd>
              </div>
              <div className="col-span-2">
                <dt className="inline">Desde:</dt>{' '}
                <dd className="inline">{formatDateTime(w.startedAt)}</dd>
              </div>
            </dl>
            {(w.runningTasks.length > 0 || w.runningOther > 0) && (
              <div className="mt-2 border-t border-border pt-2 text-xs">
                {w.runningTasks.map((t) => (
                  <p key={t.id}>
                    <Link href={`/tarefas/${t.id}`} className="text-primary">
                      #{t.id}
                    </Link>{' '}
                    {t.type} ({t.queue})
                  </p>
                ))}
                {w.runningOther > 0 && (
                  <p className="text-fg-muted">
                    + {w.runningOther} tarefa(s) de outras organizações (detalhes ocultos).
                  </p>
                )}
              </div>
            )}
          </Card>
        ))}
      </div>
    </div>
  );
}
