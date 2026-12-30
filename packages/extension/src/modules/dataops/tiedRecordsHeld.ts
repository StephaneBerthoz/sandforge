/**
 * The records tied to those a masking masked, read as it is verified for the
 * addresses, the numbers and the names it took away: the tasks, the events,
 * the cases and the emails of the people masked (`tiedRecords.ts` counts them
 * before a run).
 *
 * They are found by the records verified, two hundred at a time, whose old
 * values the backup keeps on this machine: a verification reads for the
 * values of all of them, as a task of one may name another. An email is found
 * by its relations, by the case it is on and by its activity. Each statement
 * is one request of the verification, within its bound; past it, what was not
 * read is said.
 *
 * What comes out is counts, field names and Ids: no value read leaves here.
 */

import type { MaskingFoundAs, MaskingTiedVerified } from '@sandforge/shared';
import { TIED_PAST_BOUND } from '@sandforge/shared';

import { mayPassByTheNextRun } from '../../core/common/passingFailure.js';
import { RequestBoundError } from '../../core/connection/requestTally.js';
import { askedWithArchived } from './archivedActivities.js';
import { codeOf, readGroups, VERIFIED_TEXT_TYPES } from './maskingVerification.js';
import { isNeverChanged } from './neverChanged.js';
import { RECORDS_PER_CALL, idLists } from './RecordRemoval.js';
import {
  TIED_OBJECTS,
  TIES,
  emailsAreWith,
  isAbsent,
  isUnlisted,
  pointedAtBy,
  tiedBeside,
  type MaskedObject,
} from './tiedRecords.js';

/** The records one statement answers at most; the next goes on past the last of them. */
const RECORDS_PER_PAGE = 2_000;

const EMAIL_RELATION = 'EmailMessageRelation';
const EMAIL = 'EmailMessage';

/** A record, as the org gave it. */
type Row = Readonly<Record<string, unknown>>;

/** An object masked, and the records of it a verification read back. */
export interface MaskedAndRead extends MaskedObject {
  ids: readonly string[];
}

/** What the tied records are read through, and for. */
export interface TiedLook {
  masked: readonly MaskedAndRead[];
  /** A describe of the org, counted; it throws a {@link RequestBoundError} past the bound. */
  describe(objectApiName: string): Promise<unknown>;
  /** A statement, counted the same way. */
  query(
    soql: string,
    options?: { scanAll?: boolean },
  ): Promise<{ totalSize: number; records: readonly unknown[] }>;
  /** The requests it may still send. */
  room(): number;
  /** The lookups of an object at the people masked, whose first names are looked for alone there. */
  lookupsOf(described: unknown): string[];
  /** What of the values taken away a text field of a record holds, and whether words of it may be a name. */
  held(record: Row, field: string, described: unknown): { found: MaskingFoundAs[]; doubt: boolean };
  /** The Ids shown per field. */
  idsShown: number;
  signal?: AbortSignal;
}

/** What makes a record of an object tied: a lookup of its own, at one of `ids`. */
interface TiedBy {
  field: string;
  ids: readonly string[];
}

/** One object tied, as its records are counted. */
class TiedTally {
  private readonly seen = new Set<string>();
  private readonly fields = new Map<string, { as: MaskingFoundAs; field: string; ids: string[] }>();
  private readonly again = new Map<string, string[]>();
  private holding = 0;
  unread: string | undefined;
  /** Whether the org did not answer a read of them, and may once asked again. */
  mayPass = false;

  constructor(readonly objectApiName: string) {}

  /** The Ids of the records read, for those tied to them in turn. */
  get ids(): string[] {
    return [...this.seen];
  }

  has(id: string): boolean {
    return this.seen.has(id);
  }

