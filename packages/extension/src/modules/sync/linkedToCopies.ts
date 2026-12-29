/**
 * Which of the records a Sync links its rows to are copies an earlier run
 * created, and when that run began.
 *
 * A row the target refuses as a duplicate is linked to the record it names,
 * and every run after leaves it so. When that record is itself the copy an
 * earlier run made — two records of the source hold one value, the second
 * added since —, "a record the target held" sent its reader looking for a
 * stranger's record in the org, where the run that wrote it is in the
 * History, and its removal takes it.
 *
 * Told by the runs' own files (`SyncRunCreations`), of any configuration into
 * the same org: the pairs a configuration keeps name what an upsert updated
 * and what it created alike. A run whose file is gone, or files that cannot
 * be read, name nothing, and the record is said held, which it is.
 */

import type { SyncLinkedToCopies } from '@sandforge/shared';
import { sanitizeSoqlObjectName } from '@sandforge/shared';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import type { EarlierRuns } from './earlierRunOpen.js';
import { sameTargetOrg } from './SyncRunCreations.js';
import { keyBatches, simulationKey, soqlLiteral } from './SyncSimulation.js';

/** An id by its first fifteen characters: the case-sensitive id both forms share. */
const idKey = (id: string): string => id.slice(0, 15);

/** What a gate or an object says of the rows an earlier run linked. */
interface AlreadyLinked {
  alreadyLinked?: number;
  alreadyLinkedToCopies?: SyncLinkedToCopies[];
}

/** What a run knows of the copies earlier runs created: see the module's comment. */
export class EarlierCopies {
  /** When the run that created each record began, by the record's key: read once, when first asked. */
  private createdAt?: Promise<ReadonlyMap<string, string>>;
  /** The records this run created, whose file is among those read. */
  private readonly own = new Set<string>();

  /**
   * @param runs - The runs kept before this one; without them, none is a copy.
   * @param links - The records earlier runs of the configuration wrote or
   *   linked, by source id, and of these the source records they linked.
   */
  constructor(
    private readonly runs: Pick<EarlierRuns, 'list' | 'target'> | undefined,
    private readonly links: {
      links?: ReadonlyMap<string, string>;
      linked?: ReadonlySet<string>;
    } = {},
  ) {}

  /** The source records among `ids` an earlier run of the configuration linked rather than copied. */
  linkedAmong(ids: Iterable<string>): string[] {
    const { linked } = this.links;
    return linked === undefined ? [] : [...ids].filter((id) => linked.has(idKey(id)));
  }

  /** Add records this run created: linked to one, a row is linked to no earlier run's copy. */
  created(ids: readonly string[]): void {
    for (const id of ids) this.own.add(idKey(id));
  }

  /**
   * Of the records of the target rows are linked to — one a row, named again
   * for each row linked to it —, those an earlier run created, by that run,
   * the oldest first. At most `most`.
   */
  async of(
    targets: readonly string[],
    most = Number.POSITIVE_INFINITY,
  ): Promise<SyncLinkedToCopies[]> {
    if (this.runs === undefined || targets.length === 0) return [];
    this.createdAt ??= this.readCreated(this.runs);
    const createdAt = await this.createdAt;
    const byRun = new Map<string, number>();
    let left = most;
    for (const target of targets) {
      const runAt = this.own.has(idKey(target)) ? undefined : createdAt.get(idKey(target));
      if (runAt === undefined || left <= 0) continue;
      left--;
      byRun.set(runAt, (byRun.get(runAt) ?? 0) + 1);
    }
    return [...byRun]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([runAt, records]) => ({ records, runAt }));
  }

  /** {@link of}, of the records the source records `sourceIds` were linked to by an earlier run. */
  ofLinked(sourceIds: readonly string[], most?: number): Promise<SyncLinkedToCopies[]> {
    const { links } = this.links;
    return this.of(
      sourceIds.flatMap((id) => links?.get(idKey(id)) ?? []),
      most,
    );
  }

  /**
   * What a gate counted, with which of the rows an earlier run linked are
   * linked to a copy.
   *
   * @param left - The source records the run leaves as they are, by object.
   */
  async said<T extends AlreadyLinked>(
    counted: T,
    left: ReadonlyMap<string, ReadonlySet<string>>,
  ): Promise<T> {
    const linked = counted.alreadyLinked ?? 0;
    if (linked === 0) return counted;
    const copies = await this.ofLinked(
      [...left.values()].flatMap((ids) => this.linkedAmong(ids)),
      linked,
    );
    return copies.length > 0 ? { ...counted, alreadyLinkedToCopies: copies } : counted;
  }

  private async readCreated(
    runs: Pick<EarlierRuns, 'list' | 'target'>,
  ): Promise<ReadonlyMap<string, string>> {
    const createdAt = new Map<string, string>();
    const kept = await runs.list().catch(() => []);
    for (const run of kept) {
      if (!sameTargetOrg(runs.target, run)) continue;
      for (const { ids } of run.created) {
        for (const id of ids) createdAt.set(idKey(id), run.startedAt);
      }
    }
    return createdAt;
  }
}

/** What {@link copiesHoldingValues} reads of a simulation. */
export interface ValuesHeld {
  objectApiName: string;
  /** The rows the run would link, each by the values it would send. */
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>;
  /** Per field the target keeps unique, how many of its records hold each value, by its key. */
  heldByField: ReadonlyMap<string, ReadonlyMap<string, number>>;
  /** The unique fields that tell values apart by case. */
  caseSensitive: ReadonlySet<string>;
  /** Asks the target. */
  query: (soql: string) => Promise<readonly unknown[]>;
  earlier: EarlierCopies;
}

/**
 * Of the rows a simulation says a run links for a value the target keeps
 * unique, how many go to a copy an earlier run created, a sentence a run. The
 * simulation counted the records that hold each value; which they are is
 * asked here. A read the target refuses says none: the records are held.
 */
export async function copiesHoldingValues(asked: ValuesHeld): Promise<string[]> {
  const { objectApiName, rows, heldByField, caseSensitive, query, earlier } = asked;
  const targets: string[] = [];
  let left = [...rows];
  for (const [field, held] of heldByField) {
    const keyOf = (row: Readonly<Record<string, unknown>>): string | null =>
      simulationKey(row[field], caseSensitive.has(field));
    const here = left.filter((row) => held.get(keyOf(row) ?? '') === 1);
    if (here.length === 0) continue;
    // Linked by one field, a row is not counted again by another.
    const counted = new Set(here);
    left = left.filter((row) => !counted.has(row));
    const name = assertSoqlIdentifier(field);
    const from = `SELECT Id, ${name} FROM ${sanitizeSoqlObjectName(objectApiName)} WHERE ${name} IN`;
    const values = new Map(here.map((row) => [keyOf(row) ?? '', row[field]]));
    const idOf = new Map<string, string>();
    for (const batch of keyBatches([...values.values()] as Array<string | number | boolean>)) {
      const found = await query(`${from} (${batch.map(soqlLiteral).join(', ')})`).catch(() => []);
      for (const record of found as ReadonlyArray<Record<string, unknown>>) {
        const key = keyOf(record);
        if (key !== null && typeof record.Id === 'string') idOf.set(key, record.Id);
      }
    }
    for (const row of here) {
      const id = idOf.get(keyOf(row) ?? '');
      if (id !== undefined) targets.push(id);
    }
  }
  return (await earlier.of(targets)).map(
    ({ records, runAt }) =>
      `Of the ${rows.length} record(s) the run links, ${records} would be linked to a copy the ` +
      `run of ${runAt} made: removing that run deletes it.`,
  );
}
