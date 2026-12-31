/**
 * The calls a run left that the org may still be running
 * (`InFlightReconciliation.callsUnderway`), as a resume, a retry, a removal
 * and its preview meet them.
 *
 * Ten minutes at most, they are worth a wait where a person is there to stop
 * it: a resume on a terminal or in the panel looks again until each call is
 * over or its rows are all found. Everything else says when to come back. A
 * removal takes what is there and ends partial: what the call writes after
 * it is the next removal's.
 */
import type { ForgeCallUnderway, ForgeUndoStatus } from '@sandforge/shared';
import { callEndsWords } from '../../core/common/callStillRunning.js';
import { sleep } from '../../core/common/passingFailure.js';
import {
  idsNamed,
  uncertainRows,
  type InFlightCallUnderway,
  type InFlightObjectRows,
  type InFlightReconciliation,
} from './ForgeInFlight.js';

/** The rows of `reconciled` that went in calls the org may still be running. */
export function rowsUnderway(
  reconciled: Pick<InFlightReconciliation, 'callsUnderway'> | undefined,
): number {
  return (reconciled?.callsUnderway ?? []).reduce((sum, { rows }) => sum + rows, 0);
}

/** Whether waiting for those calls is all it takes to know of every row left uncertain. */
export function waitingSettles(reconciled: InFlightReconciliation): boolean {
  return rowsUnderway(reconciled) >= uncertainRows(reconciled) && reconciled.unread.length === 0;
}

/** `reconciled` without those calls and their rows: what no wait for them would settle. */
export function besideCallsUnderway(reconciled: InFlightReconciliation): InFlightReconciliation {
  const { callsUnderway, ...rest } = reconciled;
  const left = new Map(rest.uncertain.map(({ objectApiName, rows }) => [objectApiName, rows]));
  for (const { objectApiName, rows } of callsUnderway ?? []) {
    left.set(objectApiName, (left.get(objectApiName) ?? 0) - rows);
  }
  return {
    ...rest,
    uncertain: [...left].flatMap(([objectApiName, rows]) =>
      rows > 0 ? [{ objectApiName, rows }] : [],
    ),
  };
}

/** The calls under way of one object, as one: their rows, the last one sent, and the last one over. */
interface ObjectCalls {
  objectApiName: string;
  rows: number;
  calls: number;
  sentAt: string;
  until: string;
  leftMs: number;
}

/** `calls` by object, in the order they went. */
function byObject(calls: readonly InFlightCallUnderway[]): ObjectCalls[] {
  const objects = new Map<string, ObjectCalls>();
  for (const { objectApiName, rows, sentAt, until, leftMs } of calls) {
    const known = objects.get(objectApiName);
    if (!known) {
      objects.set(objectApiName, { objectApiName, rows, calls: 1, sentAt, until, leftMs });
      continue;
    }
    known.rows += rows;
    known.calls++;
    if (leftMs > known.leftMs) Object.assign(known, { sentAt, until, leftMs });
  }
  return [...objects.values()];
}

/** "10 Contact row(s) went in a call sent at …, which TGT may still be running". */
function sentWords({ objectApiName, rows, calls, sentAt }: ObjectCalls, org: string): string {
  return (
    `${String(rows)} ${objectApiName} row(s) went in ` +
    (calls === 1 ? 'a call' : `${String(calls)} calls, the last one`) +
    ` sent at ${sentAt}, which ${org} may still be running`
  );
}

/** The call among `calls` that is over last: what a wait for all of them ends with. */
export function lastToEnd(calls: readonly InFlightCallUnderway[]): InFlightCallUnderway {
  return calls.reduce((last, call) => (call.leftMs > last.leftMs ? call : last));
}

/** Of `reconciled`, the records that hold the values of a row of the calls under way, with nothing to say who wrote them. */
function alikeOfCalls({ callsUnderway = [], alike = [] }: CallsMet): InFlightAlike[] {
  const objects = new Set(callsUnderway.map(({ objectApiName }) => objectApiName));
  return alike.filter(({ objectApiName, ids }) => objects.has(objectApiName) && ids.length > 0);
}

type CallsMet = Pick<InFlightReconciliation, 'callsUnderway' | 'alike'>;
type InFlightAlike = NonNullable<InFlightReconciliation['alike']>[number];

/**
 * Why nothing is written while `org` may still be running the calls of
 * `reconciled`, and from when to come back: with the records it holds that
 * may be theirs, which no wait tells whose they are.
 *
 * @param again - How it is played again: "Run the same --resume again".
 */
export function waitForCallsWords(reconciled: CallsMet, org: string, again: string): string {
  const calls = reconciled.callsUnderway ?? [];
  const { until, leftMs } = lastToEnd(calls);
  const said = byObject(calls).map((object) => sentWords(object, org));
  const alike = alikeOfCalls(reconciled);
  const records = alike.reduce((sum, { ids }) => sum + ids.length, 0);
  const which = alike.map(
    ({ objectApiName, ids }) => `${String(ids.length)} ${objectApiName} (${idsNamed(ids)})`,
  );
  const shown =
    records === 0
      ? `${org} shows none of these rows yet`
      : `${org} holds record(s) of the same values, which nothing says the call wrote: ` +
        which.join(', ') +
        (rowsUnderway(reconciled) > records ? '; it shows none of the other rows yet' : '');
  return (
    `${said.join('; ')}: the run stopped before the answer, and ${shown}. ` +
    'Written again now, they could be there twice. Nothing was written. ' +
    `${again} from ${callEndsWords(until, leftMs)}: what ${org} took of them is known then` +
    (records === 0 ? '.' : ', but for the record(s) named: look at them there meanwhile.')
  );
}

