/**
 * The rows a clone that reads every record before it writes one is still to
 * write once its gate let it through, and what a run that goes on from it says
 * of those that are no longer there to copy.
 *
 * Such a run reads its records anew, and one deleted from the source since is
 * in none of its counts. The clone of an account, taken up once that account
 * was deleted, wrote nothing and ended a success: neither the account nor the
 * eleven records under it that it was still to write were named.
 */
import { idsNamed, type ForgeRowsLeft } from '@sandforge/shared';
import { NOTHING_TO_READ } from '../../../core/connection/seenInTheOrg.js';
import { codeOfRefusal } from '../../../core/connection/soapRefusal.js';
import type { ExecutionObjectError, ForgeWriteBoundary } from '../ForgeExecutor.js';
import type { ForgeRunStore } from '../ForgeRunStore.js';
import { noteOf } from './LeftOutOfScope.js';
import { heldInTheSource } from './RootsRead.js';

/**
 * What the history's entry of a run keeps of the rows it left: the first
 * `bound` ids of them, each object past them with how many more it left.
 */
export function rowsLeftKept(
  rowsLeft: readonly ForgeRowsLeft[] | undefined,
  bound: number,
): { rowsLeft?: ForgeRowsLeft[] } {
  if (!rowsLeft || rowsLeft.length === 0) return {};
  let room = bound;
  return {
    rowsLeft: rowsLeft.map(({ objectApiName, sourceIds }) => {
      const kept = sourceIds.slice(0, room);
      room -= kept.length;
      const more = sourceIds.length - kept.length;
      return { objectApiName, sourceIds: kept, ...(more > 0 ? { more } : {}) };
    }),
  };
}

/** The ids a report holds of the records gone, of each kind: past them, it counts them alone. */
const IDS_KEPT = 200;

/** Reads a statement of the source on an object, every page of it. */
type ReadOfObject = (
  objectApiName: string,
  soql: string,
) => Promise<Array<Record<string, unknown>>>;

const BACK = 'Restored from its recycle bin, ';
const NOT_SEEN = ', or the user connected there no longer sees ';

/** What the run says of the records it starts from that are gone. */
function startedFromWords(objectApiName: string, ids: readonly string[]): string {
  const one = ids.length === 1;
  return (
    `${String(ids.length)} ${objectApiName} ${one ? 'record' : 'records'} this clone starts from ` +
    `${one ? 'is' : 'are'} no longer in the source org${NOT_SEEN}${one ? 'it' : 'them'}: what is ` +
    `left to copy of ${one ? 'it' : 'them'}, and of what was deleted with ` +
    `${one ? 'it' : 'them'}, is not copied (${idsNamed(ids)}). ${BACK}` +
    `${one ? 'it is' : 'they are'} read again when the run is taken up or retried.`
  );
}

/** What the run says of the rows it was still to write that are gone. */
function rowsGoneWords(objectApiName: string, ids: readonly string[]): string {
  const one = ids.length === 1;
  return (
    `${String(ids.length)} ${objectApiName} ${one ? 'record' : 'records'} this run was still to ` +
    `write ${one ? 'is' : 'are'} no longer in the source org${NOT_SEEN}${one ? 'it' : 'them'}: ` +
    `${one ? 'it is' : 'they are'} not copied (${idsNamed(ids)}). ${BACK}` +
    `${one ? 'it goes' : 'they go'} in when the run is taken up or retried.`
  );
}

/**
 * An object the user no longer sees in the source holds none of the rows for
 * the run. A read that failed any other way says nothing of them: thrown, it
 * stops the run while nothing is written, and the run is taken up again.
 */
function noneSeen(err: unknown): string[] {
  if (NOTHING_TO_READ.has(codeOfRefusal(err))) return [];
  throw err;
}

/** The rows still to write, those of the runs before this one and its own. */
export class RowsDue {
  /** Of the runs before this one, each with its object: those this run reads leave it. */
  private readonly before = new Map<string, string>();
  /** Of the run retried, by object, how many it left past the ids its entry names. */
  private readonly notNamed = new Map<string, number>();
  private readonly own = new Map<string, readonly string[]>();
  private startedFrom: { objectApiName: string; ids: readonly string[] } | undefined;

  /**
   * @param before - What the run retried, and the earlier parts of this one,
   *   were to write.
   * @param inTarget - Whether a source record has its copy in the target.
   */
  constructor(
    before: Iterable<Readonly<ForgeRowsLeft>>,
    private readonly inTarget: (sourceId: string) => boolean,
  ) {
    for (const { objectApiName, sourceIds, more } of before) {
      for (const id of sourceIds) this.before.set(id, objectApiName);
      if (more !== undefined) this.notNamed.set(objectApiName, more);
    }
  }

  /** Whether a run before this one was still to write `sourceId`, which this one has not read. */
  has(sourceId: string): boolean {
    return this.before.has(sourceId);
  }

