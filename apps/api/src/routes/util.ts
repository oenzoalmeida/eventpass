import type { FastifyReply } from 'fastify';
import type { z } from '@syncflow/shared';

/** Valida o corpo/consulta com zod; responde 400 no formato padrão e devolve null se inválido. */
export function parseOr400<T>(schema: z.ZodType<T>, data: unknown, reply: FastifyReply): T | null {
  const parsed = schema.safeParse(data);
  if (parsed.success) return parsed.data;
  const issues: Record<string, string[]> = {};
  for (const issue of parsed.error.issues)
    (issues[issue.path.join('.') || 'body'] ??= []).push(issue.message);
  void reply.code(400).send({ error: 'validation_error', message: 'Dados inválidos.', issues });
  return null;
}

export const iso = (d: Date | string | null | undefined): string | null =>
  d == null ? null : d instanceof Date ? d.toISOString() : new Date(d).toISOString();
