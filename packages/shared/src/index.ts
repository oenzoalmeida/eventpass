import { z } from 'zod';

export { z };

/** Resposta do endpoint de saúde da API. */
export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.literal('syncflow-api'),
  version: z.string(),
  time: z.string().datetime(),
  database: z.enum(['ok', 'down']),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

/** Formato padrão de erro da API. */
export const apiErrorSchema = z.object({
  error: z.string(),
  message: z.string(),
  issues: z.record(z.string(), z.array(z.string())).optional(),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

// ---------------------------------------------------------------------------
// Autenticação e permissões
// ---------------------------------------------------------------------------

export const passwordSchema = z
  .string()
  .min(12, 'A senha precisa ter pelo menos 12 caracteres.')
  .max(256);

export const loginRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email('Informe um e-mail válido.').max(254),
  password: z.string().min(1, 'Informe a senha.').max(256),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const changePasswordRequestSchema = z.object({
  currentPassword: z.string().min(1, 'Informe a senha atual.').max(256),
  newPassword: passwordSchema,
});
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;

export const ROLES = ['owner', 'admin', 'operator', 'viewer'] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

export const PERMISSIONS = [
  'tasks:read',
  'tasks:write',
  'queues:write',
  'users:manage',
  'keys:manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Matriz de permissões por papel; usada pela API (autorização) e pela interface (exibição). */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: ['tasks:read', 'tasks:write', 'queues:write', 'users:manage', 'keys:manage'],
  admin: ['tasks:read', 'tasks:write', 'queues:write', 'users:manage', 'keys:manage'],
  operator: ['tasks:read', 'tasks:write'],
  viewer: ['tasks:read'],
};
export const can = (role: Role, permission: Permission) =>
  ROLE_PERMISSIONS[role].includes(permission);

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Proprietário',
  admin: 'Administrador',
  operator: 'Operador',
  viewer: 'Leitor',
};

export const userProfileSchema = z.object({
  id: z.number().int(),
  email: z.string().email(),
  name: z.string(),
  role: roleSchema,
  orgId: z.number().int(),
  orgName: z.string(),
  orgSlug: z.string(),
  orgIsDemo: z.boolean(),
  mustChangePassword: z.boolean(),
});
export type UserProfile = z.infer<typeof userProfileSchema>;

// ---------------------------------------------------------------------------
// Tipos de tarefa (lista fechada, sem execução arbitrária de código)
// ---------------------------------------------------------------------------

export const TASK_STATUSES = ['queued', 'running', 'succeeded', 'dead', 'cancelled'] as const;
export const taskStatusSchema = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  queued: 'Na fila',
  running: 'Executando',
  succeeded: 'Concluída',
  dead: 'Falha definitiva',
  cancelled: 'Cancelada',
};

/** Esquemas de payload por tipo. A API valida contra eles antes de gravar. */
export const TASK_TYPE_SCHEMAS = {
  'demo.echo': z.object({ message: z.string().min(1).max(500) }),
  'demo.sleep': z.object({ ms: z.number().int().min(0).max(60_000) }),
  'demo.cpu': z.object({
    iterations: z.number().int().min(1).max(5_000_000),
    seed: z.string().max(64).default('syncflow'),
  }),
  'demo.flaky': z.object({
    /** Falha enquanto a tentativa atual for menor ou igual a este valor. */
    failUntilAttempt: z.number().int().min(0).max(20).default(1),
    /** Falha permanente: não adianta tentar de novo. */
    permanent: z.boolean().default(false),
    message: z.string().max(200).default('falha simulada'),
  }),
  'demo.report': z.object({ windowMinutes: z.number().int().min(1).max(10_080).default(60) }),
  'demo.ledger.credit': z.object({
    account: z.string().min(1).max(64),
    amountCents: z.number().int().min(1).max(1_000_000),
    /** Chave de efeito: dois envios com a mesma chave aplicam o crédito uma vez. */
    effectKey: z.string().min(1).max(120),
    /** Pausa após aplicar o efeito e antes de concluir (usada nos experimentos de kill -9). */
    holdAfterMs: z.number().int().min(0).max(10_000).default(0),
  }),
  'demo.naive.credit': z.object({
    account: z.string().min(1).max(64),
    amountCents: z.number().int().min(1).max(1_000_000),
    /** Pausa após aplicar o efeito e antes de concluir (usada nos experimentos de kill -9). */
    holdAfterMs: z.number().int().min(0).max(10_000).default(0),
  }),
} as const;

export type TaskType = keyof typeof TASK_TYPE_SCHEMAS;
export const TASK_TYPES = Object.keys(TASK_TYPE_SCHEMAS) as TaskType[];

export interface TaskTypeInfo {
  type: TaskType;
  title: string;
  description: string;
  idempotent: boolean;
  example: Record<string, unknown>;
}

