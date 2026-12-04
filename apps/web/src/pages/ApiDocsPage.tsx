import { TASK_TYPE_INFO, PERMISSIONS } from '@syncflow/shared';
import { Card, CardTitle, Badge } from '../components/ui';

interface EndpointDoc {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  summary: string;
  permission?: string;
}

const ENDPOINTS: EndpointDoc[] = [
  { method: 'GET', path: '/api/health', summary: 'Saúde do serviço (público).' },
  {
    method: 'POST',
    path: '/api/auth/login',
    summary: 'Entrar com e-mail e senha (sessão em cookie).',
  },
  { method: 'POST', path: '/api/auth/logout', summary: 'Encerrar a sessão.' },
  { method: 'GET', path: '/api/auth/me', summary: 'Perfil do usuário autenticado.' },
  { method: 'POST', path: '/api/auth/change-password', summary: 'Trocar a senha.' },
  {
    method: 'GET',
    path: '/api/task-types',
    summary: 'Tipos de tarefa disponíveis.',
    permission: 'tasks:read',
  },
  {
    method: 'GET',
    path: '/api/tasks',
    summary: 'Listar tarefas (filtros: status, queue, type, q, before, limit).',
    permission: 'tasks:read',
  },
  {
    method: 'POST',
    path: '/api/tasks',
    summary: 'Enfileirar tarefa (idempotente por idempotencyKey).',
    permission: 'tasks:write',
  },
  {
    method: 'GET',
    path: '/api/tasks/:id',
    summary: 'Detalhe com execuções e eventos.',
    permission: 'tasks:read',
  },
  {
    method: 'GET',
    path: '/api/tasks/:id/logs',
    summary: 'Logs estruturados da tarefa.',
    permission: 'tasks:read',
  },
  {
    method: 'POST',
    path: '/api/tasks/:id/cancel',
    summary: 'Cancelar tarefa na fila ou em execução.',
    permission: 'tasks:write',
  },
  {
    method: 'POST',
    path: '/api/tasks/retry',
    summary: 'Reprocessar tarefas da DLQ ou canceladas ({ids}).',
    permission: 'tasks:write',
  },
  {
    method: 'GET',
    path: '/api/failures',
    summary: 'Últimas 100 execuções com falha/timeout/abandono.',
    permission: 'tasks:read',
  },
  {
    method: 'GET',
    path: '/api/queues',
    summary: 'Listar filas com contagens.',
    permission: 'tasks:read',
  },
  { method: 'POST', path: '/api/queues', summary: 'Criar fila.', permission: 'queues:write' },
  {
    method: 'PATCH',
    path: '/api/queues/:id',
    summary: 'Atualizar fila (pausar, limites).',
    permission: 'queues:write',
  },
  {
    method: 'GET',
    path: '/api/workers',
    summary: 'Workers registrados e heartbeats.',
    permission: 'tasks:read',
  },
  {
    method: 'GET',
    path: '/api/metrics/overview',
    summary: 'Métricas agregadas (?window=minutos).',
    permission: 'tasks:read',
  },
  {
    method: 'GET',
    path: '/api/org/users',
    summary: 'Usuários da organização.',
    permission: 'users:manage',
  },
  {
    method: 'POST',
    path: '/api/org/users',
    summary: 'Criar usuário com senha temporária.',
    permission: 'users:manage',
  },
  {
    method: 'PATCH',
    path: '/api/org/users/:id',
    summary: 'Alterar papel ou desativar.',
    permission: 'users:manage',
  },
  {
    method: 'GET',
    path: '/api/org/api-keys',
    summary: 'Chaves de API.',
    permission: 'keys:manage',
  },
  {
    method: 'POST',
    path: '/api/org/api-keys',
    summary: 'Criar chave (segredo exibido uma vez).',
    permission: 'keys:manage',
  },
  {
    method: 'DELETE',
    path: '/api/org/api-keys/:id',
    summary: 'Revogar chave.',
    permission: 'keys:manage',
  },
];

const METHOD_TONE: Record<string, 'primary' | 'success' | 'warning' | 'danger'> = {
  GET: 'primary',
  POST: 'success',
  PATCH: 'warning',
  DELETE: 'danger',
};

/** Documentação da API: visão geral, endpoints, permissões e tipos de tarefa. */
// Regiões com rolagem precisam ser alcançáveis pelo teclado (WCAG 2.1.1; axe: scrollable-region-focusable).
const SCROLLABLE = { tabIndex: 0 };

export function ApiDocsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">API</h1>
        <p className="mt-1 text-sm text-fg-muted">
          Autenticação por cookie de sessão (painel) ou{' '}
          <code>Authorization: Bearer &lt;chave&gt;</code> (integrações). Especificação OpenAPI em{' '}
          <a href="/api/openapi.json" className="text-primary underline">
            /api/openapi.json
          </a>
          .
        </p>
      </div>

      <Card className="overflow-x-auto p-0" {...SCROLLABLE}>
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-fg-muted">
              <th className="px-3 py-2">Método</th>
              <th className="px-3 py-2">Caminho</th>
              <th className="px-3 py-2">Descrição</th>
              <th className="px-3 py-2">Permissão</th>
            </tr>
          </thead>
          <tbody>
            {ENDPOINTS.map((e) => (
              <tr key={`${e.method} ${e.path}`} className="border-b border-border last:border-0">
                <td className="px-3 py-2">
                  <Badge tone={METHOD_TONE[e.method]}>{e.method}</Badge>
                </td>
                <td className="px-3 py-2 font-mono text-xs">{e.path}</td>
                <td className="px-3 py-2">{e.summary}</td>
                <td className="px-3 py-2 text-xs text-fg-muted">{e.permission ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card>
        <CardTitle>Tipos de tarefa</CardTitle>
        <p className="mt-1 text-sm text-fg-muted">
          Lista fechada e validada no servidor (zod). Não existe execução de comando arbitrário.
        </p>
        <ul className="mt-3 space-y-3 text-sm">
          {TASK_TYPE_INFO.map((t) => (
            <li key={t.type}>
              <p>
                <code className="font-mono text-xs font-semibold">{t.type}</code>{' '}
                <Badge tone={t.idempotent ? 'success' : 'warning'}>
                  {t.idempotent ? 'idempotente' : 'não idempotente'}
                </Badge>
              </p>
              <p className="text-fg-muted">{t.description}</p>
              <pre
                className="mt-1 overflow-x-auto rounded-lg bg-surface-muted p-2 text-xs"
                {...SCROLLABLE}
              >
                {JSON.stringify(t.example)}
              </pre>
            </li>
          ))}
        </ul>
      </Card>

      <Card>
        <CardTitle>Permissões</CardTitle>
        <p className="mt-1 text-sm text-fg-muted">
          {PERMISSIONS.join(' · ')} — veja a matriz completa em Configurações.
        </p>
      </Card>
    </div>
  );
}
