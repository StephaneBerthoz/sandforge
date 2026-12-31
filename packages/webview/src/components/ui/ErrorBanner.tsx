import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy } from 'lucide-react';
import { bannerHintOf, type ErrorHintModule } from '@sandforge/shared';
import { useOutcomeFocus } from '../../hooks/useOutcomeFocus';
import { cn } from '../../theme';
import { useHintNotSaid } from '../../hooks/useHintWords';
import type { RunReportFacts } from '../../utils/issueUrl';
import { withoutItsStatement } from '../../utils/quotedStatement';
import { runFileStopWords } from '../../utils/runFileStop';
import { ErrorExplanation } from './ErrorExplanation';
import { ReportRunLink } from './runReportParts';

/** ErrorBanner component props. */
export interface ErrorBannerProps {
  message: string;
  /**
   * The code the host sent beside the message, when the banner shows a
   * handler's error: given — even as null, for an error that came without
   * one — the banner says under the message what it means and what to do,
   * from the error catalogue, when the code or the message names an error
   * it knows. Left out, the message is shown alone, as for a check of the
   * page's own.
   */
  code?: string | null;
  /** The module the banner is in, whose wording of a hint differs: Forge's or Seed's. */
  module?: ErrorHintModule;
  /**
   * The run the error ended, when the banner says a run failed or was
   * refused: the banner then offers "Report this run", the bug form filled
   * with the run's module, its org's type and the error's code. Never the
   * message, which holds the org's values. Left out, no report is offered.
   */
  report?: Omit<RunReportFacts, 'code' | 'codesRead'>;
  onDismiss?: () => void;
  className?: string;
  'data-testid'?: string;
}

/** Reusable inline error banner matching VSCode error styling. */
export const ErrorBanner: React.FC<ErrorBannerProps> = ({
  message,
  code,
  module,
  report,
  onDismiss,
  className,
  'data-testid': testId = 'error-banner',
}) => {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (resetTimer.current) clearTimeout(resetTimer.current);
    },
    [],
  );

  // A handler's refusal is how what was just confirmed went: it takes the
  // keyboard as its result would, a check of the page's own does not.
  const card = useOutcomeFocus<HTMLDivElement>(code === undefined ? null : message);

  /* Every module but Forge showed a failure as the platform's code and the
     org's English, with nothing said under it: the same refusal Forge
     explains in six languages. */
  const hint = useMemo(
    () => (code === undefined ? null : bannerHintOf(message, code, module)),
    [message, code, module],
  );
  const shownHint = useHintNotSaid(hint, message);

  /* What the report may say of the error: the code the host sent, and the one
     the catalogue read in the message. The message itself stays out. */
  const reported = useMemo<RunReportFacts | undefined>(
    () => report && { ...report, code, codesRead: hint?.code ? [hint.code] : [] },
    [report, code, hint],
  );

  /* Salesforce errors are the payload of a bug report: retyping one by hand
     from a webview is how the useful half (the status code, the record id)
     gets lost. */
  const handleCopy = useCallback(() => {
    const clipboard: Clipboard | undefined = navigator.clipboard;
    if (!clipboard) return;
    void clipboard.writeText(message).then(
      () => {
        setCopied(true);
        if (resetTimer.current) clearTimeout(resetTimer.current);
        resetTimer.current = setTimeout(() => setCopied(false), 2000);
      },
      () => {
        /* Clipboard denied by the host: leave the banner as it was rather than
           claiming a copy that never happened. */
      },
    );
  }, [message]);

  const copyLabel = copied ? t('errorBoundary.copied', 'Copied!') : t('common.copy', 'Copy');

  return (
    <div
      ref={card}
      tabIndex={-1}
      className={cn('flex flex-col gap-1 focus:outline-hidden', className)}
      data-testid={testId}
      role="alert"
    >
      <div
        className={cn(
          'flex items-center justify-between gap-2',
          'text-xs text-status-error',
          'px-2 py-1.5 rounded-sm',
          'bg-(--vscode-inputValidation-errorBackground,#5a1d1d)',
        )}
      >
        {/* whitespace-pre-wrap keeps the line breaks of a multi-row Bulk API
            failure; wrap-break-word keeps a long unbroken id or URL inside the
            banner instead of spilling out of the sidebar. The copy keeps the
            message as it came: a bug report is read in English. */}
        <span className="flex-1 min-w-0 whitespace-pre-wrap wrap-break-word">
          {withoutItsStatement(runFileStopWords(t, message))}
        </span>
        {/* flex-row-reverse: the dismiss cross keeps its far-right position while
            staying the first button in the DOM, so callers that reach for the
            banner's first button still find dismiss. */}
        <div className="flex shrink-0 flex-row-reverse items-center gap-1">
          {onDismiss && (
            <button
              type="button"
              className="shrink-0"
              onClick={onDismiss}
              aria-label={t('common.dismiss', 'Dismiss')}
            >
              {'✕'}
            </button>
          )}
          <button
            type="button"
            className="shrink-0"
            onClick={handleCopy}
            aria-label={copyLabel}
            title={copyLabel}
            data-testid={`${testId}-copy`}
          >
            {copied ? (
              <Check size={12} aria-hidden="true" />
            ) : (
              <Copy size={12} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
      {shownHint && <ErrorExplanation hint={shownHint} className="text-xs" />}
      {reported && <ReportRunLink facts={reported} testId={`${testId}-report`} />}
    </div>
  );
};
