/**
 * Of the fields a DataOps masking wrote over since a checkpoint, those a
 * rewind would write a value from before it back in: the ones it is asked
 * about, the others compared and given back as any field.
 *
 * What this machine keeps of a masking names fields, not records
 * (`dataChangeMarks.ts`). A field its restore had put back but could not prove
 * whole, or that no record of its filter held, was asked about all the same,
 * and set aside: a rewind left what someone had changed in it since. So the
 * org is asked, of each object such a field is of: the records stamped since
 * the checkpoint was read, live or in the recycle bin, their masked fields
 * alone beside the checkpoint's. A field stays asked about when one of them
 *
 * - holds another value than the checkpoint's and moved since the masking
 *   began, five minutes allowed between the two clocks. One that moved before
 *   and not since was never masked: someone changed it, and the rewind gives
 *   it back. A masking whose beginning no line keeps may have reached any;
 * - or was deleted before the masking ended, or is gone for good: the first
 *   comes back with what the masking never read, the second is made again
 *   from the checkpoint. The whole object is asked about then.
 *
 * A masking is dated on this machine's clock, a record on the org's. Found
 * further apart than those five minutes, the dates say nothing: any record
 * may have been masked, and any one deleted left out of it.
 *
 * It stops at the first record that settles every field, which is the first
 * page of an org masked. In doubt — a read the org refused, a count that does
 * not add up — the field stays asked about.
 */

