import {
  apiErrorSchema,
  apiKeySchema,
  failureSchema,
  healthResponseSchema,
  metricsOverviewSchema,
  orgUserSchema,
  queueSchema,
  taskLogSchema,
  taskRunSchema,
  taskEventSchema,
  taskSchema,
  userProfileSchema,
  workerSchema,
  TASK_TYPE_INFO,
  type ApiKey,
  type ChangePasswordRequest,
  type CreateApiKeyRequest,
  type CreateQueueRequest,
  type CreateTaskRequest,
  type CreateUserRequest,
  type Failure,
  type HealthResponse,
  type LoginRequest,
  type MetricsOverview,
  type OrgUser,
  type Queue,
  type Task,
  type TaskEvent,
  type TaskLog,
  type TaskRun,
  type TaskStatus,
  type TaskTypeInfo,
  type UpdateQueueRequest,
  type UpdateUserRequest,
  type UserProfile,
  type Worker,
  z,
} from '@syncflow/shared';

export class ApiRequestError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public issues?: Record<string, string[]>,
  ) {
    super(message);
  }
}

async function request<T>(
  path: string,
  schema: z.ZodType<T> | null,
  init?: RequestInit,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      credentials: 'same-origin',
      ...init,
      headers: init?.body ? { 'content-type': 'application/json', ...init.headers } : init?.headers,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiRequestError(0, 'network_error', 'Sem conexão com o servidor. Tente novamente.');
  }
  if (!res.ok) {
    const body = apiErrorSchema.safeParse(await res.json().catch(() => null));
    throw new ApiRequestError(
      res.status,
      body.success ? body.data.error : 'unknown',
      body.success ? body.data.message : `Erro inesperado (${res.status}).`,
      body.success ? body.data.issues : undefined,
    );
  }
  if (res.status === 204) return undefined as T;
  return schema ? schema.parse(await res.json()) : (undefined as T);
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  body: body === undefined ? undefined : JSON.stringify(body),
});

export interface TaskListFilter {
  status?: TaskStatus | 'scheduled';
  queue?: string;
  type?: string;
  q?: string;
  before?: number;
  limit?: number;
}

function qs(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params))
    if (v !== undefined && v !== '') sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export const api = {
  health: () => request('/api/health', healthResponseSchema),

  // Sessão
  login: (data: LoginRequest) =>
    request('/api/auth/login', z.object({ user: userProfileSchema }), json('POST', data)).then(
      (r) => r.user,
    ),
  logout: () => request('/api/auth/logout', null, json('POST')),
  me: () => request('/api/auth/me', z.object({ user: userProfileSchema })).then((r) => r.user),
  changePassword: (data: ChangePasswordRequest) =>
    request(
      '/api/auth/change-password',
      z.object({ user: userProfileSchema }),
      json('POST', data),
    ).then((r) => r.user),

  // Tarefas
  taskTypes: (): Promise<TaskTypeInfo[]> =>
    request('/api/task-types', z.object({ types: z.array(z.any()) })).then(
      (r) => r.types as TaskTypeInfo[],
    ),
  tasks: (filter: TaskListFilter = {}) =>
    request(
      `/api/tasks${qs({ status: filter.status, queue: filter.queue, type: filter.type, q: filter.q, before: filter.before, limit: filter.limit })}`,
      z.object({ tasks: z.array(taskSchema), nextBefore: z.number().nullable() }),
    ),
  task: (id: number) =>
    request(
      `/api/tasks/${id}`,
      z.object({
        task: taskSchema,
        runs: z.array(taskRunSchema),
        events: z.array(taskEventSchema),
      }),
    ),
  taskLogs: (id: number) =>
    request(`/api/tasks/${id}/logs`, z.object({ logs: z.array(taskLogSchema) })),
  createTask: (data: CreateTaskRequest) =>
    request(
      '/api/tasks',
      z.object({ task: taskSchema, deduplicated: z.boolean() }),
      json('POST', data),
    ),
  cancelTask: (id: number) =>
    request(`/api/tasks/${id}/cancel`, z.object({ result: z.string() }), json('POST')),
  retryTasks: (ids: number[]) =>
    request(
      '/api/tasks/retry',
      z.object({ requeued: z.array(z.number()), skipped: z.array(z.number()) }),
      json('POST', { ids }),
    ),
  failures: () => request('/api/failures', z.object({ failures: z.array(failureSchema) })),

  // Filas
  queues: () =>
    request('/api/queues', z.object({ queues: z.array(queueSchema) })).then((r) => r.queues),
  createQueue: (data: CreateQueueRequest) =>
    request('/api/queues', z.object({ queue: queueSchema }), json('POST', data)),
  updateQueue: (id: number, data: UpdateQueueRequest) =>
    request(`/api/queues/${id}`, z.object({ queue: queueSchema }), json('PATCH', data)),

  // Workers e métricas
  workers: () =>
    request('/api/workers', z.object({ workers: z.array(workerSchema) })).then((r) => r.workers),
  metricsOverview: (window = 60) =>
    request(`/api/metrics/overview${qs({ window })}`, metricsOverviewSchema),

  // Organização
  orgUsers: () =>
    request('/api/org/users', z.object({ users: z.array(orgUserSchema) })).then((r) => r.users),
  createUser: (data: CreateUserRequest) =>
    request('/api/org/users', z.object({ id: z.number() }), json('POST', data)),
  updateUser: (id: number, data: UpdateUserRequest) =>
    request(`/api/org/users/${id}`, z.object({ ok: z.boolean() }), json('PATCH', data)),
  apiKeys: () =>
    request('/api/org/api-keys', z.object({ keys: z.array(apiKeySchema) })).then((r) => r.keys),
  createApiKey: (data: CreateApiKeyRequest) =>
    request(
      '/api/org/api-keys',
      z.object({ id: z.number(), prefix: z.string(), secret: z.string() }),
      json('POST', data),
    ),
  revokeApiKey: (id: number) => request(`/api/org/api-keys/${id}`, null, { method: 'DELETE' }),
};

export type {
  Queue,
  Task,
  TaskLog,
  TaskRun,
  TaskEvent,
  Worker,
  MetricsOverview,
  Failure,
  OrgUser,
  ApiKey,
  UserProfile,
  HealthResponse,
};
export { TASK_TYPE_INFO };
