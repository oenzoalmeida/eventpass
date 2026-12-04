-- SyncFlow: esquema inicial (PostgreSQL 14+).
-- Todos os dados de negócio carregam org_id; chaves estrangeiras compostas
-- (org_id, id) impedem, no próprio banco, que uma linha de uma organização
-- referencie uma fila ou tarefa de outra.

CREATE TABLE organizations (
  id         BIGSERIAL PRIMARY KEY,
  slug       TEXT        NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,38}$'),
  name       TEXT        NOT NULL,
  is_demo    BOOLEAN     NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id                   BIGSERIAL PRIMARY KEY,
  org_id               BIGINT      NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email                TEXT        NOT NULL UNIQUE,
  name                 TEXT        NOT NULL,
  password_hash        TEXT        NOT NULL,
  role                 TEXT        NOT NULL CHECK (role IN ('owner', 'admin', 'operator', 'viewer')),
  must_change_password BOOLEAN     NOT NULL DEFAULT FALSE,
  disabled             BOOLEAN     NOT NULL DEFAULT FALSE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX users_org_idx ON users(org_id);

-- Só o hash SHA-256 do token é guardado; o token vive apenas no cookie.
CREATE TABLE sessions (
  id         BIGSERIAL PRIMARY KEY,
  token_hash TEXT        NOT NULL UNIQUE,
  user_id    BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

-- Chaves de API para sistemas que enfileiram tarefas. Só o hash é guardado.
CREATE TABLE api_keys (
  id           BIGSERIAL PRIMARY KEY,
  org_id       BIGINT      NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name         TEXT        NOT NULL,
  prefix       TEXT        NOT NULL,
  key_hash     TEXT        NOT NULL UNIQUE,
  role         TEXT        NOT NULL CHECK (role IN ('operator', 'viewer')),
  created_by   BIGINT      REFERENCES users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ
);
CREATE INDEX api_keys_org_idx ON api_keys(org_id);

CREATE TABLE queues (
  id                      BIGSERIAL PRIMARY KEY,
  org_id                  BIGINT      NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name                    TEXT        NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9._-]{0,62}$'),
  description             TEXT        NOT NULL DEFAULT '',
  -- NULL = sem limite. Limite de tarefas simultâneas na fila, somando todos os workers.
  concurrency_limit       INTEGER     CHECK (concurrency_limit IS NULL OR concurrency_limit > 0),
  paused                  BOOLEAN     NOT NULL DEFAULT FALSE,
  default_max_attempts    INTEGER     NOT NULL DEFAULT 5 CHECK (default_max_attempts BETWEEN 1 AND 20),
  default_timeout_seconds INTEGER     NOT NULL DEFAULT 60 CHECK (default_timeout_seconds BETWEEN 1 AND 3600),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, name),
  UNIQUE (org_id, id)
);

-- Estados: queued (inclui agendada e aguardando retentativa), running,
-- succeeded, dead (falha definitiva) e cancelled.
CREATE TABLE tasks (
  id               BIGSERIAL PRIMARY KEY,
  org_id           BIGINT      NOT NULL,
  queue_id         BIGINT      NOT NULL,
  type             TEXT        NOT NULL,
  payload          JSONB       NOT NULL DEFAULT '{}'::jsonb,
  priority         INTEGER     NOT NULL DEFAULT 50 CHECK (priority BETWEEN 0 AND 100),
  status           TEXT        NOT NULL DEFAULT 'queued'
                   CHECK (status IN ('queued', 'running', 'succeeded', 'dead', 'cancelled')),
  run_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempts         INTEGER     NOT NULL DEFAULT 0,
  max_attempts     INTEGER     NOT NULL CHECK (max_attempts BETWEEN 1 AND 20),
  timeout_seconds  INTEGER     NOT NULL CHECK (timeout_seconds BETWEEN 1 AND 3600),
  idempotency_key  TEXT        CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 1 AND 200),
  locked_by        TEXT,
  locked_at        TIMESTAMPTZ,
  lease_expires_at TIMESTAMPTZ,
  cancel_requested BOOLEAN     NOT NULL DEFAULT FALSE,
  result           JSONB,
  last_error       TEXT,
  created_by       TEXT        NOT NULL DEFAULT 'system',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at      TIMESTAMPTZ,
  FOREIGN KEY (org_id, queue_id) REFERENCES queues(org_id, id) ON DELETE CASCADE,
  UNIQUE (org_id, id),
  -- Idempotência de enfileiramento: a mesma chave na mesma organização vale uma única tarefa.
  UNIQUE (org_id, idempotency_key),
  -- Consistência: estado "running" exige dono e lease.
  CHECK (status <> 'running' OR (locked_by IS NOT NULL AND lease_expires_at IS NOT NULL))
);
-- Índice de reivindicação: só linhas elegíveis, na ordem de escalonamento.
CREATE INDEX tasks_claim_idx ON tasks (priority DESC, run_at, id) WHERE status = 'queued';
CREATE INDEX tasks_running_idx ON tasks (lease_expires_at) WHERE status = 'running';
CREATE INDEX tasks_running_queue_idx ON tasks (queue_id) WHERE status = 'running';
CREATE INDEX tasks_org_status_idx ON tasks (org_id, status, created_at DESC);
CREATE INDEX tasks_org_created_idx ON tasks (org_id, created_at DESC);