  /** This run read `sourceId`: it is there, and is written or accounted for by this run. */
  read(sourceId: string): void {
    this.before.delete(sourceId);
  }

  /** The source no longer holds `ids`, of the records the run starts from. */
  startedFromGone(objectApiName: string, ids: readonly string[]): void {
    if (ids.length > 0) this.startedFrom = { objectApiName, ids };
  }

  /**
   * The rows the run is to write, its gate passed: kept for the run that goes
   * on from it, in the journal before the first is sent, as a run killed says
   * nothing at its end.
   */
  toWrite(
    objects: ForgeWriteBoundary['objects'],
    store: Pick<ForgeRunStore, 'owesRows'> | undefined,
  ): void {
    for (const { objectApiName, rows } of objects) {
      const ids = rows.flatMap(({ Id }) => (typeof Id === 'string' && Id !== '' ? [Id] : []));
      if (ids.length === 0) continue;
      this.own.set(objectApiName, ids);
      store?.owesRows(objectApiName, ids);
    }
  }

  /**
   * Once every record is read: the reports of the records the run starts from
   * and of the rows due that the source no longer holds. None fails here — no
   * record of them was tried — and a run with one ends no success. A row due
   * that is there still, moved from under the record since or past a cap, is
   * a note. The source is asked of the rows due alone that were not read.
   *
   * @param withArchived - Whether the reads of an object answer its archived rows too.
   * @throws What a read of the source failed with.
   */
  async reports(
    read: ReadOfObject,
    withArchived: (objectApiName: string) => boolean,
  ): Promise<ExecutionObjectError[]> {
    const gone = new Map<string, string[]>();
    const notes: ExecutionObjectError[] = [];
    for (const [objectApiName, ids] of this.notRead()) {
      const there = new Set(
        await heldInTheSource(
          objectApiName,
          ids,
          (soql) => read(objectApiName, soql),
          withArchived(objectApiName),
        ).catch(noneSeen),
      );
      const missing = ids.filter((id) => !there.has(id));
      if (missing.length > 0) gone.set(objectApiName, missing);
      if (there.size === 0) continue;
      const one = there.size === 1;
      const summary = `${String(there.size)} no longer read`;
      notes.push(
        noteOf(
          objectApiName,
          summary,
          `${String(there.size)} ${objectApiName} ${one ? 'record' : 'records'} this run was ` +
            `still to write ${one ? 'is' : 'are'} in the source org, and no longer among those it ` +
            `reads: ${one ? 'it is' : 'they are'} not copied (${idsNamed([...there])}).`,
        ),
      );
    }
    for (const [objectApiName, more] of this.notNamed) {
      notes.push(
        noteOf(
          objectApiName,
          `${String(more)} left by the run before, not named`,
          `The run before this one left ${String(more)} more ${objectApiName} ` +
            `${more === 1 ? 'record' : 'records'} to write than the history names. Those the ` +
            'source org still holds are read again; any deleted there since is not told.',
        ),
      );
    }
    const { startedFrom } = this;
    const objects = new Set([...(startedFrom ? [startedFrom.objectApiName] : []), ...gone.keys()]);
    const reports = [...objects].map((objectApiName): ExecutionObjectError => {
      const rows = gone.get(objectApiName) ?? [];
      const roots = startedFrom?.objectApiName === objectApiName ? startedFrom.ids : [];
      return {
        objectApiName,
        stage: 'scope',
        failedCount: 0,
        attemptedCount: 0,
        goneFromSource: {
          rows: rows.length,
          ids: rows.slice(0, IDS_KEPT),
          ...(roots.length > 0 ? { startedFrom: roots.slice(0, IDS_KEPT) } : {}),
        },
        samples: [
          {
            recordSummary: `(${objectApiName}: gone from the source org)`,
            messages: [
              ...(roots.length > 0 ? [startedFromWords(objectApiName, roots)] : []),
              ...(rows.length > 0 ? [rowsGoneWords(objectApiName, rows)] : []),
            ],
          },
        ],
      };
    });
    return [...reports, ...notes];
  }

  /** What is left to write as the run ends, by object, for a retry of it; nothing when all is in. */
  left(): { rowsLeft?: ForgeRowsLeft[] } {
    const left = this.notRead();
    for (const [objectApiName, ids] of this.own) {
      const out = ids.filter((id) => !this.inTarget(id));
      if (out.length > 0) left.set(objectApiName, [...(left.get(objectApiName) ?? []), ...out]);
    }
    if (left.size === 0) return {};
    return {
      rowsLeft: [...left].map(([objectApiName, sourceIds]) => ({ objectApiName, sourceIds })),
    };
  }

  /** The rows due before that this run did not read, and that no run wrote, by object. */
  private notRead(): Map<string, string[]> {
    const rows = new Map<string, string[]>();
    for (const [id, objectApiName] of this.before) {
      if (this.inTarget(id)) continue;
      const ids = rows.get(objectApiName) ?? [];
      ids.push(id);
      rows.set(objectApiName, ids);
    }
    return rows;
  }
}
