import { api } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { Card, CardTitle, Stat, Loading, ErrorState, Badge } from '../components/ui';
import { Link } from '../router/router';
import { formatNumber } from '../lib/format';
import { formatMs } from '../lib/labels';

/** Visão geral: saúde da plataforma, contagens, taxa de sucesso e séries da última hora. */
export function OverviewPage() {
  const metrics = useAsync(() => api.metricsOverview(60), []);
  const workers = useAsync(() => api.workers(), []);
  const queues = useAsync(() => api.queues(), []);

  if (metrics.status === 'loading') return <Loading />;
  if (metrics.status === 'error')
    return <ErrorState error={metrics.error} onRetry={metrics.reload} />;
  const m = metrics.data;

  const maxSeries = Math.max(1, ...m.series.map((s) => s.succeeded + s.failed + s.enqueued));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Visão geral</h1>
          <p className="text-sm text-fg-muted">
            Últimos {m.windowMinutes} min · atualizado às{' '}
            {new Date(m.generatedAt).toLocaleTimeString('pt-BR')}
          </p>
        </div>
        <Link
          href="/tarefas/nova"
          className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-fg hover:bg-primary-hover"
        >
          Nova tarefa
        </Link>
      </div>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Na fila" value={formatNumber(m.totals.queued)} />
        <Stat label="Agendadas" value={formatNumber(m.totals.scheduled)} />
        <Stat label="Executando" value={formatNumber(m.totals.running)} />
        <Stat label="Concluídas" value={formatNumber(m.totals.succeeded)} />
        <Stat label="Falhas definitivas" value={formatNumber(m.totals.dead)} />
        <Stat label="Canceladas" value={formatNumber(m.totals.cancelled)} />
      </dl>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardTitle>Atividade recente</CardTitle>
          <div
            className="mt-4 flex h-32 items-end gap-1"
            role="img"
            aria-label="Gráfico de barras da atividade recente"
          >
            {m.series.length === 0 && (
              <p className="text-sm text-fg-muted">Sem atividade na janela.</p>
            )}
            {m.series.map((s) => (
              <div
                key={s.t}
                className="flex h-full flex-1 flex-col justify-end gap-px"
                title={`${new Date(s.t).toLocaleTimeString('pt-BR')}: +${s.enqueued} / ✓${s.succeeded} / ✗${s.failed}`}
              >
                <div
                  className="bg-primary/40"
                  style={{ height: `${(s.enqueued / maxSeries) * 100}%` }}
                />
                <div
                  className="bg-success"
                  style={{ height: `${(s.succeeded / maxSeries) * 100}%` }}
                />
                <div className="bg-danger" style={{ height: `${(s.failed / maxSeries) * 100}%` }} />
              </div>
            ))}
          </div>
          <p className="mt-2 flex gap-4 text-xs text-fg-muted">
            <span>
              <span className="mr-1 inline-block size-2 bg-primary/40" />
              enfileiradas
            </span>
            <span>
              <span className="mr-1 inline-block size-2 bg-success" />
              concluídas
            </span>
            <span>
              <span className="mr-1 inline-block size-2 bg-danger" />
              falhas
            </span>
          </p>
        </Card>

        <Card>
          <CardTitle>Janela atual</CardTitle>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-fg-muted">Concluídas na janela</dt>
              <dd className="tabular-nums">{m.window.completed}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-fg-muted">Taxa de sucesso</dt>
              <dd className="tabular-nums">
                {m.window.successRate == null
                  ? '—'
                  : `${m.window.successRate.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-fg-muted">Vazão</dt>
              <dd className="tabular-nums">
                {m.window.throughputPerMinute.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}
                /min
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-fg-muted">Espera p50 / p95</dt>
              <dd className="tabular-nums">
                {formatMs(m.window.waitMs.p50)} / {formatMs(m.window.waitMs.p95)}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-fg-muted">Execução p50 / p95</dt>
              <dd className="tabular-nums">
                {formatMs(m.window.runMs.p50)} / {formatMs(m.window.runMs.p95)}
              </dd>
            </div>
          </dl>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardTitle>Workers</CardTitle>
          {workers.status === 'success' && (
            <p className="mt-2 text-sm text-fg-muted">
              <Badge tone="success">
                {workers.data.filter((w) => w.status === 'active').length} ativos
              </Badge>{' '}
              <Badge tone="neutral">
                {
                  workers.data.filter((w) => w.status === 'offline' || w.status === 'stopped')
                    .length
                }{' '}
                parados
              </Badge>{' '}
              ·{' '}
              <Link href="/workers" className="text-primary underline">
                detalhes
              </Link>
            </p>
          )}
        </Card>
        <Card>
          <CardTitle>Filas</CardTitle>
          {queues.status === 'success' && (
            <ul className="mt-2 space-y-1 text-sm">
              {queues.data.map((q) => (
                <li key={q.id} className="flex justify-between">
                  <Link href="/filas" className="text-primary">
                    {q.name}
                  </Link>
                  <span className="tabular-nums text-fg-muted">
                    {q.counts.queued} na fila · {q.counts.running} executando
                    {q.paused ? ' · pausada' : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
