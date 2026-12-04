# Runbook de operação e recuperação

- **Worker morreu (kill -9, falha de máquina).** Nada a fazer. O lease vence (`WORKER_LEASE_SECONDS`) e o reaper de qualquer outro worker devolve a tarefa à fila. Se nenhum worker estiver ativo, as tarefas ficam abandonadas até um worker subir; o reaper dele as recupera em seguida.
- **Tarefas na DLQ.** Painel, página Falhas: reprocessar uma ou várias. Cada reprocessamento gera evento de auditoria.
- **Fila travada.** Verifique se a fila está pausada ou no limite de concorrência (página Filas).
- **Backup.** `npm run db:backup`.
- **Restaurar o EventPass original.** Branch `preserve/eventpass-original-fb497a8` (SHA `fb497a8f88261a2a21852c51a4a9ecdff8947984`).
- **Efeitos duplicados.** Esperados em at-least-once se o handler não for idempotente. Use chave de efeito (`docs/syncflow/academico.md`).
