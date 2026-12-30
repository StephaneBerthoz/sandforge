import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { PipelineStepResult, PipelineRunStatus } from '@sandforge/shared';
import { Badge } from '../../components/ui/Badge';
import type { BadgeVariant } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { ProgressBar } from '../../components/ui/ProgressBar';
import { useOutcomeFocus, useWorkFocus } from '../../hooks/useOutcomeFocus';
import { cn } from '../../theme';
import { formatDurationSec } from '../../utils/formatters';
import { formatTriggerTime } from './TriggerConfigPanel';
import { StepText } from './StepText';
import { withColon } from '../../i18n/typography';

/**
 * One step of the run in progress, as the host last reported it. An Approval
 * step that waits for an answer says so, with its message and when it stops
 * waiting.
 */
export interface PipelineExecutionStep extends PipelineStepResult {
  awaitingApproval?: { message?: string; expiresAt: string };
}

/** Execution view data. */
export interface PipelineExecutionData {
  runId: string;
  pipelineName: string;
  status: PipelineRunStatus;
  steps: PipelineExecutionStep[];
  startTime: string;
  elapsed: number;
  progress: number;
  /**
   * A dry run: each step that writes says what it would do, and nothing is
   * written. The view says so, and names each step's end as what it would be.
   */
  dryRun?: boolean;
}

/**
 * PipelineExecutionView props. There is no pause control: a run asked to pause
 * stopped where it was, and nothing ever took it up again, so a run offers
 * only to be cancelled.
 */
export interface PipelineExecutionViewProps {
  execution?: PipelineExecutionData;
  onCancel?: () => void;
  /**
   * Answer an Approval step that waits: the same choice as the VS Code
   * notification's, whichever comes first.
   */
  onAnswerApproval?: (stepId: string, decision: 'approved' | 'rejected') => void;
  /**
   * Put away a run that has ended: a dry run's, whose result History does
   * not keep, stays on the canvas until it is closed.
   */
  onClose?: () => void;
  className?: string;
}

/**
 * What a step of a dry run is named by its end: a step the dry run went
 * through would run, one it failed would stop the run there. A step still
 * pending, running or stopped reads as in a run.
 */
function dryStepWords(status: PipelineStepResult['status'], t: TFunction): string | undefined {
  switch (status) {
    case 'completed':
      return t('automation.dryRun.stepCompleted');
    case 'failed':
      return t('automation.dryRun.stepFailed');
    case 'skipped':
      return t('automation.dryRun.stepSkipped');
    default:
      return undefined;
  }
}

/** What a dry run is named by its end, as the run would end. */
function dryRunWords(status: PipelineRunStatus, t: TFunction): string | undefined {
  switch (status) {
    case 'completed':
      return t('automation.dryRun.runCompleted');
    case 'completed_with_warnings':
      return t('automation.dryRun.runCompletedWithWarnings');
    case 'failed':
      return t('automation.dryRun.runFailed');
    default:
      return undefined;
  }
}

/** Badge variant for step status. */
function stepStatusBadge(status: PipelineStepResult['status']): BadgeVariant {
  switch (status) {
    case 'completed':
      return 'success';
    case 'running':
      return 'info';
    case 'failed':
      return 'error';
    case 'skipped':
    case 'stopped':
      return 'default';
    default:
      return 'default';
  }
}

/**
 * Badge variant for run status. A run someone stopped reads as History reads
 * it, in the neutral colour: nothing failed.
 */
function runStatusBadge(status: PipelineRunStatus): BadgeVariant {
  switch (status) {
    case 'completed':
      return 'success';
    case 'completed_with_warnings':
      return 'warning';
    case 'running':
      return 'info';
    case 'failed':
      return 'error';
    default:
      return 'default';
  }
}

/**
 * Real-time pipeline execution view showing step-by-step progress,
 * overall status, and a cancel control.
 */