  /** Count one record, and what each of its texts holds. */
  take(id: string, texts: Iterable<[string, { found: MaskingFoundAs[]; doubt: boolean }]>): void {
    this.seen.add(id);
    let holds = false;
    for (const [field, { found, doubt }] of texts) {
      for (const as of found) {
        holds = true;
        const key = `${field}\u0000${as}`;
        const said = this.fields.get(key) ?? { as, field, ids: [] };
        said.ids.push(id);
        this.fields.set(key, said);
      }
      if (found.length === 0 && doubt)
        this.again.set(field, [...(this.again.get(field) ?? []), id]);
    }
    if (holds) this.holding += 1;
  }

  said(idsShown: number): MaskingTiedVerified {
    const again = [...this.again].map(([fieldApiName, ids]) => ({
      fieldApiName,
      as: 'words' as const,
      records: ids.length,
      ids: ids.slice(0, idsShown),
    }));
    return {
      objectApiName: this.objectApiName,
      read: this.seen.size,
      holding: this.holding,
      fields: [...this.fields.values()].map(({ field, as, ids }) => ({
        fieldApiName: field,
        as,
        records: ids.length,
        ids: ids.slice(0, idsShown),
      })),
      ...(again.length > 0 ? { toReadAgain: again } : {}),
      ...(this.unread !== undefined ? { unread: this.unread } : {}),
      ...(this.mayPass ? { mayPass: true as const } : {}),
      ...(isNeverChanged(this.objectApiName) ? { neverChanged: true as const } : {}),
    };
  }
}

/** The text fields of a describe a value taken away is looked for in. */
function textsOf(described: unknown): string[] {
  const fields = (described as { fields?: unknown } | null)?.fields;
  if (!Array.isArray(fields)) return [];
  return fields.flatMap((field: unknown) => {
    const { name, type } = (field ?? {}) as { name?: unknown; type?: unknown };
    return typeof name === 'string' && VERIFIED_TEXT_TYPES.has(String(type).toLowerCase())
      ? [name]
      : [];
  });
}

const isEmails = (one: MaskedObject): boolean =>
  one.objectApiName.toLowerCase() === EMAIL.toLowerCase();

/** Why the records of an object were not all found, and whether the org may answer once asked again. */
interface Short {
  unread?: string;
  mayPass?: boolean;
}

/** Set once the bound came, or the verification was stopped: nothing more is read. */
class Ended extends Error {}

/** Why a read ended short, as a code: the bound of requests, or what the org refused. */
const whyShort = (err: unknown): string =>
  err instanceof Ended || err instanceof RequestBoundError ? TIED_PAST_BOUND : codeOf(err);

/**
 * Read the records tied to those a masking masked. Those of an object the run
 * masks itself are verified with its own, but for the emails: it masks their
 * drafts alone, and those sent or received keep what they hold.
 *
 * @returns Each object with a record tied, or that could not be read; never
 *   throws for what the org refuses.
 */
