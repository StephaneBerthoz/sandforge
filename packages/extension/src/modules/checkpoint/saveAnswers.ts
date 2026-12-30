/**
 * The answers of a collection insert or update, as a rewind reads them: one a
 * record, in the order the records were sent, the org's words kept for one it
 * refused.
 */

import * as z from 'zod';
import { onOneLine } from '../../core/common/onOneLine.js';
import { refusalWords } from '../../core/common/refusalWords.js';

/** One record's answer to an insert or an update, as the org gives it in a collection call. */
export interface SaveAnswer {
  success: boolean;
  id?: string;
  /** The org's words, `CODE: message`, for a record it refused. */
  error?: string;
  /** The fields it named with them, when it named one. */
  named?: string[];
}

const saveAnswerSchema = z
  .object({
    success: z.boolean(),
    id: z.string().nullish(),
    errors: z
      .array(
        z.union([
          z.string(),
          z
            .object({
              statusCode: z.string().optional(),
              message: z.string().optional(),
              fields: z.array(z.string()).nullish().catch(undefined),
            })
            .loose(),
        ]),
      )
      .optional(),
  })
  .loose();

/**
 * The answers of a collection insert or update, one per record in their
 * order; an answer that is not one reads as a refusal without words.
 */
export function saveAnswersOf(answer: unknown): SaveAnswer[] {
  const list = Array.isArray(answer) ? answer : [answer];
  return list.map((item): SaveAnswer => {
    const parsed = saveAnswerSchema.safeParse(item);
    if (!parsed.success) return { success: false };
    const { success, id, errors } = parsed.data;
    const words = (errors ?? [])
      .map((error) =>
        typeof error === 'string'
          ? onOneLine(error)
          : refusalWords([error.statusCode, error.message].filter((part) => part).join(': ')),
      )
      .filter((word) => word !== '');
    const named = (errors ?? []).flatMap((error) =>
      typeof error === 'string' ? [] : (error.fields ?? []),
    );
    return {
      success,
      ...(typeof id === 'string' ? { id } : {}),
      ...(words.length > 0 ? { error: words.join('; ') } : {}),
      ...(named.length > 0 ? { named } : {}),
    };
  });
}
