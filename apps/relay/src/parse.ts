import type { z } from 'zod';
import { RelayError } from './auth';

/** Validate a request part like the cloud does: 400 `VALIDATION_ERROR` with the issues. */
export function parse<T extends z.ZodType>(s: T, value: unknown): z.infer<T> {
  const result = s.safeParse(value);
  if (!result.success)
    throw new RelayError(400, 'VALIDATION_ERROR', 'Request is invalid', result.error.issues);
  return result.data;
}
