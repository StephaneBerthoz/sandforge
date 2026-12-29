import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { FrozenSmallerCalls } from '@sandforge/shared';
import { limitCostWords } from './limitCostWords';

/** Props for {@link SmallerCallsList}. */
export interface SmallerCallsListProps {
  /** What a limit of the target's automation cost the run, per object and kind of write. */
  entries: readonly FrozenSmallerCalls[] | undefined;
  /** Test id of the list; each line's is it, then its write and its object. */
  testId: string;
}

/** The word of each kind of write, before what it cost. */
const WRITE_KEYS: Readonly<Record<FrozenSmallerCalls['write'], string>> = {
  insert: 'runResults.smallerCalls.write.insert',
  update: 'runResults.smallerCalls.write.update',
  delete: 'runResults.smallerCalls.write.delete',
};

/**
 * What an entry cost and what to do for what stayed refused: wait, first and
 * enough, where only the day's API requests were short. A record refused on
 * its own is refused whatever they are. A report an earlier version kept holds
 * no figure: its own sentences, in English.
 */
function saidOf({ cost, notes }: FrozenSmallerCalls, t: TFunction): string {
  if (!cost) return notes.join(' ');
  const { cause, refused } = limitCostWords(cost, t);
  const waitingIsEnough = cost.allowed === 0 && cost.refusedAlone === 0;
  return [
    cause,
    ...refused,
    ...(refused.length > 0
      ? [t(waitingIsEnough ? 'runResults.smallerCalls.fixLater' : 'runResults.smallerCalls.fix')]
      : []),
  ].join(' ');
}

/**
 * The calls of an Autopilot run, of a Frozen load, or of a checkpoint's
 * replay, a limit of the target's automation refused, sent again smaller,
 * object by object: which trigger hit which limit, the size the records went
 * at, the calls more, and the records still refused. Said in the output
 * channel alone, a load that wrote every record at 50 a call read as one that
 * cost what a load at 200 does. Its title and hint hold for a line that says
 * nothing went smaller, the day's requests spent or the records refused on
 * their own too. Nothing when no limit refused a call.
 */
export const SmallerCallsList: React.FC<SmallerCallsListProps> = ({ entries, testId }) => {
  const { t } = useTranslation();
  if (!entries || entries.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5" data-testid={testId}>
      <span className="text-xs font-medium text-text-primary">
        {t('runResults.smallerCalls.title')}
      </span>
      <p className="text-[11px] text-text-secondary">{t('runResults.smallerCalls.hint')}</p>
      <ul className="flex flex-col gap-0.5">
        {entries.map((entry) => (
          <li
            key={`${entry.write}-${entry.objectApiName}`}
            className="text-[11px] text-text-secondary"
            data-testid={`${testId}-${entry.write}-${entry.objectApiName}`}
          >
            <span className="font-medium text-text-primary">{entry.objectApiName}</span>{' '}
            {t(WRITE_KEYS[entry.write])} {saidOf(entry, t)}
          </li>
        ))}
      </ul>
    </div>
  );
};
