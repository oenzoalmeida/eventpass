import { useState } from 'react';
import { api } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { Card, CardTitle, Stat, Loading, ErrorState, Button } from '../components/ui';
import { formatMs } from '../lib/labels';

const WINDOWS = [
  { value: 60, label: '1 h' },
  { value: 360, label: '6 h' },
  { value: 1440, label: '24 h' },
  { value: 10080, label: '7 d' },
];

/** Desempenho: percentis de espera e execução, vazão e quebra por tipo, em janelas móveis. */
export function PerformancePage() {
  const [window, setWindow] = useState(60);
  const metrics = useAsync(() => api.metricsOverview(window), [window]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-2xl font-bold">Desempenho</h1>
        <div className="flex gap-1" role="group" aria-label="Janela de tempo">
          {WINDOWS.map((w) => (
            <Button
              key={w.value}
              variant={window === w.value ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => setWindow(w.value)}
            >
              {w.label}
            </Button>
          ))}
        </div>
      </div>
      {metrics.status === 'loading' && <Loading />}
      {metrics.status === 'error' && <ErrorState error={metrics.error} onRetry={metrics.reload} />}
      {metrics.status === 'success' && (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Concluídas" value={metrics.data.window.completed} />
            <Stat
              label="Taxa de sucesso"
              value={
                metrics.data.window.successRate == null
                  ? '-'
                  : `${metrics.data.window.successRate.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`
              }
            />
            <Stat
              label="Vazão/min"
              value={metrics.data.window.throughputPerMinute.toLocaleString('pt-BR', {
                maximumFractionDigits: 1,
              })}
            />
            <Stat
              label="Espera p95"
              value={formatMs(metrics.data.window.waitMs.p95)}
              hint={`p50 ${formatMs(metrics.data.window.waitMs.p50)} · p99 ${formatMs(metrics.data.window.waitMs.p99)}`}
            />
            <Stat
              label="Execução p95"
              value={formatMs(metrics.data.window.runMs.p95)}
              hint={`p50 ${formatMs(metrics.data.window.runMs.p50)} · p99 ${formatMs(metrics.data.window.runMs.p99)}`}
            />
            <Stat
              label="Execuções falhas"
              value={
                metrics.data.window.failedRuns +
                metrics.data.window.timedOutRuns +
                metrics.data.window.abandonedRuns
              }
              hint={`${metrics.data.window.timedOutRuns} timeout · ${metrics.data.window.abandonedRuns} abandonadas`}
            />
          </dl>

          <Card>
            <CardTitle>Série temporal</CardTitle>
            <div
              className="mt-4 flex h-40 items-end gap-1"
              role="img"
              aria-label="Gráfico de barras da série temporal"
            >
              {metrics.data.series.length === 0 && (
                <p className="text-sm text-fg-muted">Sem dados na janela.</p>
              )}
              {metrics.data.series.map((s) => {
                const max = Math.max(1, ...metrics.data.series.map((x) => x.succeeded + x.failed));
                return (
                  <div
                    key={s.t}
                    className="flex h-full flex-1 flex-col justify-end gap-px"
                    title={`${new Date(s.t).toLocaleString('pt-BR')}: ✓${s.succeeded} ✗${s.failed} +${s.enqueued}`}
                  >
                    <div
                      className="bg-success"
                      style={{ height: `${(s.succeeded / max) * 100}%` }}
                    />
                    <div className="bg-danger" style={{ height: `${(s.failed / max) * 100}%` }} />
                  </div>
                );
              })}
            </div>
          </Card>

          <Card className="overflow-x-auto p-0" tabIndex={0}>
            <table className="w-full min-w-[560px] text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-fg-muted">
                  <th className="px-3 py-2">Tipo</th>
                  <th className="px-3 py-2">Concluídas</th>
                  <th className="px-3 py-2">Execuções falhas</th>
                  <th className="px-3 py-2">Execução p95</th>
                </tr>
              </thead>
              <tbody>
                {metrics.data.byType.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-3 py-4 text-center text-fg-muted">
                      Sem dados na janela.
                    </td>
                  </tr>
                )}
                {metrics.data.byType.map((t) => (
                  <tr key={t.type} className="border-b border-border last:border-0">
                    <td className="px-3 py-2">{t.type}</td>
                    <td className="px-3 py-2 tabular-nums">{t.completed}</td>
                    <td className="px-3 py-2 tabular-nums">{t.failedRuns}</td>
                    <td className="px-3 py-2 tabular-nums">{formatMs(t.runP95Ms)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}
    </div>
  );
}
