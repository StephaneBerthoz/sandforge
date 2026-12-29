/**
 * The undo of a rewind made before a DataOps masking or erasure of the org:
 * whether it would bring back what they took away, and its refusal.
 *
 * The undo leaves a record changed since the rewind as it is, and a masking
 * changes every record it writes. What it takes back all the same is what
 * the masking or the erasure never saw: a record the rewind had deleted, in
 * the recycle bin while they ran, which comes back with its values and its
 * person; and one the rewind wrote over that the masking's filter left out,
 * or the org refused. Refused unless the person asking says yes, as a rewind
 * to a checkpoint that predates them is (`dataChangeMarks.ts`).
 *
 * A masking counts for the fields the undo writes, an erasure whatever its
 * objects: it names those it found the person in, and a record in the
 * recycle bin is not one it looked at. Neither counts for an undo that only
 * sends back to the recycle bin what the rewind brought back. Nor does a
 * masking its own restore had given back and that this rewind brought back,
 * its checkpoint read while it held: DataOps masked nothing since.
 *
 * A record outside the checkpoint that went with one the rewind deleted comes
 * back with it too, and the journal names its object alone. What hung from it
 * in turn, and what the rewind's user could not see, nothing named: a field
 * masked of any object outside the checkpoint may come back then, and is
 * said so. So it is after a rewind whose journal names none of them, written
 * before it did.
 */

