/**
 * The calls the run had under way when it stopped, before a resume writes:
 * those the target may still be running are waited for on a terminal, and
 * refused with the time to come back anywhere else.
 *
 * A clone killed one second after it sent ten contacts, the target holding
 * the call on a lock, was taken up at once: its look found none of them, it
 * wrote them again, and the target wrote the first ten a moment later.
 */
import {
  besideCallsUnderway,
  lastToEnd,
  lookUntilTheyEnd,
  waitForCallsWords,
  waitingSettles,
  type CallsWait,
} from '../../src/modules/forge/callsUnderway.js';
import { callEndsWords } from '../../src/core/common/callStillRunning.js';
import type { Connection } from 'jsforce';
import {
  inFlightTargetOf,
  uncertainRows,
  type HeardAnswers,
  type InFlightReconciliation,
} from '../../src/modules/forge/ForgeInFlight.js';
import type { ForgeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';
import { relayedByAnEnvironment } from '../relayWords.js';
import type { RunRefusal } from '../runRefused.js';
import { onStopSignal, stopExitCode, type StopSignal } from '../stopSignals.js';
import { runsBesideClone } from './runsBesideClone.js';

/** What a wait on a terminal says before it looks again. */
export function waitLine({ objects, until, leftMs, nextMs }: CallsWait, org: string): string {
  const rows = objects.map((entry) => `${entry.rows} ${entry.objectApiName}`).join(', ');
  return (
    `  waiting: ${org} may still be running the call(s) that sent ${rows}; looked for again in ` +
    `${Math.ceil(nextMs / 1000)} s, until ${callEndsWords(until, leftMs)}, at the latest ` +
    '(Ctrl-C stops here, nothing written)'
  );
}

/**
 * What the target holds of the calls `journal` leaves open, looked for again
 * on a terminal until none may still be running. A Ctrl-C ends the command
 * there: nothing was written.
 *
 * Not waited for when the wait would settle nothing: rows no look can tell,
 * or a Bulk API job that goes on for as long as it takes, are refused as
 * soon as they are known — unless they are written all the same
 * (`writeUncertain`), which is no reason to write twice what ten minutes tell.
 */
export async function callsLookedFor(
  {
    journals,
    journal,
    conn,
    organizationId,
    heard,
  }: {
    journals: ForgeRunJournal;
    journal: string;
    conn: Connection;
    /** The target's Organization Id: what the other runs of this machine wrote there is none of the calls'. */
    organizationId: string;
    /** What the run's summary says of the calls its journal could not take the answer of. */
    heard?: HeardAnswers | undefined;
  },
  asked: { target: string; json: boolean; writeUncertain: boolean },
  wait: {
    say: (line: string) => void;
    /** Told a Ctrl-C ended the wait, before the command ends. */
    onStop: () => void;
  },
): Promise<InFlightReconciliation> {
  const beside = runsBesideClone({ organizationId, alias: asked.target, journal });
  const look = (): Promise<InFlightReconciliation> =>
    journals.reconcileAt(journal, inFlightTargetOf(conn, beside), heard);
  // A program, or a job with no terminal, reads the refusal and its time: it
  // would wait ten minutes with no one told why.
  if (asked.json || process.stdin.isTTY !== true || relayedByAnEnvironment()) return look();
  const stop = new AbortController();
  let stopped: StopSignal | undefined;
  const release = onStopSignal((signal) => {
    stopped = signal;
    stop.abort();
  });
  try {
    const reconciled = await lookUntilTheyEnd(look, {
      goesOn: (found) => asked.writeUncertain || waitingSettles(found),
      onWait: (next) => wait.say(waitLine(next, asked.target)),
      signal: stop.signal,
    });
    if (stopped === undefined) return reconciled;
  } finally {
    release();
  }
  wait.onStop();
  wait.say('interrupted: the clone stopped before it wrote anything');
  return process.exit(stopExitCode(stopped));
}

/**
 * Why a resume stops before it writes, once those calls were looked for, and
 * when it may go: a call the target may still be running, whatever the line
 * says of the rows no one can tell; and those rows, without
 * `--write-uncertain`. Nothing when it may write.
 *
 * @param rest - What the command says of the rows no wait for a call settles.
 */
export function resumeHeld(
  reconciled: InFlightReconciliation,
  asked: { target: string; writeUncertain: boolean },
  rest: {
    words: (reconciled: InFlightReconciliation, target: string) => string;
    retryAt: (reconciled: InFlightReconciliation) => string | undefined;
  },
): RunRefusal | undefined {
  const calls = reconciled.callsUnderway ?? [];
  const others = besideCallsUnderway(reconciled);
  const untold = uncertainRows(others) > 0 && !asked.writeUncertain;
  if (calls.length === 0 && !untold) return undefined;
  const code = 'RESUME_UNCERTAIN';
  if (calls.length === 0) {
    const retryAt = rest.retryAt(others);
    const message = rest.words(others, asked.target);
    return { code, message, ...(retryAt !== undefined ? { retryAt } : {}) };
  }
  const { until } = lastToEnd(calls);
  const words = waitForCallsWords(reconciled, asked.target, 'Run the same --resume again');
  if (!untold) {
    return {
      code,
      message: asked.writeUncertain
        ? `${words} --write-uncertain writes them no sooner: it is for the rows no wait settles.`
        : words,
      retryAt: until,
    };
  }
  // With --json, `refused.retryAt` says when the same resume may go, when
  // waiting is all it takes.
  const later = rest.retryAt(others);
  const retryAt = later === undefined ? undefined : later > until ? later : until;
  return {
    code,
    message: `${words} ${rest.words(others, asked.target)}`,
    ...(retryAt !== undefined ? { retryAt } : {}),
  };
}
