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
});

export type Env = Omit<z.infer<typeof envSchema>, 'COOKIE_SECURE' | 'DATABASE_SSL'> & {
  COOKIE_SECURE: boolean;
  DATABASE_SSL: boolean;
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
    COOKIE_SECURE: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
    DB_AUTO_MIGRATE: env.DB_AUTO_MIGRATE ?? env.NODE_ENV !== 'production',
  };
}
