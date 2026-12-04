# Fundamentos: concorrência, transações e semântica de entrega

## Problema

Vários workers disputam uma fila em Postgres. Duas perguntas guiam o projeto: (1) como impedir que dois workers peguem a mesma tarefa, e (2) o que acontece com o efeito de uma tarefa quando um worker morre no meio dela.

## Reivindicação exclusiva (claim)

Ler e depois escrever em dois comandos (`SELECT … LIMIT 1` e `UPDATE`) tem uma janela de corrida: duas transações leem a mesma linha antes de qualquer uma escrever. Duas correções clássicas:

- `SELECT … FOR UPDATE`: correto, mas quem perde a corrida **espera** a trava e depois descarta a linha, serializando os workers na cabeça da fila.
- `SELECT … FOR UPDATE SKIP LOCKED`: quem encontra a linha travada a **pula** e segue para a próxima. Sem espera e sem duplicidade de claim.

O SyncFlow usa a segunda forma dentro de um único comando atômico (CTE `candidate` + `UPDATE`). O experimento E1 mede as três variantes em Postgres real (`docs/syncflow/experimentos.md`).

## Leases, heartbeat e fencing

Um worker não "possui" a tarefa para sempre: possui um **lease** com validade. O heartbeat o renova. Se o lease vence, o reaper devolve a tarefa. Para que um worker lento, que voltou depois de perder o lease, não sobrescreva o trabalho do novo dono, a conclusão e a falha só valem se `locked_by` e `attempts` ainda forem os do worker (fencing). Isso é verificado no teste `fencing`.

## Semântica de entrega: pelo menos uma vez

Um worker pode aplicar o efeito e morrer antes de registrar a conclusão. Do lado do banco não há como distinguir isso de "morreu antes de aplicar". Por isso o sistema recoloca a tarefa na fila, e o efeito pode ocorrer mais de uma vez. **O SyncFlow garante at-least-once e não afirma exactly-once.**

O que é possível é tornar o **efeito** idempotente. O handler `demo.ledger.credit` grava com uma chave de efeito única `(org_id, effect_key)` e `ON CONFLICT DO NOTHING`: a reentrega vira no-op. O handler `demo.naive.credit` não faz isso, de propósito, para demonstrar o problema. O experimento E3 mostra os dois comportamentos após `kill -9` (resultado real no documento de experimentos).

Limite dessa prova: ela cobre efeitos dentro do **mesmo Postgres**. Efeitos em sistemas externos exigem chaves de idempotência aceitas pelo outro sistema; isso não é provado aqui.

## Retentativas e backoff

Atraso exponencial em `base · 2^(tentativa-1)` com jitter. O jitter evita que muitas tarefas falhas voltem juntas. Teste: `falha com retentativa aplica backoff crescente`.

## Agendamento e prioridade

Ordem de escolha: prioridade decrescente, `run_at` crescente, id crescente. Há risco de **inanição** de prioridades baixas sob carga contínua de prioridades altas. Avaliação: o envelhecimento (aging) é tecnicamente adequado aqui porque o claim ordena por `priority`; basta elevar a prioridade efetiva de quem espera. Implementado em `ageQueuedTasks`: a cada passada do reaper, tarefas em fila há mais de `AGING_AFTER_SECONDS` (300) ganham `AGING_STEP` (5) pontos, até `AGING_MAX_BOOST` (100) e prioridade 100, sem tocar nos campos informados pelo usuário além de `priority`, com `priority_boost` e `aged_at` registrando o ajuste (migração 002) e `FOR UPDATE SKIP LOCKED` para não competir com o claim. Custo: a ordem de claim e o índice não mudam. Prova: experimento E4 (`experimentos.md`) e testes `envelhecimento de prioridade`. Trade-off: prioridade alta deixa de ser absoluta após a espera; é o preço do progresso garantido.

## Revisão do processamento distribuído

Revisão de `queue/core.ts` e `worker/worker.ts`:

- **Claim:** um comando atômico (CTE) com `SKIP LOCKED`; `attempts` sobe no mesmo comando e funciona como **token de fencing**.
- **Conclusão/falha:** só valem com `status='running' AND locked_by=? AND attempts=?`; um worker atrasado não sobrescreve o novo dono (teste `fencing`).
- **Heartbeat:** renova o lease de tarefas do próprio worker e informa `lost` quando perdeu a posse; o worker aborta o que perdeu e atende pedidos de cancelamento.
- **Timeout e reaper:** recupera tarefas com lease vencido (`abandoned`) ou que passaram de `timeout_seconds + graça` (`timed_out`), em transação com `FOR UPDATE SKIP LOCKED`, respeitando `max_attempts` (vai para `dead`) e backoff com jitter.
- **Concorrência claim × reaper × complete:** todos travam a mesma linha; o perdedor encontra o estado já mudado e não altera nada (conclusão retorna `false`).
- **Fencing do heartbeat (corrigido):** o heartbeat agora valida a posse por worker **e** tentativa (`locked_by` e `attempts`, via `unnest` das duplas id/tentativa). Uma execução antiga (tentativa N) não renova o lease da nova tentativa (N+1), mesmo que o mesmo worker a tenha reivindicado de novo; a tarefa volta em `lost` e o worker a aborta. Teste de regressão: `fencing do heartbeat: tentativa antiga não renova o lease de uma nova tentativa` (sem a correção ele falha: o heartbeat antigo era aceito).
- **Entrega at-least-once** permanece (veja acima).

## Custo

O claim usa o índice parcial de tarefas enfileiradas, então custa O(log n) por claim em condições normais. O reaper varre apenas tarefas em execução. Isto é uma expectativa de projeto; apenas as medições de `experimentos.md` são evidência.
