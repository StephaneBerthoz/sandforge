import React from 'react';
import { useTranslation } from 'react-i18next';
import { linkedPastCopies, type SyncLinkedToCopies } from '@sandforge/shared';
import { runTimeText } from '../../utils/runTime';

/** Props for {@link SyncAlreadyCopiedLine}. */
export interface SyncAlreadyCopiedLineProps {
  /** Records an earlier run of the configuration copied, left as they are. */
  count: number;
  /** Whether it is a simulation's: what a run would leave, not what it left. */
  simulated?: boolean;
  /**
   * Whether an earlier run linked them to records the target held rather
   * than copied them: a second run said "already copied" of an account the
   * first had linked.
   */
  linked?: boolean;
  /** Of those linked, the ones linked to a copy an earlier run made, by that run. */
  copies?: readonly SyncLinkedToCopies[];
  /**
   * Whether this run anonymizes what it writes: it reads past those records
   * and replaces nothing in them, as the command line says too
   * (`earlierRunCopies.ts`). Said of the copied ones alone.
   */
  anonymizes?: boolean;
  testId?: string;
}

/**
 * The records of an object an earlier run of a saved configuration copied,
 * which a run leaves as they are rather than inserting them a second time:
 * no refusal, said beside the object's other lines. Of a run that anonymizes,
 * the line says they are not: in the mode everything it named them left as
 * they were, and nobody knew the source's names stayed in them.
 */
export const SyncAlreadyCopiedLine: React.FC<SyncAlreadyCopiedLineProps> = ({
  count,
  simulated = false,
  linked = false,
  copies = [],
  anonymizes = false,
  testId,
}) => {
  const { t } = useTranslation();
  /** What is left to say of the target's own records once the copies are said by their run. */
  const held = linkedPastCopies(count, copies);
  return (
    <>
      {held > 0 && (
        <p className="text-xs text-text-secondary" data-testid={testId}>
          {linked
            ? simulated
              ? t('sync.simulation.alreadyLinked', { count: held })
              : t('sync.alreadyLinked', { count: held })
            : simulated
              ? t('sync.simulation.alreadyCopied', { count: held })
              : t('sync.alreadyCopied', { count: held })}
          {anonymizes && !linked && <> {t('sync.alreadyCopiedNotAnonymized', { count: held })}</>}
        </p>
      )}
      {copies.map(({ records, runAt }) => (
        <p
          key={runAt}
          className="text-xs text-text-secondary"
          data-testid={testId ? `${testId}-copies` : undefined}
        >
          {t(simulated ? 'sync.simulation.alreadyLinkedToCopy' : 'sync.alreadyLinkedToCopy', {
            count: records,
            time: runTimeText(t, runAt),
          })}
        </p>
      ))}
    </>
  );
};
