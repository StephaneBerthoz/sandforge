import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SeedExecutionResult, SeedObjectResult } from '@sandforge/shared';
import { runFileStopWords } from '../../utils/runFileStop';

/**
 * What the org refused of an object's records: its errors, the reason its
 * file stopped the run left out, which the results say once for the run and
 * no record was refused for.
 */
export function refusalsOf(
  object: Pick<SeedObjectResult, 'errors'>,
  stoppedByFile: string | undefined,
): string[] {
  return stoppedByFile === undefined
    ? object.errors
    : object.errors.filter((why) => why !== stoppedByFile);
}

/**
 * Why a seed its own file stopped did, what gives the file its place back,
 * and what to do with the records it wrote last. Nothing for any other run.
 */
export const SeedStoppedByFile: React.FC<{
  result: Pick<SeedExecutionResult, 'stoppedByFile'>;
  testId: string;
}> = ({ result, testId }) => {
  const { t } = useTranslation();
  if (result.stoppedByFile === undefined) return null;
  return (
    <div
      className="flex flex-col gap-1 rounded-sm border border-(--sf-border) px-3 py-2 text-xs text-(--sf-text-secondary)"
      role="note"
      data-testid={testId}
    >
      <p className="text-(--sf-text-primary)">{t('seed.results.stoppedByFile')}</p>
      <p>{t('seed.results.stoppedByFileNext')}</p>
      {/* Which call it was, and what the disk said. */}
      <p className="wrap-break-word">{runFileStopWords(t, result.stoppedByFile)}</p>
    </div>
  );
};
