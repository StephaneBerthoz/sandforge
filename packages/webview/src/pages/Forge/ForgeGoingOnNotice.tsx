import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldAlert, X } from 'lucide-react';
import { isForgeRefusal, translateError } from '@sandforge/shared';
import { ErrorExplanation } from '../../components/ui/ErrorExplanation';
import { useRefusalText } from '../../hooks/useRefusalText';
import { useHintNotSaid } from '../../hooks/useHintWords';
import { useForgeRunGateStore, type ForgeGoingOnRefused } from './runGate';
import { useNoticeRevealed } from './useNoticeRevealed';

/**
 * The refusals the hint says whole in the interface's language: the host's
 * English above it said the same thing twice. The others name what the hint
 * cannot — an org, a user, a folder, a time.
 */
const SAID_BY_THE_HINT: ReadonlySet<string> = new Set([
  'ABORTED_BEFORE_START',
  'DUPLICATE',
  'FORGE_RUNNING',
  'GUARD_DECLINED',
  'JOURNAL_GONE',
  'NOT_RECORDED',
  'RESUME_CHANGED',
  'RESUME_ENDED',
  'RESUME_PAGE_CHANGED',
  'RESUME_REMOVED',
  'RESUME_SOURCE_CHANGED',
  'RESUME_TARGET_CHANGED',
  'RESUME_UNAVAILABLE',
  'RETRIED_SINCE',
  'RETRIED_SINCE_DELETED',
  'RETRY_OTHER_ORG',
  'RETRY_ROOTS_GONE',
  'RETRY_SOURCE_CHANGED',
  'RETRY_TARGET_CHANGED',
  'RETRY_UNAVAILABLE',
  'RUN_NOT_IN_HISTORY',
]);

/** What the notice opens on, by what was asked and how far it went. */
function leadOf({ how, code, cancelled }: ForgeGoingOnRefused): string {
  if (cancelled) return 'forgeRun.wentOn.cancelled';
  if (isForgeRefusal(code)) {
    return how === 'retry' ? 'forgeRun.wentOn.retryNotStarted' : 'forgeRun.wentOn.resumeNotStarted';
  }
  return how === 'retry' ? 'forgeRun.wentOn.retryStopped' : 'forgeRun.wentOn.resumeStopped';
}

/**
 * Why the retry or the resume started from these results wrote nothing, over
 * the results it came back to: what refused it, from when to ask again when it
 * is a matter of time, and what lifts it otherwise. The run below is the one
 * it was to go on from, its retry, its resume and its removal still there.
 *
 * It was said on the execution screen, with a way back to Review alone. Shown
 * until something goes on from the run again, or it is dismissed.
 */
export const ForgeGoingOnNotice: React.FC<{
  /** The run the results show: another's refusal is not said over them. */
  runId: string | undefined;
}> = ({ runId }) => {
  const { t } = useTranslation();
  const kept = useForgeRunGateStore((s) => s.refused);
  const clear = useForgeRunGateStore((s) => s.clear);
  const refused = kept !== undefined && kept.forgeId === runId ? kept : undefined;
  const said = useRefusalText(refused?.message);
  const noticeRef = useNoticeRevealed(refused);
  const read = useMemo(() => {
    if (!refused || refused.cancelled) return null;
    const { message, code } = refused;
    return translateError(message, { code, module: 'forge', goingOn: true });
  }, [refused]);
  const hint = useHintNotSaid(read, refused?.message ?? '');

  if (!refused) return null;
  const { cancelled, code } = refused;
  return (
    <div
      ref={noticeRef}
      // Focusable from code only, never a stop of the Tab key.
      tabIndex={-1}
      role={cancelled ? 'status' : 'alert'}
      data-testid="forge-going-on-notice"
      data-code={code}
      className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs text-text-primary focus:outline-hidden ${
        cancelled ? 'border-subtle bg-surface-1' : 'border-status-warning/40 bg-status-warning/10'
      }`}
    >
      <ShieldAlert
        size={14}
        aria-hidden="true"
        className={`mt-0.5 shrink-0 ${cancelled ? 'text-text-secondary' : 'text-status-warning'}`}
      />
      <div className="flex flex-1 flex-col gap-1">
        <p className="font-semibold" data-testid="forge-going-on-lead">
          {t(leadOf(refused))}
        </p>
        {!cancelled && !(hint && SAID_BY_THE_HINT.has(code ?? '')) && (
          <p data-testid="forge-going-on-said" className="[overflow-wrap:anywhere]">
            {said}
          </p>
        )}
        {hint && <ErrorExplanation hint={hint} />}
        <p>{t('forgeRun.wentOn.resultsBelow')}</p>
      </div>
      <button
        type="button"
        data-testid="forge-going-on-dismiss"
        onClick={clear}
        aria-label={t('common.dismiss')}
        className="shrink-0 rounded p-0.5 text-text-secondary hover:text-text-primary"
      >
        <X size={12} aria-hidden="true" />
      </button>
    </div>
  );
};
