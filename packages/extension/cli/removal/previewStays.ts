import {
  relationsLeftOf,
  type ForgeRelationsGivenBack,
  type ForgeSweepListing,
  type ForgeSweepWouldEnd,
  type ForgeUndoStatus,
} from '@sandforge/shared';
import { previewedResult, type PreviewedObject } from '../../src/modules/forge/previewedRemoval.js';
import { leftInOrg } from '../../src/modules/forge/removalOutcome.js';
import { keptAgainstTheEnd } from '../../src/modules/forge/duplicateRecordSets.js';
import {
  notBroughtBack,
  notGivenBack,
  type PreviewedBringBack,
  type PreviewedGiveBack,
} from '../../src/modules/sync/previewedSyncRemoval.js';
import { relayedBy } from '../relayWords.js';
import type { RelayLine } from '../relayedLines.js';
import { keptAsChangedWords, keptForThoseThatStay } from './keptWords.js';
import { stayWords } from './previewWords.js';

/**
 * The last line of a removal's preview, or of a sweep's list, that ends as
 * the removal, or the sweep, would: how many records stay, and why. The counts
 * alone, one object a line, left the reader of a long preview to find the one
 * account it said it would keep, and its code said everything would go.
 */

/** How the last line of a removal's preview that would leave something begins. */
const WOULD_END = 'a removal now would end ';

/** The most objects a clause of the line names. */
const OBJECTS_NAMED = 10;

/** What a preview read that stays, whatever its command. */
export interface PreviewedStays {
  objects?: readonly PreviewedObject[];
  /** Of a clone, what it would do of the relations of contacts the run filled. */
  relations?: ForgeRelationsGivenBack;
  /** Of a Sync run, what it would give back and bring back. */
  giveBack?: { objects: readonly PreviewedGiveBack[]; notKept?: number };
  bringBack?: readonly PreviewedBringBack[];
  /** How the sweep asked with it would end. */
  sweep?: ForgeSweepWouldEnd | undefined;
  /** What else keeps the removal from ending a success, said in the command's words. */
  also?: readonly string[];
}

/** A clause of the line: `n` records and what becomes of them, then each object's, a few named. */
function clause(n: number, what: string, objects: readonly string[]): string[] {
  if (n === 0) return [];
  const more = objects.length - OBJECTS_NAMED;
  const named = objects.slice(0, OBJECTS_NAMED).join('; ');
  return [
    `${n} record(s) ${what}${named === '' ? '' : ` (${named}${more > 0 ? `; and ${more} more object(s)` : ''})`}`,
  ];
}

/** What a sweep keeps of what it takes, and why it would not end a success. */
function sweepClauses(sweep: ForgeSweepWouldEnd | undefined, its: string): string[] {
  if (!sweep || sweep.status === 'success') return [];
  if (sweep.status === 'refused') return [`${its} would be refused`];
  const staying = (object: NonNullable<ForgeSweepWouldEnd['kept']>[number]): number =>
    keptAgainstTheEnd(object) + (object.refused ?? 0);
  const kept = (sweep.kept ?? []).filter((object) => staying(object) > 0);
  const words = kept.map(
    (object) =>
      `${object.objectApiName}: ` +
      [
        ...keptAsChangedWords(object),
        keptForThoseThatStay(object),
        object.refused
          ? `${object.refused} kept (${object.refused === 1 ? 'a record that stays points at it' : 'records that stay point at them'})`
          : '',
      ]
        .filter(Boolean)
        .join(', '),
  );
  const count = kept.reduce((sum, object) => sum + staying(object), 0);
  const { notRead = [] } = sweep;
  const more = notRead.length - OBJECTS_NAMED;
  const unread =
    notRead.length > 0
      ? [
          `${its} could not read all it looks at (${notRead.slice(0, OBJECTS_NAMED).join(', ')}` +
            `${more > 0 ? `, and ${more} more` : ''}): run the same command again once the org answers`,
        ]
      : [];
  if (count > 0) return [...clause(count, `${its} finds would stay`, words), ...unread];
  return unread.length > 0 ? unread : [`${its} would not take all it is asked to`];
}

