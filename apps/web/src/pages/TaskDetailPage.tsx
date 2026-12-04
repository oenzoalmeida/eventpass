import { useState } from 'react';
import { can } from '@syncflow/shared';
import { api } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { useAuth } from '../auth/useAuth';
import { Badge, Button, Card, Loading, ErrorState } from '../components/ui';
import { Link } from '../router/router';
import { formatDateTime } from '../lib/format';
import {
  STATUS_TONE,
  statusLabel,
  RUN_STATUS_LABEL,
  RUN_STATUS_TONE,
  formatMs,
} from '../lib/labels';
import { Tabs } from '../components/Tabs';

// Regiões com rolagem precisam ser alcançáveis pelo teclado (WCAG 2.1.1; axe: scrollable-region-focusable).
const SCROLLABLE = { tabIndex: 0 };

export function TaskDetailPage({ id }: { id: number }) {
  const { user } = useAuth();
  const detail = useAsync(() => api.task(id), [id]);
  const logs = useAsync(() => api.taskLogs(id), [id]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [tab, setTab] = useState('runs');
  const [busy, setBusy] = useState(false);

  if (detail.status === 'loading') return <Loading />;
  if (detail.status === 'error') return <ErrorState error={detail.error} onRetry={detail.reload} />;
  const { task, runs, events } = detail.data;
  const canWrite = user ? can(user.role, 'tasks:write') : false;

  async function act(fn: () => Promise<unknown>) {
    setActionError(null);
    setBusy(true);
    try {
      await fn();
      detail.reload();
      logs.reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Ação falhou.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm">
            <Link href="/tarefas" className="text-primary underline">
              ← Tarefas
            </Link>
          </p>
          <h1 className="text-2xl font-bold">Tarefa #{task.id}</h1>
        </div>
        {canWrite && (
          <div className="flex gap-2">
            {(task.status === 'queued' || task.status === 'running') && (
              <Button
                variant="danger"
                size="sm"
                loading={busy}
                onClick={() => void act(() => api.cancelTask(task.id))}
              >
                Cancelar
              </Button>
            )}
            {(task.status === 'dead' || task.status === 'cancelled') && (
              <Button
                variant="secondary"
                size="sm"
                loading={busy}
                onClick={() => void act(() => api.retryTasks([task.id]))}
              >
                Reprocessar
              </Button>
            )}
          </div>
        )}
      </div>
      {actionError && (
        <p role="alert" className="text-sm text-danger">
          {actionError}
        </p>
      )}

      <Card>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-fg-muted">Tipo</dt>
            <dd>{task.type}</dd>
          </div>
          <div>
            <dt className="text-fg-muted">Fila</dt>
            <dd>{task.queue}</dd>
          </div>
          <div>
            <dt className="text-fg-muted">Status</dt>
            <dd>
              <Badge tone={STATUS_TONE[task.status]}>{statusLabel(task.status)}</Badge>
            </dd>
          </div>
          <div>
            <dt className="text-fg-muted">Prioridade</dt>
            <dd className="tabular-nums">{task.priority}</dd>
          </div>
          <div>
            <dt className="text-fg-muted">Tentativas</dt>
            <dd className="tabular-nums">
              {task.attempts}/{task.maxAttempts}
            </dd>
          </div>
          <div>
            <dt className="text-fg-muted">Timeout</dt>
            <dd className="tabular-nums">{task.timeoutSeconds} s</dd>
          </div>
          <div>
            <dt className="text-fg-muted">Agendada para</dt>
            <dd>{formatDateTime(task.runAt)}</dd>
          </div>
          <div>
            <dt className="text-fg-muted">Criada em</dt>
            <dd>{formatDateTime(task.createdAt)}</dd>
          </div>
          <div>
            <dt className="text-fg-muted">Criada por</dt>
            <dd>{task.createdBy}</dd>
          </div>
          {task.idempotencyKey && (
            <div className="col-span-2">
              <dt className="text-fg-muted">Chave de idempotência</dt>
              <dd className="break-all">{task.idempotencyKey}</dd>
            </div>
          )}
          {task.lockedBy && (
            <div>
              <dt className="text-fg-muted">Worker</dt>
              <dd>{task.lockedBy}</dd>
            </div>
          )}
          {task.finishedAt && (
            <div>
              <dt className="text-fg-muted">Terminou em</dt>
              <dd>{formatDateTime(task.finishedAt)}</dd>
            </div>
          )}
        </dl>
        {task.lastError && (
          <p className="mt-3 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-sm">
            {task.lastError}
          </p>
        )}
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-fg-muted">Payload</summary>
          <pre
            className="mt-2 overflow-x-auto rounded-lg bg-surface-muted p-3 text-xs"
            {...SCROLLABLE}
          >
            {JSON.stringify(task.payload, null, 2)}
          </pre>
        </details>
        {task.result != null && (
          <details className="mt-2 text-sm" open>
            <summary className="cursor-pointer text-fg-muted">Resultado</summary>
            <pre
              className="mt-2 overflow-x-auto rounded-lg bg-surface-muted p-3 text-xs"
              {...SCROLLABLE}
            >
              {JSON.stringify(task.result, null, 2)}
            </pre>
          </details>
        )}
      </Card>

      <Tabs
        label="Detalhes da tarefa"
        value={tab}
        onChange={setTab}
        items={[
          {
            id: 'runs',
            label: `Execuções (${runs.length})`,
            content: (
              <Card className="overflow-x-auto p-0" {...SCROLLABLE}>
                <table className="w-full min-w-[560px] text-sm">
                  <thead>
                    <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-fg-muted">
                      <th className="px-3 py-2">Tentativa</th>
                      <th className="px-3 py-2">Worker</th>
                      <th className="px-3 py-2">Início</th>
                      <th className="px-3 py-2">Duração</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Erro</th>
                    </tr>
                  </thead>
                  <tbody>
                    {runs.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-3 py-4 text-center text-fg-muted">
                          Ainda não executou.
                        </td>
                      </tr>
                    )}
                    {runs.map((r) => (
                      <tr key={r.id} className="border-b border-border last:border-0">
                        <td className="px-3 py-2 tabular-nums">{r.attempt}</td>
                        <td className="px-3 py-2">{r.workerId}</td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          {formatDateTime(r.startedAt)}
                        </td>
                        <td className="px-3 py-2 tabular-nums">{formatMs(r.durationMs)}</td>
                        <td className="px-3 py-2">
                          <Badge tone={RUN_STATUS_TONE[r.status] ?? 'neutral'}>
                            {RUN_STATUS_LABEL[r.status] ?? r.status}
                          </Badge>
                        </td>
                        <td className="px-3 py-2 text-fg-muted">{r.error ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            ),
          },
          {
            id: 'logs',
            label: 'Logs',
            content: (
              <Card className="p-3">
                {logs.status === 'loading' && <Loading />}
                {logs.status === 'success' && logs.data.logs.length === 0 && (
                  <p className="py-2 text-sm text-fg-muted">Sem logs estruturados.</p>
                )}
                {logs.status === 'success' && logs.data.logs.length > 0 && (
                  <ul className="space-y-1 font-mono text-xs">
                    {logs.data.logs.map((l) => (
                      <li key={l.id} className="flex gap-2">
                        <span className="shrink-0 text-fg-muted">
                          {new Date(l.ts).toLocaleTimeString('pt-BR')}
                        </span>
                        <span
                          className={`shrink-0 uppercase ${l.level === 'error' ? 'text-danger' : l.level === 'warn' ? 'text-warning-strong' : 'text-fg-muted'}`}
                        >
                          [{l.level}]
                        </span>
                        <span className="break-all">
                          {l.message}
                          {l.fields != null ? ` ${JSON.stringify(l.fields)}` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            ),
          },
          {
            id: 'events',
            label: `Eventos (${events.length})`,
            content: (
              <Card className="p-3">
                {events.length === 0 && (
                  <p className="py-2 text-sm text-fg-muted">Sem eventos registrados.</p>
                )}
                <ul className="space-y-1 text-sm">
                  {events.map((e) => (
                    <li key={e.id} className="flex gap-2">
                      <span className="shrink-0 text-fg-muted">{formatDateTime(e.ts)}</span>
                      <span className="font-medium">{e.kind}</span>
                      <span className="text-fg-muted">por {e.actor}</span>
                    </li>
                  ))}
                </ul>
              </Card>
            ),
          },
        ]}
      />
    </div>
  );
}
