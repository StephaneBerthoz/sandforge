/**
 * What a run fitted to the target's storage may take, shared by the fit of a
 * Seed template and of an Autopilot plan: the budget, the room the target's
 * automation needs under the records kept, and the even spread by which a
 * table is thinned.
 *
 * A seed of a built-in template filled a Developer Edition's 5 MB part way
 * through its run, and an Autopilot plan of a client sandbox's accounts and
 * contacts took three times what the sandbox had left: both were refused,
 * with "leave objects out, lower the records per object" and nothing to do
 * it with. A fit proposes the counts, or the records, that do fit — never
 * unasked, never in silence, and the run's gate is met again by what it
 * proposes.
 *
 * The budget is the share of what `/limits` says is left past which the gate
 * asks ({@link STORAGE_NEAR_SHARE}), once a margin for its rounding and what
 * runs from this machine wrote to the target that it has not counted yet are
 * taken off (`storageRoomMB`), or the bound asked of the fit when lower; less
 * what the records the
 * target's flows still create under the kept ones take. Only what still runs
 * once the run's mute holds is counted (`stillRunningOf`): what the mute keeps
 * quiet creates nothing.
 */

import {
  BYTES_PER_MB,
  hiddenBy,
  hidingPackageOf,
  notAllRead,
  type StillRunning,
  type StorageFitBudget,
  type StorageRoomNotCounted,
} from '@sandforge/shared';
import {
  API_BUDGET_NEAR_SHARE,
  STORAGE_NEAR_SHARE,
  STORAGE_ROUNDING_MARGIN_MB,
  countedStorageBytes,
  formatMB,
  storageRoomMB,
  type ApiBudget,
  type DataStorage,
  type RunRequestParts,
} from './ForgeRunGate.js';
import { UNCOUNTED_WINDOW_MINUTES } from './storageWritten.js';

/**
 * What a fit says of the storage `/limits` says is left, of `target`: it
 * counts a load minutes after it, not seconds. Sixteen seconds after an
 * insert of 1,500 contacts a scratch org still said 500 of 500, seventy-six
 * seconds after, 497; but a Developer Edition of 5 MB still said 5 left a
 * hundred seconds after a load of 1.95 MB, twice, and 2 only 384 seconds
 * after it. What runs from this machine wrote to it in the last
 * {@link UNCOUNTED_WINDOW_MINUTES} minutes, or are still writing, is taken
 * off until it counts it (`storageWritten`); what anything else loaded, it
 * cannot know of.
 */
export function storageRecountWords(target: string): string {
  return (
    `Salesforce can take several minutes to count a load in what ${target} says it has ` +
    `left: what runs from this machine wrote to it in the last ${UNCOUNTED_WINDOW_MINUTES} ` +
    'minutes, or are still writing, and it has not counted yet is taken off, a load from ' +
    'anywhere else is not'
  );
}

/**
 * What a fit's line says it kept, beside the rounding, for what runs from
 * this machine wrote to the target, or are still writing, that it has not
 * counted yet: ", 2 MB for what runs from this machine wrote to it, or are
 * still writing, that Salesforce has not counted yet". Nothing when it kept
 * none.
 */
export function uncountedFitWords(budget: Pick<StorageFitBudget, 'uncountedMB'>): string {
  return budget.uncountedMB !== undefined && budget.uncountedMB > 0
    ? `, ${formatMB(budget.uncountedMB)} MB for what runs from this machine wrote to it, or ` +
        'are still writing, that Salesforce has not counted yet'
    : '';
}

/** What {@link fitBudgetOf} is given: what the target says it has, and what is asked of the fit. */
export interface FitBudgetInput {
  storage: Pick<DataStorage, 'maxMB' | 'remainingMB' | 'uncountedWrites'> | { unread: string };
  /** The most MB asked of the run (`--fit-within`), beside what the org has left. */
  withinMB?: number;
  /** The target's daily API requests, when read; the fit then bounds the run's own part. */
  api?: ApiBudget | { unread: string };
  /**
   * The parts of the run's requests the fit does not scale — the checkpoint
   * taken first, the read-backs, the deliverability read, the fit's own
   * reads — which the run's own part leaves room for.
   */
  otherRequests?: Omit<RunRequestParts, 'run'>;
}

