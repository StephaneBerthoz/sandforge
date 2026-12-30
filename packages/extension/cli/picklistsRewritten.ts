/**
 * What the command line says of the picklist values a load, or a replay, does
 * not write as they were read: the target's list lacks them, or the record's
 * type does not take them, or the record holds none where the target requires
 * one. The record goes in without the value, or with another, and a count of
 * records inserted says nothing of it. By field and by number of records: no
 * value read from an org.
 */

import type { FrozenPicklistValuesRewritten } from '@sandforge/shared';
import { z } from 'zod';

/** Why a field's values are not written as read. */
const WHY: Readonly<Record<FrozenPicklistValuesRewritten['scope'], string>> = {
  global: "not on the field's list",
  'record-type': 'not taken by the record type',
  empty: 'left empty',
};

/** One field's line: how many records, what does not take the value, what stands there now. */
function lineOf({
  objectApiName,
  field,
  scope,
  records,
  replacedWith,
}: FrozenPicklistValuesRewritten): string {
  const now = replacedWith === undefined ? 'left out' : `written with "${replacedWith}"`;
  return `${objectApiName}.${field}: ${records} record(s), ${WHY[scope]}, ${now}`;
}

/** The lines of the fields `head` is said of; nothing when there is none. */
function under(head: string, rewritten: readonly FrozenPicklistValuesRewritten[]): string[] {
  return rewritten.length === 0 ? [] : [head, ...rewritten.map((each) => `  ${lineOf(each)}`)];
}

/** Said of a run that ended (`did`) or of a simulation (`would`); nothing when every value is taken. */
export function picklistsRewrittenLines(
  rewritten: readonly FrozenPicklistValuesRewritten[],
  when: 'did' | 'would',
): string[] {
  const would = when === 'would';
  return [
    ...under(
      'picklist values the target does not take, ' +
        `${would ? 'which would be left out or replaced' : 'left out or replaced'} ` +
        "(add one to its field's list there to keep it):",
      rewritten.filter(({ scope }) => scope !== 'empty'),
    ),
    ...under(
      `picklists the target requires, ${would ? 'which would be ' : ''}given the first value of ` +
        'their list where a record leaves them empty (declare another in requiredFieldDefaults):',
      rewritten.filter(({ scope }) => scope === 'empty'),
    ),
  ];
}

const planSchema = z.object({
  picklistValuesRewritten: z.array(
    z.object({
      objectApiName: z.string(),
      field: z.string(),
      scope: z.enum(['global', 'record-type', 'empty']),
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
        (each) =>
          (each.scope === 'empty'
            ? 'a picklist the target requires — '
            : 'a picklist value the target does not take — ') + lineOf(each),
      )
    : [];
}
