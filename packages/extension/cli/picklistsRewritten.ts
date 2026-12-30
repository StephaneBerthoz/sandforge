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

/**
 * How to keep a value, by what does not take it: one on the field's list
 * already, which its record type does not offer, is not kept by adding it there.
 */
const KEEP = {
  global: "add it to its field's list there",
  'record-type': "select it among that record type's picklist values in the target",
} as const;

/**
 * How to choose the value of a picklist the target requires, by what writes
 * it: an environment hands a replay no configuration, its own command does.
 */
export const CHOOSE_VALUE = {
  load: 'declare it in requiredFieldDefaults',
  replay: 'declare it in requiredFieldDefaults of the file --replay-config names',
  replayOfEnvironment:
    'replay the checkpoint on its own, with a --replay-config file whose requiredFieldDefaults declares it',
} as const;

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
  chooseValue: string = CHOOSE_VALUE.load,
): string[] {
  const be = when === 'would' ? 'which would be ' : '';
  const heads = {
    global: `picklist values the target's lists do not hold, ${be}left out or replaced (to keep one, ${KEEP.global}):`,
    'record-type': `picklist values the record type does not take, ${be}left out or replaced (to keep one, ${KEEP['record-type']}):`,
    empty:
      `picklists the target requires, ${be}given the first value of their list where a record ` +
      `leaves them empty (to choose another, ${chooseValue}):`,
  };
  return (['global', 'record-type', 'empty'] as const).flatMap((scope) =>
    under(
      heads[scope],
      rewritten.filter((each) => each.scope === scope),
    ),
  );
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
export function picklistsRewrittenNotes(
  plan: unknown,
  chooseValue: string = CHOOSE_VALUE.load,
): string[] {
  const parsed = planSchema.safeParse(plan);
  return parsed.success
    ? parsed.data.picklistValuesRewritten.map((each) =>
        each.scope === 'empty'
          ? `a picklist the target requires — ${lineOf(each)} (to choose it, ${chooseValue})`
          : `a picklist value the target does not take — ${lineOf(each)} (to keep it, ${KEEP[each.scope]})`,
      )
    : [];
}
