/**
 * What the command line says of the picklist values a load, or a replay, does
 * not write as they were read: the target's list lacks them, or the record's
 * type does not take them. The record goes in without the value, or with
 * another, and a count of records inserted says nothing of it. By field and by
 * number of records: no value read from an org.
 */

import type { FrozenPicklistValuesRewritten } from '@sandforge/shared';
import { z } from 'zod';

/** One field's line: how many records, what does not take the value, what stands there now. */
function lineOf({
  objectApiName,
  field,
  scope,
  records,
  replacedWith,
}: FrozenPicklistValuesRewritten): string {
  const why = scope === 'global' ? "not on the field's list" : 'not taken by the record type';
  const now = replacedWith === undefined ? 'left out' : `written with "${replacedWith}"`;
  return `${objectApiName}.${field}: ${records} record(s), ${why}, ${now}`;
}

/** Said of a run that ended (`did`) or of a simulation (`would`); nothing when every value is taken. */
export function picklistsRewrittenLines(
  rewritten: readonly FrozenPicklistValuesRewritten[],
  when: 'did' | 'would',
): string[] {
  if (rewritten.length === 0) return [];
  const done = when === 'did' ? 'left out or replaced' : 'which would be left out or replaced';
  return [
    `picklist values the target does not take, ${done} (add one to its field's list there to keep it):`,
    ...rewritten.map((each) => `  ${lineOf(each)}`),
  ];
}

const planSchema = z.object({
  picklistValuesRewritten: z.array(
    z.object({
      objectApiName: z.string(),
      field: z.string(),
      scope: z.enum(['global', 'record-type']),
      records: z.number(),
      replacedWith: z.string().optional(),
    }),
  ),
});

/** The same of the plan a dry run printed, a note a field, for an environment's plan. */
export function picklistsRewrittenNotes(plan: unknown): string[] {
  const parsed = planSchema.safeParse(plan);
  return parsed.success
    ? parsed.data.picklistValuesRewritten.map(
        (each) => `a picklist value the target does not take — ${lineOf(each)}`,
      )
    : [];
}
