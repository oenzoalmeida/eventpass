# SyncFlow

Plataforma distribuída de processamento de tarefas, derivada do EventPass. Node, TypeScript, React e **Postgres como única infraestrutura de fila** (`FOR UPDATE SKIP LOCKED`; sem Redis nem RabbitMQ).

> Estado: auditado e mesclado (PR #38, 04/12/2026). Disponibilização inicial pelo GitHub, Docker Compose e documentação, **sem hospedagem online**. Este repositório foi renomeado de `eventpass` para `syncflow` (mesmo repositório: ID, histórico e data de criação preservados). O app EventPass publicado na AWS não foi alterado. O código original está preservado na branch `preserve/eventpass-original-fb497a8` (SHA `fb497a8f88261a2a21852c51a4a9ecdff8947984`).

## O que existe

Tarefas com filas e prioridades, agendamento, workers em múltiplos processos, limite de concorrência por fila, chave de idempotência, retentativas com backoff exponencial, timeout, heartbeat com lease, recuperação de tarefas abandonadas, fila de falhas (DLQ), reprocessamento controlado, cancelamento, histórico de execuções, logs estruturados, usuários com papéis (proprietário, admin, operador, leitor), isolamento por organização, chaves de API, API documentada (OpenAPI em `/api/openapi.json`) e painel responsivo.

Só existem **tipos de tarefa predefinidos e seguros** (`demo.echo`, `demo.sleep`, `demo.cpu`, `demo.flaky`, `demo.report`, `demo.ledger.credit`, `demo.naive.credit`). Nenhum comando ou código arbitrário é executado.

Garantia de entrega: **pelo menos uma vez** (at-least-once). Não afirmamos exactly-once. A idempotência do efeito depende do handler; veja `docs/syncflow/academico.md`.

## Rodar localmente

Requisitos: Node 22 e um Postgres descartável.

```bash
cp .env.example .env            # ajuste DATABASE_URL
npm ci
npm run db:migrate
ADMIN_EMAIL=voce@exemplo.com ADMIN_PASSWORD='uma-senha-longa-123' npm run admin:create
npm run dev                      # API + painel
npm run worker -w @syncflow/api  # em outro terminal; rode quantos quiser
```

Dados de demonstração (organização marcada como demo, nomes claramente fictícios, executados por um worker real): `npm run db:seed`.

### Docker Compose

```bash
docker compose up --build --scale worker=4
```

Sobe Postgres 16, migração, API com painel (`http://localhost:3333`) e workers escaláveis. **Não foi executado no ambiente de desenvolvimento** (sem Docker); a validação funcional fica a cargo do job `compose` do GitHub Actions. Veja `docs/syncflow/limitacoes.md`.

## Testes e experimentos

```bash
npm test            # unitários e web
npm run test:pg     # integração com Postgres real (inclui kill -9)
npm run bench -w @syncflow/api -- e1|e2io|e2cpu|e3
```

Resultados, método e limites: `docs/syncflow/experimentos.md`.

## Documentação

| Documento                              | Assunto                                                |
| -------------------------------------- | ------------------------------------------------------ |
| `docs/syncflow/arquitetura.md`         | Componentes, modelo de dados, fluxo da tarefa          |
| `docs/syncflow/academico.md`           | Concorrência, transações, at-least-once, idempotência  |
| `docs/syncflow/experimentos.md`        | Experimentos reproduzíveis e resultados reais          |
| `docs/syncflow/seguranca.md`           | Autenticação, papéis, isolamento, superfície de ataque |
| `docs/syncflow/hospedagem-gratuita.md` | Avaliação de hospedagem gratuita                       |
| `docs/syncflow/runbook-recuperacao.md` | Operação e recuperação                                 |
| `docs/syncflow/limitacoes.md`          | Limites conhecidos                                     |

Capturas reais (desktop 1440x900 e mobile 390x844, dados fictícios): `docs/syncflow/screenshots/`. Gere de novo com `scripts/screenshots.mjs`.

## Custo

R$ 0,00. Nenhum serviço pago, cartão ou hospedagem foi usado.