/** The bytes and requests a fitted run may take, and what they are drawn from. */
export interface FitBudget {
  /** The bytes the fitted run and what the target's automation creates under it may take together. */
  bytes: number;
  terms: Pick<
    StorageFitBudget,
    'remainingMB' | 'maxMB' | 'share' | 'roundingMB' | 'uncountedMB' | 'withinMB' | 'limitedBy'
  >;
  /**
   * The most API requests the run's own part may take for the run to pass
   * its gate without the question "near": what leaves a tenth of the day,
   * less the other parts. Absent when the target's requests were not read.
   */
  runRequests?: number;
  /** Why the target's requests were not read, when it would not say. */
  requestsUnread?: string;
}

/**
 * The budget of a fit: `min(withinMB, 0.8 × (remaining − 0.5 − uncounted)) MB`,
 * the room of the target's automation to come off it as the records are chosen
 * ({@link roomBytesOf}), and the run's own API requests that leave a tenth of
 * the day once the other parts are counted. A target that would not say its
 * storage is fitted to the MB asked (`withinMB`), and leaves nothing to fit to
 * when none are.
 */
export function fitBudgetOf(input: FitBudgetInput): FitBudget | { unread: string } {
  // A target that would not say its storage — a Standard User's `/limits`
  // leave it out — is fitted to the MB asked of the fit, as a sample of the
  // whole org is: refused whatever was asked, a user who could not read the
  // org's storage had no fit at all.
  if ('unread' in input.storage) {
    if (input.withinMB === undefined) return { unread: input.storage.unread };
    return withRequests(input, Math.floor(Math.max(0, input.withinMB) * BYTES_PER_MB), {
      share: STORAGE_NEAR_SHARE,
      roundingMB: STORAGE_ROUNDING_MARGIN_MB,
      withinMB: input.withinMB,
      limitedBy: 'within',
    });
  }
  const { remainingMB, maxMB, uncountedWrites } = input.storage;
  const storageBytes = STORAGE_NEAR_SHARE * storageRoomMB(input.storage) * BYTES_PER_MB;
  const withinBytes =
    input.withinMB !== undefined ? Math.max(0, input.withinMB) * BYTES_PER_MB : Infinity;
  const limitedBy = withinBytes < storageBytes ? 'within' : 'storage';
  const terms: FitBudget['terms'] = {
    remainingMB,
    maxMB,
    share: STORAGE_NEAR_SHARE,
    roundingMB: STORAGE_ROUNDING_MARGIN_MB,
    ...(uncountedWrites ? { uncountedMB: uncountedWrites.mb } : {}),
    ...(input.withinMB !== undefined ? { withinMB: input.withinMB } : {}),
    limitedBy,
  };
  const bytes = Math.floor(Math.min(storageBytes, withinBytes));
  return withRequests(input, bytes, terms);
}

/**
 * The bound that holds what needs `needBytes` past a fit's budget: the one
 * that gives the budget (`bytesLimit`), the lesser of the two, unless the
 * need is past what the target's storage leaves too: the MB asked then gives
 * the budget, but asking more of them lets none of it through, and the
 * storage holds it. A target that would not say its storage leaves the MB
 * asked to hold it. Asked to take 1 MB of a trap org whose storage left 3.6,
 * a sample of the whole org that needed 14 MB was refused with "or let it
 * take more (--fit-within)", a way out that led nowhere.
 */
export function bytesLimitOf<Limit extends string>(
  needBytes: number,
  budget: { bytesLimit: Limit; storageBytes?: number | undefined },
): Limit | 'storage' {
  return budget.bytesLimit === 'within' &&
    budget.storageBytes !== undefined &&
    needBytes > budget.storageBytes
    ? 'storage'
    : budget.bytesLimit;
}

