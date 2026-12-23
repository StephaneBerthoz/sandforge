/**
 * What tells, of a clone cut and taken up, the records a part restamped by
 * writing under them from those a person changed.
 *
 * The org dates a record anew when another is written under it: an order
 * whose items go in has its total recalculated, and reads as modified then,
 * by whoever wrote the items. Cut after two orders and taken up for their
 * items, live, a run had one of them restamped so, still in Draft, no line of
 * the journal saying the run had touched it; the removal read it as changed
 * since the run and kept it, with its items, prices, products and account: 2
 * records of 14 went, the others only with `--include-changed`, which takes
 * what people changed too.
 *
 * Such a record says when it was last modified, and by whom, not whether a
 * person had changed it before the part wrote under it: the run's stamp
 * covers theirs. So a part that takes a run up reads, before its first write,
 * what changed since the part before it ended among the records the run
 * created, and keeps it in the journal ({@link noteChangedAtResume}). A
 * removal then takes for the run's own a record of an earlier part last
 * modified while a later part wrote, by the run's user, under which that part
 * wrote, when no part found it changed as it began ({@link ownLaterWrites});
 * and keeps one a part found changed, whatever the run wrote to it after. A
 * journal that says nothing of it — kept by a version before, or a read the
 * org refused — leaves the record changed since the run, as it read before.
 *
 * It is read once, as the part begins. A change made while the part runs,
 * before it writes under that record, is covered by the run's stamp with
 * nothing left to show it: the record goes with the run, as one changed
 * before the end of a run never cut does.
 */
import type { ForgeFoundAtResume } from '@sandforge/shared';
import * as z from 'zod';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import {
  idLists,
  inPool,
  readRecordsById,
  RECORDS_PER_CALL,
  type OrgSession,
} from '../dataops/RecordRemoval.js';

/** The tag of the line that keeps what a part found changed of one object as it began. */
export const FOUND_AT_RESUME_TAG = 'h';

/**
 * Records one read takes, the last modified first: what a cut part wrote just
 * before it stopped comes back with what changed since, and a read that fills
 * says from when it is whole.
 */
const FOUND_LIMIT = 2_000;

/**
 * How long before the last call of the part cut the read goes back: the
 * clocks of the two orgs' machines and of this one may differ by a few
 * minutes, and an earlier start only brings back more of the run's own.
 */
const CLOCK_SLACK_MS = 10 * 60_000;

/** Reads sent at once. */
const READS_AT_ONCE = 4;

/** Reads refused in a row past which the others are not asked: the org is out of reach. */
const REFUSED_IN_A_ROW = 3;

/** Rows one read of what hangs from a record takes. */
const UNDER_LIMIT = 2_000;

/** The second the org rounds its dates to. */
const THE_SECOND_MS = 1_000;

/**
 * How long after a record is written under another the org may date that one:
 * in the same transaction, whose triggers and roll-ups take seconds.
 */
const RESTAMPED_WITHIN_MS = 60_000;

const idSchema = z.string().regex(/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/);
const lineSchema = z.tuple([
  z.literal(FOUND_AT_RESUME_TAG),
  z.string().min(1),
  z.string().min(1),
  z.array(z.tuple([idSchema, z.string(), z.string()])),
]);

/** A record by its first fifteen characters. */
const keyOf = (id: string): string => id.slice(0, 15);

/** A date the org gave, as a time; NaN for none. */
const timeOf = (value: unknown): number =>
  typeof value === 'string' ? Date.parse(value) : Number.NaN;

