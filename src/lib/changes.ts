/** What a request to change settings may hold. */
import { z } from 'zod';

/**
 * The fields of `schema`, each optional, and left out when they were not sent. Not `.partial()`: with
 * that a field that has a default gets it when it is missing, so every save would reset the rest.
 */
export function changesOf<S extends z.ZodRawShape>(schema: z.ZodObject<S>): ReturnType<z.ZodObject<S>['partial']> {
  const fields = Object.entries(schema.shape).map(([name, field]) => [name, (field instanceof z.ZodDefault ? (field.unwrap() as z.ZodType) : (field as unknown as z.ZodType)).optional()]);
  return z.object(Object.fromEntries(fields)) as unknown as ReturnType<z.ZodObject<S>['partial']>;
}
