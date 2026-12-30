import React from 'react';
import { forgeRunCountsLeft, type ForgeExecutionResult } from '@sandforge/shared';
import { PartBoundary } from '../../components/ui/PartBoundary';
import { PartSuspense } from '../../components/ui/PartSuspense';
import { withEnglish } from '../../i18n/englishNamespaces';
import { lazyPart } from '../../utils/loadOnce';

/*
 * The verification of a run's values, loaded when a past run that anonymized
 * is listed: with the attestation and the words of both, it is of no use to a
 * history that holds none.
 */
const ForgeResultsMasking = lazyPart(() =>
  withEnglish(
    () => import('./ForgeResultsMasking'),
    ['dataops', 'dataops-acts', 'dataops-people', 'forgeRun', 'maskingVerify'],
  )().then((module) => ({
    default: module.ForgeResultsMasking,
  })),
);

/**
 * Whether the values of what a past run created can be verified from its
 * line: it anonymized, its entry knows the records it created, and some of
 * them are still in the target.
 */
export function valuesToVerifyOf(entry: ForgeExecutionResult): boolean {
  return (
    entry.config?.anonymizePII === true &&
    entry.dryRun !== true &&
    entry.idRemapCreated !== undefined &&
    entry.journalGone !== true &&
    forgeRunCountsLeft(entry).length > 0
  );
}

/** Props for {@link ForgeHistoryMasking}. */
export interface ForgeHistoryMaskingProps {
  /** The past run, as the extension keeps it. */
  entry: ForgeExecutionResult;
}

/**
 * Verify the values of a past run, and save the attestation, from its line in
 * the history: a run's results are left as soon as another starts, and its
 * copies stay in the target.
 */
export const ForgeHistoryMasking: React.FC<ForgeHistoryMaskingProps> = ({ entry }) =>
  valuesToVerifyOf(entry) ? (
    <div data-testid={`forge-history-masking-${entry.forgeId}`}>
      <PartBoundary data-testid={`forge-history-masking-failed-${entry.forgeId}`}>
        <PartSuspense fallback={null}>
          <ForgeResultsMasking run={entry} compact />
        </PartSuspense>
      </PartBoundary>
    </div>
  ) : null;
