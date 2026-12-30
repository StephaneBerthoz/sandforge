import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
import { useOutcomeFocus } from '../../hooks/useOutcomeFocus';
import { cn } from '../../theme';

/**
 * How a run ended, as its results open on it: it did all it set out to, it
 * wrote but is short of something, it wrote nothing, or it was a simulation.
 */
export type RunOutcomeKind = 'done' | 'short' | 'nothing' | 'simulation';

/** What {@link runOutcomeOf} reads of a run. */
export interface RunOutcomeFacts {
  /** The status the run gave itself. */
  status: 'success' | 'partial' | 'failure';
  /** A cancel or an error stopped it before its end. */
  stopped: boolean;
  /** It was a simulation, which writes nothing. */
  simulation: boolean;
  /** The records it wrote. */
  written: number;
  /**
   * The things it left out that its status does not count: objects it could
   * not read, reads stopped at a bound or at the cap, values the target took
   * none of. A run short of any of them is not a success to show.
   */
  shortfalls: number;
}

/**
 * The outcome a run's results open on. "Done" only for a run whose status is
 * a success and that is short of nothing: a status ignores a read stopped at
 * a bound, and a clone that left rows in the source read as complete.
 */
export function runOutcomeOf({
  status,
  stopped,
  simulation,
  written,
  shortfalls,
}: RunOutcomeFacts): RunOutcomeKind {
  if (simulation) return 'simulation';
  if (written === 0) return 'nothing';
  return status === 'success' && !stopped && shortfalls === 0 ? 'done' : 'short';
}

/** What {@link runDrawnAsFailed} reads of a run. */
export interface RunFailedFacts {
  status: 'success' | 'partial' | 'failure';
  /** The user's cancel stopped it. */
  cancelled: boolean;
  /** The records it failed. */
  failedRecords: number;
}

/**
 * Whether a run that wrote nothing is drawn as an error: it failed a record,
 * or its status is no success. A Forge run that linked its account to the one
 * the target held and had its contacts refused is partial, and read as a run
 * that had nothing to do. A cancel before any record failed is the user's.
 */
export function runDrawnAsFailed({ status, cancelled, failedRecords }: RunFailedFacts): boolean {
  return failedRecords > 0 || (status !== 'success' && !cancelled);
}

/** The colour and the mark of each outcome; only "done" is drawn in the success colour. */
const TONES = {
  done: { icon: CheckCircle2, mark: 'text-status-success', edge: 'border-status-success' },
  short: { icon: AlertTriangle, mark: 'text-status-warning', edge: 'border-status-warning' },
  failed: { icon: XCircle, mark: 'text-status-error', edge: 'border-status-error' },
  quiet: { icon: Info, mark: 'text-text-secondary', edge: 'border-subtle' },
} as const;

/** The tone of an outcome: a run that wrote nothing is an error when it failed, quiet when it had nothing to do. */
function toneOf(kind: RunOutcomeKind, failed: boolean): keyof typeof TONES {
  if (kind === 'done') return 'done';
  if (kind === 'short') return 'short';
  if (kind === 'nothing' && failed) return 'failed';
  return 'quiet';
}

/** Props of {@link RunOutcome}. */
export interface RunOutcomeProps {
  kind: RunOutcomeKind;
  /** The run failed ({@link runDrawnAsFailed}): a run that wrote nothing is then drawn as an error. */
  failed?: boolean;
  /** The run, in one sentence: what it wrote, where, and what it did not. */
  sentence: string;
  /** Under the sentence, a line for each thing the run is short of: never only in the fold. */
  lines?: React.ReactNode;
  /** What the org refused, grouped by reason, with the retry beside it. */
  refusals?: React.ReactNode;
  /** The one primary action: open what the run made. */
  primary?: React.ReactNode;
  /** What to do next with what the run wrote: verify, keep, take back. */
  next?: React.ReactNode;
  /** The per-object results. */
  children?: React.ReactNode;
  /** What the run did, in detail, folded. */
  detail?: React.ReactNode;
  /** The sentence's heading, for the page to hand the keyboard to. */
  headingRef?: (heading: HTMLHeadingElement | null) => void;
  testId: string;
}

/**
 * The results of a run in a fixed order: one sentence, the refusals and the
 * retry, the one button that opens what it made, the next steps, the table,
 * then the detail, folded. A first-time reader answers "did it work, what did
 * not, what now" from the top of the panel; the same page drew six to nine
 * equal cards first, and a run with refused records under a green trophy.
 *
 * Its sentence takes the keyboard of the run it answers, which the run's
 * start, its question or its Stop left with what went with the run.
 */
export const RunOutcome: React.FC<RunOutcomeProps> = ({
  kind,
  failed = false,
  sentence,
  lines,
  refusals,
  primary,
  next,
  children,
  detail,
  headingRef,
  testId,
}) => {
  const { t } = useTranslation();
  const own = useOutcomeFocus<HTMLHeadingElement>('ended');
  const heading = useCallback(
    (element: HTMLHeadingElement | null): void => {
      own.current = element;
      headingRef?.(element);
    },
    [own, headingRef],
  );
  const tone = toneOf(kind, failed);
  const { icon: Mark, mark, edge } = TONES[tone];
  return (
    <div className="flex flex-col gap-4" data-testid={testId} data-outcome={kind}>
      <div
        className={cn('flex flex-col gap-2 border-l-4 pl-3', edge)}
        data-testid={`${testId}-header`}
        data-tone={tone}
      >
        <h2
          ref={heading}
          tabIndex={-1}
          className="flex items-start gap-2 text-lg leading-snug font-semibold text-text-primary outline-none [overflow-wrap:anywhere]"
          data-testid={`${testId}-sentence`}
        >
          <Mark size={20} aria-hidden="true" className={cn('mt-0.5 shrink-0', mark)} />
          <span>{sentence}</span>
        </h2>
        {lines}
      </div>
      {refusals}
      {primary && (
        <div className="flex flex-wrap items-center gap-2" data-testid={`${testId}-primary`}>
          {primary}
        </div>
      )}
      {next}
      {children}
      {detail && (
        <details
          className="rounded-lg border border-subtle bg-surface-1"
          data-testid={`${testId}-detail`}
        >
          <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-text-primary">
            {t('common.runOutcome.detail')}
          </summary>
          <div className="flex flex-col gap-4 border-t border-subtle p-3">{detail}</div>
        </details>
      )}
    </div>
  );
};
