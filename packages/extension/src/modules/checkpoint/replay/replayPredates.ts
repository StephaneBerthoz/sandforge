/**
 * The replay of a checkpoint read before a DataOps masking or erasure of its
 * org: whether it would set up again what they took away, and its refusal.
 *
 * A replay writes the checkpoint's values into another org, one a teammate or
 * a tester works in, and says nothing of the masking the checkpoint's own org
 * went through since. Refused unless the person asking says yes, under the
 * code, and by the two acceptances, of a rewind that predates them
 * (`dataChangeMarks.ts`) and of its undo (`undoPredates.ts`).
 *
 * A masking counts for the fields a record of the replay holds a value of
 * from before it. One the replay masks itself does not; a text it only
 * redacts does, as the rest of it goes as the checkpoint reads it, and so
 * does an email made unreachable, which still names its person. An erasure
 * counts whatever its objects, as for a rewind: it names those it found the
 * person in that day, and the checkpoint is of a day before.
 *
 * What the other org went through counts too, for its erasures: a person
 * erased there may be in the checkpoint still, no erasure of its own org being
 * known, and an earlier replay may be what had set them up. Its date says
 * nothing: read before or after, the checkpoint may hold them. Its maskings do
 * not count: they wrote over records of its own, never those the checkpoint
 * holds. Of the sandbox the checkpoint's org became once refreshed, masked
 * then given its testers' records back in that order, that holds of those
 * kept under the Organization Id it had before as well, as they are while the
 * registry still holds it.
 */

import { dirname, join } from 'node:path';
import type {
  CheckpointReplayChangedSince,
  CheckpointReplayChoices,
  CheckpointReplayRefusal,
  OrgCheckpoint,
  RewindErasedSince,
} from '@sandforge/shared';
import { PIIDetector } from '../../../core/precheck/PIIDetector.js';
import { organizationIdsAmong } from '../../dataops/dataChangesKept.js';
import {
  dataChangesBeforeRefresh,
  dataChangesOf,
  latest,
  minuteOf,
  readOf,
  type DataChangeMark,
} from '../dataChangeMarks.js';
import { endedAfterRead } from '../maskingsLeft.js';
import { organizationKey, type CheckpointFolder } from '../OrgCheckpointStore.js';
import { maskedOnBoth } from '../personMaskings.js';
import {
  erasedAccepted,
  marksAfterList,
  unmaskAccepted,
  type SinceAccepted,
} from '../sinceAccepted.js';
import { fieldsWrittenAs } from '../undoPredates.js';
import type { ReplayConversion, ReplayTarget } from './checkpointToDataset.js';
import { replayMaskingOf } from './replayMasking.js';
import { sameSandboxRefreshed, type ReplayGuardTarget } from './replaySourceGuard.js';

/** What {@link replayChangedSince} is given: a replay read whole, nothing of it written yet. */
export interface ReplayPredatesInput {
  folder: Pick<CheckpointFolder, 'dir' | 'organizationId'>;
  checkpoint: Pick<OrgCheckpoint, 'name' | 'readFrom' | 'org' | 'objects'> &
    Partial<Pick<OrgCheckpoint, 'takenAt'>>;
  choices: Pick<CheckpointReplayChoices, 'mask'>;
  /** The other org, as it answered once connected. */
  target: ReplayGuardTarget & { organizationId: string };
  converted: {
    conversion: {
      dataset: Pick<ReplayConversion['dataset'], 'objects'>;
      summary: Pick<ReplayConversion['summary'], 'masked'>;
    };
    target: Pick<ReplayTarget, 'describes'>;
  };
  accepted: SinceAccepted;
}

/**
 * What a replay would set up again of the maskings and erasures ended since
 * the checkpoint began to be read, and of the erasures of the org it goes
 * into, with its refusal unless accepted; undefined when nothing. Read from
 * this machine's files alone.
 *
 * @throws When they cannot be read: a replay that cannot tell writes nothing.
 */
