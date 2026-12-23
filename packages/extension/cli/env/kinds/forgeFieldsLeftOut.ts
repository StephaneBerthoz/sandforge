/**
 * The fields the org to fill took no value of from a `forge` resource, read
 * from the answer of its clone (`result.fieldsNotWritten`).
 *
 * The clone names each, with why, and ends with 0: its records are there,
 * those fields empty in all of them. Its answer was read without them, so an
 * apply that filled an org short of the permission set of its fields said
 * "applied" and no more. The plan names them from the dry run, the apply
 * under the step that ran the clone, and its `--json` keeps them there.
 */
import { z } from 'zod';
import type { ForgeFieldNotWritten, ForgeFieldNotWrittenReason } from '@sandforge/shared';
import { fieldsNotWrittenNotes } from '../../clone/fieldsNotWritten.js';
import { countSchema } from './common.js';

/** Each reason a clone gives, all of them: one added to its type is one to add here. */
const REASONS = {
  absent: 'absent',
  hidden: 'hidden',
  'not-creatable': 'not-creatable',
  unclassified: 'unclassified',
} as const satisfies { [Reason in ForgeFieldNotWrittenReason]: Reason };

/** `result.fieldsNotWritten` of a clone, a dry run's too; absent when the org took every field. */
export const forgeFieldsNotWrittenSchema = z
  .array(
    z.object({
      objectApiName: z.string().min(1),
      field: z.string().min(1),
      reason: z.enum(REASONS),
      rows: countSchema,
      unclassifiedBecause: z.string().optional(),
    }) satisfies z.ZodType<ForgeFieldNotWritten>,
  )
  .optional();

/** What a plan says of them, from the dry run of the resource; nothing when the org takes every field. */
export function forgeFieldNotes(fields: z.infer<typeof forgeFieldsNotWrittenSchema>): string[] {
  return fieldsNotWrittenNotes(fields, true);
}

/** What a step keeps of a clone's answer that these lines are read from. */
const stepAnswerSchema = z.object({
  result: z.object({ fieldsNotWritten: forgeFieldsNotWrittenSchema }),
});

/** The lines a step of a forge resource's run says under it; none for the answer of another script. */
export function forgeFieldLines(answer: unknown): string[] {
  const read = stepAnswerSchema.safeParse(answer);
  return read.success
    ? fieldsNotWrittenNotes(read.data.result.fieldsNotWritten, false).map((note) => `      ${note}`)
    : [];
}
