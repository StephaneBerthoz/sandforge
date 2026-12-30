/**
 * What a rewind gave back, kept so a removal of the run that made those
 * records takes them as the run's.
 *
 * A record a test renamed, or deleted, is back as the checkpoint holds it once
 * the org is rewound, and the org dates it from the rewind: later than the run
 * that created it. A removal tells a record someone changed by that date
 * alone, so a destroy that followed a reset kept every record the reset had
 * given back, as if a person had worked on them.
 *
 * So a rewind that went through writes, beside its journal, each record it
 * found as the checkpoint holds it with the rewind's own write the last on it:
 * the date the org had given it when the checkpoint was taken, by whom, and
 * the date the rewind left on it, by whom. A removal handed the list reads a
 * record of it by the first date as long as the org still says the second:
 * what the run made is the run's again. Changed by someone since, the record
 * says a later date, or another user, and is read as it is: that change stays.
 * And a record someone had changed before the checkpoint was taken is given
 * back with that change in it: read by the date of the change, it stays too.
 *
 * A record that still differs once the rewind is through, or that the
 * checkpoint does not hold, is in no list, and reads as changed. So does one
 * that differs where the rewind does not compare: in a field its owner set
 * aside, or a masking since wrote over, or by a new version of a file. The
 * rewind leaves that as it is and its own write is the last on the record: in
 * the list, a removal deleted it with what a person had written there.
 *
 * The list also says when the rewind ran and as which user: what the org made
 * in answer to it — the feed item of a value given back — is no person's, as
 * it is none when an earlier removal of the run made the org write it
 * (`RunRemovalOptions.removalSpans`). But for what the rewind was told someone
 * changed while a call of it waited to go again: theirs, though the org names
 * the rewind's user on it, and named with when it ran.
 *
 * Ids and dates, never a value.
 */

