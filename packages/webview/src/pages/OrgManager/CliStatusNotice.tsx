import React from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import { SF_CLI_INSTALL_URL } from '@sandforge/shared';
import type { SfCliState } from '@sandforge/shared';
import { Button } from '../../components/ui/Button';

/** Props of {@link CliStatusNotice}. */
export interface CliStatusNoticeProps {
  /** Why the CLI cannot be used: none found, or one that did not answer in its time. */
  state: Exclude<SfCliState, 'found'>;
  checking: boolean;
  /** Whether it was already asked again, or by a click that needed it, and is still missing. */
  stillMissing: boolean;
  onCheck: () => void;
  /** Where to look and what to report when checking again does not help. */
  children?: React.ReactNode;
}

/**
 * The Salesforce CLI, when it does not answer: two of the ways to connect run
 * on it. It says why, where to get the CLI when none was found, and lets the
 * person check again once it is installed. A window of VS Code keeps the PATH
 * it started with, so a CLI installed since stays out of its reach: said once
 * a second check found nothing, in place of "missing" again.
 */
export const CliStatusNotice: React.FC<CliStatusNoticeProps> = ({
  state,
  checking,
  stillMissing,
  onCheck,
  children,
}) => {
  const { t } = useTranslation();
  return (
    <div
      className="border-t border-(--sf-border) bg-(--sf-bg-secondary) px-4 py-2 text-xs flex flex-col items-start gap-2"
      role="status"
      data-testid="org-cli-missing"
    >
      <p className="text-status-warning">
        {state === 'timedOut' ? (
          t('org.cliTimedOut')
        ) : (
          <>
            {t('org.cliMissing')}{' '}
            <a
              href={SF_CLI_INSTALL_URL}
              target="_blank"
              rel="noreferrer"
              className="underline text-(--sf-text-link)"
              data-testid="org-cli-install"
            >
              {t('org.installCli')}
            </a>
          </>
        )}
      </p>
      {state === 'missing' && stillMissing && !checking && (
        <p className="text-text-primary" data-testid="org-cli-restart">
          {t('org.cliRestart')}
        </p>
      )}
      <Button
        variant="secondary"
        size="sm"
        icon={<RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />}
        loading={checking}
        focusableWhenDisabled
        onClick={onCheck}
        data-testid="org-cli-check-again"
      >
        {t('org.cliCheckAgain')}
      </Button>
      {children}
    </div>
  );
};
