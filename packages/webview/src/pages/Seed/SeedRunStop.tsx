import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  seedLeftToWrite,
  type SeedExecutionResult,
  type SeedObjectConfig,
  type SeedObjectResult,
} from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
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

/**
 * What a seed stopped before its end still had to write, by object, and that
 * the same seed run again takes nothing up; and, of a call no answer came for,
 * that the org may hold its records, and what finds them. Nothing of a seed
 * that went to its end, had nothing left, or wrote nothing for certain.
 */
export const SeedLeftToWrite: React.FC<{
  objects: ReadonlyArray<Pick<SeedObjectConfig, 'objectApiName' | 'recordCount'>>;
  result: Pick<
    SeedExecutionResult,
    'cancelled' | 'objectResults' | 'totalRecordsCreated' | 'mayHaveWritten'
  >;
  testId: string;
}> = ({ objects, result, testId }) => {
  const { t } = useTranslation();
  const mayHold = result.mayHaveWritten === true;
  if (result.cancelled !== true || (result.totalRecordsCreated === 0 && !mayHold)) return null;
  const left = seedLeftToWrite(objects, result.objectResults)
    .map(({ objectApiName, recordCount }) => `${formatNumber(recordCount)} ${objectApiName}`)
    .join(', ');
  const said = [
    ...(left === '' ? [] : [t('seed.results.leftToWrite', { objects: left })]),
    ...(mayHold ? [t('seed.results.leftUnanswered')] : []),
  ];
  if (said.length === 0) return null;
  return (
    <p className="text-xs text-(--sf-text-secondary)" data-testid={testId}>
      {said.join(' ')}
    </p>
  );
};
