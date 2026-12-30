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
 * someone else changed stays theirs. So does, of a call whose line says what
 * it sent, a record given another value since, or one of a REST call saved well
 * after the others, or well after the call itself where it saved none near it:
 * the run's own user came back to it (`savedByTheCall`). Of the records the
 * run created, which its removal deletes, the same is told by the date alone
 * where the line does not say what it sent. Of those of the target, whose
 * values from before are given back, what the user changed in that time is
 * said with what the call wrote.
 */
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { CLOCK_LEEWAY_MS, type RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { landedAsSent, savedByTheCall } from '../forge/updatesSent.js';
import type { SyncRunKept } from './SyncRunCreations.js';
import { orgAheadOf, stampsWritten, writerOnce } from './SyncRunRestore.js';
import { runCallsNow, type CallLanding, type RunningCallsOrg } from './unansweredCalls.js';
import { withinAPause } from './writingTimes.js';
import { wroteOnOrgClock } from './writtenOverChanges.js';

/** What {@link landedLate} found. */
export interface LandedLate {
  /** The date the org gave each record, by Id: the run's own write, as a removal's stamps are its own. */
  stamps: Record<string, string>;
  /** How many of each object were taken so. */
  counts: Array<{ objectApiName: string; count: number }>;
  /** How many of each were kept as changed since, for a job not read back that may have written them. */
  kept: Array<{ objectApiName: string; count: number }>;
  /** The same in words, and how many were kept for a job not read back. */
  notes: string[];
}

/**
 * Read what `overwrote` wrote that the org dates after the run's last write,
 * or in a pause of it. The org is asked nothing of a run whose every update
 * was answered. Records that cannot be read are left out, as changed since.
 *
 * What a Bulk API job that cannot be read back wrote is not told from what a
 * person changed since: it stays changed since, and is said.
 *
 * @param overwrote - The run's updates no line answers, and when the org may
 *   have run each.
 * @param of - When the run last wrote, by this machine's clock; the user it
 *   wrote as, the one connected when it is not known; and `includeChanged`
 *   when what changed since goes too, so that nothing is said kept.
 */
export async function landedLate(
  org: Pick<RemovalOrg, 'query' | 'serverTime'> & Partial<Pick<RemovalOrg, 'userId'>>,
  run: Pick<SyncRunKept, 'startedAt' | 'firstWrittenAt' | 'clock' | 'pauses'>,
  overwrote: readonly CallLanding[] = [],
  {
    lastWriteAt,
    runUserId,
    includeChanged = false,
  }: {
    lastWriteAt?: string | undefined;
    runUserId?: string | undefined;
    includeChanged?: boolean;
  },
): Promise<LandedLate> {
  const stamps: Record<string, string> = {};
  if (overwrote.length === 0) return { stamps, counts: [], kept: [], notes: [] };
  const writerOf = runUserId ? async () => runUserId.slice(0, 15) : writerOnce(org);
  // Of any run, the pauses its created records are read against, a session's or not.
  const { end, pauses } = await wroteOnOrgClock({ ...run, realtime: true }, lastWriteAt, () =>
    orgAheadOf(org),
  );
  const counts = new Map<string, number>();
  const keptNotes: string[] = [];
  const kept = new Map<string, Set<string>>();
  for (const { call, from, until, unread, created } of overwrote) {
    if (unread !== undefined && includeChanged) continue;
    const object = assertSoqlIdentifier(call.objectApiName);
    const found = await stampsWritten(org, object, call.ids, from - CLOCK_LEEWAY_MS, writerOf);
    const dated = Object.entries(found).filter(([id, date]) => {
      const at = Date.parse(date);
      return !(at > until || id in stamps) && (at > end || withinAPause(pauses, at));
    });
    if (dated.length === 0) continue;
    const went = call.job === undefined ? [from] : undefined;
    const user = call.sent && (await writerOf());
    const own =
      call.sent && user !== undefined
        ? await landedAsSent(org, { objectApiName: object, rows: call.sent }, user, {
            from: from - CLOCK_LEEWAY_MS,
            until,
            ...(went ? { went } : {}),
          })
        : undefined;
    const saved =
      created && went
        ? savedByTheCall(
            Object.values(found).map((date) => Date.parse(date)),
            went,
          )
        : () => true;
    const late = dated.filter(([id, date]) =>
      own ? own.has(id.slice(0, 15)) : saved(Date.parse(date)),
    );
    if (late.length === 0) continue;
    if (unread !== undefined) {
      kept.set(object, new Set([...(kept.get(object) ?? []), ...late.map(([id]) => id)]));
      keptNotes.push(
        `${late.length} ${object} record(s) the run's user changed after the run's last write ` +
          `are kept as changed since: Bulk API job ${call.job ?? ''}, an update of the run that got no ` +
          `answer, may have written them, and could not be read back (${unread}).` +
          // One the org no longer holds, or settled at a person's word, is never read.
          (Number.isFinite(until) ? '' : ' Ask again once the org answers for it.'),
      );
      continue;
    }
    for (const [id, dated] of late) stamps[id] = dated;
    counts.set(object, (counts.get(object) ?? 0) + late.length);
  }
  const taken = [...counts].map(([objectApiName, count]) => ({ objectApiName, count }));
  return {
    stamps,
    counts: taken,
    kept: [...kept].map(([objectApiName, ids]) => ({ objectApiName, count: ids.size })),
    notes: [
      ...taken.map(
        ({ objectApiName, count }) =>
          `${count} ${objectApiName} record(s) the run's user last changed after an update of the ` +
          'run that got no answer, while the org could still run it, were taken for what that ' +
          'update wrote, not for a change made since.',
      ),
      ...keptNotes,
    ],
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
      [...now.overwrote, ...now.landing.filter(({ unread }) => unread === undefined)],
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