/** A fit's budget of `bytes` and `terms`, with the run's own API requests the target's leave it. */
function withRequests(input: FitBudgetInput, bytes: number, terms: FitBudget['terms']): FitBudget {
  if (!input.api) return { bytes, terms };
  if ('unread' in input.api) return { bytes, terms, requestsUnread: input.api.unread };
  const others = Object.values(input.otherRequests ?? {}).reduce<number>(
    (sum, part) => sum + Math.max(0, part ?? 0),
    0,
  );
  const runRequests = Math.max(
    0,
    Math.floor(input.api.remaining - API_BUDGET_NEAR_SHARE * input.api.max - others),
  );
  return { bytes, terms, runRequests };
}

/** A write of a run whose records the target's automation may create others under. */
export type FitAct = 'insert' | 'update';

/** What the target's automation that still runs creates under one record of an object a run writes. */
export interface RoomPerRecord {
  objectApiName: string;
  act: FitAct;
  /** The bytes it creates under each record so written. */
  bytes: number;
  /** What it creates, one record each, and what creates it. */
  creates: Array<{ objectApiName: string; by: string }>;
}

/**
 * The room a run's records need for what the target's automation still
 * creates under them: per object and act, per record; and what of that
 * automation is not counted, named.
 */
export interface AutomationRoom {
  perRecord: RoomPerRecord[];
  notCounted: StorageRoomNotCounted[];
}

/** A platform event: published, never stored as a record. */
const PLATFORM_EVENT = /__e$/i;

/** A sharing object, whose rows may or may not take data storage. */
const SHARING_OBJECT = /Share$/;

/**
 * The room the target's automation needs under a run's records, from what
 * still runs once the run's mute holds ({@link StillRunning}): for each flow,
 * process or workflow rule that fires on an act the run makes of an object,
 * one record of each object its record-create elements create, at the size
 * the documented storage gives it — one each is the least a loop creates, and
 * more than a condition that is not met does. A platform event is published,
 * never kept, and is left out; a sharing row, an Apex trigger, whose code is
 * not read, and a flow whose definition was not read are named, not counted.
 *
 * No room is kept for the FeedItems the feed tracking of an object writes:
 * 600 posts on an account of the scratch org left it at 500 MB of 500 for
 * half an hour, a FeedItem taking no data storage. Nor for what a run's
 * removal sends to the recycle bin, which counts for nothing either, and
 * whose emptying frees nothing.
 *
 * @param running - What still runs ({@link stillRunningOf}), the run's writes given to it.
 * @param acts - The acts the run makes of each object: it inserts what it writes, and updates what it writes a second time.
 */
export function automationRoomOf(
  running: Pick<StillRunning<unknown>, 'firing'>,
  acts: (objectApiName: string, act: FitAct) => boolean,
): AutomationRoom {
  const perRecord = new Map<string, RoomPerRecord>();
  const notCounted = new Map<string, StorageRoomNotCounted>();
  const roomOf = (objectApiName: string, act: FitAct): RoomPerRecord => {
    const key = `${objectApiName}\n${act}`;
    let room = perRecord.get(key);
    if (!room) {
      room = { objectApiName, act, bytes: 0, creates: [] };
      perRecord.set(key, room);
    }
    return room;
  };
  const named = (entry: StorageRoomNotCounted): void => {
    notCounted.set(`${entry.objectApiName}\n${entry.kind}\n${entry.name}`, entry);
  };
  for (const entry of running.firing) {
    const act = entry.write;
    if (act !== 'insert' && act !== 'update') continue;
    if (!acts(entry.objectApiName, act)) continue;
    if (entry.kind === 'trigger' || !entry.flow) {
      named({ objectApiName: entry.objectApiName, kind: 'trigger', name: entry.name });
      continue;
    }
    // What a flow it calls creates may be unread where its own creates are known.
    if (notAllRead(entry.flow)) {
      named({
        objectApiName: entry.objectApiName,
        kind: 'notRead',
        name: entry.name,
        ...hiddenBy(hidingPackageOf(entry.flow)),
      });
    }
    for (const created of entry.flow.creates ?? []) {
      if (PLATFORM_EVENT.test(created)) continue;
      if (SHARING_OBJECT.test(created)) {
        named({ objectApiName: entry.objectApiName, kind: 'share', name: created });
        continue;
      }
      const room = roomOf(entry.objectApiName, act);
      room.bytes += countedStorageBytes(created, { rows: 1 });
      room.creates.push({ objectApiName: created, by: entry.name });
    }
  }
  return {
    perRecord: [...perRecord.values()].filter((room) => room.bytes > 0),
    notCounted: [...notCounted.values()],
  };
}