import {
  EXCLUSIVE_FIELD_GROUPS,
  type CheckpointObject,
  type CheckpointRefusal,
  type RewindMaskedSince,
} from '@sandforge/shared';
import { RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import type { BackupReader } from '../sync/SyncRunRestore.js';
import {
  dataChangesOf,
  latest,
  minuteOf,
  type ChangedSince,
  type DataChangeMark,
} from './dataChangeMarks.js';
import { endedAfterRead } from './maskingsLeft.js';
import type { CheckpointFolder } from './OrgCheckpointStore.js';
import { maskedOnTheAccount } from './personMaskings.js';
import {
  rewindBeganAt,
  rewindValuesOf,
  undoPlansOf,
  type SpooledUndoPlans,
} from './rewindJournal.js';
import {
  erasedAccepted,
  marksAfterList,
  unmaskAccepted,
  type SinceAccepted,
} from './sinceAccepted.js';

/** Of an undo's plans, what tells whether it brings back what was masked or erased since. */
export type UndoWrites = Pick<
  SpooledUndoPlans,
  | 'beganAt'
  | 'bringBack'
  | 'comesWithParent'
  | 'comesUnnamed'
  | 'giveBack'
  | 'giveBackKeys'
  | 'backup'
>;

/**
 * What a masking or an erasure of DataOps ended since the rewind `rewindId`
 * began took away that its undo would bring back: the fields masked, and the
 * objects erased, each with when the last such run ended. `held` are the
 * checkpoint's objects. Read from this machine's files alone, no org asked.
 *
 * @throws When they cannot be read: an undo that cannot tell goes no further.
 */
export async function changedSinceRewind(
  folder: CheckpointFolder,
  rewindId: string,
  plans: UndoWrites,
  held: ReadonlyArray<Pick<CheckpointObject, 'objectApiName' | 'fields'>>,
  marks?: readonly DataChangeMark[],
): Promise<ChangedSince> {
  const wroteOver = { from: plans.beganAt, rewindId };
  const since = maskedOnTheAccount(marks ?? (await dataChangesOf(folder)), held).filter((mark) =>
    endedAfterRead(mark, wroteOver),
  );
  if (since.length === 0) return {};
  const { outside, unseen, unsaid } = plans.comesUnnamed;
  const comesBack = new Set(
    [...named(plans.bringBack.objects), ...named(plans.comesWithParent.objects), ...outside].map(
      (name) => name.toLowerCase(),
    ),
  );
  const givenBack = named(plans.giveBack.objects);
  if (comesBack.size === 0 && givenBack.length === 0) return {};

  const masked = new Map<string, { field: string; at: string }>();
  const erased = new Set<string>();
  let erasedAt: string | undefined;
  for (const mark of since) {
    if (mark.kind === 'erased') {
      for (const object of mark.objects) erased.add(object);
      erasedAt = latest(erasedAt, mark.at);
      continue;
    }
    for (const field of mark.fields) {
      const held = masked.get(field.toLowerCase());
      masked.set(field.toLowerCase(), {
        field: held?.field ?? field,
        at: latest(held?.at, mark.at),
      });
    }
  }
  const written = await fieldsWritten(folder, rewindId, plans, givenBack, comesBack, [
    ...masked.values(),
  ]);
  // What no line names: under what the journal says went along, any object
  // outside the checkpoint may have, a contact's task with its account.
  const inCheckpoint = new Set(held.map(({ objectApiName }) => objectApiName.toLowerCase()));
  const outOfSight = new Set(unseen.map((name) => name.toLowerCase()));
  const deeper = unsaid || outside.length + unseen.length > 0;
  const may = [...masked.values()].filter((one) => {
    const object = objectOf(one.field);
    return (
      !comesBack.has(object) &&
      (outOfSight.has(object) || (deeper && !inCheckpoint.has(object))) &&
      !written.includes(one)
    );
  });
  const all = [...written, ...may];
  const last = all.reduce<string | undefined>((at, one) => latest(at, one.at), undefined);
  return {
    ...(last !== undefined
      ? {
          maskedSince: {
            fields: all.map((one) => one.field).sort(),
            ...(may.length > 0
              ? {
                  mayComeBack: may.map((one) => one.field).sort(),
                  maskedAt: Object.fromEntries(all.map((one) => [one.field, one.at])),
                }
              : {}),
            at: last,
          },
        }
      : {}),
    ...(erasedAt !== undefined
      ? { erasedSince: { objects: [...erased].sort(), at: erasedAt } }
      : {}),
  };
}

/**
 * Of what `since` says, what ended after the list that was accepted alone,
 * which a refusal names: the rest of it was accepted. Nothing while the list
 * accepted still says it all, the journal then not read again.
 */
export async function changedAfterList(
  folder: CheckpointFolder,
  rewindId: string,
  plans: UndoWrites,
  held: ReadonlyArray<Pick<CheckpointObject, 'objectApiName' | 'fields'>>,
  since: ChangedSince,
  accepted: SinceAccepted,
): Promise<ChangedSince> {
  const outdated =
    (accepted.acceptUnmask === true && !unmaskAccepted(accepted, since.maskedSince)) ||
    (accepted.acceptErased === true && !erasedAccepted(accepted, since.erasedSince));
  if (!outdated) return {};
  const later = marksAfterList(await dataChangesOf(folder), accepted);
  return changedSinceRewind(folder, rewindId, plans, held, later);
}

/** The objects a plan holds records of. */
function named(objects: ReadonlyArray<{ objectApiName: string; count: number }>): string[] {
  return objects.filter((object) => object.count > 0).map((object) => object.objectApiName);
}

/**
 * The objects whose records an undo gives back as the rewind found them: those
 * it gives their values back, and those that come back from the recycle bin,
 * with the ones the journal names by no Id.
 */
export function objectsGivenBack({
  bringBack,
  comesWithParent,
  comesUnnamed: { outside, unseen },
  giveBack,
}: UndoWrites): string[] {
  const plans = [bringBack, comesWithParent, giveBack];
  return [...new Set([...plans.flatMap(({ objects }) => named(objects)), ...outside, ...unseen])];
}

/**
 * As {@link changedSinceRewind}, for a rewind no undo is under way of: what the
 * list and a command line say before they ask. Its plans are read only when a
 * masking or an erasure ended since it began.
 */
export async function undoChangedSince(
  folder: CheckpointFolder,
  rewindId: string,
  objects: ReadonlyArray<Pick<CheckpointObject, 'objectApiName' | 'readOrder' | 'fields'>>,
): Promise<ChangedSince> {
  const marks = await dataChangesOf(folder);
  if (marks.length === 0) return {};
  const began = await rewindBeganAt(folder, rewindId);
  if (began === undefined) return {};
  const wroteOver = { from: began, rewindId };
  if (!marks.some((mark) => endedAfterRead(mark, wroteOver))) return {};
  const plans = await undoPlansOf(folder, rewindId, objects);
  try {
    return await changedSinceRewind(folder, rewindId, plans, objects, marks);
  } finally {
    await plans.dispose();
  }
}

/** The object of `Object.Field`, lowercased. */
function objectOf(field: string): string {
  return field.slice(0, field.indexOf('.')).toLowerCase();
}

/**
 * The fields of `masked` an undo would bring back, and those it may, each with
 * when the last masking of them ended.
 */
export function undoMaskedParts(
  masked: RewindMaskedSince | undefined,
): Array<{ fields: string[]; at: string; may: boolean }> {
  if (!masked) return [];
  const maybe = new Set(masked.mayComeBack);
  return [false, true].flatMap((may) => {
    const fields = masked.fields.filter((field) => maybe.has(field) === may);
    const at = fields.reduce<string | undefined>(
      (last, field) => latest(last, masked.maskedAt?.[field] ?? masked.at),
      undefined,
    );
    return at === undefined ? [] : [{ fields, at, may }];
  });
}

/**
 * Of the fields `masked`, those the undo writes: every one of an object it
 * brings records of back from the recycle bin, and those the rewind wrote
 * over of the records it gives their values back. The values it kept are read
 * for an object a masking named alone, and no further than its last field
 * found.
 */
async function fieldsWritten(
  folder: CheckpointFolder,
  rewindId: string,
  plans: UndoWrites,
  givenBack: readonly string[],
  comesBack: ReadonlySet<string>,
  masked: ReadonlyArray<{ field: string; at: string }>,
): Promise<Array<{ field: string; at: string }>> {
  const found = masked.filter(({ field }) => comesBack.has(objectOf(field)));
  let values: BackupReader | undefined;
  for (const objectApiName of givenBack) {
    const object = objectApiName.toLowerCase();
    const left = new Set(
      comesBack.has(object) ? [] : masked.filter(({ field }) => objectOf(field) === object),
    );
    if (left.size === 0) continue;
    values ??= rewindValuesOf(folder, rewindId);
    const batches = await values.batches(plans.backup, objectApiName, RECORDS_PER_CALL);
    for await (const batch of batches ?? []) {
      for (const record of batch) {
        if (typeof record.Id !== 'string' || !plans.giveBackKeys.has(record.Id)) continue;
        const held = new Set(Object.keys(record).map((name) => name.toLowerCase()));
        for (const one of left) {
          if (!fieldsWrittenAs(one.field).some((name) => held.has(name))) continue;
          left.delete(one);
          found.push(one);
        }
      }
      if (left.size === 0) break;
    }
  }
  return found;
}

/**
 * The fields a masking of `field` shows in, lowercased and without their
 * object: itself, and the one the org keeps in step with it, as the unit
 * price and the total price of a product.
 */
export function fieldsWrittenAs(field: string): string[] {
  const [object = '', name = ''] = field.toLowerCase().split('.');
  const group = EXCLUSIVE_FIELD_GROUPS.find(
    ({ objectApiName, fields }) =>
      objectApiName.toLowerCase() === object && fields.some((one) => one.toLowerCase() === name),
  );
  return group ? group.fields.map((one) => one.toLowerCase()) : [name];
}

/**
 * The refusal of an undo that would bring back what `since` says was masked
 * or erased, naming only what was not accepted; nothing when all of it was.
 * Of what ended after a list that was accepted, only what is new is named
 * (`sinceList`, {@link changedAfterList}), and said so: whoever ticked its
 * box is not told to tick it.
 */
export function undoPredatesRefusal(
  orgName: string,
  since: ChangedSince,
  accepted: SinceAccepted,
  nothingDone: string,
  sinceList: ChangedSince = {},
): CheckpointRefusal | undefined {
  const maskedNew = accepted.acceptUnmask === true;
  const erasedNew = accepted.acceptErased === true;
  const masked = unmaskAccepted(accepted, since.maskedSince)
    ? undefined
    : ((maskedNew ? sinceList.maskedSince : undefined) ?? since.maskedSince);
  const erased = erasedAccepted(accepted, since.erasedSince)
    ? undefined
    : ((erasedNew ? sinceList.erasedSince : undefined) ?? since.erasedSince);
  if (!masked && !erased) return undefined;
  const flags = [
    ...(masked ? ['--accept-unmask'] : []),
    ...(erased ? ['--accept-erased'] : []),
  ].join(' and ');
  const parts = undoMaskedParts(masked);
  const after = (listed: boolean): string =>
    listed ? 'after the list you accepted was read: the undo' : 'after this rewind: its undo';
  const newList = (masked && maskedNew) || (erased && erasedNew);
  return {
    code: 'REWIND_PREDATES_ERASURE',
    message:
      parts
        .map(
          ({ fields, at, may }) =>
            `DataOps masked ${fields.join(', ')} in ${orgName} on ${minuteOf(at)}, ` +
            `${after(maskedNew)} ${may ? 'may' : 'would'} bring back values from before the ` +
            `masking${
              may ? ', on records outside the checkpoint deleted with those the rewind deleted' : ''
            }. `,
        )
        .join('') +
      (erased
        ? `DataOps erased a person's records from ${orgName} (${erased.objects.join(', ')}) on ` +
          `${minuteOf(erased.at)}, ${after(erasedNew)} may bring them back from the recycle bin ` +
          'or give them their values back. '
        : '') +
      (newList
        ? 'Undo refused; ask for it again, then accept what the new list says. '
        : `Undo refused; accept it in the Undo box of the Checkpoint panel, or give ${flags} to ` +
          'sandforge checkpoint undo, to undo the rewind all the same. ') +
      nothingDone,
    reasons: [
      ...parts.map(({ fields, at, may }) => ({
        code: may ? ('maskedOutside' as const) : ('maskedSince' as const),
        names: fields,
        at,
        ...(maskedNew ? { afterList: true as const } : {}),
      })),
      ...(erased
        ? [
            {
              code: 'erasedSince' as const,
              names: erased.objects,
              at: erased.at,
              ...(erasedNew ? { afterList: true as const } : {}),
            },
          ]
        : []),
    ],
  };
}