CREATE TABLE task_runs (
  id          BIGSERIAL PRIMARY KEY,
  org_id      BIGINT      NOT NULL,
  task_id     BIGINT      NOT NULL,
  attempt     INTEGER     NOT NULL,
  worker_id   TEXT        NOT NULL,
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  -- running | succeeded | failed | timed_out | abandoned | cancelled
  status      TEXT        NOT NULL DEFAULT 'running'
              CHECK (status IN ('running', 'succeeded', 'failed', 'timed_out', 'abandoned', 'cancelled')),
  error       TEXT,
  wait_ms     INTEGER,
  duration_ms INTEGER,
  result      JSONB,
  FOREIGN KEY (org_id, task_id) REFERENCES tasks(org_id, id) ON DELETE CASCADE
);
CREATE INDEX task_runs_task_idx ON task_runs (task_id, id);
CREATE INDEX task_runs_org_finished_idx ON task_runs (org_id, finished_at DESC) WHERE finished_at IS NOT NULL;

CREATE TABLE task_logs (
  id      BIGSERIAL PRIMARY KEY,
  org_id  BIGINT      NOT NULL,
  task_id BIGINT      NOT NULL,
  attempt INTEGER     NOT NULL,
  ts      TIMESTAMPTZ NOT NULL DEFAULT now(),
  level   TEXT        NOT NULL CHECK (level IN ('debug', 'info', 'warn', 'error')),
  message TEXT        NOT NULL,
  fields  JSONB       NOT NULL DEFAULT '{}'::jsonb,
  FOREIGN KEY (org_id, task_id) REFERENCES tasks(org_id, id) ON DELETE CASCADE
);
CREATE INDEX task_logs_task_idx ON task_logs (task_id, id);

-- Histórico de transições de estado (auditável).
CREATE TABLE task_events (
  id      BIGSERIAL PRIMARY KEY,
  org_id  BIGINT      NOT NULL,
  task_id BIGINT      NOT NULL,
  ts      TIMESTAMPTZ NOT NULL DEFAULT now(),
  kind    TEXT        NOT NULL,
  actor   TEXT        NOT NULL,
  data    JSONB       NOT NULL DEFAULT '{}'::jsonb,
  FOREIGN KEY (org_id, task_id) REFERENCES tasks(org_id, id) ON DELETE CASCADE
);
CREATE INDEX task_events_task_idx ON task_events (task_id, id);

-- Workers são infraestrutura compartilhada: não pertencem a uma organização.
CREATE TABLE workers (
  id                TEXT        PRIMARY KEY,
  hostname          TEXT        NOT NULL,
  pid               INTEGER     NOT NULL,
  version           TEXT        NOT NULL,
  concurrency       INTEGER     NOT NULL,
  status            TEXT        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'draining', 'stopped', 'offline')),
  started_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  stopped_at        TIMESTAMPTZ,
  processed_count   INTEGER     NOT NULL DEFAULT 0,
  failed_count      INTEGER     NOT NULL DEFAULT 0
);

-- Livro de efeitos dos tipos demonstrativos de tarefa. A chave de efeito única
-- (parcial) é o que torna "demo.ledger.credit" idempotente sob entrega at-least-once;
-- "demo.naive.credit" grava sem chave e por isso duplica em reentrega.
CREATE TABLE demo_ledger (
  id           BIGSERIAL PRIMARY KEY,
  org_id       BIGINT      NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  effect_key   TEXT,
  account      TEXT        NOT NULL,
  amount_cents BIGINT      NOT NULL,
  task_id      BIGINT      NOT NULL,
  attempt      INTEGER     NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX demo_ledger_effect_idx ON demo_ledger (org_id, effect_key) WHERE effect_key IS NOT NULL;
