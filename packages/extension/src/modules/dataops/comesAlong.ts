/**
 * What comes back from the recycle bin with the records an undelete names, of
 * the objects a masking left stopped has gone through.
 *
 * A contact that went with its account comes back with it, unasked and
 * unanswered. The removal of a Sync run, and the undo of an emptying, told
 * the maskings left stopped of the account alone: the contact came back in
 * clear, and the resume, which takes what is behind it for masked, left it so
 * and said it completed. So did a restore, of what its backup does not hold
 * (`restoreAlong.ts`).
 *
 * So the bin of each object a masking went through is read once, for the
 * records deleted since the act being taken back began, with what their
 * lookups name; then the bin of the objects those name, and so on up. A
 * record comes back with one it names, or that one's parent: those that name
 * none of the records brought back, however far up, were deleted apart. The
 * task of an email comes back with the email that names it, though it names
 * the email nowhere: the bin of emails is read with that of tasks. Read
 * only when a masking is left stopped on the org: any other undelete sends
 * what it sent.
 */

import * as z from 'zod';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { EMAIL_TASK_FIELD } from '../../core/common/emailTasks.js';
import { onOneLine } from '../../core/common/onOneLine.js';
import { EMAIL_MESSAGE, TASK } from '../../core/common/platformRecords.js';
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import { idKey } from '../forge/sample/sampleRank.js';
import type { RecordsOf } from './leftOutInBin.js';
import type { MaskingsTold } from './maskingsTold.js';
import type { MaskingNotice } from './restoredRuns.js';

/** What the recycle bin of an org is read through. */
export interface BinReads {
  /** A query that reads the recycle bin too: one page. */
  queryDeleted(soql: string): Promise<{ records: unknown[] }>;
  describe(objectApiName: string): Promise<unknown>;
  describeGlobal(): Promise<unknown>;
}

/** Rows one statement asks for: the most the org puts in a page. */
const ROWS_PER_PAGE = 2000;

/** How the org says an object keeps no recycle bin: what it held went for good. */
const NO_RECYCLE_BIN = /No such column 'IsDeleted'/;

/** A record merged into another: undeleting that other does not bring it back. */
const MERGED_INTO = 'MasterRecordId';

const globalSchema = z.object({
  sobjects: z.array(
    z
      .object({
        name: z.string(),
        keyPrefix: z.string().nullish(),
        queryable: z.boolean().optional(),
        deletable: z.boolean().optional(),
        undeletable: z.boolean().optional(),
      })
      .loose(),
  ),
});

const describeSchema = z.object({
  fields: z.array(
    z.object({ name: z.string(), referenceTo: z.array(z.string()).nullish() }).loose(),
  ),
});

type ObjectOfOrg = z.infer<typeof globalSchema>['sobjects'][number];

/** Whether the org may keep deleted records of an object: users and record types are not deleted. */
function mayBeInTheBin(object: ObjectOfOrg | undefined): object is ObjectOfOrg {
  if (object === undefined || object.queryable === false) return false;
  return object.deletable !== false || object.undeletable !== false;
}

/** The records of some objects that come back with others: see the module's comment. */
export class ComesAlong {
  /** Per record named by one in the bin, the records that name it, by their first fifteen characters. */
  private readonly under = new Map<string, string[]>();
  /** The records in the bin of the objects asked of, by key. */
  private readonly inBin = new Map<string, { objectApiName: string; id: string }>();
  private readonly given = new Set<string>();
  private reading: Promise<void> | undefined;
  /** Per object whose bin could not be read, why: some of its records may come back unseen. */
  readonly unread = new Map<string, string>();

  /**
   * @param objects - The objects whose records are looked for.
   * @param since - When the first of them may have been deleted, on the org's clock.
   */
  constructor(
    private readonly org: BinReads,
    private readonly objects: readonly string[],
    private readonly since: () => Promise<Date>,
  ) {}

  /** Per object, the records that come back with `ids`, which name none of them; each given once. */
  async along(ids: readonly string[]): Promise<RecordsOf[]> {
    this.reading ??= this.read();
    await this.reading;
    const found = new Map<string, string[]>();
    const reached = new Set(ids.map(idKey));
    // A set gives what is added to it while it is gone through: down to the last.
    for (const key of reached) {
      for (const child of this.under.get(key) ?? []) {
        if (reached.has(child)) continue;
        reached.add(child);
        const record = this.inBin.get(child);
        if (!record || this.given.has(child)) continue;
        this.given.add(child);
        // One list an object, added to: copied for each, a hundred thousand
        // contacts of one account held the extension a minute.
        const of = found.get(record.objectApiName);
        if (of) of.push(record.id);
        else found.set(record.objectApiName, [record.id]);
      }
    }
    return [...found].map(([objectApiName, of]) => ({ objectApiName, ids: of }));
  }

  /** Read the bin of the objects asked of, then of those their records name, up to the last. */
  private async read(): Promise<void> {
    let known: Map<string, ObjectOfOrg>;
    let from: string;
    try {
      from = `${(await this.since()).toISOString().slice(0, 19)}Z`;
      const { sobjects } = globalSchema.parse(await this.org.describeGlobal());
      known = new Map(sobjects.map((object) => [object.name.toLowerCase(), object]));
    } catch (err: unknown) {
      for (const objectApiName of this.objects) this.failed(objectApiName, err);
      return;
    }
    const asked = new Set(this.objects.map((name) => name.toLowerCase()));
    for (const object of asked) {
      if (object === TASK.toLowerCase()) asked.add(EMAIL_MESSAGE.toLowerCase());
      const name = known.get(object)?.name;
      if (name === undefined) continue;
      try {
        for (const parent of await this.readBin(name, known, from)) asked.add(parent);
      } catch (err: unknown) {
        if (!NO_RECYCLE_BIN.test(extractErrorMessage(err))) this.failed(name, err);
      }
    }
  }

