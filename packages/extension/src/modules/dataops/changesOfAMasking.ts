/**
 * What a masking run gives {@link ChangedSinceSnapshot}: where its snapshots
 * keep what records held since, and how its org says who changed them.
 */

import type { ForgeTargetAutomation } from '@sandforge/shared';
import type { OrgClock } from '../../core/common/orgClock.js';
import type { PagedReads } from '../../core/common/soqlQueryHelper.js';
import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { idKey } from '../forge/sample/sampleRank.js';
import { soqlDateTimeOf } from '../sync/SyncDelta.js';
import { rowsById } from './archivedActivities.js';
import {
  ChangedSinceSnapshot,
  lastChangesIn,
  lastChangesStatement,
  mayWriteOthers,
  type ChangesOfARun,
} from './changedSinceSnapshot.js';
import type { MaskingCheckpoint } from './MaskingCheckpointStore.js';
import { sameObject } from './maskedRows.js';
import { maskingPage } from './maskingPages.js';
import type { MaskingOfSnapshot } from './maskingVerification.js';
import { PersonMaskedTwice, type PeopleTwice } from './personMaskedTwice.js';
import type { BackupSet, BackupSlice } from './slices/backupSet.js';
import { ValuesSent } from './valuesSent.js';

type Row = Record<string, unknown>;

/** The masking run it is of. */
export interface MaskingOfChanges {
  orgId: string;
  conn: PagedReads;
  /** Where the lines are kept, beside the rows of the snapshots. */
  kept: { since: ChangesOfARun['lines']; keepSince: ChangesOfARun['keep'] };
  config: Pick<ConfigStore, 'get' | 'getKeysByPrefix'>;
  /** What the org runs as it writes; undefined when it was not read. */
  automation?: ForgeTargetAutomation;
  clock: OrgClock;
  runUser: ChangesOfARun['runUser'];
  /** Whether the run may send so many requests more, before each it does without. */
  may: (requests: number) => boolean;
  /** Told of each request answered. */
  asked: (what: string) => void;
  /** The run it carries on. */
  resumed?: MaskingCheckpoint;
  /** The snapshot it keeps the values it writes over in: nothing is told of a run that keeps none. */
  copies: { snapshotId: string; takenAt?: string } | undefined;
  /** The same of a run in slices, a snapshot a slice. */
  sliceSet: BackupSet | undefined;
  /** Its contacts and its accounts, when it masks both in an org with person accounts. */
  twice: PeopleTwice | undefined;
}

/** When the snapshot of a masking, or the first of its slices, began to be read. */
const takenAtOf = ({ copies, sliceSet }: MaskingOfChanges): string | undefined =>
  copies?.takenAt ?? sliceSet?.startedAt;

/** What a snapshot says of itself, as far as another masking's is told by it. */
interface SnapshotKept {
  orgId?: string;
  timestamp?: string;
  setId?: string;
  masking?: Partial<Pick<MaskingOfSnapshot, 'rules'>>;
  objects?: ReadonlyArray<{ objectApiName: string }>;
}

/** What tells, for a masking run, what someone changed on its records since its snapshot was read. */
export function changesOfAMasking(of: MaskingOfChanges): ChangedSinceSnapshot | undefined {
  const { conn, resumed, clock, copies, sliceSet, twice } = of;
  if (!copies && !sliceSet) return undefined;
  const slicesOf = (name: string): readonly BackupSlice[] =>
    sliceSet?.objects.find((o) => sameObject(o.objectApiName, name))?.slices ?? [];
  const people =
    twice &&
    new PersonMaskedTwice({
      twice,
      lines: (...asked) => of.kept.since(...asked),
      keep: (...asked) => of.kept.keepSince(...asked),
      held: () => (copies ? [{ snapshotId: copies.snapshotId }] : slicesOf(twice.first)),
      carriesOn: resumed !== undefined,
    });
  // An update of a contact writes its person account, and the other way round.
  const automated = !!twice || of.automation === undefined || mayWriteOthers(of.automation);
  return new ChangedSinceSnapshot({
    ...(people ? { people } : {}),
    lines: (...asked) => of.kept.since(...asked),
    keep: (...asked) => of.kept.keepSince(...asked),
    automated,
    sent: new ValuesSent({
      copied: automated,
      ...(resumed && !resumed.wroteNothing ? { before: () => linesBefore(of, resumed) } : {}),
    }),
    runUser: of.runUser,
    startedAt: Date.now(),
    aheadMs: () => clock.aheadMs(),
    lastChanges: async (objectApiName, ids) => {
      if (!of.may(2)) return undefined;
      const taken = Date.parse(takenAtOf(of) ?? '');
      const since = Number.isFinite(taken)
        ? soqlDateTimeOf(new Date(taken + (await clock.aheadMs()) - 60_000).toISOString())
        : undefined;
      try {
        const soql = lastChangesStatement(objectApiName, ids, since);
        const rows = await rowsById(conn, objectApiName, soql);
        of.asked(`dataops:anonymize who changed ${objectApiName}`);
        return lastChangesIn(rows);
      } catch {
        // Not told: what changed is kept in doubt.
        return undefined;
      }
    },
    ...(resumed
      ? {
          resumed: {
            stoppedAt: resumed.savedAt,
            rebuilt: resumed.rebuilt === true,
            maskedByAnother: (objectApiName) =>
              maskedByAnother(of, resumed, objectApiName, automated),
          },
        }
      : {}),
  });
}

