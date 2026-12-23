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
 * Replayed into the sandbox its org became once refreshed, the checkpoint
 * would bring a person erased there since back into it: that sandbox's own
 * erasures count too. Its maskings do not: they wrote over the records the
 * refresh copied, never those the checkpoint holds, and a sandbox is masked
 * after a refresh, then given its testers' records back, in that order. That
 * holds of those kept under the Organization Id it had before as well, as they
 * are while the registry still holds it.
 */

import { dirname, join } from 'node:path';
import type {
  CheckpointReplayChangedSince,
  CheckpointReplayChoices,
  CheckpointReplayRefusal,
  OrgCheckpoint,
} from '@sandforge/shared';
import { PIIDetector } from '../../../core/precheck/PIIDetector.js';
import {
  dataChangesBeforeRefresh,
  dataChangesOf,
  latest,
  minuteOf,
  type DataChangeMark,
} from '../dataChangeMarks.js';
import { organizationKey, type CheckpointFolder } from '../OrgCheckpointStore.js';
import { fieldsWrittenAs } from '../undoPredates.js';
import type { ReplayConversion, ReplayTarget } from './checkpointToDataset.js';
import { replayMaskingOf } from './replayMasking.js';
import { sameSandboxRefreshed, type ReplayGuardTarget } from './replaySourceGuard.js';

/** What was accepted of a replay that sets up what was masked, or a person who was erased. */
export interface ReplayAccepted {
  acceptUnmask?: boolean;
  acceptErased?: boolean;
}

/** What {@link replayChangedSince} is given: a replay read whole, nothing of it written yet. */
export interface ReplayPredatesInput {
  folder: Pick<CheckpointFolder, 'dir' | 'organizationId'>;
  checkpoint: Pick<OrgCheckpoint, 'name' | 'readFrom' | 'org'>;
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
  accepted: ReplayAccepted;
}

/**
 * What of the maskings and erasures ended since the checkpoint began to be
 * read a replay would set up again, with its refusal unless accepted;
 * undefined when nothing. Read from this machine's files alone.
 *
 * @throws When they cannot be read: a replay that cannot tell writes nothing.
 */
export async function replayChangedSince(
  input: ReplayPredatesInput,
): Promise<CheckpointReplayChangedSince | undefined> {
  const from = Date.parse(input.checkpoint.readFrom);
  const since = (await marksOf(input)).filter((mark) => !(Date.parse(mark.at) <= from));
  if (since.length === 0) return undefined;

  const { dataset, summary } = input.converted.conversion;
  const written = fieldsWithAValue(dataset.objects);
  const maskedAgain = new Set(summary.masked.fields.map((field) => field.toLowerCase()));
  const goesAsRead = (field: string): boolean =>
    writtenAs(field).some((name) => written.has(name) && !maskedAgain.has(name));
  const masked = new Map<string, string>();
  let maskedAt: string | undefined;
  const erased = new Set<string>();
  let erasedAt: string | undefined;
  for (const mark of since) {
    if (mark.kind === 'erased') {
      for (const object of mark.objects) erased.add(object);
      erasedAt = latest(erasedAt, mark.at);
      continue;
    }
    for (const field of mark.fields.filter(goesAsRead)) {
      const key = field.toLowerCase();
      if (!masked.has(key)) masked.set(key, field);
      maskedAt = latest(maskedAt, mark.at);
    }
  }
  if (maskedAt === undefined && erasedAt === undefined) return undefined;
  const said: CheckpointReplayChangedSince = {
    ...(maskedAt !== undefined
      ? {
          maskedSince: {
            fields: [...masked.values()].sort(),
            at: maskedAt,
            ...(input.accepted.acceptUnmask === true ? { givenBack: true as const } : {}),
          },
        }
      : {}),
    ...(erasedAt !== undefined
      ? { erasedSince: { objects: [...erased].sort(), at: erasedAt } }
      : {}),
  };
  const refusal = refusalOf(said, input, written);
  return { ...said, ...(refusal ? { refusal } : {}) };
}

/** What a replay's entry in the audit trail says it went on with, accepted: flags only. */
export function replaySinceAudit(
  since: CheckpointReplayChangedSince | undefined,
): Record<string, true> {
  if (since === undefined || since.refusal !== undefined) return {};
  return {
    ...(since.maskedSince ? { replayUnmaskAccepted: true as const } : {}),
    ...(since.erasedSince ? { replayErasedAccepted: true as const } : {}),
  };
}

/**
 * The maskings and erasures kept for the checkpoint's org, and the erasures of
 * the sandbox it became once refreshed when the replay goes into it.
 */
async function marksOf({
  folder,
  checkpoint,
  target,
}: Pick<ReplayPredatesInput, 'folder' | 'checkpoint' | 'target'>): Promise<DataChangeMark[]> {
  if (sameSandboxRefreshed(checkpoint.org, target) === undefined) return dataChangesOf(folder);
  const organizationId = organizationKey(target.organizationId);
  // `dir` is that of a checkpoint of the org: its marks are beside it.
  const dir = join(dirname(dirname(folder.dir)), organizationId, 'checkpoint');
  const itself = { dir, organizationId };
  const refreshed = await dataChangesOf(itself);
  return [
    ...(await dataChangesBeforeRefresh(folder, itself)),
    ...refreshed.filter((mark) => mark.kind === 'erased'),
  ];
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

/** The refusal of the replay, naming only what was not accepted; nothing when all of it was. */
function refusalOf(
  since: CheckpointReplayChangedSince,
  input: ReplayPredatesInput,
  written: ReadonlySet<string>,
): CheckpointReplayRefusal | undefined {
  const { checkpoint, target, accepted } = input;
  const masked = accepted.acceptUnmask === true ? undefined : since.maskedSince;
  const erased = accepted.acceptErased === true ? undefined : since.erasedSince;
  if (!masked && !erased) return undefined;
  const org = checkpoint.org.alias ?? checkpoint.org.username;
  const taken = `after checkpoint '${checkpoint.name}' was taken`;
  const flags = [
    ...(masked ? ['--accept-unmask'] : []),
    ...(erased ? ['--accept-erased'] : []),
  ].join(' and ');
  // What leaves the masked fields out says nothing of the person erased.
  const without = masked && !erased ? waysWithout(masked.fields, input, written) : undefined;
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
          `${taken}: its replay would set ${target.name} up with the values from before the ` +
          'masking. '
        : '') +
      (erased
        ? `DataOps erased a person's records from ${org} (${erased.objects.join(', ')}) on ` +
          `${minuteOf(erased.at)}, ${taken}: it may still hold them, and its replay would create ` +
          `them again in ${target.name}. `
        : '') +
      'Replay refused; accept it under its simulation in the Checkpoint panel, or give ' +
      `${flags} to sandforge checkpoint replay, to replay it all the same${ways}. ` +
      'Nothing was written.',
    params: {
      target: target.name,
      ...(masked ? { fields: masked.fields.join(', ') } : {}),
      ...(erased ? { objects: erased.objects.join(', ') } : {}),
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
