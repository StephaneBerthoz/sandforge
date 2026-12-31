/**
 * What a clone from records did of its roots, as its result says it
 * (`ForgeRunRoots`): each one it set out with written, linked to a record the
 * target held, refused, or gone from the source since it was chosen.
 *
 * Read from the run's own map, whichever part of it wrote a root and wherever
 * its ids are kept. Read from the ids a result names, a run past the most it
 * names, which leaves them in its journal, said of every root that the target
 * had refused it: a clone of 93 accounts cut short and taken up answered
 * "0 of 93 written, 93 refused by the target", all 93 in the target, and
 * exported them with no copy.
 */

import {
  FORGE_ROOTS_MAX,
  type ForgeRootsFrom,
  type ForgeRootsQuery,
  type ForgeRunRoots,
} from '@sandforge/shared';
import { CONTACT, isPersonAccountRow } from '../../../core/common/platformRecords.js';
import type { IdRemapper } from '../IdRemapper.js';
import type { RootNotCloned } from '../stages/rootsNotCloned.js';

/**
 * The roots of a clone from records once chosen (`ExecutionState.roots`):
 * where they came from and by what query, their ids once each and the
 * SHA-256 of them, when they were read, and the bounds the read of what they
 * reach is held to.
 */
export interface ChosenRoots {
  readonly objectApiName: string;
  readonly from: ForgeRootsFrom;
  readonly query?: ForgeRootsQuery;
  readonly cap: number;
  readonly ids: ReadonlySet<string>;
  readonly sha256: string;
  readonly readAt: string;
  /** Taken from the journal of the run this one resumes, which names them already. */
  readonly fromTheJournal: boolean;
  /** Of a retry, the roots of the run it retries, as that run kept them: see `ForgeRunRoots.ofTheRunRetried`. */
  readonly ofTheRunRetried?: true;
  /** A dry run's plan too old to take up, its query read again in its place: what it held. */
  readonly readAgain?: { roots: number; readAt: string };
  /** The most records the run reads in all. */
  readonly readTotal: number;
  /** The most requests its read sends the source (`rootsReadingBound`). */
  readonly readingBound: number;
  /** What the source had left today, as the caller read it; absent when it would not say. */
  readonly sourceRequestsLeft?: number;
  /** Those named by id the filter on their object left out, once it was read: `RootsRead.ts`. */
  outsideFilter?: readonly string[];
  /** Of a run that goes on from another, those gone from the source since: `RootsRead.ts`. */
  goneSince?: ReadonlySet<string>;
  /** Those read that no run writes, with why: `rootsNotCloned.ts`. */
  notCloned?: readonly RootNotCloned[];
}

/** What {@link rootsResultOf} reads of the run. */
export interface RootsRun {
  readonly remapper: Pick<
    IdRemapper,
    'get' | 'isExisting' | 'isOfAnEarlierPart' | 'wasCreated' | 'wasWritten'
  >;
  /** The source ids the run read. */
  readonly idsRead: { has(sourceId: string): boolean };
  readonly errors: ReadonlyArray<{
    readonly objectApiName: string;
    readonly samples: ReadonlyArray<{ readonly messages: readonly string[] }>;
  }>;
  /** Set on a dry run, whose copies are none. */
  readonly simulated: object | null;
  /** The rows read of each object, as long as the run holds them. */
  readonly preread: ReadonlyMap<
    string,
    { readonly records: ReadonlyArray<Record<string, unknown>> }
  >;
  /** The contacts written on their own though their account reads as a person's. */
  readonly contactsOnTheirOwn: ReadonlySet<string>;
}

/** Why a root is in no other count when nothing the target answered says it. */
const NOT_WRITTEN = 'not written';

/**
 * What a clone from records did of its roots: those it set out with, read,
 * gone from the source since they were chosen, written — would be, on a
 * dry run —, those of them an earlier part of the run wrote, linked to a
 * record the target held, left out as none a run writes, and refused, each
 * with the first word its object's errors give.
 *
 * @param withTheirRecord - The source ids of the records the platform wrote
 *   with one the run wrote: a person account's contact, a root of its own.
 */
