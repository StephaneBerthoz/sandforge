import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Workflow } from 'lucide-react';
import {
  RUN_REACTION_MOST,
  runReactionReasonWords,
  type ForgeRemovalLeftCount,
  type RunOrgReaction,
  type RunReactionAnswer,
  type RunReactionModule,
} from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { formatNumber } from '../../utils/formatters';
import { Button } from './Button';
import { ErrorBanner } from './ErrorBanner';
import { withColon, semicolon } from '../../i18n/typography';

/** How long the read may take: the extension gives up after two minutes. */
const READ_TIMEOUT_MS = 150_000;

/** Salesforce keeps the line of an Apex job about a week once it has ended. */
const JOBS_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

/** The statuses of a job that has not ended. */
const RUNNING: ReadonlySet<string> = new Set(['Queued', 'Preparing', 'Processing', 'Holding']);

/** A count in a sentence: the plural the count picks, the number as the reader writes it. */
function counted(t: TFunction, key: string, count: number, extra: Record<string, string> = {}) {
  return t(key, { count, formatted: formatNumber(count), ...extra });
}

/** Records per object: "Task: 20, FeedItem: 3". */
function perObject(counts: readonly ForgeRemovalLeftCount[]): string {
  return counts
    .map(({ objectApiName, count }) => `${withColon(objectApiName)} ${formatNumber(count)}`)
    .join(', ');
}

/** Why a part of the count is missing, in the page's language: what the org said of it stays its own. */
function reasonText(t: TFunction, reason: string): string {
  const said = runReactionReasonWords(reason);
  if (said === undefined) return reason;
  const { number, max, why } = said.params;
  return t(said.key, {
    ...(typeof number === 'number' ? { number: formatNumber(number) } : {}),
    ...(typeof max === 'number' ? { max: formatNumber(max) } : {}),
    ...(why === undefined ? {} : { why }),
  });
}

/** What nothing was read for, by the code it is refused with. */
const REFUSED: Readonly<Record<string, string>> = {
  NOT_KEPT: 'runReaction.refused.notKept',
  RUNNING: 'runReaction.refused.running',
  NOTHING_WRITTEN: 'runReaction.refused.nothingWritten',
  ORG_GONE: 'runReaction.refused.orgGone',
  TIMEOUT: 'runReaction.refused.timedOut',
};

/** What of the org was not looked at, so that nothing found is not nothing made. */
function notWhole({ reaction, automationGaps: gaps }: RunReactionAnswer): boolean {
  return (
    reaction.cutAt !== undefined ||
    reaction.notLooked > 0 ||
    reaction.unread.length > 0 ||
    gaps?.error !== undefined ||
    (gaps?.flowsNotRead ?? 0) > 0
  );
}

/** What the read came to, in one sentence: what a screen reader says as it ends. */
function headline(t: TFunction, answer: RunReactionAnswer): string {
  const { reaction } = answer;
  if (reaction.notObserved === 'noWindow') return t('runReaction.noWindow');
  if (reaction.notObserved === 'noUser') return t('runReaction.noUser');
  if (reaction.notObserved !== undefined) {
    return t('runReaction.failed', {
      reason: reasonText(t, reaction.reason ?? reaction.notObserved),
    });
  }
  const made = reaction.made.reduce((sum, { count }) => sum + count, 0);
  if (made > 0) return counted(t, 'runReaction.madeTotal', made);
  // Found beside the run's records, and as likely its own: neither "the
  // automation made 5 records" nor "it made nothing" can be said of them.
  const ofCalls = (reaction.ofCalls ?? []).reduce((sum, { count }) => sum + count, 0);
  if (ofCalls > 0) return counted(t, 'runReaction.ofCallsTotal', ofCalls);
  return t(notWhole(answer) ? 'runReaction.madeNoneFound' : 'runReaction.madeNone');
}

/** The Apex jobs the run's user queued, or why none is counted. */
const ReactionJobs: React.FC<{ reaction: RunOrgReaction }> = ({ reaction }) => {
  const { t } = useTranslation();
  const { jobs } = reaction;
  if (reaction.jobsUnread !== undefined) {
    return (
      <li className="text-status-warning">
        {t('runReaction.jobsUnread', { reason: reasonText(t, reaction.jobsUnread) })}
      </li>
    );
  }
  if (jobs.length === 0) {
    return (
      <li>
        {t(
          reaction.readAfterMs > JOBS_KEPT_MS ? 'runReaction.jobsNoneOld' : 'runReaction.jobsNone',
        )}
      </li>
    );
  }
  const running = jobs
    .filter(({ status }) => RUNNING.has(status))
    .reduce((sum, { count }) => sum + count, 0);
  const read = jobs.reduce((sum, { count }) => sum + count, 0);
  // The type and the status in the org's own words, as Setup lists them.
  const said = jobs.map(({ jobType, status, count, errors }) => {
    const words = `${jobType} (${status}): ${formatNumber(count)}`;
    return errors > 0 ? `${words}, ${counted(t, 'runReaction.jobErrors', errors)}` : words;
  });
  return (
    <>
      <li>
        {t('runReaction.jobs')} <span className="text-text-primary">{said.join(semicolon())}</span>
        {reaction.jobsOverBound === true && (
          <>
            {' '}
            {t('runReaction.jobsMore', {
              max: formatNumber(read),
            })}
          </>
        )}
      </li>
      {running > 0 && (
        <li className="text-status-warning">{counted(t, 'runReaction.jobsRunning', running)}</li>
      )}
    </>
  );
};

