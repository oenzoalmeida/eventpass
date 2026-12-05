import { useState, type FormEvent } from 'react';
import { createTaskRequestSchema, TASK_TYPE_INFO, type TaskType } from '@syncflow/shared';
import { api, ApiRequestError } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { useRouter } from '../router/router';
import {
  Button,
  Card,
  CardTitle,
  CardDescription,
  Input,
  Textarea,
  Loading,
  Alert,
} from '../components/ui';

/**
 * Nova tarefa: tipo fechado (lista da API, sem comando arbitrário), fila, prioridade,
 * agendamento opcional e payload em JSON com o exemplo do tipo como ponto de partida.
 */
export function NewTaskPage() {
  const { navigate } = useRouter();
  const queues = useAsync(() => api.queues(), []);
  const [type, setType] = useState<TaskType>('demo.echo');
  const [payloadText, setPayloadText] = useState(
    JSON.stringify(TASK_TYPE_INFO[0]!.example, null, 2),
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [dedup, setDedup] = useState(false);

  if (queues.status === 'loading') return <Loading />;
  if (queues.status === 'error') throw queues.error;

  const info = TASK_TYPE_INFO.find((t) => t.type === type)!;

  function onTypeChange(value: string) {
    const t = value as TaskType;
    setType(t);
    const i = TASK_TYPE_INFO.find((x) => x.type === t)!;
    setPayloadText(JSON.stringify(i.example, null, 2));
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setFormError(null);
    setFieldErrors({});
    setDedup(false);
    let payload: unknown;
    try {
      payload = payloadText.trim() ? JSON.parse(payloadText) : {};
    } catch {
      setFieldErrors({ payload: 'JSON inválido.' });
      return;
    }
    const raw = Object.fromEntries(new FormData(e.currentTarget));
    const candidate = {
      queue: String(raw.queue ?? ''),
      type,
      payload: payload as Record<string, unknown>,
      priority: Number(raw.priority ?? 50),
      runAt: raw.runAt ? new Date(String(raw.runAt)).toISOString() : undefined,
      maxAttempts: raw.maxAttempts ? Number(raw.maxAttempts) : undefined,
      timeoutSeconds: raw.timeoutSeconds ? Number(raw.timeoutSeconds) : undefined,
      idempotencyKey: raw.idempotencyKey ? String(raw.idempotencyKey) : undefined,
    };
    const parsed = createTaskRequestSchema.safeParse(candidate);
    if (!parsed.success) {
      const f = parsed.error.flatten().fieldErrors;
      setFieldErrors(Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v?.[0] ?? ''])));
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.createTask(parsed.data);
      if (res.deduplicated) {
        setDedup(true);
        setTimeout(() => navigate(`/tarefas/${res.task.id}`), 1200);
      } else {
        navigate(`/tarefas/${res.task.id}`);
      }
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setFormError(err.message);
        if (err.issues)
          setFieldErrors(
            Object.fromEntries(Object.entries(err.issues).map(([k, v]) => [k, v[0] ?? ''])),
          );
      } else setFormError('Não foi possível criar a tarefa.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <h1 className="text-2xl font-bold">Nova tarefa</h1>
      {dedup && (
        <Alert tone="warning" title="Tarefa já existia">
          A chave de idempotência já foi usada; abrindo a tarefa original.
        </Alert>
      )}
      {formError && (
        <Alert tone="danger" title="Não foi possível criar">
          {formError}
        </Alert>
      )}
      <Card>
        <CardTitle>Parâmetros</CardTitle>
        <CardDescription>
          Apenas tipos pré-definidos e seguros. Nenhum comando arbitrário é executado.
        </CardDescription>
        <form onSubmit={(e) => void onSubmit(e)} className="mt-4 space-y-4">
          <label className="block text-sm font-medium">
            Tipo
            <select
              value={type}
              onChange={(e) => onTypeChange(e.target.value)}
              className="mt-1.5 h-11 w-full rounded-lg border border-border-strong bg-surface px-3 text-sm"
            >
              {TASK_TYPE_INFO.map((t) => (
                <option key={t.type} value={t.type}>
                  {t.title} ({t.type})
                </option>
              ))}
            </select>
          </label>
          <p className="text-xs text-fg-muted">
            {info.description}{' '}
            {info.idempotent ? 'Handler idempotente.' : 'Handler NÃO idempotente (didático).'}
          </p>

          <label className="block text-sm font-medium">
            Fila
            <select
              name="queue"
              className="mt-1.5 h-11 w-full rounded-lg border border-border-strong bg-surface px-3 text-sm"
            >
              {queues.data.map((q) => (
                <option key={q.id} value={q.name}>
                  {q.name}
                  {q.paused ? ' (pausada)' : ''}
                </option>
              ))}
            </select>
          </label>

          <Textarea
            label="Payload (JSON)"
            value={payloadText}
            onChange={(e) => setPayloadText(e.target.value)}
            rows={6}
            spellCheck={false}
            error={fieldErrors.payload}
            className="font-mono"
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Prioridade (de 0 a 100, maior primeiro)"
              name="priority"
              type="number"
              min={0}
              max={100}
              defaultValue={50}
              error={fieldErrors.priority}
            />
            <Input
              label="Agendar para (opcional)"
              name="runAt"
              type="datetime-local"
              error={fieldErrors.runAt}
            />
            <Input
              label="Máx. tentativas"
              name="maxAttempts"
              type="number"
              min={1}
              max={20}
              placeholder="padrão da fila"
              error={fieldErrors.maxAttempts}
            />
            <Input
              label="Timeout (s)"
              name="timeoutSeconds"
              type="number"
              min={1}
              max={3600}
              placeholder="padrão da fila"
              error={fieldErrors.timeoutSeconds}
            />
          </div>
          <Input
            label="Chave de idempotência (opcional)"
            name="idempotencyKey"
            hint="Reenvios com a mesma chave devolvem a tarefa existente."
            error={fieldErrors.idempotencyKey}
          />

          <Button type="submit" loading={submitting}>
            Enfileirar
          </Button>
        </form>
      </Card>
    </div>
  );
}