export const TASK_TYPE_INFO: TaskTypeInfo[] = [
  {
    type: 'demo.echo',
    title: 'Eco',
    description: 'Devolve a mensagem recebida. Tarefa mínima para medir o custo do escalonador.',
    idempotent: true,
    example: { message: 'olá, SyncFlow' },
  },
  {
    type: 'demo.sleep',
    title: 'Espera (E/S simulada)',
    description:
      'Aguarda o tempo informado, respeitando cancelamento e timeout. Simula trabalho dominado por E/S.',
    idempotent: true,
    example: { ms: 500 },
  },
  {
    type: 'demo.cpu',
    title: 'Carga de CPU',
    description:
      'Encadeia hashes SHA-256 pelo número de iterações informado. Simula trabalho dominado por CPU.',
    idempotent: true,
    example: { iterations: 200000, seed: 'syncflow' },
  },
  {
    type: 'demo.flaky',
    title: 'Falha controlada',
    description:
      'Falha nas primeiras tentativas (ou sempre, se permanente). Exercita retentativas, backoff e fila de falhas definitivas.',
    idempotent: true,
    example: { failUntilAttempt: 2, permanent: false, message: 'falha simulada' },
  },
  {
    type: 'demo.report',
    title: 'Relatório da organização',
    description: 'Agrega estatísticas das tarefas da própria organização em uma janela de tempo.',
    idempotent: true,
    example: { windowMinutes: 60 },
  },
  {
    type: 'demo.ledger.credit',
    title: 'Crédito idempotente',
    description:
      'Lança um crédito no livro demonstrativo usando chave de efeito única: reentregas não duplicam o lançamento.',
    idempotent: true,
    example: { account: 'conta-demo-1', amountCents: 2500, effectKey: 'pedido-1001' },
  },
  {
    type: 'demo.naive.credit',
    title: 'Crédito sem idempotência (didático)',
    description:
      'Lança o crédito sem chave de efeito. Existe para demonstrar que a entrega at-least-once duplica efeitos quando o handler não é idempotente.',
    idempotent: false,
    example: { account: 'conta-demo-1', amountCents: 2500 },
  },
];

// ---------------------------------------------------------------------------
// Tarefas, filas, workers
// ---------------------------------------------------------------------------

export const createTaskRequestSchema = z.object({
  queue: z.string().min(1).max(63),
  type: z.enum(TASK_TYPES as [TaskType, ...TaskType[]]),
  payload: z.record(z.string(), z.unknown()).default({}),
  priority: z.number().int().min(0).max(100).default(50),
  /** ISO 8601. Omitido = executar assim que possível. */
  runAt: z.string().datetime({ offset: true }).optional(),
  maxAttempts: z.number().int().min(1).max(20).optional(),
  timeoutSeconds: z.number().int().min(1).max(3600).optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
});
export type CreateTaskRequest = z.infer<typeof createTaskRequestSchema>;

export const taskSchema = z.object({
  id: z.number().int(),
  queue: z.string(),
  queueId: z.number().int(),
  type: z.string(),
  payload: z.unknown(),
  priority: z.number().int(),
  status: taskStatusSchema,
  runAt: z.string(),
  attempts: z.number().int(),
  maxAttempts: z.number().int(),
  timeoutSeconds: z.number().int(),
  idempotencyKey: z.string().nullable(),
  lockedBy: z.string().nullable(),
  leaseExpiresAt: z.string().nullable(),
  cancelRequested: z.boolean(),
  result: z.unknown().nullable(),
  lastError: z.string().nullable(),
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type Task = z.infer<typeof taskSchema>;

export const taskRunSchema = z.object({
  id: z.number().int(),
  attempt: z.number().int(),
  workerId: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  status: z.enum(['running', 'succeeded', 'failed', 'timed_out', 'abandoned', 'cancelled']),
  error: z.string().nullable(),
  durationMs: z.number().nullable(),
});
export type TaskRun = z.infer<typeof taskRunSchema>;

export const taskEventSchema = z.object({
  id: z.number().int(),
  ts: z.string(),
  kind: z.string(),
  actor: z.string(),
  data: z.unknown(),
});
export type TaskEvent = z.infer<typeof taskEventSchema>;

export const taskLogSchema = z.object({
  id: z.number().int(),
  ts: z.string(),
  attempt: z.number().int(),
  level: z.enum(['debug', 'info', 'warn', 'error']),
  message: z.string(),
  fields: z.unknown(),
});
export type TaskLog = z.infer<typeof taskLogSchema>;

export const queueSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  description: z.string(),
  concurrencyLimit: z.number().int().nullable(),
  paused: z.boolean(),
  defaultMaxAttempts: z.number().int(),
  defaultTimeoutSeconds: z.number().int(),
  counts: z.object({
    queued: z.number().int(),
    scheduled: z.number().int(),
    running: z.number().int(),
    succeeded: z.number().int(),
    dead: z.number().int(),
    cancelled: z.number().int(),
  }),
  oldestQueuedAgeSeconds: z.number().nullable(),
});
export type Queue = z.infer<typeof queueSchema>;

