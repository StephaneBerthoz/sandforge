import React from 'react';
import { useTranslation } from 'react-i18next';
import { neverChangedLines, type WithNeverChanged } from './neverChangedLines';

/** Props of {@link NeverChanged}. */
export interface NeverChangedProps {
  objects: readonly WithNeverChanged[] | undefined;
  /** Whether a run would find nothing else to mask: it is refused before it writes. */
  nothingElse: boolean;
  testId: string;
}

/**
 * The records a masking is asked for that Salesforce lets no one change, the
 * emails sent or received among them, said before Apply: a run leaves them as
 * they are, and is refused when it was asked for nothing else.
 */
export const NeverChanged: React.FC<NeverChangedProps> = ({ objects, nothingElse, testId }) => {
  const { t } = useTranslation();
  const lines = neverChangedLines(t, objects ?? []);
  if (lines.length === 0) return null;
  return (
    <p className="text-xs text-status-warning" data-testid={testId}>
      {[...(nothingElse ? [t('dataops.neverChanged.nothing')] : []), ...lines].join(' ')}
    </p>
  );
};