import {
  sanitizeSoqlObjectName,
  type CheckpointObject,
  type OrgCheckpoint,
  type RewindMaskedSince,
} from '@sandforge/shared';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { ACCOUNT } from '../../core/common/platformRecords.js';
import { RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import { sameValue } from '../sync/SyncRunRestore.js';
import {
  OrgReadStopped,
  type CompositeReader,
  type CountedPage,
  type OrgRow,
} from './compositeQueries.js';
import { MASKING_CLOCK_MARGIN_MS, readOf, type DataChangeMark } from './dataChangeMarks.js';
import { endedAfterRead, endedByNow } from './maskingsLeft.js';
import { changeReadsFrom } from './orgStreams.js';
import type { CheckpointFolder } from './OrgCheckpointStore.js';
import type { RewindOrg } from './rewindOrg.js';
import { hasPersonAccounts, maskedOnTheAccount } from './personMaskings.js';
import { SNAPSHOT_CHUNK_IDS, SnapshotIndex } from './snapshotIndex.js';

/** What the reading is given. */
export interface MaskedInDoubtInput {
  checkpoint: OrgCheckpoint;
  folder: CheckpointFolder;
  /** The changes kept of the org, as `maskedSince` was read from them. */
  marks: readonly DataChangeMark[];
  /** What they say was masked since the checkpoint; nothing is read without. */
  maskedSince?: RewindMaskedSince;
  reader: Pick<CompositeReader, 'lane'>;
  org: Pick<RewindOrg, 'serverTime'>;
  now?: () => Date;
}

/**
 * `maskedSince` with only what a rewind may write a value from before the
 * masking back in; undefined when that is nothing.
 *
 * Its `at` stays the last of all the maskings weighed: a list accepted later
 * covers those it was made of.
 *
 * @throws {OrgReadStopped} When the run was stopped.
 */
export async function maskedInDoubt(
  input: MaskedInDoubtInput,
): Promise<RewindMaskedSince | undefined> {
  const { maskedSince, checkpoint } = input;
  if (maskedSince === undefined) return undefined;
  const { fields, madeAgain = [], notCompared = [], maskedAt, ...rest } = maskedSince;
  const asked = new Set<string>();
  const whole = new Set<string>();
  const times = timesOf(input);
  let apart: Promise<boolean> | undefined;
  const clocksApart = (): Promise<boolean> => (apart ??= clocksApartOf(input));
  for (const objectApiName of new Set([...fields, ...madeAgain, ...notCompared].map(objectOf))) {
    const own = fields.filter((field) => objectOf(field) === objectApiName);
    const object = checkpoint.objects.find((each) => each.objectApiName === objectApiName);
    let doubt: Set<string> | 'whole' = 'whole';
    try {
      if (object)
        doubt = await doubtOf(
          input,
          object,
          own.map(nameOf),
          times.get(lower(objectApiName)),
          clocksApart,
        );
    } catch (err: unknown) {
      if (err instanceof OrgReadStopped) throw err;
    }
    if (doubt === 'whole') whole.add(objectApiName);
    for (const field of own) {
      if (doubt === 'whole' || doubt.has(nameOf(field))) asked.add(field);
    }
  }
  // Written on a record made again, or held by one the bin gives back, alone.
  const ofWhole = (names: readonly string[]): string[] =>
    names.filter((field) => whole.has(objectOf(field)));
  const left = {
    fields: fields.filter((field) => asked.has(field)),
    madeAgain: ofWhole(madeAgain),
    notCompared: ofWhole(notCompared),
  };
  const named = new Set([...left.fields, ...left.madeAgain, ...left.notCompared]);
  if (named.size === 0) return undefined;
  return {
    ...rest,
    fields: left.fields,
    ...(left.madeAgain.length > 0 ? { madeAgain: left.madeAgain } : {}),
    ...(left.notCompared.length > 0 ? { notCompared: left.notCompared } : {}),
    ...(maskedAt
      ? {
          maskedAt: Object.fromEntries(
            Object.entries(maskedAt).filter(([field]) => named.has(field)),
          ),
        }
      : {}),
  };
}

/** When the maskings of an object ran: from the first that began, unknown when one does not say, to the last end. */
interface MaskedFrom {
  began?: number;
  ended: number;
}

/** By object, in lower case, when the maskings a rewind of the checkpoint meets ran. */
function timesOf({ marks, checkpoint }: MaskedInDoubtInput): Map<string, MaskedFrom> {
  const read = readOf(checkpoint);
  const times = new Map<string, MaskedFrom>();
  for (const each of maskedOnTheAccount(marks, checkpoint.objects)) {
    if (each.kind !== 'masked' || !endedAfterRead(each, read)) continue;
    const began = each.began === undefined ? undefined : Date.parse(each.began);
    const ended = Date.parse(endedByNow(each).at);
    for (const object of new Set(each.fields.map((field) => lower(objectOf(field))))) {
      const held = times.get(object);
      const from = held === undefined ? began : earliest(held.began, began);
      times.set(object, {
        ...(from !== undefined ? { began: from } : {}),
        ended: Math.max(held?.ended ?? ended, ended),
      });
    }
  }
  return times;
}

/** Whether this machine's clock and the org's are further apart than a masking's dates allow for. */
async function clocksApartOf({ org, now }: MaskedInDoubtInput): Promise<boolean> {
  const here = (now ?? (() => new Date()))().getTime();
  const there = Date.parse(await org.serverTime());
  return !(Math.abs(there - here) < MASKING_CLOCK_MARGIN_MS);
}

/** The earlier of two beginnings, unknown when either is. */
function earliest(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined || b === undefined ? undefined : Math.min(a, b);
}

/** Of `fields` of `object`, those a record may be given a value from before the masking in, or all of it. */
async function doubtOf(
  { checkpoint, folder, reader }: MaskedInDoubtInput,
  object: CheckpointObject,
  fields: readonly string[],
  times: MaskedFrom | undefined,
  clocksApart: () => Promise<boolean>,
): Promise<Set<string> | 'whole'> {
  if (times === undefined) return 'whole';
  const { objectApiName } = object;
  const name = sanitizeSoqlObjectName(objectApiName);
  const index = await SnapshotIndex.read(folder, checkpoint.snapshotId, objectApiName);
  // A person's account keeps its stamp when its contact is masked: every
  // account is read there, and none is known unmasked by its date.
  const everyRow = objectApiName === ACCOUNT && hasPersonAccounts(checkpoint.objects);
  const since = changeReadsFrom(checkpoint.readFrom);
  const readFrom = Date.parse(checkpoint.readFrom);
  const maskedFrom =
    everyRow || times.began === undefined ? -Infinity : times.began - MASKING_CLOCK_MARGIN_MS;
  const maskedUntil = times.ended + MASKING_CLOCK_MARGIN_MS;
  /** Moved before the masking began, or deleted once it had ended: by dates that say so. */
  const dated = async (told: boolean): Promise<boolean> => told && !(await clocksApart());
  const doubt = new Set<string>();
  let seen = 0;
  let whole = false;

  /** The rows of a page the checkpoint holds, weighed against its own. */
  const weigh = async (rows: readonly OrgRow[]): Promise<void> => {
    const open: OrgRow[] = [];
    for (const row of rows) {
      const stamp = Date.parse(String(row.SystemModstamp));
      const deleted = row.IsDeleted === true;
      if (!index.has(row.Id)) {
        // Deleted while the checkpoint was read, which holds it nowhere.
        const taken =
          deleted && stamp >= readFrom && Date.parse(String(row.CreatedDate)) < readFrom;
        if (taken && !index.retired(row.Id)) whole = true;
        continue;
      }
      seen++;
      if (deleted && !(await dated(stamp >= maskedUntil))) whole = true;
      else if (deleted || !(await dated(stamp < maskedFrom))) open.push(row);
    }
    if (whole || fields.length === 0) return;
    for (let at = 0; at < open.length; at += SNAPSHOT_CHUNK_IDS) {
      const chunk = new Map(
        open.slice(at, at + SNAPSHOT_CHUNK_IDS).map((row) => [keyOf(row.Id), row] as const),
      );
      const batches = await index
        .chunk([...chunk.values()].map((row) => String(row.Id)))
        .batches(checkpoint.snapshotId, objectApiName, RECORDS_PER_CALL);
      for await (const batch of batches ?? []) {
        for (const then of batch) {
          const now = chunk.get(keyOf(then.Id));
          if (now === undefined) continue;
          for (const field of fields) if (!sameValue(then[field], now[field])) doubt.add(field);
        }
      }
    }
  };

  const lane = reader.lane();
  try {
    const columns = ['Id', 'IsDeleted', 'SystemModstamp', 'CreatedDate', ...fields];
    let page: CountedPage = await lane.query(
      `SELECT ${columns.map(assertSoqlIdentifier).join(', ')} FROM ${name}` +
        (everyRow ? '' : ` WHERE SystemModstamp >= ${since}`),
      { scanAll: true },
    );
    for (;;) {
      await weigh(page.records);
      if (whole) return 'whole';
      if (page.done) break;
      if (page.nextRecordsUrl === undefined) return 'whole';
      page = await lane.queryMore(page.nextRecordsUrl);
    }
    // Those that never moved, which the checkpoint holds: with those read, all of it.
    if (!everyRow) {
      const archived = object.readMode === 'scanAllLive';
      const still = await lane.query(
        `SELECT COUNT() FROM ${name} WHERE SystemModstamp < ${since}` +
          (archived ? ' AND IsDeleted = false' : ''),
        { scanAll: archived },
      );
      seen += still.totalSize ?? 0;
    }
  } finally {
    lane.close();
  }
  return seen < index.size ? 'whole' : doubt;
}

const lower = (name: string): string => name.toLowerCase();

const objectOf = (field: string): string => field.slice(0, field.indexOf('.'));

const nameOf = (field: string): string => field.slice(field.indexOf('.') + 1);

const keyOf = (id: unknown): string => String(id).slice(0, 15);
