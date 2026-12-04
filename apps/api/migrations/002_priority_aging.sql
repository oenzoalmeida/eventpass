-- Envelhecimento de prioridade: tarefas que esperam muito sobem de prioridade aos poucos,
-- evitando inanição sob carga contínua de prioridades altas. O índice de claim não muda:
-- o envelhecimento é um UPDATE periódico em lote, não uma expressão no ORDER BY.
ALTER TABLE tasks ADD COLUMN priority_boost INTEGER NOT NULL DEFAULT 0 CHECK (priority_boost >= 0);
ALTER TABLE tasks ADD COLUMN aged_at TIMESTAMPTZ;