export function rootsResultOf(
  run: RootsRun,
  roots: ChosenRoots,
  withTheirRecord: readonly string[],
): ForgeRunRoots {
  const { remapper } = run;
  const refusal = run.errors
    .find((error) => error.objectApiName === roots.objectApiName)
    ?.samples.flatMap((sample) => sample.messages)[0];
  // A person account's contact goes in with its account, never on its own:
  // a root of it is written so, or would be, on a dry run that holds it.
  const withTheirs = new Set(withTheirRecord);
  const rootRows = new Map(
    (run.preread.get(roots.objectApiName)?.records ?? []).map((row) => [String(row['Id']), row]),
  );
  const withTheirAccountOnADryRun = (id: string): boolean => {
    const row = rootRows.get(id);
    return (
      run.simulated !== null &&
      roots.objectApiName === CONTACT &&
      row !== undefined &&
      isPersonAccountRow(row) &&
      !run.contactsOnTheirOwn.has(id) &&
      typeof row['AccountId'] === 'string' &&
      remapper.wasCreated(row['AccountId'])
    );
  };

  const outsideFilter = new Set(roots.outsideFilter);
  const notCloned = new Set(roots.notCloned?.map(({ id }) => id));
  const gone: string[] = [];
  const failed: ForgeRunRoots['failed'] = [];
  let read = 0;
  let written = 0;
  let writtenEarlier = 0;
  let withTheirAccount = 0;
  let linked = 0;
  // Each root with its copy in the target, as the results export them and
  // a retry takes them up; a dry run's copies are none.
  const ids: NonNullable<ForgeRunRoots['ids']> = [];
  const named = (source: string, target?: string, how?: 'linked' | 'earlierPart'): void => {
    if (ids.length >= FORGE_ROOTS_MAX) return;
    ids.push(target === undefined ? { source } : { source, target, ...(how ? { how } : {}) });
  };
  const copyOf = (source: string): string | undefined =>
    run.simulated === null ? remapper.get(source) : undefined;
  for (const id of roots.ids) {
    const inTarget = remapper.wasWritten(id) || remapper.isExisting(id);
    // Read by the part before this one, and never written: gone since.
    if (!run.idsRead.has(id) || (roots.goneSince?.has(id) === true && !inTarget)) {
      if (!outsideFilter.has(id)) gone.push(id);
      named(id);
      continue;
    }
    read++;
    const withItsAccount = withTheirs.has(id) || withTheirAccountOnADryRun(id);
    if (remapper.wasWritten(id) || withItsAccount) {
      written++;
      if (withItsAccount && !remapper.wasWritten(id)) withTheirAccount++;
      const earlier = remapper.isOfAnEarlierPart(id);
      if (earlier) writtenEarlier++;
      named(id, copyOf(id), earlier ? 'earlierPart' : undefined);
    } else if (remapper.isExisting(id)) {
      linked++;
      named(id, copyOf(id), 'linked');
    } else if (notCloned.has(id)) {
      named(id);
    } else {
      failed.push(
        refusal !== undefined
          ? { id, reason: refusal }
          : { id, reason: NOT_WRITTEN, unanswered: true },
      );
      named(id);
    }
  }
  return {
    objectApiName: roots.objectApiName,
    from: roots.from,
    ...(roots.query ? { query: { ...roots.query } } : {}),
    cap: roots.cap,
    asked: roots.ids.size,
    read,
    gone,
    ...(outsideFilter.size > 0 ? { outsideFilter: [...outsideFilter] } : {}),
    ...(roots.notCloned?.length ? { notCloned: roots.notCloned.map((root) => ({ ...root })) } : {}),
    written,
    linked,
    failed,
    sha256: roots.sha256,
    readAt: roots.readAt,
    ...(roots.readAgain ? { readAgain: { ...roots.readAgain } } : {}),
    ...(writtenEarlier > 0 ? { writtenEarlier } : {}),
    ...(withTheirAccount > 0 ? { withTheirAccount } : {}),
    ids,
    ...(roots.ids.size > ids.length ? { idsLeftOut: roots.ids.size - ids.length } : {}),
    ...(roots.ofTheRunRetried ? { ofTheRunRetried: true as const } : {}),
  };
}