export async function replayChangedSince(
  input: ReplayPredatesInput,
): Promise<CheckpointReplayChangedSince | undefined> {
  const read = readOf(input.checkpoint);
  const { own, target } = await marksOf(input);
  const since = maskedOnBoth(own, input.checkpoint.objects).filter((mark) =>
    endedAfterRead(mark, read),
  );
  if (since.length === 0 && target.length === 0) return undefined;

  const { dataset, summary } = input.converted.conversion;
  const written = fieldsWithAValue(dataset.objects);
  const maskedAgain = new Set(summary.masked.fields.map((field) => field.toLowerCase()));
  const goesAsRead = (field: string): boolean =>
    writtenAs(field).some((name) => written.has(name) && !maskedAgain.has(name));
  const all = sinceOf(since, target, goesAsRead);
  if (!all.maskedSince && !all.erasedSince && !all.erasedInTarget) return undefined;
  const said: CheckpointReplayChangedSince = {
    ...all,
    ...(all.maskedSince && unmaskAccepted(input.accepted, all.maskedSince)
      ? { maskedSince: { ...all.maskedSince, givenBack: true as const } }
      : {}),
  };
  const later = (marks: readonly DataChangeMark[]): DataChangeMark[] =>
    marksAfterList(marks, input.accepted);
  const refusal = refusalOf(said, sinceOf(later(since), later(target), goesAsRead), input, written);
  return { ...said, ...(refusal ? { refusal } : {}) };
}

/**
 * What `own`, the marks of the checkpoint's org, and `target`, those of the
 * org replayed into, took away that the replay would set up again:
 * `goesAsRead` tells the fields it writes with the values the checkpoint holds.
 */
function sinceOf(
  own: readonly DataChangeMark[],
  target: readonly DataChangeMark[],
  goesAsRead: (field: string) => boolean,
): Omit<CheckpointReplayChangedSince, 'refusal'> {
  const masked = new Map<string, string>();
  let at: string | undefined;
  for (const mark of own) {
    if (mark.kind === 'erased') continue;
    for (const field of mark.fields.filter(goesAsRead)) {
      const key = field.toLowerCase();
      if (!masked.has(key)) masked.set(key, field);
      at = latest(at, mark.at);
    }
  }
  const erasedSince = erasedOf(own);
  const erasedInTarget = erasedOf(target);
  return {
    ...(at !== undefined ? { maskedSince: { fields: [...masked.values()].sort(), at } } : {}),
    ...(erasedSince ? { erasedSince } : {}),
    ...(erasedInTarget ? { erasedInTarget } : {}),
  };
}

/** What a replay's entry in the audit trail says it went on with, accepted: flags only. */
export function replaySinceAudit(
  since: CheckpointReplayChangedSince | undefined,
): Record<string, true> {
  if (since === undefined || since.refusal !== undefined) return {};
  return {
    ...(since.maskedSince ? { replayUnmaskAccepted: true as const } : {}),
    ...(since.erasedSince || since.erasedInTarget ? { replayErasedAccepted: true as const } : {}),
  };
}

/**
 * The maskings and erasures kept for the checkpoint's own org, and those kept
 * for the org the replay goes into.
 */
async function marksOf({
  folder,
  checkpoint,
  target,
}: Pick<ReplayPredatesInput, 'folder' | 'checkpoint' | 'target'>): Promise<{
  own: DataChangeMark[];
  target: DataChangeMark[];
}> {
  const folderOf = (id: string): Pick<CheckpointFolder, 'dir' | 'organizationId'> => {
    const organizationId = organizationKey(id);
    // `dir` is that of a checkpoint of the org: its marks are beside it.
    const dir = join(dirname(dirname(folder.dir)), organizationId, 'checkpoint');
    return { dir, organizationId };
  };
  const into = folderOf(target.organizationId);
  const refreshed = sameSandboxRefreshed(checkpoint.org, target) !== undefined;
  // Refreshed more than once, it went by other Organization Ids in between.
  const between = organizationIdsAmong(target.formerOrganizationIds ?? [])
    .map(folderOf)
    .filter(({ organizationId }) => organizationId !== organizationKey(folder.organizationId));
  return {
    own: await (refreshed
      ? dataChangesBeforeRefresh(folder, [into, ...between])
      : dataChangesOf(folder)),
    target: await dataChangesOf(into),
  };
}

