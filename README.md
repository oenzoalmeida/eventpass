# SyncFlow

Plataforma distribuída de processamento de tarefas. Node, TypeScript, React e **Postgres como única infraestrutura de fila** (`FOR UPDATE SKIP LOCKED`; sem Redis nem RabbitMQ).

**Demonstração online:** https://syncflow-demo-oe-bzgygpc9h0hub0h5.brazilsouth-01.azurewebsites.net

Contas públicas de demonstração (também na tela de login): `operador@demo.test` (cria e cancela tarefas) e `leitor@demo.test` (somente leitura). Senha: `SyncFlow-Demo-2026`. Não use dados reais. Troca de senha, usuários e chaves de API ficam desativados na demonstração, e as tarefas são apagadas após 6 horas.

A demonstração roda no Azure App Service (camada de entrada, 1 GB de memória, sem processo sempre ativo) com Postgres no Neon. A primeira requisição depois de um período parado pode demorar. Detalhes e limites: `docs/syncflow/hospedagem.md`.

![Visão geral](docs/syncflow/screenshots/desktop-visao-geral.png)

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

Dados de demonstração (organização marcada como demo, nomes de exemplo, executados por um worker real): `npm run db:seed`.

### Docker Compose

```bash
docker compose up --build --scale worker=4
```

Sobe Postgres 16, migração, API com painel (`http://localhost:3333`) e workers escaláveis. A validação funcional roda no job `compose` do GitHub Actions. Veja `docs/syncflow/limitacoes.md`.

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
| `docs/syncflow/hospedagem.md`          | Hospedagem da demonstração e limites                   |
| `docs/syncflow/runbook-recuperacao.md` | Operação e recuperação                                 |
| `docs/syncflow/limitacoes.md`          | Limites conhecidos                                     |

Capturas reais (desktop 1440x900 e mobile 390x844, dados de demonstração, app publicado): `docs/syncflow/screenshots/`. Gere de novo com `scripts/screenshots.mjs`.

## Licença

MIT. Veja `LICENSE`.
