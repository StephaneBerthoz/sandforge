import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { useHeldFailure } from '../../hooks/useHeldFailure';
import type { BridgeQueryState } from '../../hooks/useBridgeQuery';
import { keyboardGoesOn } from '../../hooks/useOutcomeFocus';

/** Props of {@link CoverageUnread}. */
export interface CoverageUnreadProps {
  orgName: string;
  coverage: Pick<BridgeQueryState<unknown>, 'error' | 'loading' | 'refetch'>;
}

/**
 * That what a masking would change was not counted, and why. The tab drew
 * nothing then: no rows, no backup to compare them with, no emails no one may
 * change, as if there were nothing to say before Apply.
 */
export const CoverageUnread: React.FC<CoverageUnreadProps> = ({ orgName, coverage }) => {
  const { t } = useTranslation();
  const { error, loading, refetch } = coverage;
  const reason = useHeldFailure(error, loading);
  if (reason === null) return null;
  return (
    <div className="mb-4 flex flex-col items-start gap-2" data-testid="coverage-unread">
      <ErrorBanner message={t('dataops.coverage.unread', { org: orgName, reason })} />
      <Button
        variant="secondary"
        size="sm"
        loading={loading}
        focusableWhenDisabled
        onClick={refetch}
        ref={keyboardGoesOn}
        data-testid="coverage-retry"
      >
        {t('common.retry')}
      </Button>
    </div>
  );
};