/** The lines the runs before kept beside each object they masked, of every snapshot of theirs. */
async function* linesBefore(
  { kept, copies, sliceSet }: MaskingOfChanges,
  resumed: MaskingCheckpoint,
): AsyncGenerator<readonly Row[]> {
  const parts = copies
    ? resumed.objects.map(({ objectApiName }) => ({ ...copies, objectApiName }))
    : (sliceSet?.objects ?? []).flatMap(({ objectApiName, slices }) =>
        slices.map(({ snapshotId }) => ({ snapshotId, objectApiName })),
      );
  for (const { snapshotId, objectApiName } of parts) {
    yield* await kept.since(snapshotId, objectApiName);
  }
}

/**
 * The fields of the object another masking may have written, told by the
 * snapshots taken here since this one's was: those its rules name, or every
 * one when they are not at hand, or when what it wrote on any object could be
 * copied on this one.
 */
function maskedByAnother(
  of: MaskingOfChanges,
  resumed: MaskingCheckpoint,
  objectApiName: string,
  copied: boolean,
): ReadonlySet<string> | 'every' | undefined {
  const { config, orgId } = of;
  const takenAt = takenAtOf(of);
  const fields = new Set<string>();
  for (const key of config.getKeysByPrefix('backup:')) {
    const id = key.slice('backup:'.length);
    if (id.includes(':') || id === `${resumed.id}-snapshot`) continue;
    const other = config.get<SnapshotKept>(key);
    if (other?.orgId !== orgId) continue;
    if (other.masking === undefined && other.setId === undefined) continue;
    if (other.setId !== undefined && other.setId === resumed.setId) continue;
    if ((other.timestamp ?? '') < (takenAt ?? resumed.savedAt)) continue;
    if (copied) return 'every';
    if (!(other.objects ?? []).some((o) => sameObject(o.objectApiName, objectApiName))) continue;
    const rules = other.masking?.rules;
    if (rules === undefined) return 'every';
    for (const rule of rules) {
      if (sameObject(rule.objectApiName, objectApiName))
        fields.add(rule.fieldApiName.toLowerCase());
    }
  }
  return fields.size > 0 ? fields : undefined;
}

/** The field that dates the last change of an object's records: of a comment on a post, the system's alone. */
export function lastChangeField(fields: ReadonlyArray<{ name: string }>): string | undefined {
  return ['LastModifiedDate', 'SystemModstamp'].find((name) =>
    fields.some((field) => field.name === name),
  );
}

/** What {@link latestInSlice} is given of the slice, and of the run. */
export interface SliceMasked {
  conn: PagedReads;
  objectApiName: string;
  /** What the run reads of the object. */
  fields: string;
  /** The fields it writes of a row. */
  written: (row: Row) => readonly string[];
  slice: BackupSlice;
  /** What dates the last change of its records ({@link lastChangeField}): every one is read again without it. */
  changedAt: string | undefined;
  /** The rows its file holds, batch by batch. */
  batches: AsyncIterable<Row[]>;
  /** The last record of it the run it carries on had done, when that one stopped in it. */
  position: string | undefined;
  /** How many rows a page of the org's holds. */
  pageSize: number;
  /** Whether the run may send one request more. */
  may: () => boolean;
  /** Told of each read as it begins: the rows given after it are as the org held them then. */
  reading: () => void;
  asked: (what: string) => void;
}

