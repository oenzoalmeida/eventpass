# Arquitetura do SyncFlow

## Visão geral

```
 Painel React ──HTTP──▶ API Fastify ──SQL──▶ Postgres ◀──SQL── Worker (N processos)
                          │ sessão/chave de API              claim · heartbeat · reaper
                          └ RBAC · isolamento por org
```

- **Postgres é a fila.** Uma tarefa é uma linha em `tasks`. Não há broker separado.
- **API** (`apps/api`): rotas de tarefas, filas, workers, métricas, organização, autenticação, saúde e OpenAPI. Serve também o painel compilado.
- **Worker** (`apps/api/src/worker`): processo independente. Cada processo roda vários handlers em paralelo (`WORKER_CONCURRENCY`) e pode ser replicado.
- **Painel** (`apps/web`): visão geral, tarefas, execuções, filas, workers, falhas, desempenho, configurações e documentação da API.
- **Compartilhado** (`packages/shared`): schemas zod dos payloads, papéis e permissões.

## Modelo de dados (migração `001_core.sql`)

`organizations`, `users`, `sessions`, `api_keys`, `queues`, `tasks`, `task_runs`, `task_events`, `task_logs`, `workers`, `demo_ledger` e controle de migrações. Toda linha de negócio carrega `org_id`; as consultas da API filtram sempre por ele.

## Ciclo de vida da tarefa

`queued → running → succeeded | queued (retentativa com backoff) | dead (DLQ) | cancelled`

1. **Enfileirar.** Valida o payload com zod. Com `idempotencyKey`, repetir o envio devolve a mesma tarefa.
2. **Claim.** Um único comando SQL escolhe a tarefa elegível (prioridade, `run_at`, id), trava a linha com `FOR UPDATE SKIP LOCKED`, marca `running`, incrementa tentativas, define o lease, abre `task_runs` e grava o evento. Filas com limite de concorrência usam um advisory lock por fila para contar as execuções com segurança.
3. **Execução.** O handler recebe um `AbortSignal` (timeout e cancelamento). O worker renova o lease por heartbeat.
4. **Conclusão ou falha.** A conclusão exige que o worker ainda seja o dono do lease e da tentativa (fencing): quem perdeu o lease não consegue concluir. Falha retentável volta à fila com backoff exponencial e jitter; esgotadas as tentativas ou em falha permanente, a tarefa vai para `dead`.
5. **Reaper.** Cada worker varre periodicamente tarefas `running` com lease vencido (worker morto ou travado) e as devolve à fila ou à DLQ, marcando a execução como abandonada ou com timeout.
6. **Reprocessamento.** Tarefas `dead` voltam à fila por ação explícita (API ou painel), com evento de auditoria.

## Papéis

`owner` e `admin` gerenciam usuários e chaves; `operator` cria, cancela e reprocessa tarefas; `viewer` só lê. Chaves de API têm papel `operator` ou `viewer`.

## Configuração

Variáveis em `.env.example`. Banco: `DATABASE_URL`. Worker: `WORKER_CONCURRENCY`, `WORKER_POLL_MS`, `WORKER_HEARTBEAT_MS`, `WORKER_LEASE_SECONDS`, `WORKER_REAP_MS`.
