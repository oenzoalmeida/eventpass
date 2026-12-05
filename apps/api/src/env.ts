import { z } from '@syncflow/shared';

const bool = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true')
  .optional();

const envSchema = z.object({
  API_PORT: z.coerce.number().int().positive().default(3333),
  API_HOST: z.string().default('127.0.0.1'),
  WEB_ORIGIN: z.string().url().default('http://localhost:5173'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /** Conexão PostgreSQL. Nunca comite a string real. */
  DATABASE_URL: z.string().min(1).default('postgres://syncflow:syncflow@localhost:5432/syncflow'),
  /** TLS para o Postgres. Padrão desligado (Postgres local/Compose); ligue em bancos gerenciados. */
  DATABASE_SSL: bool,
  /** Migrações automáticas na inicialização. Padrão: true fora de produção. */
  DB_AUTO_MIGRATE: bool,
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  SESSION_TTL_HOURS: z.coerce
    .number()
    .int()
    .positive()
    .max(24 * 30)
    .default(12),
  COOKIE_SECURE: bool,
  /** Pasta do frontend compilado servida pela API. Vazio desativa. */
  WEB_DIST: z.string().default(''),
  /**
   * Worker embutido sob demanda: o processo da API executa tarefas enquanto houver trabalho
   * e se desliga depois de um período ocioso. Pensado para hospedagens com um único processo
   * e banco que dorme por inatividade. Em produção com carga real, use processos worker separados.
   */
  EMBEDDED_WORKER: bool,
  EMBEDDED_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(2),
  EMBEDDED_WORKER_IDLE_SECONDS: z.coerce.number().int().min(5).max(3600).default(90),
  /**
   * Modo de demonstração pública: cria a organização de demonstração com contas públicas,
   * bloqueia alterações de senha, usuários e chaves de API, e apaga tarefas antigas.
   */
  DEMO_PUBLIC: bool,
  DEMO_PASSWORD: z.string().min(12).default('SyncFlow-Demo-2026'),
  DEMO_RETENTION_HOURS: z.coerce.number().int().min(1).max(720).default(6),
});

export type Env = Omit<
  z.infer<typeof envSchema>,
  'COOKIE_SECURE' | 'DATABASE_SSL' | 'EMBEDDED_WORKER' | 'DEMO_PUBLIC'
> & {
  COOKIE_SECURE: boolean;
  DATABASE_SSL: boolean;
  EMBEDDED_WORKER: boolean;
  DEMO_PUBLIC: boolean;
};

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Variáveis de ambiente inválidas: ${parsed.error.message}`);
  }
  const env = parsed.data;
  return {
    ...env,
    DATABASE_SSL: env.DATABASE_SSL ?? false,
    EMBEDDED_WORKER: env.EMBEDDED_WORKER ?? false,
    DEMO_PUBLIC: env.DEMO_PUBLIC ?? false,
    COOKIE_SECURE: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
    DB_AUTO_MIGRATE: env.DB_AUTO_MIGRATE ?? env.NODE_ENV !== 'production',
  };
}
