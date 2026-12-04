import {
  TASK_TYPE_INFO,
  TASK_TYPE_SCHEMAS,
  createApiKeyRequestSchema,
  createQueueRequestSchema,
  createTaskRequestSchema,
  createUserRequestSchema,
  loginRequestSchema,
  updateQueueRequestSchema,
  updateUserRequestSchema,
  z,
} from '@syncflow/shared';

type Method = 'get' | 'post' | 'patch' | 'delete';
interface Op {
  method: Method;
  path: string;
  summary: string;
  permission?: string;
  body?: z.ZodType;
  query?: Array<{ name: string; description: string }>;
  responses?: string;
}

const OPS: Op[] = [
  {
    method: 'post',
    path: '/api/auth/login',
    summary: 'Login com e-mail e senha (cria o cookie de sessão).',
    body: loginRequestSchema,
  },
  {
    method: 'get',
    path: '/api/tasks',
    summary: 'Lista tarefas da organização, da mais nova para a mais antiga.',
    permission: 'tasks:read',
    query: [
      {
        name: 'status',
        description: 'queued | scheduled | running | succeeded | dead | cancelled',
      },
      { name: 'queue', description: 'Nome da fila.' },
      { name: 'type', description: 'Tipo da tarefa.' },
      { name: 'q', description: 'Id exato ou texto (tipo, chave de idempotência, erro).' },
      { name: 'limit', description: '1 a 100 (padrão 50).' },
      { name: 'before', description: 'Paginação: tarefas com id menor que este.' },
    ],
  },
  {
    method: 'post',
    path: '/api/tasks',
    summary: 'Enfileira uma tarefa. Com idempotencyKey repetida devolve a tarefa existente (200).',
    permission: 'tasks:write',
    body: createTaskRequestSchema,
  },
  {
    method: 'get',
    path: '/api/tasks/{id}',
    summary: 'Detalhe: tarefa, execuções (tentativas) e eventos.',
    permission: 'tasks:read',
  },
  {
    method: 'get',
    path: '/api/tasks/{id}/logs',
    summary: 'Logs estruturados das execuções.',
    permission: 'tasks:read',
  },
  {
    method: 'post',
    path: '/api/tasks/{id}/cancel',
    summary: 'Cancela. Na fila: imediato. Executando: o worker aborta no próximo heartbeat.',
    permission: 'tasks:write',
  },
  {
    method: 'post',
    path: '/api/tasks/retry',
    summary: 'Reprocessa até 100 tarefas em falha definitiva ou canceladas.',
    permission: 'tasks:write',
    body: z.object({ ids: z.array(z.number().int()).min(1).max(100) }),
  },
  {
    method: 'get',
    path: '/api/task-types',
    summary: 'Tipos de tarefa disponíveis (lista fechada).',
    permission: 'tasks:read',
  },
  {
    method: 'get',
    path: '/api/failures',
    summary: 'Histórico das últimas execuções que falharam.',
    permission: 'tasks:read',
  },
  {
    method: 'get',
    path: '/api/queues',
    summary: 'Filas com contagens por estado.',
    permission: 'tasks:read',
  },
  {
    method: 'post',
    path: '/api/queues',
    summary: 'Cria uma fila.',
    permission: 'queues:write',
    body: createQueueRequestSchema,
  },
  {
    method: 'patch',
    path: '/api/queues/{id}',
    summary: 'Pausa/retoma ou ajusta limites da fila.',
    permission: 'queues:write',
    body: updateQueueRequestSchema,
  },
  {
    method: 'get',
    path: '/api/workers',
    summary: 'Workers, heartbeat e tarefas em execução.',
    permission: 'tasks:read',
  },
  {
    method: 'get',
    path: '/api/metrics/overview',
    summary: 'Indicadores: vazão, latências (p50/p95/p99), séries e falhas.',
    permission: 'tasks:read',
    query: [{ name: 'window', description: 'Janela em minutos (5 a 10080, padrão 60).' }],
  },
  {
    method: 'get',
    path: '/api/org/users',
    summary: 'Usuários da organização.',
    permission: 'users:manage',
  },
  {
    method: 'post',
    path: '/api/org/users',
    summary: 'Cria usuário com senha temporária.',
    permission: 'users:manage',
    body: createUserRequestSchema,
  },
  {
    method: 'patch',
    path: '/api/org/users/{id}',
    summary: 'Altera papel ou desativa usuário.',
    permission: 'users:manage',
    body: updateUserRequestSchema,
  },
  {
    method: 'get',
    path: '/api/org/api-keys',
    summary: 'Chaves de API (sem segredo).',
    permission: 'keys:manage',
  },
  {
    method: 'post',
    path: '/api/org/api-keys',
    summary: 'Cria chave de API. O segredo aparece uma única vez.',
    permission: 'keys:manage',
    body: createApiKeyRequestSchema,
  },
  {
    method: 'delete',
    path: '/api/org/api-keys/{id}',
    summary: 'Revoga uma chave.',
    permission: 'keys:manage',
  },
  { method: 'get', path: '/api/health', summary: 'Saúde da API e do banco.' },
];

/** Documento OpenAPI 3.1 gerado dos mesmos esquemas zod usados na validação. */
export function buildOpenApi(version: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of OPS) {
    const parameters = [
      ...(op.path.includes('{id}')
        ? [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }]
        : []),
      ...(op.query ?? []).map((q) => ({
        name: q.name,
        in: 'query',
        required: false,
        description: q.description,
        schema: { type: 'string' },
      })),
    ];
    (paths[op.path] ??= {})[op.method] = {
      summary: op.summary,
      ...(op.permission ? { description: `Permissão necessária: \`${op.permission}\`.` } : {}),
      ...(parameters.length ? { parameters } : {}),
      ...(op.body
        ? {
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: z.toJSONSchema(op.body, { io: 'input', unrepresentable: 'any' }),
                },
              },
            },
          }
        : {}),
      security: op.permission ? [{ sessionCookie: [] }, { apiKey: [] }] : [],
      responses: {
        '200': { description: 'Sucesso' },
        '400': { description: 'Dados inválidos' },
        '401': { description: 'Não autenticado' },
        '403': { description: 'Sem permissão' },
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'SyncFlow API',
      version,
      description:
        'Plataforma de processamento distribuído de tarefas. Entrega at-least-once: use idempotencyKey ao enfileirar e efeitos idempotentes nos handlers.',
    },
    servers: [{ url: '/' }],
    components: {
      securitySchemes: {
        sessionCookie: { type: 'apiKey', in: 'cookie', name: 'sf_session' },
        apiKey: {
          type: 'http',
          scheme: 'bearer',
          description: 'Chave de API criada em Configurações (sf_…).',
        },
      },
      schemas: Object.fromEntries(
        Object.entries(TASK_TYPE_SCHEMAS).map(([type, schema]) => [
          `payload:${type}`,
          z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }),
        ]),
      ),
    },
    'x-task-types': TASK_TYPE_INFO,
    paths,
  };
}
