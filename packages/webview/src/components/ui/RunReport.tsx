import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink } from 'lucide-react';
import { connectionSymptomsOf, translateError } from '@sandforge/shared';
import type { AuthMethod } from '@sandforge/shared';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { cn } from '../../theme';
import {
  CONNECTION_HELP_URL,
  DISCUSSIONS_URL,
  MARKETPLACE_REVIEW_URL,
  connectionIssueUrlOf,
  isConnectionFailure,
  issueUrlOf,
  type ConnectionHost,
  type ReportHost,
  type RunReportFacts,
} from '../../utils/issueUrl';

/** Props of {@link ReportRunLink}. */
export interface ReportRunLinkProps {
  /** The run, as its page knows it; the link keeps of it what its list allows. */
  facts: RunReportFacts;
  testId: string;
  className?: string;
}

/**
 * The extension host took 13 s to read the CLI's version on a managed laptop,
 * and gives it 30: the link is drawn at once, filled with the editor's version
 * and the system by an answer that does not wait for the CLI, and with the
 * CLI's version by one that does.
 */
const HOST_ANSWER_MS = 45_000;

/** The ask that waits for the CLI's version; the other is answered at once. */
const WITH_CLI = { cli: true };

/** A link the browser opens, in the text's colour: the theme's link blue fails on an error's tint. */
const OutLink: React.FC<{ href: string; testId: string; children: React.ReactNode }> = ({
  href,
  testId,
  children,
}) => (
  <a
    href={href}
    target="_blank"
    rel="noopener noreferrer"
    className="inline-flex items-center gap-1 text-text-primary underline"
    data-testid={testId}
  >
    {children}
    <ExternalLink size={10} aria-hidden="true" className="shrink-0" />
  </a>
);

/**
 * "Report this run": the repository's bug form, opened in the browser with
 * the versions, the system, the module, the org's type, the error's code and
 * the counts by object filled in. A failed run's defects reached nobody: the
 * only way to the issues was at the bottom of Help, and the form asked for
 * five versions the person had to look up. The click sends GitHub the
 * address, and so what it fills in; nothing is published until the person,
 * who reads the form on GitHub and completes it, submits it.
 */
export const ReportRunLink: React.FC<ReportRunLinkProps> = ({ facts, testId, className }) => {
  const { t } = useTranslation();
  const atOnce = useBridgeQuery<ReportHost>('report:context');
  const withCli = useBridgeQuery<ReportHost>('report:context', WITH_CLI, {
    timeoutMs: HOST_ANSWER_MS,
  });
  const href = issueUrlOf(facts, { ...atOnce.data, ...withCli.data }, __APP_VERSION__);
  return (
    <p className={cn('text-xs text-text-secondary', className)} data-testid={testId}>
      <OutLink href={href} testId={`${testId}-link`}>
        {t('report.thisRun')}
      </OutLink>{' '}
      {t('report.thisRunNote')}
    </p>
  );
};

/** Props of {@link ConnectionHelp}. */
export interface ConnectionHelpProps {
  /** The failure as the host answered it: read for its signs here, never put in the address. */
  message?: string | null;
  code?: string | null;
  /** The way in that was tried, when one was. */
  method?: AuthMethod | null;
  testId: string;
  className?: string;
}

/** The ask of a connection's facts, with the CLI's version: both start a process. */
const WITH_CONNECTION = { cli: true, connection: true };

/** The two links, for a failure that is one to report. */
const ConnectionHelpLinks: React.FC<ConnectionHelpProps> = ({
  message,
  code,
  method,
  testId,
  className,
}) => {
  const { t } = useTranslation();
  const atOnce = useBridgeQuery<ConnectionHost>('report:context');
  const withConnection = useBridgeQuery<ConnectionHost>('report:context', WITH_CONNECTION, {
    timeoutMs: HOST_ANSWER_MS,
  });
  const read = message ? translateError(message)?.code : undefined;
  const href = connectionIssueUrlOf(
    { method, code, codesRead: read ? [read] : [], ...connectionSymptomsOf(message, code) },
    { ...atOnce.data, ...withConnection.data },
    __APP_VERSION__,
  );
  return (
    <div
      className={cn('flex flex-col gap-1 text-xs text-text-secondary', className)}
      data-testid={testId}
    >
      <p>
        <OutLink href={CONNECTION_HELP_URL} testId={`${testId}-check`}>
          {t('report.connectionHelp')}
        </OutLink>
      </p>
      <p>
        <OutLink href={href} testId={`${testId}-link`}>
          {t('report.connection')}
        </OutLink>{' '}
        {t('report.connectionNote')}
      </p>
    </div>
  );
};

/**
 * Under a connection that failed: what to check, then "Report this connection
 * problem". The reports that came of the page where people stop lacked what
 * finds the cause, and the page offered no way to report at all. A refusal of
 * what was typed says how to type it, and has neither.
 */
export const ConnectionHelp: React.FC<ConnectionHelpProps> = (props) =>
  isConnectionFailure(props.code) ? <ConnectionHelpLinks {...props} /> : null;

/** Props of {@link ReviewOnceLine}. */
export interface ReviewOnceLineProps {
  /** The run that worked: the line stays under it when its results are drawn again. */
  runId: string;
  testId: string;
}

/** The runs this panel was told to say the line under: their results are drawn again on return. */
const offeredRuns = new Set<string>();

/**
 * "Worked on your org?", with where to say it: once on the machine, under
 * the first fill that worked. The extension answers yes to the first ask and
 * records it in its global state, on the machine; every ask after it, from
 * any panel or window, is answered no. Nothing is sent.
 */
export const ReviewOnceLine: React.FC<ReviewOnceLineProps> = ({ runId, testId }) => {
  const { t } = useTranslation();
  const offeredBefore = offeredRuns.has(runId);
  const claim = useBridgeQuery<{ offer: boolean }>('report:review:claim', undefined, {
    skip: offeredBefore,
  });
  const offered = offeredBefore || claim.data?.offer === true;
  useEffect(() => {
    if (offered) offeredRuns.add(runId);
  }, [offered, runId]);
  if (!offered) return null;
  return (
    <p className="text-xs text-text-secondary" data-testid={testId}>
      {t('report.worked')}{' '}
      <OutLink href={DISCUSSIONS_URL} testId={`${testId}-discussions`}>
        {t('report.discussions')}
      </OutLink>
      {' · '}
      <OutLink href={MARKETPLACE_REVIEW_URL} testId={`${testId}-marketplace`}>
        {t('report.marketplace')}
      </OutLink>
    </p>
  );
};
