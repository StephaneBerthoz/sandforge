/**
 * What `sandforge sync` says of the records a run links to one the target
 * holds rather than writes, and of those an earlier run linked: apart, those
 * linked to a copy an earlier run made, with the date that run began. Said
 * linked "to a record the target holds", its reader looked in the org for a
 * record someone else had made.
 */

import {
  linkedPastCopies,
  type SyncLinkedToCopies,
  type SyncLinkedToExisting,
} from '@sandforge/shared';

/** The records an object, or a gate, says an earlier run linked. */
export interface AlreadyLinkedSaid {
  alreadyLinked?: number;
  alreadyLinkedToCopies?: readonly SyncLinkedToCopies[];
}

/** What {@link alreadyLinked} records are linked to, each with how many. */
function linkedTo({
  alreadyLinked = 0,
  alreadyLinkedToCopies: copies = [],
}: AlreadyLinkedSaid): Array<{ count: number; to: string }> {
  const held = linkedPastCopies(alreadyLinked, copies);
  return [
    ...(held > 0 ? [{ count: held, to: 'records the target held' }] : []),
    ...copies.map(({ records, runAt }) => ({
      count: records,
      to: `a copy the run of ${runAt} made`,
    })),
  ];
}

/**
 * The records of an object an earlier run of the configuration linked, which
 * a run leaves as they are: a second run said of them "already copied by an
 * earlier run", which no run had done.
 */
export function alreadyLinkedLines(said: AlreadyLinkedSaid): string[] {
  return linkedTo(said).map(
    ({ count, to }) =>
      `${count} already linked by an earlier run of this configuration to ${to}, left as they are`,
  );
}

/** The same records, as the count before the first write leaves them out. */
export function alreadyLinkedNotCounted(said: AlreadyLinkedSaid): string[] {
  return linkedTo(said).map(
    ({ count, to }) =>
      `not counted: ${count} record(s) an earlier run of this configuration linked to ${to}, ` +
      'left as they are',
  );
}

/** The records a run linked rather than wrote, the target having refused them as duplicates. */
export function linkedToExistingLines(linked: SyncLinkedToExisting | undefined): string[] {
  if (!linked) return [];
  const copies = linked.copies ?? [];
  const held = linkedPastCopies(linked.records, copies);
  const words = linked.refusal ? ` (${linked.refusal})` : '';
  const lines = [
    ...(held > 0
      ? [
          `${held} record(s) linked to a record the target holds, not written: the ` +
            `target refused them as a duplicate of it${words}; ` +
            'what the run writes under them points at that record.',
        ]
      : []),
    ...copies.map(
      ({ records, runAt }, at) =>
        `${records} record(s) linked to a copy the run of ${runAt} made, not written: the ` +
        `target refused them as a duplicate of it${held === 0 && at === 0 ? words : ''}; what the ` +
        'run writes under them points at that copy, which removing that run deletes.',
    ),
  ];
  return lines;
}