/** A date for a SOQL condition: to the second, as the org dates records. */
function soqlDate(epoch: number): string {
  return new Date(epoch).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** The line of a run's journal that keeps `found`. */
export function foundAtResumeLine(found: ForgeFoundAtResume): string {
  return JSON.stringify([
    FOUND_AT_RESUME_TAG,
    found.objectApiName,
    found.from,
    found.changed.map(({ id, at, by }) => [id, at, by]),
  ]);
}

/** What a line of a run's journal keeps so; nothing for any other line, or one cut as it was written. */
export function foundAtResumeOf(line: string): ForgeFoundAtResume | undefined {
  if (!line.startsWith(`["${FOUND_AT_RESUME_TAG}"`)) return undefined;
  try {
    const read = lineSchema.safeParse(JSON.parse(line));
    if (!read.success) return undefined;
    const [, objectApiName, from, changed] = read.data;
    return { objectApiName, from, changed: changed.map(([id, at, by]) => ({ id, at, by })) };
  } catch {
    return undefined;
  }
}

/** What {@link noteChangedAtResume} reads of the journal of the run taken up, and writes to it. */
export interface ResumedJournal {
  /** The objects earlier parts created records of. */
  readonly createdBefore: ReadonlySet<string>;
  /** When the last of them sent its last call, on its machine's clock, or began when it sent none. */
  readonly lastSentBefore: string | undefined;
  /** Whether the run created a record. */
  createdTarget(targetId: string): boolean;
  /** Keep a line of what the part found. */
  foundAsItBegan(line: string): void;
}

/**
 * Read, before the first write of a part that takes a run up, what changed in
 * the target since the part before it stopped, of the records the run
 * created, and keep it in the journal, a line per object: an object with no
 * line was not read. One the org refuses the read of has none.
 */
export async function noteChangedAtResume(
  journal: ResumedJournal,
  target: {
    queryRecords: (orgId: string, soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>;
  },
  targetOrgId: string,
  stopped: () => boolean,
): Promise<void> {
  const last = timeOf(journal.lastSentBefore);
  if (!Number.isFinite(last)) return;
  const since = soqlDate(last - CLOCK_SLACK_MS);
  let refused = 0;
  await inPool(
    [...journal.createdBefore].map((objectApiName) => async () => {
      if (stopped() || refused >= REFUSED_IN_A_ROW) return;
      let rows: ReadonlyArray<Record<string, unknown>>;
      try {
        rows = await target.queryRecords(
          targetOrgId,
          'SELECT Id, CreatedDate, LastModifiedDate, LastModifiedById ' +
            `FROM ${assertSoqlIdentifier(objectApiName)} WHERE LastModifiedDate >= ${since} ` +
            `ORDER BY LastModifiedDate DESC LIMIT ${FOUND_LIMIT}`,
        );
        refused = 0;
      } catch {
        refused++;
        return;
      }
      const dates = rows.map((row) => timeOf(row.LastModifiedDate));
      if (dates.some((date) => !Number.isFinite(date))) return;
      const from =
        rows.length < FOUND_LIMIT ? since : soqlDate(dates.reduce((a, b) => Math.min(a, b)));
      const changed = rows.flatMap(({ Id, CreatedDate, LastModifiedDate, LastModifiedById }) =>
        typeof Id === 'string' &&
        typeof LastModifiedDate === 'string' &&
        // Never modified since it was created: nobody changed it.
        CreatedDate !== LastModifiedDate &&
        journal.createdTarget(Id)
          ? [
              {
                id: Id,
                at: LastModifiedDate,
                by: typeof LastModifiedById === 'string' ? LastModifiedById : '',
              },
            ]
          : [],
      );
      journal.foundAsItBegan(foundAtResumeLine({ objectApiName, from, changed }));
    }),
    READS_AT_ONCE,
  );
}

/** A part of the run after the one that created a record, as a removal reads it, on the org's clock. */
export interface LaterPart {
  start: number;
  /** When it ended, with the leeway a machine's clock is read with. */
  end: number;
  /** When it can have last written, a moment past its end. */
  wroteUntil: number;
  /** Keys of the records of earlier parts its journal says it wrote to. */
  wrote: ReadonlySet<string>;
  /** What it found changed as it began, by object. */
  found: ReadonlyMap<string, FoundByKey>;
}

/** What a part found changed of an object, by record key: see {@link ForgeFoundAtResume}. */
export interface FoundByKey {
  from: number;
  changed: ReadonlyMap<string, { at: number; by: string }>;
}

/** `found`, by object and by record key. */
export function foundByObject(
  found: readonly ForgeFoundAtResume[] | undefined,
): Map<string, FoundByKey> {
  return new Map(
    (found ?? []).map(({ objectApiName, from, changed }) => [
      objectApiName,
      {
        from: timeOf(from),
        changed: new Map(
          changed.map(({ id, at, by }) => [keyOf(id), { at: timeOf(at), by: keyOf(by) }]),
        ),
      },
    ]),
  );
}

/** A record modified after the part that created it ended, as the org dates it. */
export interface ModifiedLater {
  id: string;
  modified: number;
  /** When the part that created it ended. */
  ownEnd: number;
  /** The parts after that one, the first first. */
  later: readonly LaterPart[];
}

/** What {@link ownLaterWrites} knows of the run whose records are read. */
export interface RunWriting {
  /** The user it wrote as; absent when the run did not keep it. */
  user?: string;
  /** The objects its parts created records of. */
  objects: ReadonlySet<string>;
  /** Whether a part of it created the record of this key. */
  has(key: string): boolean;
}

/**
 * Which later part last wrote to `record`, and whether its journal says so:
 * nothing when none can have, or when a part found, as it began, that someone
 * had changed the record.
 */
function lastWriterOf(
  objectApiName: string,
  record: ModifiedLater,
  user: string | undefined,
): { part: LaterPart; said: boolean } | undefined {
  const { modified, ownEnd, later } = record;
  const key = keyOf(record.id);
  let place = -1;
  for (const [at, part] of later.entries()) {
    if (part.wrote.has(key) && modified <= part.end) place = at;
  }
  const said = place >= 0;
  if (!said) {
    place = later.findIndex((part) => modified >= part.start && modified <= part.wroteUntil);
  }
  if (place < 0) return undefined;
  /** Whether the run itself can have dated the record so, by the time the part at `upTo` began. */
  const byTheRun = (seen: { at: number; by: string }, upTo: number): boolean =>
    seen.at <= ownEnd ||
    later
      .slice(0, upTo)
      .some(
        (part) =>
          seen.at >= part.start && seen.at <= part.end && (seen.by === user || part.wrote.has(key)),
      );
  for (const [at, part] of later.slice(0, place + 1).entries()) {
    const found = part.found.get(objectApiName);
    const seen = found?.changed.get(key);
    if (seen && !byTheRun(seen, at)) return undefined;
    // What it did not read, it cannot say was left alone.
    const whole = found !== undefined && found.from <= (at === 0 ? ownEnd : later[at - 1].end);
    if (!whole && !said) return undefined;
  }
  return { part: later[place], said };
}

/**
 * Of `records`, of one object, each modified after the part that created it
 * ended, the keys of those a later part of the run wrote to last: what its
 * journal says it wrote (`LaterPart.wrote`), and what the org restamped as it
 * wrote records under it. Any other changed since the run: by a person, or by
 * nobody the journal can name.
 */
export async function ownLaterWrites(
  org: Pick<OrgSession, 'query' | 'describe'>,
  objectApiName: string,
  records: readonly ModifiedLater[],
  run: RunWriting,
): Promise<Set<string>> {
  const own = new Set<string>();
  const user = run.user === undefined ? undefined : keyOf(run.user);
  /** By key, the part that may have restamped the record by writing under it. */
  const restamped = new Map<string, Restamped>();
  for (const record of records) {
    const { id, modified } = record;
    const writer = lastWriterOf(objectApiName, record, user);
    if (writer?.said) own.add(keyOf(id));
    else if (writer) restamped.set(keyOf(id), { id, modified, part: writer.part });
  }
  if (restamped.size === 0 || user === undefined) return own;
  try {
    const ids = [...restamped.values()].map(({ id }) => id);
    const asRun = new Set<string>();
    const modifiers = await readRecordsById(
      org,
      objectApiName,
      ['LastModifiedById'],
      ids,
      READS_AT_ONCE,
    );
    for (const { Id, LastModifiedById } of modifiers) {
      if (typeof Id !== 'string' || typeof LastModifiedById !== 'string') continue;
      if (keyOf(LastModifiedById) === user) asRun.add(keyOf(Id));
    }
    const under = await writtenUnder(
      org,
      objectApiName,
      new Map([...restamped].filter(([key]) => asRun.has(key))),
      run,
    );
    for (const key of under) own.add(key);
  } catch {
    // Unread, a record is kept as changed since the run.
  }
  return own;
}

const relationsSchema = z.object({
  childRelationships: z
    .array(z.object({ childSObject: z.string(), field: z.string().nullish() }))
    .nullish(),
});

/** A record a part may have restamped, and when the org dates it. */
interface Restamped {
  id: string;
  modified: number;
  part: LaterPart;
}

/**
 * Of `parents`, the keys of those the org dates no later than
 * {@link RESTAMPED_WITHIN_MS} after a record of the run was written under
 * them, while their part wrote.
 */
async function writtenUnder(
  org: Pick<OrgSession, 'query' | 'describe'>,
  objectApiName: string,
  parents: ReadonlyMap<string, Restamped>,
  run: RunWriting,
): Promise<Set<string>> {
  const under = new Set<string>();
  if (parents.size === 0) return under;
  const since = soqlDate(
    [...parents.values()].reduce((least, { part }) => Math.min(least, part.start), Infinity),
  );
  const { childRelationships } = relationsSchema.parse(await org.describe(objectApiName));
  /** The rows of `child` written since then whose `lookup` names one of `ids`. */
  const rowsUnder = async (child: string, lookup: string, ids: string[]): Promise<unknown[]> => {
    if (ids.length === 0) return [];
    let rows: unknown[];
    try {
      ({ records: rows } = await org.query(
        `SELECT Id, ${lookup}, CreatedDate, SystemModstamp FROM ${child} ` +
          `WHERE ${lookup} IN (${idLists(ids, ids.length)[0]}) AND SystemModstamp >= ${since} ` +
          `LIMIT ${UNDER_LIMIT}`,
      ));
    } catch {
      // Unread, nothing is known to have been written through it.
      return [];
    }
    if (rows.length < UNDER_LIMIT || ids.length === 1) return rows;
    const half = Math.ceil(ids.length / 2);
    return [
      ...(await rowsUnder(child, lookup, ids.slice(0, half))),
      ...(await rowsUnder(child, lookup, ids.slice(half))),
    ];
  };
  for (const { childSObject, field } of childRelationships ?? []) {
    if (!field || !run.objects.has(childSObject)) continue;
    const child = assertSoqlIdentifier(childSObject);
    const lookup = assertSoqlIdentifier(field);
    const left = [...parents].flatMap(([key, { id }]) => (under.has(key) ? [] : [id]));
    const lists = Array.from({ length: Math.ceil(left.length / RECORDS_PER_CALL) }, (_, at) =>
      left.slice(at * RECORDS_PER_CALL, (at + 1) * RECORDS_PER_CALL),
    );
    const reads = lists.map((ids) => () => rowsUnder(child, lookup, ids));
    for (const row of (await inPool(reads, READS_AT_ONCE)).flat()) {
      if (typeof row !== 'object' || row === null) continue;
      const { Id, [lookup]: named, CreatedDate, SystemModstamp } = row as Record<string, unknown>;
      if (typeof Id !== 'string' || typeof named !== 'string' || !run.has(keyOf(Id))) continue;
      const parent = parents.get(keyOf(named));
      if (!parent) continue;
      const { modified, part } = parent;
      // By its system stamp too: a run that copies audit dates sets the other.
      const restamped = [timeOf(CreatedDate), timeOf(SystemModstamp)].some(
        (written) =>
          written >= part.start &&
          written <= modified + THE_SECOND_MS &&
          modified <= written + RESTAMPED_WITHIN_MS,
      );
      if (restamped) under.add(keyOf(named));
    }
  }
  return under;
}
