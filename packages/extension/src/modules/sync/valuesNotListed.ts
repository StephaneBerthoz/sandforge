/**
 * What a Sync does with the values the lists of the target do not hold, as
 * its simulation says it before a write.
 *
 * The run sends such a value, the target refuses the record for it, and the
 * run sends the record again without it, or, where the target requires the
 * field of a record it creates, with the first value its record type takes
 * (`requiredLists.ts`). The simulation counted those records written and said
 * nothing of the values they would lose. A value the field lists and the
 * record's type alone does not take is told by the write, and by it alone.
 */

import { asListed } from '../../core/common/listedSpelling.js';
import type { SyncSimulatedRefusal } from '@sandforge/shared';
import type { RequiredLists, ValueToGive } from '../forge/stages/requiredLists.js';
import type { PayloadToCheck } from './SyncSimulation.js';
import { listedFieldsOf, type TargetWriteFields } from './targetWriteFields.js';

/** What {@link valuesNotListed} finds: the positions of the rows refused, and the notes. */
export interface ValuesNotListed {
  readonly refused: Set<number>;
  readonly notes: string[];
  readonly refusedFor: SyncSimulatedRefusal[];
}

/** Whether a list holds every value of `value`, in any case: the run writes it as the list spells it. */
function holds(listed: ReadonlySet<string>, value: string): boolean {
  return (
    asListed(value, listed) !== undefined ||
    value.split(';').every((part) => asListed(part, listed) !== undefined)
  );
}

/**
 * Of the rows a write would send, those that hold a value their list in the
 * target does not: how many go without it, how many with another and which,
 * per field.
 *
 * @param asRead - The fields the rows are matched on, sent as read.
 */
export async function valuesNotListed(
  objectApiName: string,
  rows: readonly PayloadToCheck[],
  target: Pick<TargetWriteFields, 'listedValues' | 'requiredLists' | 'fields'>,
  lists: RequiredLists,
  asRead: readonly string[] = [],
): Promise<ValuesNotListed> {
  const found: ValuesNotListed = { refused: new Set(), notes: [], refusedFor: [] };
  for (const [field, listed] of target.listedValues ?? []) {
    if (asRead.includes(field)) continue;
    const at = rows.flatMap(({ payload }, position) => {
      const value = payload[field];
      return typeof value === 'string' && value !== '' && !holds(listed, value) ? [position] : [];
    });
    if (at.length === 0) continue;
    const creating = target.requiredLists?.has(field) ? at.filter((i) => rows[i].creates) : [];
    await lists.readFor(
      objectApiName,
      creating.map((i) => rows[i].payload),
      listedFieldsOf(target),
    );
    const instead = new Map<string, ValueToGive & { count: number }>();
    let refused = 0;
    for (const position of creating) {
      const { payload } = rows[position];
      const first = lists.firstFor(objectApiName, payload, field, payload[field]);
      if (first) {
        const key = `${first.firstOf}:${first.value}`;
        instead.set(key, { ...first, count: (instead.get(key)?.count ?? 0) + 1 });
        continue;
      }
      refused++;
      found.refused.add(position);
    }
    const without = at.length - creating.length;
    if (without > 0) {
      found.notes.push(
        `${without} record(s) hold a ${field} the target's list does not hold: the run writes ` +
          `them without it.`,
      );
    }
    for (const { value, firstOf, count } of instead.values()) {
      const which =
        firstOf === 'list'
          ? 'the first value of its list'
          : `the first value ${count === 1 ? 'its' : 'their'} record type takes`;
      found.notes.push(
        `${count} record(s) hold a ${field} the target's list does not hold: the run writes ` +
          `"${value}" there, ${which}, as the target requires one.`,
      );
    }
    if (refused > 0) {
      const note =
        `${refused} record(s) hold a ${field} the target's list does not hold, and the target ` +
        `takes no other value there: it refuses them (REQUIRED_FIELD_MISSING). Add the value to ` +
        `the list in the target, and to the record type if the object has any.`;
      found.notes.push(note);
      found.refusedFor.push({ code: 'REQUIRED_FIELD_MISSING', rows: refused, note });
    }
  }
  return found;
}