/** What the read counted, line by line, and all it did not look at. */
const ReactionLines: React.FC<{ answer: RunReactionAnswer }> = ({ answer }) => {
  const { t } = useTranslation();
  const { reaction, automationGaps: gaps } = answer;
  if (reaction.notObserved !== undefined && reaction.jobs.length === 0) return null;
  const counts = [
    ['made', reaction.made],
    ['ofCalls', reaction.ofCalls ?? []],
    ['late', reaction.late],
    ['untied', reaction.untied],
    ['handWork', reaction.handWork],
  ] as const;
  const labels = {
    made: t('runReaction.made'),
    ofCalls: t('runReaction.ofCalls'),
    late: t('runReaction.late'),
    untied: t('runReaction.untied'),
    handWork: t('runReaction.handWork'),
  };
  const undated = reaction.undated ?? [];
  return (
    <ul
      data-testid="run-reaction-lines"
      className="flex flex-col gap-0.5 text-[11px] text-text-secondary wrap-break-word"
    >
      {answer.takenBack && <li>{t('runReaction.takenBack')}</li>}
      {answer.callsOpen && <li className="text-status-warning">{t('runReaction.callsOpen')}</li>}
      {counts.map(
        ([kind, found]) =>
          found.length > 0 && (
            <li key={kind}>
              {labels[kind]} <span className="text-text-primary">{perObject(found)}</span>
            </li>
          ),
      )}
      <ReactionJobs reaction={reaction} />
      {reaction.notObserved === undefined && (
        <>
          <li>
            {counted(t, 'runReaction.looked', reaction.looked, {
              requests: formatNumber(answer.requests),
            })}
          </li>
          {reaction.cutAt !== undefined && (
            <li className="text-status-warning">{t('runReaction.cut')}</li>
          )}
          {reaction.notLooked > 0 && (
            <li>{counted(t, 'runReaction.notLooked', reaction.notLooked)}</li>
          )}
          {reaction.unread.length > 0 && (
            <li className="text-status-warning">
              {t('runReaction.unread', {
                objects: reaction.unread.map(({ objectApiName }) => objectApiName).join(', '),
              })}
            </li>
          )}
          {undated.length > 0 && (
            <li>{t('runReaction.undated', { objects: undated.join(', ') })}</li>
          )}
          {(gaps?.flowsNotRead ?? 0) > 0 && (
            <li className="text-status-warning">
              {counted(t, 'runReaction.flowsNotRead', gaps?.flowsNotRead ?? 0)}
            </li>
          )}
          {gaps?.error !== undefined && (
            <li className="text-status-warning">
              {t('runReaction.automationUnread', { reason: reasonText(t, gaps.error) })}
            </li>
          )}
        </>
      )}
    </ul>
  );
};

/** Props for {@link RunReaction}. */
export interface RunReactionProps {
  /** The module the run is of, which keeps what it wrote. */
  module: RunReactionModule;
  /** The run, by the id its module keeps it under. */
  runId: string;
  /** Test id of the card. */
  testId?: string;
}

/**
 * What the org's automation did because of a run, from the run's results: the
 * read a command-line run makes as it ends, which costs the org requests. The
 * panel makes it for no run unasked: the button says how many it sends at
 * most, and nothing is sent before it is pressed.
 */
export const RunReaction: React.FC<RunReactionProps> = ({ module, runId, testId }) => {
  const { t } = useTranslation();
  const hintId = useId();
  const read = useBridgeMutation<RunReactionAnswer>('run:reaction', {
    responseType: 'run:reaction:response',
    errorType: 'run:reaction:error',
    timeoutMs: READ_TIMEOUT_MS,
  });
  const answer = read.loading ? undefined : read.data;
  return (
    <div data-testid={testId ?? 'run-reaction'} className="flex flex-col gap-1.5">
      <Button
        variant="secondary"
        size="md"
        icon={<Workflow size={14} />}
        loading={read.loading}
        focusableWhenDisabled
        onClick={() => read.mutate({ module, runId })}
        aria-describedby={hintId}
        data-testid="run-reaction-read"
        className="self-start"
      >
        {read.data ? t('runReaction.again') : t('runReaction.action')}
      </Button>
      <p id={hintId} className="text-xs text-text-secondary">
        {t('runReaction.hint', { max: formatNumber(RUN_REACTION_MOST) })}
      </p>
      {/* There from the start, so that a screen reader says what it comes to
          hold: the read under way, then what it found. */}
      <p role="status" data-testid="run-reaction-status" className="text-xs text-text-primary">
        {read.loading ? t('runReaction.reading') : answer ? headline(t, answer) : ''}
      </p>
      {read.error && (
        <ErrorBanner
          message={
            read.errorCode !== null && read.errorCode in REFUSED
              ? t(REFUSED[read.errorCode])
              : read.error
          }
          code={read.errorCode}
          data-testid="run-reaction-error"
        />
      )}
      {answer && <ReactionLines answer={answer} />}
    </div>
  );
};
