/**
 * Whether a restore of DataOps would bring back a person DataOps erased
 * since the copy it reads was kept, and the refusal it meets if so: the rule
 * a rewind keeps (`checkpoint/dataChangeMarks.ts`, `REWIND_PREDATES_ERASURE`),
 * for a backup, a masking's snapshot or a set of slices.
 *
 * Run for real: the snapshot a masking kept, restored once the panel had
 * erased one of its contacts (Delete), brought the person back from the
 * recycle bin with every value the snapshot held — `Restored Contact (5/5)`,
 * exit 0 —, one `[INFO]` line its only word. The rewind of a checkpoint taken
 * at the same moment was refused.
 *
 * An erasure counts when its run ended after the copy was kept — its
 * `keptAt`, the moment a backup's metadata and a masking's verification name
 * it by, or when a set began — and it wrote to an object the restore writes
 * or brings back from the recycle bin. A person account is erased through
 * `Account`, its contact with it: an erasure of accounts reaches a restore of
 * contacts too. Both moments are this machine's clock; an erasure that ended
 * while a backup still read may fall on either side of its `keptAt`. A copy
 * whose moment was not kept is held to every erasure kept.
 *
 * The lines are those the subject erasures of this machine kept, by the
 * Organization Id of the org they wrote to, in the default checkpoint store:
 * an erasure made from another machine is not known here. Nothing is asked
 * of the org.
 */

import type { RewindErasedSince } from '@sandforge/shared';
import {
  changedSince,
  dataChangesOfOrg,
  minuteOf,
  type DataChangeMark,
} from '../checkpoint/dataChangeMarks.js';
import { organizationIdsAmong } from './dataChangesKept.js';

/** The code a restore that would bring back a person erased since is refused under. */
export const RESTORE_PREDATES_ERASURE = 'RESTORE_PREDATES_ERASURE';

/** The box of a restore's question that lets it through, as the page names it. */
export const ERASED_BOX = 'Bring back the people erased since';

/** Who reads a refusal: the DataOps page, a command line, or either. */
export type RestoreVoice = 'page' | 'command line' | undefined;

/**
 * The erasures kept for the org a restore writes to, by every Organization
 * Id it goes by — the one its copy was taken from, the registry's, a
 * refresh's —, each read once: of the store at `root`, the default one
 * unless a test says. Names that are no Organization Id are left out.
 */
export async function erasuresOf(
  organizationIds: ReadonlyArray<string | undefined>,
  root?: string,
): Promise<DataChangeMark[]> {
  const marks: DataChangeMark[] = [];
  for (const id of organizationIdsAmong(organizationIds)) {
    for (const mark of await dataChangesOfOrg(id, root)) {
      if (mark.kind === 'erased') marks.push(mark);
    }
  }
  return marks;
}

/**
 * Of `marks`, the erasures a restore of a copy kept at `keptAt` that writes
 * `objects` would undo: their objects, and when the last of them ended.
 * Undefined when none would.
 */
export function erasedSinceKept(
  marks: readonly DataChangeMark[],
  keptAt: string | undefined,
  objects: readonly string[],
): RewindErasedSince | undefined {
  const written = new Set(objects.map((o) => o.toLowerCase()));
  const reaches = (object: string): boolean =>
    written.has(object.toLowerCase()) ||
    (object.toLowerCase() === 'account' && written.has('contact'));
  const reaching = marks.filter(
    (mark) => mark.kind === 'erased' && mark.objects.some((object) => reaches(object)),
  );
  // An empty moment parses to none, and every mark counts against it.
  return changedSince(reaching, { readFrom: keptAt ?? '', objects: [], ignoredFields: [] })
    .erasedSince;
}

/**
 * What the listing of a backup or a set says of the erasures its restore
 * would undo, for its question to ask about: nothing when none would.
 */
export function erasedListedOf(
  marks: readonly DataChangeMark[],
  keptAt: string | undefined,
  objects: readonly string[],
): { erasedSince?: RewindErasedSince } {
  const erasedSince = erasedSinceKept(marks, keptAt, objects);
  return erasedSince !== undefined ? { erasedSince } : {};
}

/** What lets a refused restore through, in the words of who reads the refusal. */
function liftedBy(voice: RestoreVoice): string {
  const box = `tick “${ERASED_BOX}” in the restore's question`;
  if (voice === 'page') return `${box} to restore all the same`;
  if (voice === 'command line') return 'give --accept-erased to restore all the same';
  return `${box} on the DataOps page, or give --accept-erased to sandforge dataops anonymize --restore or sandforge backup --restore, to restore all the same`;
}

/**
 * The refusal of a restore whose copy was kept before an erasure, not
 * accepted: the person's records would come back. `afterList` of one made
 * once the list accepted was read (`checkpoint/sinceAccepted.ts`): a box
 * ticked under that list says nothing of it.
 */
export function restoreErasureRefusal(
  orgName: string,
  erasedSince: RewindErasedSince,
  voice: RestoreVoice,
  afterList = false,
): {
  code: typeof RESTORE_PREDATES_ERASURE;
  message: string;
  erasedSince: RewindErasedSince;
  afterList?: true;
} {
  return {
    code: RESTORE_PREDATES_ERASURE,
    // What `message` says, for the page to say in its own language.
    erasedSince,
    ...(afterList ? { afterList: true as const } : {}),
    message:
      `DataOps erased a person's records from ${orgName} (${erasedSince.objects.join(', ')}) on ` +
      `${minuteOf(erasedSince.at)}, after ` +
      (afterList
        ? 'the list you accepted was read: this backup still holds them too'
        : 'this backup was taken: it still holds them') +
      ', and the restore would bring them back from the recycle bin or give them their values ' +
      'back. Restore refused; ' +
      (afterList
        ? `ask for it again, then tick “${ERASED_BOX}” under the new list to restore all the same`
        : liftedBy(voice)) +
      '. Nothing was written.',
  };
}