/**
 * The bytes the room takes under the records a fitted run keeps: per object
 * and act, the room of one record times the records kept so written — those
 * inserted, and of them those written a second time for an update.
 */
export function roomBytesOf(
  room: Pick<AutomationRoom, 'perRecord'>,
  kept: (objectApiName: string, act: FitAct) => number,
): number {
  return room.perRecord.reduce(
    (sum, entry) => sum + entry.bytes * Math.max(0, kept(entry.objectApiName, entry.act)),
    0,
  );
}

/**
 * The budget of a fit as its report says it ({@link StorageFitBudget}): what
 * the run may write once the room its automation takes under the records
 * chosen is off, and that room.
 */
export function storageFitBudgetOf(
  budget: Pick<FitBudget, 'bytes' | 'terms'>,
  roomBytes: number,
  room: Pick<AutomationRoom, 'notCounted'>,
): StorageFitBudget {
  return {
    budgetMB: Math.max(0, budget.bytes - roomBytes) / BYTES_PER_MB,
    ...budget.terms,
    automationMB: roomBytes / BYTES_PER_MB,
    ...(room.notCounted.length > 0 ? { notCounted: room.notCounted.map((e) => ({ ...e })) } : {}),
  };
}

/**
 * The largest `k` of `1 … top` for which `fits(k)` holds, `fits` holding up
 * to a point and no further; 0 when it does not hold at 1. Where `fits` is
 * not quite that — what a share of an org's records weighs moves with which
 * records it picks — the answer still fits and `k + 1` still does not.
 */
export function largestFitting(top: number, fits: (k: number) => boolean): number {
  const search = searchFitting(top);
  let asked = search.next();
  while (!asked.done) asked = search.next(fits(asked.value));
  return asked.value;
}

/**
 * {@link largestFitting} where each `fits` is waited for: a share of a
 * million records takes a while to weigh, and one that lets the process go on
 * in between keeps it answering through the twenty of them a search asks.
 */
export async function largestFittingInTurns(
  top: number,
  fits: (k: number) => Promise<boolean>,
): Promise<number> {
  const search = searchFitting(top);
  let asked = search.next();
  while (!asked.done) asked = search.next(await fits(asked.value));
  return asked.value;
}

/** The search of the two above: each `k` to try, answered whether it fits. */
function* searchFitting(top: number): Generator<number, number, boolean> {
  if (!(yield 1)) return 0;
  if (yield top) return top;
  let lo = 1;
  let hi = top;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (yield mid) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * The `k` of `n` positions a fit keeps, spread over all of them: position `i`
 * is kept when ⌊(i + 1)·k / n⌋ passes ⌊i·k / n⌋. Exactly `k` are kept, two
 * kept ones are never more than ⌈n / k⌉ apart, and the same `n` and `k` keep
 * the same positions: a plan and its run, made from the same source, keep the
 * same records. The first `k` would keep the oldest records alone — accounts
 * of years ago, cases long closed — and a child could not follow its parent
 * by a bound on ids.
 *
 * @returns The positions kept, ascending; every one when `k ≥ n`, none when `k ≤ 0`.
 */
export function evenlyKept(n: number, k: number): number[] {
  const total = Math.max(0, Math.floor(n));
  const keep = Math.min(total, Math.max(0, Math.floor(k)));
  const kept: number[] = [];
  if (keep === 0) return kept;
  for (let i = 0; i < total; i++) {
    if (Math.floor(((i + 1) * keep) / total) > Math.floor((i * keep) / total)) kept.push(i);
  }
  return kept;
}
