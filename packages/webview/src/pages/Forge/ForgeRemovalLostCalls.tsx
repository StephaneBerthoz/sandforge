import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeUndoResult } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import { Button } from '../../components/ui/Button';
import { CallsBeside } from './ForgeRemovalSweep';

/** Props for {@link ForgeRemovalLostCalls}. */
export interface ForgeRemovalLostCallsProps {
  /** What the removal says of the calls it could not settle. */
  result: Pick<ForgeUndoResult, 'mayHaveBeenWritten' | 'callsBeside' | 'notLookedFor'>;
  /** The org it removed from, as the user knows it. */
  org: string;
  /** Opens the sweep's list, which names what may be theirs. Absent, the org itself is where to look. */
  onListCalls?: (() => void) | undefined;
}

/**
 * What a removal leaves of the calls of a run whose answer was lost: how many
 * of their rows may be in the org, which other run may have written those of
 * the same values, which were never looked for, and what to do about them.
 * Said after what the removal did, and after a sweep that ran alone: once that
 * sweep read every object, a clone of the same records asks about them no more.
 */
export const ForgeRemovalLostCalls: React.FC<ForgeRemovalLostCallsProps> = ({
  result,
  org,
  onListCalls,
}) => {
  const { t } = useTranslation();
  const unreachable = result.mayHaveBeenWritten ?? 0;
  const notJournaled = result.notLookedFor?.notJournaled ?? 0;
  const callsLeft = result.notLookedFor?.callsAfterRemoval ?? 0;
  const counted = (key: string, count: number): string =>
    t(key, { count, formatted: formatNumber(count), org });
  return (
    <>
      {/* The removal knows no id of theirs, and says so rather than read as
          one that took everything. */}
      {unreachable > 0 && (
        <p data-testid="forge-removal-unreachable" className="text-status-warning">
          {counted('runRemoval.resultMayHaveBeenWritten', unreachable)}
        </p>
      )}
      {/* Of those, what the org holds of the same values, and which other run
          may have written it: said, for no one to delete another's by hand. */}
      <CallsBeside
        objects={result.callsBeside}
        words="runRemoval.resultCallsBeside"
        testId="forge-removal-calls-beside"
        org={org}
      />
      {/* Why some of them were never looked for in the org: counted with the
          rest, they read as rows the target was searched for. */}
      {notJournaled > 0 && (
        <p data-testid="forge-removal-not-journaled" className="text-text-secondary">
          {counted('runRemoval.resultNotJournaled', notJournaled)}
        </p>
      )}
      {callsLeft > 0 && (
        <p data-testid="forge-removal-calls-not-looked-for" className="text-status-warning">
          {counted('runRemoval.resultCallsNotLookedFor', callsLeft)}
        </p>
      )}
      {/* What to do about them: said out of the removal's reach and no more,
          they were left to be found in the org by nothing. */}
      {unreachable + callsLeft > 0 && (
        <div data-testid="forge-removal-calls-way" className="flex flex-col gap-1">
          <p className="text-text-secondary">
            {t(onListCalls ? 'runRemoval.resultCallsListed' : 'runRemoval.resultCallsByDate', {
              org,
            })}
          </p>
          {onListCalls && (
            <Button
              variant="secondary"
              size="sm"
              onClick={onListCalls}
              data-testid="forge-removal-list-calls"
              className="self-start text-[11px]"
            >
              {t('runRemoval.resultCallsShowList')}
            </Button>
          )}
        </div>
      )}
    </>
  );
};
