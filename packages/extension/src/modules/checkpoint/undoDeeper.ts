/**
 * What the undo of a rewind brings back that the rewind's journal never
 * named: the records deeper than the objects it names, a task under a contact
 * outside the checkpoint that went with its account.
 *
 * A rewind names each record it deletes, and of what went with them outside
 * the checkpoint, the objects one level down (`outsideAlong.ts`). A masking of
 * an object deeper than those had been said as one the undo may bring back,
 * whether or not a record of it was in the recycle bin; and once undone, the
 * masked values it put back were told to no later rewind. The undo gives back
 * what the recycle bin holds: it is asked there, one read of one record per
 * object DataOps masked in the org, whatever the size of the rewind.
 *
 * What went with a record is told from what someone deleted on their own by
 * its stamps: a delete writes its date and its user on the record and on all
 * that goes with it, as deep as it goes, and nothing moves them while they
 * stay in the bin. A record of the object there under the user of the rewind,
 * within its time, came with it. An object the org would not answer for, or
 * the undo's user is not proven to see, is said unread: neither there nor
 * gone.
 */

import type { ChangedSince } from './dataChangeMarks.js';
import { latest, maskedObjectsOf } from './dataChangeMarks.js';
import type { CheckpointFolder } from './OrgCheckpointStore.js';
import type { ActAccess } from './rewindAccess.js';
import type { RewindOrg } from './rewindOrg.js';
import type { UndoWrites } from './undoPredates.js';

/** How far this machine's clock, which dates a rewind's end, may be from the org's. */
const CLOCKS_APART_MS = 5 * 60_000;

/** The objects a masking of the org names that the journal does not, as the recycle bin tells them. */
export interface DeeperInBin {
  /** The rewind sent records of them there, which its undo brings back. */
  found: string[];
  /** It holds none of them that the rewind sent there. */
  gone: string[];
  /** The org would not say, or not to this user. */
  unread: string[];
}

/** What a read of the bin is told of the rewind. */
export interface DeeperRead {
  org: Pick<RewindOrg, 'queryDeleted'>;
  folder: CheckpointFolder;
  plans: Pick<UndoWrites, 'beganAt' | 'comesUnnamed'>;
  /** The checkpoint's objects: the journal names each of their records. */
  held: ReadonlyArray<{ objectApiName: string }>;
  /** The users the rewind wrote as, one per pass. Asked only when the bin is read. */
  users: () => Promise<readonly string[]>;
  /** When it ended, on this machine's clock; now, of one stopped part way. */
  endedAt: string;
  access: Pick<ActAccess, 'unseenOf'>;
}

/**
 * Of the objects DataOps masked in the org, those outside the checkpoint that
 * the journal of the rewind names nowhere, as the recycle bin holds them now.
 * Nothing is read when the journal says nothing went along unnamed.
 */
export async function deeperInBin(read: DeeperRead): Promise<DeeperInBin> {
  const answer: DeeperInBin = { found: [], gone: [], unread: [] };
  const { outside, unseen, unsaid } = read.plans.comesUnnamed;
  if (!unsaid && outside.length + unseen.length === 0) return answer;
  const known = new Set(
    [...outside, ...read.held.map((object) => object.objectApiName)].map(lowered),
  );
  const asked = (await maskedObjectsOf(read.folder)).filter((name) => !known.has(lowered(name)));
  if (asked.length === 0) return answer;
  const blind = new Set((await read.access.unseenOf(asked)).map(lowered));
  // A stamp holds no fraction of a second.
  const from = isoOf(Math.floor(Date.parse(read.plans.beganAt) / 1000) * 1000);
  const to = isoOf(Date.parse(read.endedAt) + CLOCKS_APART_MS);
  const users = [...new Set(await read.users())].map((id) => `'${id}'`).join(', ');
  for (const objectApiName of asked) {
    let records: unknown[] | undefined;
    try {
      ({ records } = await read.org.queryDeleted(
        `SELECT Id FROM ${objectApiName} WHERE IsDeleted = true AND SystemModstamp >= ${from} ` +
          `AND SystemModstamp <= ${to} AND LastModifiedById IN (${users}) LIMIT 1`,
      ));
    } catch {
      // Refused, or an object that keeps no such stamp: not known.
    }
    if ((records?.length ?? 0) > 0) answer.found.push(objectApiName);
    else if (records === undefined || blind.has(lowered(objectApiName))) {
      answer.unread.push(objectApiName);
    } else answer.gone.push(objectApiName);
  }
  return answer;
}

/**
 * `since` with what the recycle bin told of the objects the journal does not
 * name: a field said to maybe come back does, or does not and is left out. One
 * of an object the org would not answer for stays said as it was.
 */
export function sinceWithDeeper(since: ChangedSince, deeper: DeeperInBin): ChangedSince {
  const { maskedSince, ...rest } = since;
  const may = maskedSince?.mayComeBack;
  if (!maskedSince || !may) return since;
  const found = new Set(deeper.found.map(lowered));
  const gone = new Set(deeper.gone.map(lowered));
  const maybe = new Set(may);
  const fields = maskedSince.fields.filter(
    (field) => !maybe.has(field) || !gone.has(objectOf(field)),
  );
  const [first, ...others] = fields;
  if (first === undefined) return rest;
  const mayComeBack = may.filter(
    (field) => !found.has(objectOf(field)) && !gone.has(objectOf(field)),
  );
  const endedAt = (field: string): string => maskedSince.maskedAt?.[field] ?? maskedSince.at;
  return {
    ...rest,
    maskedSince: {
      fields,
      ...(mayComeBack.length > 0
        ? {
            mayComeBack,
            maskedAt: Object.fromEntries(fields.map((field) => [field, endedAt(field)])),
          }
        : {}),
      at: others.reduce((at, field) => latest(at, endedAt(field)), endedAt(first)),
    },
  };
}

/**
 * `since` without what the undo only may bring back: all this machine's files
 * are sure of, before the recycle bin is asked.
 */
export function sureOf(since: ChangedSince): ChangedSince {
  const gone = (since.maskedSince?.mayComeBack ?? []).map(objectOf);
  return sinceWithDeeper(since, { found: [], gone, unread: [] });
}

const lowered = (name: string): string => name.toLowerCase();

/** The object of `Object.Field`, lowercased. */
function objectOf(field: string): string {
  return lowered(field.slice(0, field.indexOf('.')));
}

function isoOf(ms: number): string {
  return new Date(ms).toISOString();
}