export const PipelineExecutionView: React.FC<PipelineExecutionViewProps> = ({
  execution,
  onCancel,
  onAnswerApproval,
  onClose,
  className,
}) => {
  const { t } = useTranslation();
  /*
   * The run's name and where it stands. It has the keyboard of what started
   * the run, and of an answer given to an Approval step, whose buttons go
   * with the question; and of a run that ended here, as a dry run does.
   */
  const waiting = (execution?.steps ?? [])
    .filter((s) => s.status === 'running' && s.awaitingApproval)
    .map((s) => s.stepId);
  const title = useWorkFocus<HTMLDivElement>(
    execution?.status === 'running' ? ['running', ...waiting].join(' ') : null,
  );
  useOutcomeFocus(execution && execution.status !== 'running' ? execution.runId : null, title);

  if (!execution) {
    return (
      <div
        className={cn('text-xs text-center py-8 text-text-secondary', className)}
        data-testid="execution-empty"
      >
        {t('automation.noExecution', 'No active execution')}
      </div>
    );
  }

  const isActive = execution.status === 'running';
  const completedSteps = execution.steps.filter((s) => s.status === 'completed').length;
  const failedSteps = execution.steps.filter((s) => s.status === 'failed').length;

  return (
    <div className={cn('flex flex-col gap-3', className)} data-testid="execution-view">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div
          ref={title}
          tabIndex={-1}
          className="flex items-center gap-2 focus:outline-hidden"
          data-testid="execution-title"
        >
          <span className="text-xs font-semibold text-(--sf-text-primary,#d4d4d4)">
            {execution.pipelineName}
          </span>
          {execution.dryRun && (
            <Badge variant="info" data-testid="execution-dry-run">
              {t('automation.dryRun.badge')}
            </Badge>
          )}
          <span data-testid="execution-status">
            <Badge variant={runStatusBadge(execution.status)}>
              {(execution.dryRun ? dryRunWords(execution.status, t) : undefined) ??
                t(`automation.runStatuses.${execution.status}`)}
            </Badge>
          </span>
        </div>
        <div className="flex items-center gap-2">
          {!isActive && onClose && (
            <Button variant="ghost" size="sm" onClick={onClose} data-testid="execution-close">
              {t('common.close')}
            </Button>
          )}
          {isActive && onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="text-[10px] px-2 py-0.5 rounded-sm bg-status-error text-(--sf-bg-primary) cursor-pointer"
              data-testid="execution-cancel"
            >
              {t('automation.cancel', 'Cancel')}
            </button>
          )}
        </div>
      </div>

      {/* A dry run's steps say what they would do: the reader is told
          before the first of them that none of it was done. */}
      {execution.dryRun && (
        <p className="text-xs text-text-secondary" data-testid="execution-dry-run-note">
          {t('automation.dryRun.note')}
        </p>
      )}

      {/* Progress bar */}
      <div data-testid="execution-progress">
        <ProgressBar value={execution.progress} max={100} ariaLabel={t('common.progress')} />
      </div>

      {/* Stats row */}
      <div className="flex gap-4 text-[10px] text-text-secondary" data-testid="execution-stats">
        <span>
          {t('automation.stepsDone', { done: completedSteps, count: execution.steps.length })}
        </span>
        {failedSteps > 0 && (
          <span className="text-status-error">
            {t('automation.failedStepCount', { count: failedSteps })}
          </span>
        )}
        <span>{formatDurationSec(execution.elapsed)}</span>
      </div>

      {/* Step list: each step as the host last reported it. A step that has
          done its work says what it did, in the host's words. */}
      <div className="flex flex-col gap-1" data-testid="execution-steps">
        {execution.steps.map((step) => (
          <div
            key={step.stepId}
            className={cn(
              'flex flex-wrap items-center justify-between px-2 py-1.5 rounded-sm text-xs',
              'border border-(--sf-border,#3c3c3c)',
              step.status === 'running' && 'bg-status-info/10',
            )}
            data-testid={`exec-step-${step.stepId}`}
          >
            <div className="flex items-center gap-2">
              {step.status === 'running' && (
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-(--sf-info,#3B82F6) animate-pulse" />
              )}
              {step.status === 'completed' && (
                <span className="text-status-success">{'\u2713'}</span>
              )}
              {step.status === 'failed' && <span className="text-status-error">{'\u2717'}</span>}
              {step.status === 'pending' && (
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-(--sf-text-muted)" />
              )}
              {step.status === 'skipped' && <span className="text-text-secondary">{'\u2014'}</span>}
              {step.status === 'stopped' && <span className="text-text-secondary">{'\u25A0'}</span>}
              <span className="text-(--sf-text-primary,#d4d4d4)">{step.stepName}</span>
              <Badge variant="default">{t(`automation.stepTypes.${step.stepType}`)}</Badge>
            </div>
            <div className="flex items-center gap-2">
              {step.duration !== undefined && step.duration > 0 && (
                <span
                  className={
                    step.status === 'running' ? 'text-text-primary' : 'text-text-secondary'
                  }
                >
                  {formatDurationSec(Math.round(step.duration / 1000))}
                </span>
              )}
              <span data-testid={`exec-step-status-${step.stepId}`}>
                <Badge variant={stepStatusBadge(step.status)}>
                  {(execution.dryRun ? dryStepWords(step.status, t) : undefined) ??
                    t(`automation.runStatuses.${step.status}`)}
                </Badge>
              </span>
            </div>
            {step.summary && (
              <p
                className={cn(
                  'w-full text-[10px]',
                  step.status === 'running' ? 'text-text-primary' : 'text-text-secondary',
                )}
                data-testid={`exec-step-summary-${step.stepId}`}
              >
                <StepText text={step.summary} />
              </p>
            )}
            {/* The question an Approval step waits on, with the answers the
                notification in VS Code offers: whichever is pressed first is
                the step's. */}
            {step.status === 'running' && step.awaitingApproval && (
              <div
                className="w-full flex flex-col gap-1 mt-1"
                data-testid={`exec-approval-${step.stepId}`}
              >
                <p className="text-[10px] text-text-primary">
                  {t('automation.approval.waiting', {
                    time:
                      formatTriggerTime(step.awaitingApproval.expiresAt) ?? t('common.dateUnknown'),
                  })}
                </p>
                {/* On the tint of a running step, as its summary is: the
                    secondary text colour fell short of AA there. */}
                {step.awaitingApproval.message && (
                  <p className="text-[10px] text-text-primary">{step.awaitingApproval.message}</p>
                )}
                {onAnswerApproval && (
                  <div className="flex gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => onAnswerApproval(step.stepId, 'approved')}
                      data-testid={`exec-approve-${step.stepId}`}
                    >
                      {t('automation.approval.approve')}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => onAnswerApproval(step.stepId, 'rejected')}
                      data-testid={`exec-reject-${step.stepId}`}
                    >
                      {t('automation.approval.reject')}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Error details */}
      {execution.steps.some((s) => s.error) && (
        <div className="flex flex-col gap-1" data-testid="execution-errors">
          {execution.steps
            .filter((s) => s.error)
            .map((s) => (
              <div
                key={`error-${s.stepId}`}
                className={cn(
                  'text-[10px] px-2 py-1 rounded-sm border',
                  // What a stop left is no failure: it reads in no failure's colour.
                  s.status === 'stopped'
                    ? 'text-text-secondary border-subtle'
                    : 'bg-status-error/10 text-status-error border-status-error/40',
                )}
                data-testid={`exec-error-${s.stepId}`}
              >
                <strong>{withColon(s.stepName)}</strong> <StepText text={s.error ?? ''} />
              </div>
            ))}
        </div>
      )}
    </div>
  );
};