/**
 * What a removal, or its preview, says of those calls, and what takes what
 * they write: the removal again, once they are over.
 *
 * @param again - How the removal is played again: "run this line again".
 */
export function callsUnderwayWords(
  calls: readonly ForgeCallUnderway[],
  org: string,
  again: string,
  now: number = Date.now(),
): string[] {
  return byObject(
    calls.map((call) => ({ ...call, leftMs: Math.max(0, Date.parse(call.until) - now) })),
  ).map(
    (object) =>
      `${sentWords(object, org)}: ${again} from ${callEndsWords(object.until, object.leftMs)}, ` +
      'which deletes what it wrote.',
  );
}

/** Those calls as an answer names them, without what is left of their time. */
export function callsOfTheAnswer(
  reconciled: Pick<InFlightReconciliation, 'callsUnderway'> | undefined,
): ForgeCallUnderway[] {
  return (reconciled?.callsUnderway ?? []).map(({ leftMs: _, ...call }) => call);
}

/** How a removal ended, once those calls are counted: what they write comes after it. */
export function removalStatusWithCalls(
  status: ForgeUndoStatus,
  calls: readonly ForgeCallUnderway[],
): ForgeUndoStatus {
  return status === 'success' && calls.length > 0 ? 'partial' : status;
}

/**
 * Why the panel removes nothing of a run while the org may still be running a
 * call of it. Its removal marks the run, and the next one looks for no call
 * again: made now, what the call writes after it would stay in the org.
 */
export function removalWaitsForCalls(calls: readonly ForgeCallUnderway[], org: string): string {
  return [...callsUnderwayWords(calls, org, 'run the removal again'), 'Nothing was deleted.'].join(
    ' ',
  );
}

/** What is waited for between two looks, as a line or a page says it. */
export interface CallsWait {
  /** The calls still under way at the last look. */
  calls: readonly InFlightCallUnderway[];
  /** Per object, the rows of them not found yet. */
  objects: InFlightObjectRows[];
  /** When the last of them is over, by this machine's clock, and how long that is from now. */
  until: string;
  leftMs: number;
  /** How long until they are looked for again. */
  nextMs: number;
}

/** The waits between the first looks, the last one again after it: a call held on a lock ends within the minute. */
const WAITS_MS = [15_000, 30_000, 60_000];

/** Past the end of the last call, by as much: two clocks read a request apart. */
const PAST_THE_END_MS = 1_000;

/** What is known of the calls after another look, that of the looks before it kept. */
function lookedAgain(
  before: InFlightReconciliation,
  last: InFlightReconciliation,
): InFlightReconciliation {
  const both = (
    one: readonly InFlightObjectRows[] = [],
    other: readonly InFlightObjectRows[] = [],
  ): InFlightObjectRows[] => {
    const rows = new Map<string, number>();
    for (const entry of [...one, ...other]) {
      rows.set(entry.objectApiName, (rows.get(entry.objectApiName) ?? 0) + entry.rows);
    }
    return [...rows].map(([objectApiName, count]) => ({ objectApiName, rows: count }));
  };
  const newly = both(before.newlyUnattributed, last.newlyUnattributed);
  const unattributed = last.unattributed ?? before.unattributed;
  return {
    ...last,
    calls: before.calls,
    // A row found is in the journal, and the next look finds it named there.
    found: both(before.found, last.found),
    // Of a look that left calls open for another reason, the rows not there
    // are counted again by the next one.
    notFound: waitingSettles(before) ? both(before.notFound, last.notFound) : last.notFound,
    ...(unattributed ? { unattributed } : {}),
    ...(newly.length > 0 ? { newlyUnattributed: newly } : {}),
    lookedFor: new Set([...(before.lookedFor ?? []), ...(last.lookedFor ?? [])]),
  };
}

/**
 * Look for the calls a run had under way, and again until none of them may
 * still be running: every row found, or its ten minutes past. Stopped by
 * `signal`, what the last look found, its calls still under way.
 *
 * @param look - Looks once, and keeps what it finds in the journal.
 * @param wait.goesOn - Whether what a look found is worth waiting on; always when not given.
 * @param wait.onWait - Told before each wait.
 */
export async function lookUntilTheyEnd(
  look: () => Promise<InFlightReconciliation>,
  wait: {
    goesOn?: (reconciled: InFlightReconciliation) => boolean;
    onWait?: (wait: CallsWait) => void;
    signal?: AbortSignal;
  } = {},
): Promise<InFlightReconciliation> {
  let reconciled = await look();
  for (let looks = 0; ; looks++) {
    const calls = reconciled.callsUnderway ?? [];
    if (calls.length === 0 || wait.signal?.aborted) return reconciled;
    if (wait.goesOn && !wait.goesOn(reconciled)) return reconciled;
    const { until, leftMs } = lastToEnd(calls);
    const step = WAITS_MS[Math.min(looks, WAITS_MS.length - 1)];
    const nextMs = Math.min(step, leftMs + PAST_THE_END_MS);
    wait.onWait?.({
      calls,
      objects: byObject(calls).map(({ objectApiName, rows }) => ({ objectApiName, rows })),
      until,
      leftMs,
      nextMs,
    });
    await sleep(nextMs, wait.signal);
    if (wait.signal?.aborted) return reconciled;
    reconciled = lookedAgain(reconciled, await look());
  }
}
