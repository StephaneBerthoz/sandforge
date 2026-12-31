/**
 * The names the copies of a run's people, companies and senders hold in the
 * target, for a part that takes the run up or retries it: what it still has to
 * write names them as their own copy does.
 *
 * A clone stopped after its contacts drew its people again as it was taken up:
 * the contact copied before the stop was Logan Ashford, and the case written
 * after it said "Emery Ashcombe called". The two no longer answered each
 * other. What the run draws with is kept beside its journal
 * (`runMaskingKey.ts`), and gives most of them back; but whom a name was
 * given to first depends on what each part reads, a journal of 1.95 or before
 * kept nothing, and neither does a run retried whose journal is gone. The copy
 * says it for good, so it is read there, two hundred records a request.
 *
 * Only a name a run makes up is taken from the target (`isMadeUpName`), an
 * address no email reaches and a number of the range kept for fiction: a name
 * an earlier part copied as the source holds it, or someone typed there since,
 * may be someone's, and goes into no text.
 *
 * What it reads goes into the texts written in the target and nowhere else: a
 * read the target refuses is said by its object and its code.
 */

import { askedAgain } from '../../core/common/passingFailure.js';
import { NOWHERE } from '../../core/common/contactPointLists.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { logger } from '../../logger.js';
import { isMadeUpName } from '../autopilot/SmartAnonymizer.js';
import { codeOf } from '../dataops/maskingVerification.js';
import { idLists, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import { idKey } from '../dataops/runNames.js';
import { isFictionalNumber } from './stages/ContactPointNeutralizer.js';
import type { WrittenBefore } from './stages/ForgeStageConfig.js';

/** A record as an org holds it. */
type Row = Readonly<Record<string, unknown>>;

/** How the copies the earlier parts of a run wrote are read, in its target. */
export interface CopiesInTheTarget {
  /** The id of the copy they wrote of a record; undefined for one they wrote none of. */
  copyOf: (sourceId: string) => string | undefined;
  /** The fields of an object the target shows. */
  describe: (
    objectApiName: string,
  ) => Promise<ReadonlyArray<{ name: string; queryable?: boolean }>>;
  /** The rows of the target a statement answers. */
  query: (soql: string) => Promise<readonly Row[]>;
  stopped: () => boolean;
}

/** What a run says of the one it takes up or retries, and where it wrote. */
interface RunAfterAnother {
  readonly config: { readonly writtenBefore: WrittenBefore };
  readonly targetOrgId: string;
}

/**
 * The copies the run before `run` wrote, for {@link NamesAlreadyWritten} to
 * read; nothing for a run that goes on from none. A record it linked to, which
 * the target held before the clone, is no copy: its name is its own.
 */
export function copiesInTheTarget(
  { config: { writtenBefore }, targetOrgId }: RunAfterAnother,
  org: {
    describeFields: (
      orgId: string,
      objectApiName: string,
    ) => ReturnType<CopiesInTheTarget['describe']>;
    queryRecords: (orgId: string, soql: string) => Promise<readonly Row[]>;
  },
  stopped: () => boolean,
): { copies?: CopiesInTheTarget } {
  if (writtenBefore.size === 0) return {};
  return {
    copies: {
      copyOf: (id) => (writtenBefore.linkedOnly(id) ? undefined : writtenBefore.get(id)),
      describe: (objectApiName) => org.describeFields(targetOrgId, objectApiName),
      query: (soql) => org.queryRecords(targetOrgId, soql),
      stopped,
    },
  };
}

/** A field whose value the run makes up: its name in the source, and the one it is written by. */
export interface MadeUpField {
  name: string;
  writtenAs: string;
}

/** What the target holds of a record's name, addresses and numbers, by the names of the fields in the source. */
export type HeldByTheCopy = ReadonlyMap<string, string>;

/** Whether a value read in the target is one a run made up. */
const isMadeUp = (value: unknown): value is string =>
  isMadeUpName(value) ||
  (typeof value === 'string' && (value.endsWith(NOWHERE) || isFictionalNumber(value)));

/** The names of the copies: see the module's comment. */
export class NamesAlreadyWritten {
  /** What each row read of the source has its copy named, for as long as the row is held. */
  private readonly held = new WeakMap<Row, HeldByTheCopy>();

  /** The fields of each object the target shows, once asked; none of one it refused a read of. */
  private readonly shown = new Map<string, ReadonlySet<string>>();

  constructor(private readonly target: CopiesInTheTarget) {}

  /** What the copy of a record holds, by the row it was read for; undefined where nothing of it is known. */
  of(row: Row): HeldByTheCopy | undefined {
    return this.held.get(row);
  }

  /**
   * Read what the copies of `rows` are named, those the earlier parts wrote.
   *
   * @param fields - The fields of theirs the run makes up a value for. A row
   *   that holds none of them is not asked for.
   * @param rows - The records, as the source holds them.
   */
  async readFor(
    objectApiName: string,
    fields: readonly MadeUpField[],
    rows: readonly Row[],
  ): Promise<void> {
    const copies = new Map<string, { row: Row; copy: string }>();
    for (const row of rows) {
      const id = row['Id'];
      if (typeof id !== 'string' || this.held.has(row)) continue;
      if (!fields.some(({ name }) => typeof row[name] === 'string' && row[name] !== '')) continue;
      const copy = this.target.copyOf(id);
      if (copy !== undefined) copies.set(idKey(copy), { row, copy });
    }
    if (copies.size === 0 || this.target.stopped()) return;
    const shown = await this.shownOf(objectApiName);
    const asked = fields.filter(({ writtenAs }) => shown.has(writtenAs));
    if (asked.length === 0) return;
    const columns = [...new Set(asked.map(({ writtenAs }) => writtenAs))].join(', ');
    const from = `SELECT Id, ${columns} FROM ${assertSoqlIdentifier(objectApiName)}`;
    const ids = [...copies.values()].map(({ copy }) => copy);
    try {
      for (const list of idLists(ids)) {
        if (this.target.stopped()) return;
        const read = await askedAgain(
          () => this.target.query(`${from} WHERE Id IN (${list})`),
          this.target.stopped,
        );
        for (const copy of read) {
          const of = copies.get(idKey(String(copy['Id'] ?? '')));
          if (!of) continue;
          const values = asked.flatMap(({ name, writtenAs }): Array<[string, string]> => {
            const value = copy[writtenAs];
            return isMadeUp(value) ? [[name, value]] : [];
          });
          if (values.length > 0) this.held.set(of.row, new Map(values));
        }
      }
    } catch (err: unknown) {
      this.refused(objectApiName, err);
    }
  }

  private async shownOf(objectApiName: string): Promise<ReadonlySet<string>> {
    const known = this.shown.get(objectApiName);
    if (known) return known;
    try {
      const fields = await askedAgain(
        () => this.target.describe(objectApiName),
        this.target.stopped,
      );
      const names = fields.flatMap(({ name, queryable }) => (queryable === false ? [] : [name]));
      this.shown.set(objectApiName, new Set(names));
    } catch (err: unknown) {
      this.refused(objectApiName, err);
    }
    return this.shown.get(objectApiName) ?? new Set();
  }

  /** An object the target refused is not asked for again: its people are drawn again, as they were. */
  private refused(objectApiName: string, err: unknown): void {
    this.shown.set(objectApiName, new Set());
    logger.warn(
      `Forge: the names the target holds of the records already copied of ${objectApiName} could ` +
        `not be read (${codeOf(err)}): the texts left to write may name them otherwise than their copies do.`,
    );
  }
}

/**
 * The requests that read the names of `records` copies, at most, their records
 * read in `pages` pages of the source: each page asks for the copies of its own.
 */
export function requestsForTheCopies(records: number, pages: number): number {
  return Math.min(records, Math.ceil(records / RECORDS_PER_CALL) + Math.max(0, pages - 1));
}