  /** Note a record that comes back with another, by their keys. */
  private isUnder(child: string, parent: string): void {
    const siblings = this.under.get(parent);
    if (siblings) siblings.push(child);
    else this.under.set(parent, [child]);
  }

  private failed(objectApiName: string, err: unknown): void {
    this.unread.set(objectApiName, onOneLine(extractErrorMessage(err)));
  }

  /** Read the bin of one object, and answer the objects its records name, in lower case. */
  private async readBin(
    objectApiName: string,
    known: ReadonlyMap<string, ObjectOfOrg>,
    from: string,
  ): Promise<Set<string>> {
    const { fields } = describeSchema.parse(await this.org.describe(objectApiName));
    const lookups = fields.flatMap(({ name, referenceTo }) => {
      const objects = (referenceTo ?? [])
        .map((to) => known.get(to.toLowerCase()))
        .filter(mayBeInTheBin);
      return objects.length > 0 && name !== MERGED_INTO
        ? [{ name: assertSoqlIdentifier(name), objects }]
        : [];
    });
    const named = new Set<string>();
    if (lookups.length === 0) return named;
    const wanted = this.objects.some((name) => name.toLowerCase() === objectApiName.toLowerCase());
    const columns = ['Id', ...lookups.map(({ name }) => name)].join(', ');
    // By Id, a statement a page: the org may answer fewer rows than asked for,
    // so only a page with none is the last.
    for (let after = ''; ;) {
      const { records } = await this.org.queryDeleted(
        `SELECT ${columns} FROM ${assertSoqlIdentifier(objectApiName)} ` +
          `WHERE IsDeleted = true AND SystemModstamp >= ${from}` +
          `${after === '' ? '' : ` AND Id > '${sanitizeSoqlValue(after)}'`} ` +
          `ORDER BY Id LIMIT ${ROWS_PER_PAGE}`,
      );
      const rows = records as Array<Record<string, unknown>>;
      if (rows.length === 0) return named;
      for (const row of rows) {
        const id = String(row.Id);
        const key = idKey(id);
        if (wanted) this.inBin.set(key, { objectApiName, id });
        for (const { name, objects } of lookups) {
          const parent = row[name];
          if (typeof parent !== 'string' || parent === '') continue;
          if (objectApiName === EMAIL_MESSAGE && name === EMAIL_TASK_FIELD) {
            this.isUnder(idKey(parent), key);
            continue;
          }
          this.isUnder(key, idKey(parent));
          for (const { name: object, keyPrefix } of objects) {
            if (!keyPrefix || parent.startsWith(keyPrefix)) named.add(object.toLowerCase());
          }
        }
        after = id;
      }
    }
  }
}

/**
 * The least {@link tellingWhatComesAlong} adds to an act's requests: the clock,
 * what objects the org has, and each object's describe and its bin, read to a
 * page with nothing in it. None when no masking is left stopped.
 */
export function alongRequestsOf(maskings: MaskingsTold | undefined, heldAt: string): number {
  const objects = maskings?.goneThrough(heldAt).length ?? 0;
  return objects === 0 ? 0 : 2 + 3 * objects;
}

/** What an act undeletes through, once the maskings are told of what comes along. */
export interface TellingAlong {
  undelete: (ids: string[]) => Promise<unknown>;
  /** What could not be looked for, a sentence each, with what to do; none before the first undelete. */
  notes(): string[];
  /** The same, each by the code the panel words it by. */
  notices(): MaskingNotice[];
}

/**
 * `undelete`, the maskings left stopped told first of each record that comes
 * back with those it names, of the objects they have gone through; as it is
 * when none is left stopped.
 *
 * @param heldAt - An instant each of these records was deleted after, on this
 *   machine's clock: when the act being taken back began.
 * @param aheadMs - How far the org's clock was ahead of this machine's then,
 *   in milliseconds, the drift allowed for.
 */
export function tellingWhatComesAlong(
  maskings: Pick<MaskingsTold, 'before' | 'goneThrough'> | undefined,
  org: BinReads,
  undelete: (ids: string[]) => Promise<unknown>,
  { heldAt, aheadMs }: { heldAt: string; aheadMs: () => Promise<number> },
): TellingAlong {
  const objects = maskings?.goneThrough(heldAt) ?? [];
  if (!maskings || objects.length === 0) return { undelete, notes: () => [], notices: () => [] };
  const bin = new ComesAlong(
    org,
    objects,
    async () => new Date(Date.parse(heldAt) + (await aheadMs())),
  );
  return {
    undelete: async (ids) => {
      for (const { objectApiName, ids: along } of await bin.along(ids)) {
        await maskings.before(
          objectApiName,
          along.map((id) => ({ id })),
          true,
          heldAt,
        );
      }
      return undelete(ids);
    },
    notes: () =>
      [...bin.unread].map(
        ([objectApiName, why]) =>
          `Which ${objectApiName} records came back from the recycle bin with the others could ` +
          `not be read (${why}), so the masking left stopped on this org was not told of them. ` +
          'Once its resume is done, run that masking again as a new run: it goes over every ' +
          'record.',
      ),
    notices: () =>
      [...bin.unread].map(([object, why]) => ({
        code: 'MASKING_NOT_TOLD',
        params: { object, why },
      })),
  };
}
