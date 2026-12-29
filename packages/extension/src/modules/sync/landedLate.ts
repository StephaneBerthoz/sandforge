/**
 * What a run's updates that got no answer wrote once the run had gone on
 * without them, or had ended.
 *
 * A connection that breaks during an update of 200 records leaves the org to
 * go on with it, for ten minutes at most: under slow triggers they are written
 * minutes after the run's last line, or, in a Real-Time session, while it
 * writes nothing. Dated there, by the run's own user, they read as changed by
 * hand since the run, and its removal left them all holding the run's values.
 * Of the records such a call names, those the run's user was the last to
 * modify while the org could still run it are read as what it wrote. What
 * someone else changed stays theirs.
 */
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { CLOCK_LEEWAY_MS, type RemovalOrg } from '../forge/ForgeRunRemoval.js';
import type { SyncRunKept } from './SyncRunCreations.js';
import { orgAheadOf, stampsWritten, writerOnce } from './SyncRunRestore.js';
import { runCallsNow, type CallEnded, type RunningCallsOrg } from './unansweredCalls.js';
import { withinAPause } from './writingTimes.js';
import { wroteOnOrgClock } from './writtenOverChanges.js';

/** What {@link landedLate} found. */
export interface LandedLate {
  /** The date the org gave each record, by Id: the run's own write, as a removal's stamps are its own. */
  stamps: Record<string, string>;
  /** How many of each object were taken so, in words. */
  notes: string[];
}

/**
 * Read what `overwrote` wrote that the org dates after the run's last write,
 * or in a pause of it. The org is asked nothing of a run whose every update
 * was answered. Records that cannot be read are left out, as changed since.
 *
 * @param overwrote - The run's updates no line answers, ended by now.
 * @param of - When the run last wrote, by this machine's clock; and the user
 *   it wrote as, the one connected when it is not known.
 */
export async function landedLate(
  org: Pick<RemovalOrg, 'query' | 'serverTime'> & Partial<Pick<RemovalOrg, 'userId'>>,
  run: Pick<SyncRunKept, 'startedAt' | 'firstWrittenAt' | 'clock' | 'realtime' | 'pauses'>,
  overwrote: readonly CallEnded[] = [],
  { lastWriteAt, runUserId }: { lastWriteAt?: string | undefined; runUserId?: string | undefined },
): Promise<LandedLate> {
  const stamps: Record<string, string> = {};
  if (overwrote.length === 0) return { stamps, notes: [] };
  const writerOf = runUserId ? async () => runUserId.slice(0, 15) : writerOnce(org);
  const { end, pauses } = await wroteOnOrgClock(run, lastWriteAt, () => orgAheadOf(org));
  const counts = new Map<string, number>();
  for (const { call, from, until } of overwrote) {
    const object = assertSoqlIdentifier(call.objectApiName);
    const found = await stampsWritten(org, object, call.ids, from - CLOCK_LEEWAY_MS, writerOf);
    for (const [id, dated] of Object.entries(found)) {
      const at = Date.parse(dated);
      if (at > until || id in stamps || !(at > end || withinAPause(pauses, at))) continue;
      stamps[id] = dated;
      counts.set(object, (counts.get(object) ?? 0) + 1);
    }
  }
  return {
    stamps,
    notes: [...counts].map(
      ([objectApiName, count]) =>
        `${count} ${objectApiName} record(s) the run's user last changed after an update of the ` +
        'run that got no answer, while the org could still run it, were taken for what that ' +
        'update wrote, not for a change made since.',
    ),
  };
}

/**
 * `run` as the org holds what its unanswered updates wrote, for what reads it
 * and takes nothing back: dated by the end of a Bulk API job that wrote on
 * after it, and the dates {@link landedLate} tells for its own. As its file
 * says it, where the org says no time or does not answer.
 */
export async function runAsLanded(
  org: Pick<RemovalOrg, 'query'> & RunningCallsOrg,
  run: SyncRunKept,
): Promise<{ run: SyncRunKept; stamps: LandedLate['stamps'] }> {
  const { serverTime, ingestJobs } = org;
  const open = [...(run.overwritesOpen ?? []), ...(run.updatesOpen ?? [])];
  if (open.length === 0 || !serverTime) return { run, stamps: {} };
  try {
    const now = await runCallsNow(
      run,
      { serverTime, ...(ingestJobs ? { ingestJobs } : {}) },
      { leaveOpen: true },
    );
    const { stamps } = await landedLate(
      { query: (soql) => org.query(soql), serverTime },
      now.run,
      [...now.overwrote, ...now.landing],
      {
        lastWriteAt: now.run.lastWriteAt ?? now.run.lastWrittenAt ?? now.run.end?.at,
        runUserId: run.runUserId,
      },
    );
    return { run: now.run, stamps };
  } catch {
    return { run, stamps: {} };
  }
}