import { randomBytes } from 'node:crypto';
import { open, rename, rm, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import type { ForgeRemovalSpan, OrgCheckpoint } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { fileLines } from '../../core/common/fileLines.js';
import { sayUnknownLine } from '../../core/storage/unreadKept.js';
import { datedByTheOrgAs } from '../../core/common/updateUnlessChanged.js';
import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { changedAsItWroteSchema } from '../forge/journalChanges.js';
import type { OrgRow } from './compositeQueries.js';
import { CHECKPOINT_FILE_MODE, rewindDirOf, type CheckpointFolder } from './OrgCheckpointStore.js';
import { liveSpoolOf, spooledRows } from './orgStreams.js';
import { classFileOf } from './rewindDiff.js';
import { SNAPSHOT_CHUNK_IDS, SnapshotIndex } from './snapshotIndex.js';
import { RecordKeySet } from './spooledRunRecords.js';

/** The file the list is kept in: of a rewind's folder, and of an environment's state. */
export const GIVEN_BACK_FILE = 'given-back.ndjson';

/** Lines written at a time. */
const LINES_PER_WRITE = 2_000;

/** Records of the snapshot read at a time. */
const ROWS_PER_READ = 200;

const idSchema = z.string().regex(/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/, 'not a record id');
const dateSchema = z.string().refine((at) => Number.isFinite(Date.parse(at)), 'not a date');

/** A line of the list: a record given back, or when a rewind ran. */
const lineSchema = z.union([
  z.object({
    id: idSchema,
    /** The date the checkpoint held of it, and the user it named. */
    was: dateSchema,
    wasBy: idSchema.optional(),
    /** The date the rewind left on it, and the user the org named then. */
    now: dateSchema,
    nowBy: idSchema.optional(),
  }),
  z.object({
    span: z.object({
      first: dateSchema,
      last: dateSchema,
      userId: idSchema,
      changedAsItWrote: changedAsItWroteSchema.optional(),
    }),
  }),
]);

/** A line of such a list, as it is kept. */
export type GivenBackLine = z.infer<typeof lineSchema>;

/** The dates of one record given back, in milliseconds, and whom the org named with each. */
interface Dates {
  id: string;
  was: number;
  wasBy?: string;
  now: number;
  nowBy?: string;
}

const keyOf = (id: string): string => id.slice(0, 15);
const isoOf = (ms: number): string => new Date(ms).toISOString();

/** The dates a line keeps of a record. */
function datesOf(line: Exclude<GivenBackLine, { span: unknown }>): Dates {
  const { id, was, wasBy, now, nowBy } = line;
  return {
    id,
    was: Date.parse(was),
    ...(wasBy !== undefined ? { wasBy } : {}),
    now: Date.parse(now),
    ...(nowBy !== undefined ? { nowBy } : {}),
  };
}

/** What a line of a file holds, or nothing for one that does not read. */
export function jsonOf(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** The records rewinds gave back, and when those rewinds ran. */
export class GivenBack {
  private readonly records = new Map<string, Dates>();
  private readonly ran = new Map<string, ForgeRemovalSpan>();

  /**
   * The list a file keeps, or undefined when there is no file.
   *
   * @throws When a line of it does not read as one: read in part, a record of
   *   the rest would be taken for one someone changed, or the other way round.
   */
  static async read(file: string): Promise<GivenBack | undefined> {
    const list = new GivenBack();
    try {
      for await (const row of spooledRows(file)) list.take(lineSchema.parse(row));
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw err;
    }
    return list;
  }

  /**
   * The list of a file added to line by line, by any run of this machine, in
   * the order its writes were made: a record dated anew twice reads by its
   * first date. A line that does not read — one the machine went down on —
   * is left out, and its record read as the org dates it; a whole one this
   * version does not know is said.
   */
  static async gathered(file: string): Promise<GivenBack> {
    const list = new GivenBack();
    try {
      for await (const line of fileLines(file)) {
        const said = jsonOf(line);
        const read = lineSchema.safeParse(said);
        if (!read.success) {
          sayUnknownLine(file, said);
          continue;
        }
        if ('span' in read.data) list.take(read.data);
        else list.follow(datesOf(read.data));
      }
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    return list;
  }

  /** Records listed. */
  get size(): number {
    return this.records.size;
  }

  /** When the rewinds ran, and as which user. */
  get spans(): ForgeRemovalSpan[] {
    return [...this.ran.values()];
  }

  /**
   * Add what a later rewind gave back. A record an earlier one had given back
   * before the checkpoint was taken again is held by that checkpoint with the
   * date the earlier rewind left on it: its first date stays the one the
   * earlier list says.
   */
  add(later: GivenBack): void {
    for (const dates of later.records.values()) this.follow(dates);
    for (const [at, span] of later.ran) this.ran.set(at, span);
  }

  private take(line: GivenBackLine): void {
    if ('span' in line) {
      const { first, last, userId } = line.span;
      this.ran.set(`${first}|${last}|${userId}`, line.span);
      return;
    }
    this.records.set(keyOf(line.id), datesOf(line));
  }

  /**
   * Add a date given after those listed: of a record listed that nobody had
   * changed since, the first date stays, or the one it is given back by when
   * that is earlier still: given back what it held before two runs, one after
   * the other, it is read by the date it had before the first. Someone else's
   * write in the second of the date listed is theirs.
   */
  private follow(dates: Dates): void {
    const key = keyOf(dates.id);
    const before = this.records.get(key);
    // Listed late, of a date given before the one listed began: what lies
    // between the two, or someone else's write in the second they share, is no
    // write of either, and the record reads by the date it had then.
    if (
      before !== undefined &&
      (dates.now < before.was ||
        (dates.now === before.was &&
          before.wasBy !== undefined &&
          dates.nowBy !== undefined &&
          keyOf(before.wasBy) !== keyOf(dates.nowBy)))
    ) {
      return;
    }
    const theirs =
      dates.was === before?.now &&
      dates.wasBy !== undefined &&
      before.nowBy !== undefined &&
      keyOf(dates.wasBy) !== keyOf(before.nowBy);
    if (before === undefined || theirs || !(dates.was <= before.now)) {
      this.records.set(key, dates);
      return;
    }
    const last = dates.now >= before.now ? dates : before;
    const first = dates.was < before.was ? dates : before;
    this.records.set(key, {
      id: dates.id,
      now: last.now,
      ...(last.nowBy !== undefined ? { nowBy: last.nowBy } : {}),
      was: first.was,
      ...(first.wasBy !== undefined ? { wasBy: first.wasBy } : {}),
    });
  }

  /**
   * `row` as it read when the checkpoint was taken, when the rewind's write is
   * still the last on it; `row` itself otherwise.
   */
  asBefore(row: unknown): unknown {
    if (typeof row !== 'object' || row === null) return row;
    const { Id, LastModifiedDate, LastModifiedById } = row as Record<string, unknown>;
    if (typeof Id !== 'string' || typeof LastModifiedDate !== 'string') return row;
    const dates = this.records.get(keyOf(Id));
    if (dates === undefined || !(Date.parse(LastModifiedDate) <= dates.now)) return row;
    const { wasBy, nowBy } = dates;
    const by = typeof LastModifiedById === 'string' ? LastModifiedById : undefined;
    // The org dates to the second: someone else's write in the rewind's own second is theirs.
    if (by !== undefined && nowBy !== undefined && keyOf(by) !== keyOf(nowBy)) return row;
    return datedByTheOrgAs(
      {
        ...row,
        LastModifiedDate: isoOf(dates.was),
        ...(by !== undefined && wasBy !== undefined ? { LastModifiedById: wasBy } : {}),
      },
      row as Record<string, unknown>,
    );
  }

  /** Keep the list in `file`, written beside and renamed over it: its owner's alone. */
  async write(file: string): Promise<void> {
    await writtenWhole(file, async (add) => {
      for (const span of this.ran.values()) await add({ span });
      for (const { id, was, wasBy, now, nowBy } of this.records.values()) {
        await add({
          id,
          was: isoOf(was),
          ...(wasBy !== undefined ? { wasBy } : {}),
          now: isoOf(now),
          ...(nowBy !== undefined ? { nowBy } : {}),
        });
      }
    });
  }
}

/** Write a list's lines whole: into a file of its own beside, renamed over `file` once they are all there. */
async function writtenWhole(
  file: string,
  lines: (add: (line: GivenBackLine) => Promise<void>) => Promise<void>,
): Promise<void> {
  const temp = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
  let handle: FileHandle | undefined = await open(temp, 'wx', CHECKPOINT_FILE_MODE);
  try {
    let held: string[] = [];
    const flush = async (): Promise<void> => {
      if (held.length > 0) await handle?.appendFile(`${held.join('\n')}\n`, 'utf8');
      held = [];
    };
    await lines(async (line) => {
      held.push(JSON.stringify(line));
      if (held.length >= LINES_PER_WRITE) await flush();
    });
    await flush();
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temp, file);
  } catch (err: unknown) {
    await handle?.close();
    await rm(temp, { force: true });
    throw err;
  }
}

/** The rows of a file of a read, or none when it holds none. */
async function* rowsOf(file: string): AsyncGenerator<OrgRow> {
  try {
    for await (const row of spooledRows(file)) yield row;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

/** Where a rewind keeps what it gave back. */
export function givenBackOfRewind(folder: CheckpointFolder, rewindId: string): string {
  return join(rewindDirOf(folder, rewindId), GIVEN_BACK_FILE);
}

/** What a rewind that went through hands {@link keepGivenBack}. */
export interface RewindThrough {
  folder: CheckpointFolder;
  checkpoint: Pick<OrgCheckpoint, 'snapshotId' | 'objects'>;
  rewindId: string;
  /** The folder of its last read of the org, once everything was written. */
  readDir: string;
  /** Whether the last write on a record, dated `at`, is the rewind's own. */
  isOwn: (id: string, row: { by?: string; at: string }) => boolean;
  /**
   * When it wrote, from an instant of the org's clock to a date of it; as which
   * user, empty when the org did not say; and the records it was told someone
   * changed meanwhile (`core/engine/changedAsItWrote.ts`).
   */
  ran: { from: number; until: string; userId: string; changedAsItWrote: readonly string[] };
  /** When its removals ran, and as which user. */
  spans: readonly ForgeRemovalSpan[];
}

/** The org dates to the second: what is written within one may be dated at its start. */
const ORG_DATE_GRAIN_MS = 1_000;

/** When a rewind wrote, as a removal reads it: its own removals, then the whole of it. */
function spansOf({ ran, spans }: RewindThrough): readonly ForgeRemovalSpan[] {
  const { from, until, userId, changedAsItWrote } = ran;
  if (userId === '') return spans;
  const own: ForgeRemovalSpan = { first: isoOf(from - ORG_DATE_GRAIN_MS), last: until, userId };
  if (changedAsItWrote.length > 0) own.changedAsItWrote = [...changedAsItWrote];
  return [...spans, own];
}

/**
 * Keep, beside a rewind's journal, the records it left as the checkpoint holds
 * them: those its last read of the org found written since the checkpoint and
 * no different from it (`touched`), in the fields it sets aside either, the
 * last write on them its own. They are read a chunk at a time: a rewind may
 * give back every record of an org.
 *
 * @returns What the rewind says when they could not be; nothing once they are.
 */
export async function keepGivenBack(rewind: RewindThrough): Promise<string | undefined> {
  try {
    await listGivenBack(rewind);
    return undefined;
  } catch (err: unknown) {
    return (
      `What the rewind gave back could not be listed (${extractErrorMessage(err)}): a removal ` +
      'of the run that made those records reads them as changed since, and keeps them.'
    );
  }
}

/** What {@link keepGivenBack} does. */
async function listGivenBack(rewind: RewindThrough): Promise<void> {
  const { folder, checkpoint, readDir } = rewind;
  const theirs = new RecordKeySet();
  for (const id of rewind.ran.changedAsItWrote) theirs.add(id);
  await writtenWhole(givenBackOfRewind(folder, rewind.rewindId), async (add) => {
    for (const { first, last, userId, changedAsItWrote } of spansOf(rewind))
      await add({
        span: { first, last, userId, ...(changedAsItWrote ? { changedAsItWrote } : {}) },
      });
    for (const { objectApiName } of checkpoint.objects) {
      const asHeld = new RecordKeySet();
      const newVersion = new RecordKeySet();
      for await (const { Id } of rowsOf(classFileOf(readDir, objectApiName, 'newFileVersion'))) {
        if (typeof Id === 'string') newVersion.add(Id);
      }
      for await (const { Id, aside } of rowsOf(classFileOf(readDir, objectApiName, 'touched'))) {
        if (typeof Id !== 'string' || aside === true) continue;
        if (!newVersion.has(Id) && !theirs.has(Id)) asHeld.add(Id);
      }
      if (asHeld.size === 0) continue;
      const index = await SnapshotIndex.read(folder, checkpoint.snapshotId, objectApiName);
      let chunk = new Map<string, { now: string; nowBy?: string }>();
      const settle = async (): Promise<void> => {
        const batches = await index
          .chunk([...chunk.keys()])
          .batches(checkpoint.snapshotId, objectApiName, ROWS_PER_READ);
        for await (const batch of batches ?? []) {
          for (const { Id, LastModifiedDate: was, LastModifiedById: wasBy } of batch) {
            const now = typeof Id === 'string' ? chunk.get(keyOf(Id)) : undefined;
            if (typeof Id !== 'string' || now === undefined || typeof was !== 'string') continue;
            await add({
              id: Id,
              was,
              ...(typeof wasBy === 'string' ? { wasBy } : {}),
              ...now,
            });
          }
        }
        chunk = new Map();
      };
      for await (const row of rowsOf(liveSpoolOf(readDir, objectApiName))) {
        const { Id, LastModifiedDate: at, LastModifiedById: by } = row;
        if (typeof Id !== 'string' || typeof at !== 'string' || !asHeld.has(Id)) continue;
        if (!rewind.isOwn(Id, { at, ...(typeof by === 'string' ? { by } : {}) })) continue;
        chunk.set(keyOf(Id), { now: at, ...(typeof by === 'string' ? { nowBy: by } : {}) });
        if (chunk.size >= SNAPSHOT_CHUNK_IDS) await settle();
      }
      if (chunk.size > 0) await settle();
    }
  });
}

/** Reads the list a removal is handed, when it is. */
export type GivenBackReader = () => Promise<GivenBack | undefined>;

/**
 * `org` as a removal of a run reads it, the records rewinds gave back read as
 * they were before: see the module's comment. `org` itself with no list.
 */
export function asGivenBack<T extends Pick<RemovalOrg, 'query' | 'queryDeleted'>>(
  org: T,
  read: GivenBackReader | undefined,
): T {
  if (read === undefined) return org;
  const before =
    <P extends unknown[], A extends { records: unknown[] }>(ask: (...asked: P) => Promise<A>) =>
    async (...asked: P): Promise<A> => {
      const list = await read();
      const answer = await ask(...asked);
      return list === undefined
        ? answer
        : { ...answer, records: answer.records.map((row) => list.asBefore(row)) };
    };
  const own = new Map<PropertyKey, unknown>([
    ['query', before((...asked: Parameters<RemovalOrg['query']>) => org.query(...asked))],
    ['queryDeleted', before((soql: string) => org.queryDeleted(soql))],
    [
      'givenBackSpans',
      async () => [
        ...((await (org as Partial<RemovalOrg>).givenBackSpans?.()) ?? []),
        ...((await read())?.spans ?? []),
      ],
    ],
  ]);
  return new Proxy(org, {
    get(target, name) {
      if (own.has(name)) return own.get(name);
      const value: unknown = Reflect.get(target, name, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
