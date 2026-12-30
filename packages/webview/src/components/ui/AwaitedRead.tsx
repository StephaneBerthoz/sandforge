import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from './Button';
import { ErrorBanner } from './ErrorBanner';

/** Props for {@link AwaitedRead}. */
export interface AwaitedReadProps {
  /** What the page waits for is being read. */
  reading: boolean;
  /** What is said while it is. */
  readingText: string;
  /** Why it could not be read, and the code that came with it. */
  error: string | null;
  errorCode: string | null | undefined;
  /** Read it again. */
  onRetry: () => void;
  /** Prefix of the test ids: `<prefix>-reading`, `-error` and `-retry`. */
  testId: string;
  /** The test id of the line that says the reading, when a page had one before. */
  readingTestId?: string;
}

/**
 * What stands in the place of what another read brings — the objects of an
 * org to pick from, most often —: that it is being read, or why it could not
 * be, with a button that reads it again. Nothing once it is read.
 *
 * Without it, a picker shown before its list came, or once it could not, read
 * as an org that holds nothing to pick.
 */
export const AwaitedRead: React.FC<AwaitedReadProps> = ({
  reading,
  readingText,
  error,
  errorCode = null,
  onRetry,
  testId,
  readingTestId = `${testId}-reading`,
}) => {
  const { t } = useTranslation();
  if (reading) {
    return (
      <p role="status" className="text-xs text-text-secondary" data-testid={readingTestId}>
        {readingText}
      </p>
    );
  }
  if (error === null) return null;
  return (
    <div className="flex flex-col items-start gap-2">
      <ErrorBanner message={error} code={errorCode} data-testid={`${testId}-error`} />
      <Button variant="secondary" size="sm" onClick={onRetry} data-testid={`${testId}-retry`}>
        {t('common.retry')}
      </Button>
    </div>
  );
};