export const createQueueRequestSchema = z.object({
  name: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,62}$/, 'Use minúsculas, números, ponto, hífen ou sublinhado.'),
  description: z.string().max(200).default(''),
  concurrencyLimit: z.number().int().min(1).max(10_000).nullable().default(null),
  defaultMaxAttempts: z.number().int().min(1).max(20).default(5),
  defaultTimeoutSeconds: z.number().int().min(1).max(3600).default(60),
});
export type CreateQueueRequest = z.infer<typeof createQueueRequestSchema>;

export const updateQueueRequestSchema = z.object({
  description: z.string().max(200).optional(),
  concurrencyLimit: z.number().int().min(1).max(10_000).nullable().optional(),
  paused: z.boolean().optional(),
  defaultMaxAttempts: z.number().int().min(1).max(20).optional(),
  defaultTimeoutSeconds: z.number().int().min(1).max(3600).optional(),
});
export type UpdateQueueRequest = z.infer<typeof updateQueueRequestSchema>;

export const workerSchema = z.object({
  id: z.string(),
  hostname: z.string(),
  pid: z.number().int(),
  version: z.string(),
  concurrency: z.number().int(),
  status: z.enum(['active', 'draining', 'stopped', 'offline']),
  startedAt: z.string(),
  lastHeartbeatAt: z.string(),
  heartbeatAgeSeconds: z.number(),
  processedCount: z.number().int(),
  failedCount: z.number().int(),
  /** Tarefas em execução da organização do usuário neste worker. */
  runningTasks: z.array(z.object({ id: z.number().int(), type: z.string(), queue: z.string() })),
  /** Quantidade de tarefas em execução de outras organizações (sem detalhes). */
  runningOther: z.number().int(),
});
export type Worker = z.infer<typeof workerSchema>;

export const metricsOverviewSchema = z.object({
  windowMinutes: z.number().int(),
  generatedAt: z.string(),
  totals: z.object({
    queued: z.number().int(),
    scheduled: z.number().int(),
    running: z.number().int(),
    succeeded: z.number().int(),
    dead: z.number().int(),
    cancelled: z.number().int(),
  }),
  window: z.object({
    completed: z.number().int(),
    failedRuns: z.number().int(),
    timedOutRuns: z.number().int(),
    abandonedRuns: z.number().int(),
    successRate: z.number().nullable(),
    throughputPerMinute: z.number(),
    waitMs: z.object({
      p50: z.number().nullable(),
      p95: z.number().nullable(),
      p99: z.number().nullable(),
    }),
    runMs: z.object({
      p50: z.number().nullable(),
      p95: z.number().nullable(),
      p99: z.number().nullable(),
    }),
  }),
  series: z.array(
    z.object({
      t: z.string(),
      succeeded: z.number().int(),
      failed: z.number().int(),
      enqueued: z.number().int(),
    }),
  ),
  byType: z.array(
    z.object({
      type: z.string(),
      completed: z.number().int(),
      failedRuns: z.number().int(),
      runP95Ms: z.number().nullable(),
    }),
  ),
  workers: z.object({ active: z.number().int(), offline: z.number().int() }),
});
export type MetricsOverview = z.infer<typeof metricsOverviewSchema>;

export const failureSchema = z.object({
  runId: z.number().int(),
  taskId: z.number().int(),
  taskType: z.string(),
  queue: z.string(),
  attempt: z.number().int(),
  workerId: z.string(),
  status: z.string(),
  error: z.string().nullable(),
  finishedAt: z.string().nullable(),
  taskStatus: taskStatusSchema,
});
export type Failure = z.infer<typeof failureSchema>;

// ---------------------------------------------------------------------------
// Organização: usuários e chaves de API
// ---------------------------------------------------------------------------

export const orgUserSchema = z.object({
  id: z.number().int(),
  email: z.string().email(),
  name: z.string(),
  role: roleSchema,
  disabled: z.boolean(),
  createdAt: z.string(),
});
export type OrgUser = z.infer<typeof orgUserSchema>;

export const createUserRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  name: z.string().trim().min(1).max(100),
  role: roleSchema.exclude(['owner']),
  temporaryPassword: passwordSchema,
});
export type CreateUserRequest = z.infer<typeof createUserRequestSchema>;

export const updateUserRequestSchema = z.object({
  role: roleSchema.exclude(['owner']).optional(),
  disabled: z.boolean().optional(),
});
export type UpdateUserRequest = z.infer<typeof updateUserRequestSchema>;

export const apiKeySchema = z.object({
  id: z.number().int(),
  name: z.string(),
  prefix: z.string(),
  role: z.enum(['operator', 'viewer']),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
});
export type ApiKey = z.infer<typeof apiKeySchema>;

export const createApiKeyRequestSchema = z.object({
  name: z.string().trim().min(1).max(80),
  role: z.enum(['operator', 'viewer']).default('operator'),
});
export type CreateApiKeyRequest = z.infer<typeof createApiKeyRequestSchema>;
