/**
 * The records a masking wrote but for a field the org took no other value in,
 * carried from a run to the resume that goes on with it.
 *
 * Such a record is done with: the rest of it is masked, and a resume that
 * wrote it again would mask that a second time, another way. Nothing kept said
 * it holds a real value: a run of 600 contacts, the passport of one held by a
 * rule, stopped after two hundred and named it; its resume counted from
 * nothing, masked the 400 left, and ended in success over a passport in clear.
 * A run killed had not named it at all.
 *
 * Where a run stopped, its journal and the slices of a set hold them as the
 * records its snapshot has no copy of: how many, and the Ids of the first. By
 * field, with the reason and the methods, and no word of the org.
 */

import type { MaskedValueInstead } from '@sandforge/shared';
import type { RuleOnItsField } from './fieldTakes.js';
import { firstNamed, type MaskedWork } from './heldBySnapshot.js';
import {
  unconfirmedRowOf,
  type MaskingProgress,
  type UnconfirmedRow,
} from './MaskingCheckpointStore.js';
import type { MaskingTally } from './maskingTally.js';
import { noteValues } from './maskedValueWords.js';
import { methodsThatDo } from './methodsThatDo.js';

type Row = Readonly<Record<string, unknown>>;

/** What a masking knows of an object's records that keep a value, as where it stopped says it. */
export type KeptOfObject = NonNullable<MaskingProgress['keepsAValue']>;

/** Of a resume, count and name what the runs it carries on left so: it does not read them again. */
export function takeUpKept({ tally, progress }: MaskedWork): void {
  const { keepsAValue: kept } = progress;
  if (!kept) return;
  tally.values = {
    fields: kept.fields.map(({ ids, ...field }) => ({
      ...field,
      madeUp: 0,
      emptied: 0,
      keptIds: [...ids],
    })),
    keep: kept.records,
    keepIds: firstNamed([...new Set(kept.fields.flatMap(({ ids }) => ids))]),
    keepBefore: kept.records,
  };
}

/** Keep with where the run stands what its tally says: what a resume, or a journal read back, starts from. */
export function keepWithProgress({ tally: { values }, progress }: MaskedWork): void {
  if (!values || values.keep === 0) {
    delete progress.keepsAValue;
    return;
  }
  progress.keepsAValue = {
    records: values.keep,
    fields: values.fields
      .filter(({ kept }) => kept > 0)
      .map(({ field, method, by, kept, untried, methods, keptIds = [] }) => ({
        field,
        method,
        by,
        kept,
        ...(untried ? { untried } : {}),
        methods: [...methods],
        ids: firstNamed([...keptIds]),
      })),
  };
}

/** The rows of one update, as they go without the fields the org takes no value in. */
export interface KeptOfABatch {
  /** The fields `row` goes without, which the masking was to write. */
  without: (row: Row) => string[];
  /**
   * The rows as a checkpoint keeps those of an update whose answer never came
   * back. A resume reads each back, and counts it then: this run does not.
   */
  unanswered: () => UnconfirmedRow[];
}

/**
 * Before an update goes, the rows it is about to send. One the runs before
 * this one counted, put back since and masked again, is counted no more: the
 * answer says whether it still keeps a value.
 */
export function keptOfBatch(work: MaskedWork, batch: readonly Row[]): KeptOfABatch {
  const { tally } = work;
  countNoMore(work, new Set(batch.map(({ Id }) => String(Id))));
  const before = tally.values && structuredClone(tally.values);
  const asMasked = new Map(batch.map((row) => [row['Id'], Object.keys(row)]));
  const without = (row: Row): string[] =>
    (asMasked.get(row['Id']) ?? []).filter((field) => !(field in row));
  return {
    without,
    unanswered: () => {
      if (before) tally.values = before;
      else delete tally.values;
      return batch.flatMap((row) => rowSentWithout(row, without(row)));
    },
  };
}

/** A row of an update as a checkpoint keeps it, with the fields it goes without. */
export function rowSentWithout(row: Row, keeps: readonly string[]): UnconfirmedRow[] {
  return unconfirmedRowOf(row).map((sent) =>
    keeps.length > 0 ? { ...sent, keeps: [...keeps] } : sent,
  );
}

/** Of a row read back that holds what the call had sent, the fields it went without. */
export function noteReadBack(
  tally: MaskingTally,
  { id, keeps = [] }: UnconfirmedRow,
  rules: readonly RuleOnItsField[],
): void {
  if (keeps.length === 0) return;
  noteValues(tally, {
    // Why the org refused each is not known any more, only that it took none.
    values: keeps.map((field): MaskedValueInstead & { keptIds: string[] } => {
      const rule = rules.find((each) => each.fieldApiName === field) ?? { method: 'mask' as const };
      const methods = methodsThatDo(rule, 'format', true);
      const counts = { madeUp: 0, emptied: 0, kept: 1 };
      return { field, method: rule.method, by: 'format', ...counts, methods, keptIds: [id] };
    }),
    keepsIds: [id],
  });
  const { values } = tally;
  if (values) values.keepReadBack = (values.keepReadBack ?? 0) + 1;
}

/** Take the rows `ids` names out of what the runs before this one counted. */
function countNoMore(work: MaskedWork, ids: ReadonlySet<string>): void {
  const { values } = work.tally;
  if (!values?.keepBefore) return;
  const again = new Set<string>();
  for (const field of values.fields) {
    const left = (field.keptIds ?? []).filter((id) => !ids.has(id));
    for (const id of field.keptIds ?? []) if (ids.has(id)) again.add(id);
    field.kept -= (field.keptIds ?? []).length - left.length;
    if (field.untried) field.untried = Math.min(field.untried, field.kept);
    if (!field.untried) delete field.untried;
    field.keptIds = left;
  }
  if (again.size === 0) return;
  values.fields = values.fields.filter(({ madeUp, emptied, kept }) => madeUp + emptied + kept > 0);
  values.keepIds = values.keepIds.filter((id) => !again.has(id));
  values.keep -= again.size;
  values.keepBefore -= again.size;
  keepWithProgress(work);
}
