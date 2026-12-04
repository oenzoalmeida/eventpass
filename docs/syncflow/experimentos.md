# Experimentos reproduzíveis

Script: `apps/api/src/bench/bench.ts`. Resultados brutos em `docs/syncflow/bench/*.json` (com ambiente e data). Todos usam Postgres real; nada de banco simulado.

## Ambiente

Linux 6.1, Node 22, **2 vCPUs**, ~2 GB de RAM, Xeon virtualizado. Postgres embutido (pacote `embedded-postgres`) na mesma máquina, sem rede. **Banco, workers e gerador de carga disputam as mesmas 2 CPUs.** Data: 2026-12-04.

## Como reproduzir

```bash
npm run db:migrate
DATABASE_URL=postgres://… npm run bench -w @syncflow/api -- e1 --out e1.json
```

Use um banco **descartável**: o script limpa as tabelas.

## E1. Corrida de estratégias de claim

2000 tarefas, 8 consumidores concorrentes, 3 repetições por estratégia.

| Estratégia                | Claims duplicados por repetição | Tarefas/s (média ± dp) |
| ------------------------- | ------------------------------- | ---------------------- |
| Ingênua (SELECT + UPDATE) | 7220, 7128, 7195                | 996 ± 78               |
| `FOR UPDATE`              | 0, 0, 0                         | 1613 ± 110             |
| `FOR UPDATE SKIP LOCKED`  | 0, 0, 0                         | 2022 ± 143             |

A variante ingênua entrega as mesmas tarefas a vários consumidores (centenas de vezes cada). A coluna de claims duplicados mostra o número de entregas além da primeira. A variante `SKIP LOCKED` é a do sistema real (`claim()`), com todo o trabalho de registro; as outras duas são consultas mínimas, então a comparação de vazão **favorece** as alternativas, e mesmo assim `SKIP LOCKED` foi mais rápida. Limite: 8 consumidores em 2 CPUs.

## E2. Escalabilidade com 1, 2 e 4 processos worker

2 repetições por configuração; tempo do enfileiramento até todas as tarefas `succeeded`.

Tarefas de E/S (`demo.sleep`, 50 ms, 8 simultâneas por processo):

| Volume | 1 worker      | 2 workers     | 4 workers     |
| ------ | ------------- | ------------- | ------------- |
| 300    | 134 tarefas/s | 251 tarefas/s | 377 tarefas/s |
| 1200   | 142 tarefas/s | 265 tarefas/s | 426 tarefas/s |

Tarefas de CPU (`demo.cpu`, 20 000 iterações de SHA-256, 2 simultâneas por processo):

| Volume | 1 worker     | 2 workers    | 4 workers    |
| ------ | ------------ | ------------ | ------------ |
| 100    | 35 tarefas/s | 70 tarefas/s | 65 tarefas/s |
| 300    | 36 tarefas/s | 73 tarefas/s | 69 tarefas/s |

Leitura: trabalho de E/S escala de forma sublinear até 4 processos (1,9x com 2, cerca de 3x com 4 em 1200 tarefas). Trabalho de CPU dobra de 1 para 2 processos e **não melhora com 4**, porque a máquina tem 2 vCPUs. O resultado de 4 workers em CPU é limite do ambiente, não do sistema. Desvios-padrão e mínimos/máximos estão nos JSONs. Com 2 repetições, a estatística é fraca; trate como ordem de grandeza.

## E3. kill -9 com efeito idempotente e não idempotente

40 tarefas de crédito, cada uma com pausa de 1,5 s **após** aplicar o efeito (para abrir a janela de falha de forma determinística). Um processo worker com 8 simultâneas é morto com `SIGKILL` quando 8 efeitos já estão gravados; outro processo assume.

| Handler              | Tarefas concluídas | Linhas no livro  | Efeitos duplicados | Recuperadas |
| -------------------- | ------------------ | ---------------- | ------------------ | ----------- |
| `demo.naive.credit`  | 40 de 40           | 48 (esperado 40) | **8**              | sim         |
| `demo.ledger.credit` | 40 de 40           | 40               | **0**              | sim         |

As 8 tarefas em execução na hora da morte foram entregues de novo (at-least-once). Sem chave de efeito, os 8 créditos foram duplicados; com chave, nenhum. Tempo da morte até a conclusão de tudo: cerca de 24 a 27 s, dominado pela espera do lease (20 s) e pela pausa artificial de 1,5 s por lote. Limite: um único cenário de falha, um banco, uma máquina.

## E4. Envelhecimento de prioridade contra inanição

Um único consumidor processa 1 tarefa por rodada; a cada rodada chegam 2 tarefas de prioridade 100 (carga acima da capacidade) e 30 tarefas de prioridade 0 já estão na fila. Cada rodada representa 60 s: o relógio é acelerado deslocando `run_at`/`aged_at` das tarefas em fila, e o SQL de envelhecimento é o mesmo de produção (`afterSeconds=300`, `step=5`, `maxBoost=100`). Resultado em `bench/e4-aging.json`; os JSON de E1 a E3 não foram alterados.

| Variante           | Prioridade 0 concluídas em 400 rodadas | Primeira / última       |
| ------------------ | -------------------------------------- | ----------------------- |
| Sem envelhecimento | **0 de 30**                            | nunca                   |
| Com envelhecimento | **30 de 30**                           | rodada 100 / rodada 129 |

A rodada 100 corresponde a 20 passos de 5 pontos (100 minutos simulados). Limite: o tempo é simulado e há um único consumidor; prova progresso, não latência real.

## Acessibilidade e responsividade (axe-core)

`scripts/a11y.mjs` roda axe-core em Chrome real (CDP) em 11 páginas, nos temas escuro e claro, em 320, 375, 768, 1024, 1280, 1440 e 1920 px, e testa se a página realmente rola na horizontal. A primeira execução achou defeitos reais (sem landmark `main` no login, ordem de títulos, regiões roláveis sem teclado, contraste no tema claro, navegação do cabeçalho transbordando entre 768 e 1279 px, rótulo oculto estendendo a rolagem). Após as correções: 0 violações e 0 rolagem horizontal. Relatórios em `a11y/axe-*.json`.

## O que estes experimentos não provam

Não provam exactly-once, nem comportamento em Postgres gerenciado ou em rede, nem escala além de 4 processos, nem falha do próprio Postgres.

## Resumo dos quatro experimentos e limites metodológicos

| Experimento                                           | Arquivo (preservado)                    | Limite principal                                                                                 |
| ----------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------ |
| E1 claim (ingênuo, FOR UPDATE, SKIP LOCKED)           | `bench/e1-claim.json`                   | 2 vCPUs, Postgres local, poucas repetições; ordem de grandeza, não capacidade de produção        |
| E2 escala 1/2/4 workers (E/S e CPU)                   | `bench/e2-io.json`, `bench/e2-cpu.json` | 2 vCPUs: com tarefas de CPU, 4 processos não ajudam; sem rede entre worker e banco               |
| E3 `kill -9` com efeito idempotente e não idempotente | `bench/e3-kill9.json`                   | um cenário de falha, um banco, uma máquina; efeitos externos não provados                        |
| E4 envelhecimento de prioridade                       | `bench/e4-aging.json`                   | tempo simulado por deslocamento de timestamps, um consumidor; prova progresso, não latência real |

Os valores dos JSON de E1, E2 e E3 não foram alterados. Houve apenas reformatação do prettier (arrays em uma linha, quebra de linha final) em um commit anterior de lint (81b6f24); compare com `git diff 859ae95 HEAD -- docs/syncflow/bench`.
