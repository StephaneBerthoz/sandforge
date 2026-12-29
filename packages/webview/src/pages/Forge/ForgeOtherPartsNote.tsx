import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { forgeOtherPartsLeft } from '@sandforge/shared';
import type { ForgeExecutionResult, ForgePartLeft, ForgeRemovalPlan } from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { formatNumber } from '../../utils/formatters';

/** Props for {@link ForgeOtherPartsNote}. */
export interface ForgeOtherPartsNoteProps {
  /** The other parts of the run that hold records, each with how many; nothing is said of none. */
  parts: readonly ForgePartLeft[];
  /** The org they are in, as the user knows it. */
  org: string;
  testId: string;
}

/**
 * Of a run that went in parts — cut and taken up, or retried —, how many
 * records its other parts still hold, and where they are removed. Each part is
 * removed from its own line, after its own confirmation: a part removed, or
 * that created nothing, read as the whole run gone from the org.
 */
export const ForgeOtherPartsNote: React.FC<ForgeOtherPartsNoteProps> = ({ parts, org, testId }) => {
  const { t } = useTranslation();
  const records = parts.reduce((sum, part) => sum + part.records, 0);
  if (records === 0) return null;
  return (
    <p data-testid={testId} className="text-[11px] text-text-secondary wrap-break-word">
      {t('runRemoval.resultOtherPartsNotRemoved', {
        count: records,
        formatted: formatNumber(records),
        org,
      })}
    </p>
  );
};

/** Props for {@link ForgeOtherPartsOfRun}. */
export interface ForgeOtherPartsOfRunProps {
  /** A run that created nothing, on screen. */
  run: ForgeExecutionResult;
  /** The org it wrote to, as the user knows it. */
  org: string;
}

/**
 * {@link ForgeOtherPartsNote} for a run on the results screen that created
 * nothing and took up or retried another: its results offer no removal, and
 * the history says what the run before it still holds.
 */
export const ForgeOtherPartsOfRun: React.FC<ForgeOtherPartsOfRunProps> = ({ run, org }) => {
  const history = useBridgeMutation<{
    history: ForgeExecutionResult[];
    olderRuns?: ForgeRemovalPlan[];
  }>('forge:history:list', { responseType: 'forge:history:list:response' });
  const readHistory = history.mutate;
  useEffect(() => {
    readHistory();
  }, [readHistory]);
  if (!history.data) return null;
  return (
    <ForgeOtherPartsNote
      parts={forgeOtherPartsLeft(run, [...history.data.history, ...(history.data.olderRuns ?? [])])}
      org={org}
      testId="forge-results-other-parts"
    />
  );
};
