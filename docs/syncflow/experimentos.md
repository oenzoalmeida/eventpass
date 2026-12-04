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

| Handler                  | Tarefas concluídas | Linhas no livro | Efeitos duplicados | Recuperadas |
| ------------------------ | ------------------ | --------------- | ------------------ | ----------- |
| `demo.naive.credit`      | 40 de 40           | 48 (esperado 40) | **8**             | sim         |
| `demo.ledger.credit`     | 40 de 40           | 40               | **0**             | sim         |

As 8 tarefas em execução na hora da morte foram entregues de novo (at-least-once). Sem chave de efeito, os 8 créditos foram duplicados; com chave, nenhum. Tempo da morte até a conclusão de tudo: cerca de 24 a 27 s, dominado pela espera do lease (20 s) e pela pausa artificial de 1,5 s por lote. Limite: um único cenário de falha, um banco, uma máquina.

## O que estes experimentos não provam

Não provam exactly-once, nem comportamento em Postgres gerenciado ou em rede, nem escala além de 4 processos, nem falha do próprio Postgres.