/**
 * The rows of a slice's file still to mask, batch by batch, as the org holds
 * them a page before they are written: a slice is masked from its file, which
 * holds what they held as it was read, minutes ago or, of the one a run
 * stopped in, days. What someone changed since is asked of the org page after
 * page, for the run to keep before it writes over it.
 *
 * @returns Batch by batch; undefined in place of one when the run may not ask
 *   the org: it stops there.
 * @throws When the file no longer holds the record the run stopped at, or what
 *   reading it threw, once the rows it gave before were given.
 */
export async function* latestInSlice(
  changes: ChangedSinceSnapshot | undefined,
  of: SliceMasked,
): AsyncGenerator<Row[] | undefined> {
  const { objectApiName, slice, batches, position, pageSize } = of;
  await changes?.of(slice.snapshotId, objectApiName, of.written, [], false);
  let after = position ?? slice.afterId;
  for await (const page of inPages(past(batches, position, slice, objectApiName), pageSize)) {
    const now = of.may() ? await changedInPage(of, page, after) : undefined;
    if (!now) {
      yield undefined;
      return;
    }
    for (const rows of page) yield rows.map((row) => changes?.latest(row, now) ?? row);
    after = String(page.at(-1)?.at(-1)?.Id);
  }
}

/** The records of a page of a slice's file that changed since the slice was read, by Id, as the org holds them now. */
async function changedInPage(
  { conn, objectApiName, fields, slice, changedAt, may, reading, asked }: SliceMasked,
  page: readonly Row[][],
  afterId: string | undefined,
): Promise<ReadonlyMap<string, Row> | undefined> {
  const last = String(page.at(-1)?.at(-1)?.Id);
  // No more than the file holds of them: an org that read a slice halved reads this one too.
  const size = page.reduce((sum, rows) => sum + rows.length, 0);
  const conditions = [
    `Id <= '${last}'`,
    ...(slice.readSince !== undefined && changedAt !== undefined
      ? [`${changedAt} >= ${soqlDateTimeOf(slice.readSince)}`]
      : []),
  ].join(' AND ');
  const changed = new Map<string, Row>();
  reading();
  for (let after = afterId; ;) {
    const read = await maskingPage(conn, objectApiName, fields, size, after, conditions);
    asked(`dataops:anonymize query ${objectApiName}`);
    for (const row of read.records) changed.set(idKey(String(row.Id)), row);
    after = read.records.at(-1)?.Id as string | undefined;
    if (!read.truncated || after === undefined || idKey(after) === idKey(last)) return changed;
    if (!may()) return undefined;
  }
}

/** The rows after `position`, those a run had done of the slice left out; every one without it. */
async function* past(
  batches: AsyncIterable<Row[]>,
  position: string | undefined,
  slice: BackupSlice,
  objectApiName: string,
): AsyncGenerator<Row[]> {
  let passed = position === undefined;
  for await (const batch of batches) {
    // Passed by equality, not compared: the file's order is the statement's,
    // and the run never orders ids itself.
    const at = passed ? -1 : batch.findIndex((row) => row.Id === position);
    if (!passed && at < 0) continue;
    passed = true;
    const rows = batch.slice(at + 1);
    if (rows.length > 0) yield rows;
  }
  if (!passed) {
    throw new Error(
      `The snapshot of slice ${slice.index} of ${objectApiName} no longer holds the row the run ` +
        'stopped at: it is not the file the slice was masked from, and nothing more of it ' +
        'was masked.',
    );
  }
}

/** `batches`, as many at a time as hold `size` rows; those read before an error are given before it is thrown. */
async function* inPages(batches: AsyncIterable<Row[]>, size: number): AsyncGenerator<Row[][]> {
  let page: Row[][] = [];
  let rows = 0;
  let failed: { err: unknown } | undefined;
  try {
    for await (const batch of batches) {
      page.push(batch);
      rows += batch.length;
      if (rows < size) continue;
      yield page;
      page = [];
      rows = 0;
    }
  } catch (err: unknown) {
    failed = { err };
  }
  if (page.length > 0) yield page;
  if (failed) throw failed.err;
}

/** The slice a masking stopped in: the one it had begun to mask, or the last it finished. */
export function sliceStoppedIn(slices: readonly BackupSlice[]): BackupSlice | undefined {
  return slices.find((slice) => slice.state === 'masking') ?? slices.at(-1);
}
