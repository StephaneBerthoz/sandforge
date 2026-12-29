/**
 * The tasks and events an org archived, as a Frozen dataset reads them.
 *
 * Salesforce archives an activity once it is old, and a plain query answers it
 * no more. A dataset was read without them and only its docs said so. Read
 * apart, after the live ones, they are counted for each object the dataset
 * reads, and taken when the configuration asks for them (`archivedActivities`).
 */

import type { FrozenArchivedActivities } from '@sandforge/shared';
import { LIVE_ROWS, archivedRowsOf, archivesRows } from '../dataops/archivedActivities.js';

type Row = Record<string, unknown>;

/** A read's statements, those past the first `byIdCount` under a parent in scope. */
interface ScopedStatements {
  statements: readonly string[];
  byIdCount: number;
}

/** What one read of an extraction asks for, for the archived rows to be asked the same. */
interface ScopedRead {
  selectFields: string[];
  extraWhere?: string | undefined;
}

/** The archived rows a dataset takes, and those of them read under a parent in scope. */
export interface ArchivedRows {
  rows: Row[];
  reached: string[];
}

/** The archived tasks and events of one extraction: read, counted, and said. */
export class ArchivedActivityReads {
  /** Per object, the ids of those in scope; null once the source would not say. */
  private readonly found = new Map<string, Set<string> | null>();

  /**
   * @param query - Reads a statement through the org's `queryAll`, which
   *   answers for the archived rows, and the recycle bin's too. Absent, none is
   *   read and none is counted.
   * @param taken - Whether the dataset takes them.
   */
  constructor(
    private readonly query: ((soql: string) => Promise<Row[]>) | undefined,
    private readonly taken: boolean,
  ) {}

  /**
   * The archived rows of `objectApiName` the dataset takes, among those a read
   * of its live rows would select: none of an object no org archives, and none
   * when the configuration leaves them out, which are counted all the same.
   *
   * A count the source refuses is said and stops nothing. A row the dataset
   * was asked to take and could not read does: the dataset would go without it
   * in silence.
   *
   * @param live - The rows the plain read answered: one archived since is no
   *   archived row to add.
   * @param build - The statements of the same read, asked otherwise.
   */
  async read(
    objectApiName: string,
    live: readonly Row[],
    { selectFields, extraWhere }: ScopedRead,
    build: (read: ScopedRead) => ScopedStatements,
  ): Promise<ArchivedRows> {
    const taken: ArchivedRows = { rows: [], reached: [] };
    if (!this.query || !archivesRows(objectApiName)) return taken;
    const ids = this.found.get(objectApiName) ?? new Set<string>();
    const known = new Set(live.map((row) => row.Id));
    const { statements, byIdCount } = build({
      selectFields: this.taken ? selectFields : ['Id'],
      extraWhere: `${archivedRowsOf(extraWhere)} AND ${LIVE_ROWS}`,
    });
    try {
      for (const [index, soql] of statements.entries()) {
        for (const row of await this.query(soql)) {
          if (typeof row.Id !== 'string' || known.has(row.Id)) continue;
          ids.add(row.Id);
          if (!this.taken) continue;
          taken.rows.push(row);
          if (index >= byIdCount) taken.reached.push(row.Id);
        }
      }
    } catch (err: unknown) {
      if (this.taken) throw err;
      this.found.set(objectApiName, null);
      return taken;
    }
    if (this.found.get(objectApiName) !== null) this.found.set(objectApiName, ids);
    return taken;
  }

  /**
   * What the dataset says of them, per object it read, none found among the
   * answers: how many it holds of those it took, how many it left out.
   *
   * @param held - The rows the dataset holds, per object, by id.
   */
  said(held: ReadonlyMap<string, ReadonlyMap<string, unknown>>): FrozenArchivedActivities[] {
    return [...this.found]
      .map(([objectApiName, ids]) => ({
        objectApiName,
        count:
          ids === null || !this.taken
            ? (ids?.size ?? null)
            : [...ids].filter((id) => held.get(objectApiName)?.has(id)).length,
        taken: this.taken,
      }))
      .sort((a, b) => (a.objectApiName < b.objectApiName ? -1 : 1));
  }
}

/**
 * What an extraction's answer says of the archived tasks and events on the
 * command line: how many were left out, and how to take them, or how many
 * were taken. Nothing when the source archived none of the dossier's.
 */
export function archivedActivityLines(
  archived: readonly FrozenArchivedActivities[] = [],
): string[] {
  const named = (taken: boolean): string =>
    archived
      .filter((of) => of.taken === taken && of.count !== 0)
      .map(({ objectApiName, count }) =>
        count === null
          ? `${objectApiName} (the source would not count them)`
          : `${count} ${objectApiName}`,
      )
      .join(', ');
  const left = named(false);
  const took = named(true);
  return [
    ...(left
      ? [
          `left out, archived by the source: ${left} — set "archivedActivities": true in the ` +
            'configuration to take them, then extract again',
        ]
      : []),
    ...(took ? [`archived by the source, taken with the others: ${took}`] : []),
  ];
}
