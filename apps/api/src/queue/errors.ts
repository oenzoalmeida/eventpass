/** Erro que não deve ser retentado (ex.: payload impossível de processar). */
export class PermanentError extends Error {
  readonly permanent = true;
}

export class QueueNotFoundError extends Error {
  constructor(public queue: string) {
    super(`Fila "${queue}" não existe nesta organização.`);
  }
}

export class InvalidPayloadError extends Error {
  constructor(
    public taskType: string,
    public issues: Record<string, string[]>,
  ) {
    super(`Payload inválido para o tipo ${taskType}.`);
  }
}

export class UnknownTaskTypeError extends Error {
  constructor(public taskType: string) {
    super(`Tipo de tarefa desconhecido: ${taskType}.`);
  }
}