/** What a removal would leave, a clause each. */
function clausesOf(stays: PreviewedStays, of: string): string[] {
  const left = (stays.objects ?? []).filter((object) => leftInOrg(previewedResult(object)) > 0);
  const over = (stays.giveBack?.objects ?? []).filter((object) => notGivenBack(object) > 0);
  const deleted = (stays.bringBack ?? []).filter((object) => notBroughtBack(object) > 0);
  const sum = <T>(objects: readonly T[], count: (object: T) => number): number =>
    objects.reduce((total, object) => total + count(object), 0);
  const relations = stays.relations ? relationsLeftOf(stays.relations) : 0;
  return [
    ...clause(
      sum(left, (object) => leftInOrg(previewedResult(object))),
      'would stay',
      left.map((object) => `${object.objectApiName}: ${stayWords(object, of).join(', ')}`),
    ),
    ...clause(
      sum(over, notGivenBack),
      `would keep what the ${of} wrote`,
      over.map((object) => `${object.objectApiName}: ${notGivenBack(object)}`),
    ),
    ...clause(
      stays.giveBack?.notKept ?? 0,
      `would keep what the ${of} wrote, their values from before no longer kept`,
      [],
    ),
    ...clause(
      sum(deleted, notBroughtBack),
      `the ${of} deleted would not come back`,
      deleted.map((object) => `${object.objectApiName}: ${notBroughtBack(object)}`),
    ),
    ...(relations > 0
      ? [`${relations} relation(s) of contacts would keep what the ${of} filled`]
      : []),
    ...sweepClauses(stays.sweep, 'its sweep'),
    ...(stays.also ?? []),
  ];
}

/** How a command that ends on `status` is said to end, its code beside it for whoever reads one. */
function endWords(status: ForgeUndoStatus | 'refused'): string {
  const ends = status === 'failure' ? 'in failure' : 'partial';
  // Relayed, the line's reader is told the code of the command that relays it.
  return relayedBy() === undefined ? `${ends}, exit 3` : ends;
}

/**
 * What a preview ends on when the removal it reads would leave something:
 * nothing for one that would end a success.
 *
 * @param of - What wrote the records, as its command calls it.
 */
export function previewStaysLine(
  status: ForgeUndoStatus,
  stays: PreviewedStays,
  of = 'run',
): string | undefined {
  if (status === 'success') return undefined;
  const clauses = clausesOf(stays, of);
  return `${WOULD_END}${endWords(status)}` + (clauses.length > 0 ? `: ${clauses.join('; ')}` : '');
}

/**
 * Holds that line back, for a command that reads the preview though no one
 * asked it for a removal: the plan of an environment reads what the org holds
 * of each resource it keeps, and says itself what a replace would leave.
 */
export const previewEndHeldBack: RelayLine = (line) =>
  line.trimStart().startsWith(WOULD_END) ? undefined : line;

/**
 * Whether a sweep asked as its list was would leave some of what it is asked to take, or be refused.
 *
 * @param also - What else would keep it from ending a success, in the command's words: a call it
 *   would leave named, a part of the run it does not take.
 */
export function sweepListLeaves(
  listing: ForgeSweepListing | undefined,
  also: readonly string[] = [],
): boolean {
  if (!listing) return false;
  return (
    also.length > 0 ||
    listing.refusal !== undefined ||
    (listing.wouldEnd !== undefined && listing.wouldEnd.status !== 'success')
  );
}

/**
 * What a sweep's list ends on when the sweep would leave something; nothing when it would not.
 *
 * @param also - As {@link sweepListLeaves} takes it.
 * @param noDelete - Set where the org takes no delete, its sweep refused: the line speaks of the
 *   list alone.
 */
export function sweepListStaysLine(
  listing: ForgeSweepListing | undefined,
  also: readonly string[] = [],
  noDelete = false,
): string | undefined {
  // Refused, its last line said so, with why.
  if (!listing || listing.refusal !== undefined || !sweepListLeaves(listing, also)) {
    return undefined;
  }
  const { wouldEnd } = listing;
  const status = wouldEnd && wouldEnd.status !== 'success' ? wouldEnd.status : 'partial';
  return (
    (noDelete ? 'no command deletes there, and this list ends ' : 'a sweep asked so would end ') +
    `${endWords(status)}: ` +
    [...sweepClauses(wouldEnd, 'it'), ...also].join('; ')
  );
}