export async function readTied(look: TiedLook): Promise<MaskingTiedVerified[]> {
  const ask = askedWithArchived((soql, options) => {
    if (look.signal?.aborted || look.room() < 1) throw new Ended();
    return options === undefined ? look.query(soql) : look.query(soql, options);
  });
  const tallies = new Map<string, TiedTally>();
  const beside = tiedBeside(look.masked);
  const itsOwn = new Set(look.masked.filter(isEmails).flatMap((one) => one.ids));
  const idsOf = (reaches: (masked: MaskedObject) => boolean): string[] =>
    look.masked.filter(reaches).flatMap((one) => one.ids);

  /** The rows of one statement and of those that go on past it, by Id, a page at a time. */
  const statementPages = async function* (
    head: string,
    { after, to }: { after?: string | undefined; to?: string } = {},
  ): AsyncGenerator<Row[]> {
    let past = after;
    for (;;) {
      const answer = await ask(
        head +
          (past === undefined ? '' : ` AND Id > '${past}'`) +
          (to === undefined ? '' : ` AND Id <= '${to}'`) +
          ` ORDER BY Id LIMIT ${RECORDS_PER_PAGE}`,
      );
      const page = answer.records.filter(
        (row): row is Row => typeof (row as { Id?: unknown } | null)?.Id === 'string',
      );
      if (page.length > 0) yield page;
      const last = page.at(-1)?.Id;
      const more = answer.totalSize > answer.records.length || page.length >= RECORDS_PER_PAGE;
      if (!more || typeof last !== 'string' || last === past) return;
      past = last;
    }
  };

  /**
   * The rows a lookup of an object finds, a page at a time: two hundred people
   * may have as many emails as the org holds, and their texts are looked at,
   * then let go, before the next page is asked for. Those of an object too
   * wide for one statement are given whole, its other columns read between the
   * first and the last Id of the page.
   */
  const pagesOf = async function* (
    objectApiName: string,
    columns: readonly string[],
    { field, ids }: TiedBy,
  ): AsyncGenerator<Row[]> {
    const [first = [], ...others] = readGroups(columns);
    for (const list of idLists(ids, RECORDS_PER_CALL)) {
      const of = (group: readonly string[]): string =>
        `SELECT ${['Id', ...group].join(', ')} FROM ${objectApiName} WHERE ${field} IN (${list})`;
      let after: string | undefined;
      for await (const page of statementPages(of(first))) {
        const rows = new Map(page.map((row) => [String(row.Id), { ...row }]));
        const to = String(page.at(-1)?.Id);
        for (const group of others) {
          for await (const more of statementPages(of(group), { after, to })) {
            for (const row of more) Object.assign(rows.get(String(row.Id)) ?? {}, row);
          }
        }
        yield [...rows.values()];
        after = to;
      }
    }
  };

  /** Read the records of one object the lookups find, and what their texts hold. */
  const read = async (
    objectApiName: string,
    by: readonly TiedBy[],
    onRow: (row: Row) => void = () => {},
    more: readonly string[] = [],
  ): Promise<void> => {
    const sources = by.filter(({ ids }) => ids.length > 0);
    if (sources.length === 0) return;
    const tally = new TiedTally(objectApiName);
    tallies.set(objectApiName, tally);
    try {
      if (look.signal?.aborted || look.room() < 1) throw new Ended();
      const described = await look.describe(objectApiName);
      const texts = textsOf(described);
      const columns = [...new Set([...texts, ...look.lookupsOf(described), ...more])];
      for (const source of sources) {
        for await (const rows of pagesOf(objectApiName, columns, source)) {
          for (const row of rows) {
            const id = String(row.Id);
            if (tally.has(id) || itsOwn.has(id)) continue;
            tally.take(
              id,
              texts.map((field) => [field, look.held(row, field, described)]),
            );
            onRow(row);
          }
        }
      }
    } catch (err: unknown) {
      tally.unread = whyShort(err);
      tally.mayPass ||= mayPassByTheNextRun(err);
      if (isAbsent(objectApiName, tally.unread, look.masked)) tallies.delete(objectApiName);
    }
  };

  /**
   * The activities that name one of the people masked beside the first of them
   * (Shared Activities), and why not all of them are known, where they are not.
   */
  const alsoWith = async (activity: string): Promise<{ ids: string[] } & Short> => {
    const found = new Set<string>();
    const relation = `${activity}Relation`;
    const ids = idsOf(
      (one) => emailsAreWith(one) && pointedAtBy(one, `${relation}.RelationId`, false),
    );
    try {
      for await (const rows of pagesOf(relation, [`${activity}Id`], { field: 'RelationId', ids })) {
        for (const row of rows) {
          const id = row[`${activity}Id`];
          if (typeof id === 'string') found.add(id);
        }
      }
    } catch (err: unknown) {
      // Those that name one of them first are read all the same.
      return { ids: [...found], unread: whyShort(err), mayPass: mayPassByTheNextRun(err) };
    }
    return { ids: [...found] };
  };

  /** Say of an object that not all its records were found; why it says itself, where it does. */
  const saidShort = (objectApiName: string, { unread, mayPass }: Short): void => {
    if (unread === undefined || isUnlisted(objectApiName, look.masked)) return;
    const tally = tallies.get(objectApiName) ?? new TiedTally(objectApiName);
    tally.unread ??= unread;
    tally.mayPass ||= mayPass === true;
    tallies.set(objectApiName, tally);
  };

  for (const objectApiName of TIED_OBJECTS) {
    if (objectApiName === EMAIL || !beside.includes(objectApiName)) continue;
    const by = TIES.filter((tie) => tie.objectApiName === objectApiName).map(
      ({ field, reaches }) => ({ field, ids: idsOf(reaches) }),
    );
    const also = objectApiName === 'Case' ? { ids: [] } : await alsoWith(objectApiName);
    await read(objectApiName, [...by, { field: 'Id', ids: also.ids }]);
    saidShort(objectApiName, also);
  }

  /** The emails the people masked are a relation of, whose addresses the relations hold too. */
  const related = new Set<string>();
  await read(
    EMAIL_RELATION,
    [{ field: 'RelationId', ids: idsOf(emailsAreWith) }],
    (row) => {
      if (typeof row.EmailMessageId === 'string') related.add(row.EmailMessageId);
    },
    ['EmailMessageId'],
  );
  const idsRead = (name: string): string[] => [
    ...(tallies.get(name)?.ids ?? []),
    ...idsOf((one) => one.objectApiName.toLowerCase() === name.toLowerCase()),
  ];
  const own = TIES.filter((tie) => tie.objectApiName === EMAIL && tie.field !== 'ParentId');
  await read(EMAIL, [
    { field: 'Id', ids: [...related] },
    { field: 'ParentId', ids: idsRead('Case') },
    { field: 'ActivityId', ids: idsRead('Task') },
    ...own.map(({ field, reaches }) => ({ field, ids: idsOf(reaches) })),
  ]);
  // Relations, cases or tasks not read to the end name emails not found: said of the emails too.
  const foundBy = [EMAIL_RELATION, 'Case', 'Task'];
  const short = foundBy.flatMap((name) => {
    const tally = tallies.get(name);
    return tally?.unread === undefined ? [] : [tally];
  });
  saidShort(EMAIL, { unread: short[0]?.unread, mayPass: short.some((one) => one.mayPass) });
  return [...tallies.values()]
    .map((tally) => tally.said(look.idsShown))
    .filter((one) => one.read > 0 || one.unread !== undefined);
}