/** The objects `marks` say a person was erased from, and when the last time was. */
function erasedOf(marks: readonly DataChangeMark[]): RewindErasedSince | undefined {
  const objects = new Set<string>();
  let at: string | undefined;
  for (const mark of marks) {
    if (mark.kind !== 'erased') continue;
    for (const object of mark.objects) objects.add(object);
    at = latest(at, mark.at);
  }
  return at === undefined ? undefined : { objects: [...objects].sort(), at };
}

/** The fields a record of the replay holds a value of, `object.field`, lowercased. */
function fieldsWithAValue(objects: ReplayConversion['dataset']['objects']): Set<string> {
  const written = new Set<string>();
  for (const { objectApiName, records } of objects) {
    const found = new Set<string>();
    for (const { fields } of records) {
      for (const [name, value] of Object.entries(fields)) {
        if (value !== null && value !== undefined && value !== '') found.add(name);
      }
    }
    for (const name of found) written.add(`${objectApiName}.${name}`.toLowerCase());
  }
  return written;
}

function objectOf(field: string): string {
  return field.slice(0, field.indexOf('.'));
}

/** The names a masking of `field` shows under in a record, with its object, lowercased. */
function writtenAs(field: string): string[] {
  const object = objectOf(field).toLowerCase();
  return fieldsWrittenAs(field).map((name) => `${object}.${name}`);
}

/**
 * The refusal of the replay, naming only what was not accepted; nothing when
 * all of it was. Of what ended after the simulation whose boxes were ticked,
 * only what is new is named (`sinceList`), and said so.
 */
function refusalOf(
  since: CheckpointReplayChangedSince,
  sinceList: Omit<CheckpointReplayChangedSince, 'refusal'>,
  input: ReplayPredatesInput,
  written: ReadonlySet<string>,
): CheckpointReplayRefusal | undefined {
  const { checkpoint, target, accepted } = input;
  const maskedNew = accepted.acceptUnmask === true;
  const erasedNew = accepted.acceptErased === true;
  const named = <K extends keyof typeof sinceList>(key: K, isNew: boolean) =>
    (isNew ? sinceList[key] : undefined) ?? since[key];
  const masked = unmaskAccepted(accepted, since.maskedSince)
    ? undefined
    : named('maskedSince', maskedNew);
  const erased = erasedAccepted(accepted, since.erasedSince)
    ? undefined
    : named('erasedSince', erasedNew);
  const erasedThere = erasedAccepted(accepted, since.erasedInTarget)
    ? undefined
    : named('erasedInTarget', erasedNew);
  const person = erased !== undefined || erasedThere !== undefined;
  if (!masked && !person) return undefined;
  const maskedAfterList = masked !== undefined && maskedNew;
  const erasedAfterList = person && erasedNew;
  const org = checkpoint.org.alias ?? checkpoint.org.username;
  const listRead = 'after the list you accepted was read';
  const after = (isNew: boolean): string =>
    isNew ? listRead : `after checkpoint '${checkpoint.name}' was taken`;
  const flags = [
    ...(masked ? ['--accept-unmask'] : []),
    ...(person ? ['--accept-erased'] : []),
  ].join(' and ');
  // What leaves the masked fields out says nothing of the person erased.
  const without = masked && !person ? waysWithout(masked.fields, input, written) : undefined;
  const leftOut = without?.leaveOut ?? [];
  const ways =
    (without?.masks ? '; or replay it masked (--mask)' : '') +
    (leftOut.length > 0
      ? `; or leave ${leftOut.join(' and ')} out ` +
        `(${leftOut.map((object) => `--exclude-object ${object}`).join(' ')})`
      : '');
  return {
    code: 'REWIND_PREDATES_ERASURE',
    message:
      (masked
        ? `DataOps masked ${masked.fields.join(', ')} in ${org} on ${minuteOf(masked.at)}, ` +
          `${after(maskedNew)}: its replay would set ${target.name} up with the values from before the ` +
          'masking. '
        : '') +
      (erased
        ? `DataOps erased a person's records from ${org} (${erased.objects.join(', ')}) on ` +
          `${minuteOf(erased.at)}, ${after(erasedNew)}: ${erasedNew ? 'the checkpoint' : 'it'} may ` +
          `still hold them, and its replay would create them again in ${target.name}. `
        : '') +
      (erasedThere
        ? `DataOps erased a person's records from ${target.name} ` +
          `(${erasedThere.objects.join(', ')}) on ${minuteOf(erasedThere.at)}` +
          `${erasedNew ? `, ${listRead}` : ''}: checkpoint ` +
          `'${checkpoint.name}' may hold them, and its replay would create them again there. `
        : '') +
      (maskedAfterList || erasedAfterList
        ? 'Replay refused; simulate it again, then accept what the new list says. '
        : 'Replay refused; accept it under its simulation in the Checkpoint panel, or give ' +
          `${flags} to sandforge checkpoint replay, to replay it all the same${ways}. `) +
      'Nothing was written.',
    params: {
      target: target.name,
      ...(masked ? { fields: masked.fields.join(', ') } : {}),
      ...(erased ? { objects: erased.objects.join(', ') } : {}),
      ...(erasedThere ? { objectsThere: erasedThere.objects.join(', ') } : {}),
      ...(maskedAfterList ? { maskedAfterList: 1 } : {}),
      ...(erasedAfterList ? { erasedAfterList: 1 } : {}),
      ...(without?.masks ? { masks: 1 } : {}),
      ...(leftOut.length > 0 ? { leaveOut: leftOut.join(', ') } : {}),
    },
  };
}

