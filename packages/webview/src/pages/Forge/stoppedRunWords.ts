/**
 * What the run screen says a run that stopped before its end left in the
 * target org.
 */
import type { TFunction } from 'i18next';
import type { ForgeExecutionResult } from '@sandforge/shared';

/**
 * The records the run had created; of one that created none, what it is kept
 * for: the records of a call that never had its answer, which may be there,
 * and those it left in Draft, with the way to finish it when it has one. Told
 * that it had created 0 records, a target that may hold two hundred read as
 * one nothing was written to.
 */
export function stoppedRunWords(
  t: TFunction,
  run: Pick<ForgeExecutionResult, 'createdCount' | 'mayHaveBeenWritten' | 'errors' | 'resumable'>,
): string {
  const created = run.createdCount ?? 0;
  if (created > 0) return t('forgeRun.runStoppedWrote', { count: created });
  const drafts = (run.errors ?? []).filter((report) => report.leftDraft === true);
  const sum = (counts: number[]): number => counts.reduce((total, count) => total + count, 0);
  const perhapsDrafts = sum(drafts.map(({ perhapsDraft = 0 }) => perhapsDraft));
  const left = [
    {
      key: 'forgeRun.runStoppedMayHold',
      count: sum((run.mayHaveBeenWritten ?? []).map(({ sourceIds }) => sourceIds.length)),
    },
    {
      key: 'forgeRun.runStoppedLeftDrafts',
      count: sum(drafts.map(({ failedCount }) => failedCount)) - perhapsDrafts,
    },
    { key: 'forgeRun.runStoppedMayBeDrafts', count: perhapsDrafts },
  ]
    .filter(({ count }) => count > 0)
    .map(({ key, count }) => t(key, { count }));
  if (left.length > 0 && run.resumable === true) {
    left.push(t('forgeRun.runStoppedTakeUp', { resume: t('forgeRun.resumeRun') }));
  }
  return left.join(' ');
}