/** The records tied a masking counted, or would, as its verification reads them. */
interface TiedAhead {
  objectApiName: string;
  records: number | null;
}

/**
 * The requests {@link readTied} sends, about: for each object tied, its
 * describe, and a statement for every two hundred records masked it may point
 * at; for the emails, one more for every two hundred of them, of the cases and
 * of the tasks.
 */
export function tiedRequests(
  masked: ReadonlyArray<MaskedObject & { rows: number }>,
  tied: readonly TiedAhead[],
): number {
  const lists = (rows: number): number => Math.ceil(rows / RECORDS_PER_CALL);
  const pages = (name: string): number =>
    lists(tied.find((one) => one.objectApiName === name)?.records ?? 0);
  const statements = (reaches: (one: MaskedObject) => boolean): number =>
    masked.filter(reaches).reduce((sum, one) => sum + lists(one.rows), 0);
  const beside = tiedBeside(masked);
  let sent = 0;
  for (const name of beside) {
    if (name === EMAIL) continue;
    const own = TIES.filter((tie) => tie.objectApiName === name).reduce(
      (sum, tie) => sum + statements(tie.reaches),
      0,
    );
    if (own > 0) sent += 1 + own;
    if (name !== 'Case') {
      sent += statements(
        (one) => emailsAreWith(one) && pointedAtBy(one, `${name}Relation.RelationId`, false),
      );
    }
  }
  const relations = statements(emailsAreWith);
  if (relations > 0) sent += 1 + relations;
  const own = TIES.filter((tie) => tie.objectApiName === EMAIL).reduce(
    (sum, tie) => sum + statements(tie.reaches),
    0,
  );
  const emails = pages(EMAIL) + pages('Case') + pages('Task') + own;
  if (emails > 0 || relations > 0) sent += 1 + emails;
  return sent;
}
