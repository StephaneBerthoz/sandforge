import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeSentAgainForALock as SentAgainEntry } from '@sandforge/shared';
import { SentAgainForALockLine } from '../shared/SentAgainForALockLine';

/** Props for {@link ForgeSentAgainForALock}. */
export interface ForgeSentAgainForALockProps {
  /** What the run sent again for a record lock, per object and operation; nothing is said without it. */
  entries: readonly SentAgainEntry[] | undefined;
}

/**
 * The records of a clone the target refused because it could not lock a
 * record their write needed, sent again on their own, and what became of
 * them, per object: the rows it inserted or upserted, and the updates of
 * rows it had written — the lookups of its second pass, a status given back.
 */
export const ForgeSentAgainForALock: React.FC<ForgeSentAgainForALockProps> = ({ entries }) => {
  const { t } = useTranslation();
  if (!entries || entries.length === 0) return null;
  return (
    <div
      className="rounded-sm border border-subtle px-4 py-2 text-xs text-text-secondary"
      role="status"
      data-testid="forge-results-sent-again"
    >
      <p className="font-medium text-text-primary">{t('runResults.sentAgainForALock.title')}</p>
      <ul className="mt-1 space-y-0.5">
        {entries.map((entry) => (
          <li key={`${entry.write}-${entry.objectApiName}`}>
            <span className="font-mono text-text-primary">{entry.objectApiName}</span>
            <SentAgainForALockLine
              entry={entry}
              testId={`forge-results-sent-again-${entry.write}-${entry.objectApiName}`}
              {...(entry.write === 'update'
                ? { leadKey: 'runResults.sentAgainForALock.leadOfUpdates' }
                : {})}
            />
          </li>
        ))}
      </ul>
    </div>
  );
};

/** The same, as a section of the report the page copies: nothing when no record went again. */
export function sentAgainReportLines(entries: readonly SentAgainEntry[] | undefined): string[] {
  if (!entries || entries.length === 0) return [];
  return [
    '',
    '## Sent Again for a Record Lock',
    '',
    '| Object | Write | Records | Times at most | Written | Still locked |',
    '|--------|-------|---------|---------------|---------|--------------|',
    ...entries.map(
      ({ objectApiName, write, rows, tries, written, stillLocked }) =>
        `| ${[objectApiName, write, rows, tries, written, stillLocked].map(String).join(' | ')} |`,
    ),
  ];
}