/**
 * How the replay goes without the values masked since: `masks`, when the
 * detector names every one of the fields whatever the org classifies; and
 * `leaveOut`, their objects, when it has others to set up.
 */
function waysWithout(
  fields: readonly string[],
  { choices, converted }: ReplayPredatesInput,
  written: ReadonlySet<string>,
): { masks: boolean; leaveOut: string[] } {
  const objects = [...new Set(fields.map(objectOf))];
  const named = new Set(objects.map((object) => object.toLowerCase()));
  const others = converted.conversion.dataset.objects.some(
    (object) => object.records.length > 0 && !named.has(object.objectApiName.toLowerCase()),
  );
  return {
    masks:
      !choices.mask && objects.every((object) => detectorMasks(object, fields, converted, written)),
    leaveOut: others ? objects : [],
  };
}

/** Whether a replay asked to mask would mask every one of `fields` of `object`, by the detector alone. */
function detectorMasks(
  object: string,
  fields: readonly string[],
  { target }: ReplayPredatesInput['converted'],
  written: ReadonlySet<string>,
): boolean {
  const found = [...target.describes].find(([name]) => name.toLowerCase() === object.toLowerCase());
  if (found === undefined) return false;
  const [objectApiName, describe] = found;
  const keyOf = (name: string): string => `${objectApiName}.${name}`.toLowerCase();
  const masking = replayMaskingOf(
    objectApiName,
    describe.fields
      .filter((field) => written.has(keyOf(field.name)))
      .map(({ name, type, createable, updateable }) => ({
        name,
        type,
        createable,
        ...(updateable !== undefined ? { updateable } : {}),
      })),
    new Map(),
    'standard',
    new PIIDetector(),
  );
  const masked = new Set(masking.fields.map((field) => keyOf(field.name)));
  return fields
    .filter((field) => objectOf(field).toLowerCase() === object.toLowerCase())
    .flatMap(writtenAs)
    .every((name) => !written.has(name) || masked.has(name));
}
