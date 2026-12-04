import { useState, type FormEvent } from 'react';
import { can } from '@syncflow/shared';
import { api } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { useAuth } from '../auth/useAuth';
import { Badge, Button, Card, CardTitle, Input, Loading, ErrorState } from '../components/ui';
import { formatAge } from '../lib/labels';

export function QueuesPage() {
  const { user } = useAuth();
  const queues = useAsync(() => api.queues(), []);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const canWrite = user ? can(user.role, 'queues:write') : false;

  async function togglePause(id: number, paused: boolean) {
    setError(null);
    try {
      await api.updateQueue(id, { paused: !paused });
      queues.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao atualizar a fila.');
    }
  }

  async function onCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setCreating(true);
    const raw = Object.fromEntries(new FormData(e.currentTarget));
    try {
      await api.createQueue({
        name: String(raw.name ?? ''),
        description: String(raw.description ?? ''),
        concurrencyLimit: raw.concurrencyLimit ? Number(raw.concurrencyLimit) : null,
        defaultMaxAttempts: 5,
        defaultTimeoutSeconds: 60,
      });
      (e.target as HTMLFormElement).reset();
      queues.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao criar a fila.');
    } finally {
      setCreating(false);
    }
  }

  if (queues.status === 'loading') return <Loading />;
  if (queues.status === 'error') return <ErrorState error={queues.error} onRetry={queues.reload} />;

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Filas</h1>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <Card className="overflow-x-auto p-0" tabIndex={0}>
        <table className="w-full min-w-[720px] text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-fg-muted">
              <th className="px-3 py-2">Nome</th>
              <th className="px-3 py-2">Na fila</th>
              <th className="px-3 py-2">Agendadas</th>
              <th className="px-3 py-2">Executando</th>
              <th className="px-3 py-2">Concluídas</th>
              <th className="px-3 py-2">DLQ</th>
              <th className="px-3 py-2">Mais antiga</th>
              <th className="px-3 py-2">Limite</th>
              <th className="px-3 py-2">
                <span className="sr-only">Ações</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {queues.data.map((q) => (
              <tr key={q.id} className="border-b border-border last:border-0">
                <td className="px-3 py-2">
                  <span className="font-medium">{q.name}</span>
                  {q.paused && (
                    <Badge tone="warning" className="ml-2">
                      pausada
                    </Badge>
                  )}
                  {q.description && <p className="text-xs text-fg-muted">{q.description}</p>}
                </td>
                <td className="px-3 py-2 tabular-nums">{q.counts.queued}</td>
                <td className="px-3 py-2 tabular-nums">{q.counts.scheduled}</td>
                <td className="px-3 py-2 tabular-nums">{q.counts.running}</td>
                <td className="px-3 py-2 tabular-nums">{q.counts.succeeded}</td>
                <td className="px-3 py-2 tabular-nums">{q.counts.dead}</td>
                <td className="px-3 py-2 tabular-nums">{formatAge(q.oldestQueuedAgeSeconds)}</td>
                <td className="px-3 py-2 tabular-nums">{q.concurrencyLimit ?? '∞'}</td>
                <td className="px-3 py-2 text-right">
                  {canWrite && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void togglePause(q.id, q.paused)}
                    >
                      {q.paused ? 'Retomar' : 'Pausar'}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      {canWrite && (
        <Card>
          <CardTitle>Nova fila</CardTitle>
          <form onSubmit={(e) => void onCreate(e)} className="mt-3 grid gap-3 sm:grid-cols-3">
            <Input label="Nome" name="name" required placeholder="ex.: emails" />
            <Input label="Descrição" name="description" placeholder="opcional" />
            <Input
              label="Limite de concorrência"
              name="concurrencyLimit"
              type="number"
              min={1}
              placeholder="sem limite"
            />
            <div className="sm:col-span-3">
              <Button type="submit" size="sm" loading={creating}>
                Criar fila
              </Button>
            </div>
          </form>
        </Card>
      )}
    </div>
  );
}
