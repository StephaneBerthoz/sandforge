import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type {
  ForgeExecutionResult,
  ForgeRelationsGivenBack,
  ForgeRemovalPlan,
  ForgeUndoMark,
} from '@sandforge/shared';
import { forgeRunRelationsLeft } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import { removalReasonText } from '../../utils/removalReason';
import { colon } from '../../i18n/typography';

/** The standard object of a contact's relation to an account. */
const RELATION_OBJECT = 'AccountContactRelation';

/** A run as what it filled is read from it: its history entry, or the plan kept of it. */
type RunThatFilled = Partial<
  Pick<ForgeExecutionResult, 'directRelations' | 'undo' | 'journalGone'> &
    Pick<ForgeRemovalPlan, 'relationsFilled'>
>;

/**
 * How many relations of contacts the org already held a removal of the run
 * empties again of the fields the run filled: those its removals left, or,
 * `again`, every one.
 */
export function relationsToEmptyOf(run: RunThatFilled | null, again = false): number {
  if (!run) return 0;
  return forgeRunRelationsLeft(again ? { ...run, undo: undefined } : run);
}

const counted = (t: TFunction, key: string, count: number, org = ''): string =>
  t(key, { count, formatted: formatNumber(count), org });

/** Props for {@link ForgeRelationsToEmpty}. */
export interface ForgeRelationsToEmptyProps {
  /** How many the removal sets out to empty; nothing is said of none. */
  count: number;
  /** The org they are in, as the user knows it. */
  org: string;
}

/**
 * What a removal's confirmation says of the relations the run filled and did
 * not make: emptied again, never deleted.
 */
export const ForgeRelationsToEmpty: React.FC<ForgeRelationsToEmptyProps> = ({ count, org }) => {
  const { t } = useTranslation();
  return count > 0 ? (
    <p data-testid="forge-removal-relations">
      <span className="font-mono">{RELATION_OBJECT}</span>
      {colon()}
      {counted(t, 'runRemoval.relations.plan', count, org)}
    </p>
  ) : null;
};

/** Props for {@link ForgeRelationsEmptied}. */
export interface ForgeRelationsEmptiedProps {
  /** What the removal did with them; nothing is said of a run that filled none. */
  said: ForgeRelationsGivenBack | undefined;
  /** The org they are in, as the user knows it. */
  org: string;
}

/** What became of them, under what became of the run's records, with the org's words. */
export const ForgeRelationsEmptied: React.FC<ForgeRelationsEmptiedProps> = ({ said, org }) => {
  const { t } = useTranslation();
  if (!said || said.planned === 0) return null;
  const parts = [
    { key: 'runRemoval.relations.givenBack', count: said.givenBack },
    { key: 'runRemoval.relations.alreadyEmpty', count: said.alreadyEmpty },
    { key: 'runRemoval.resultChanged', count: said.keptChanged },
    { key: 'runRemoval.resultRefused', count: said.refused },
    {
      key: said.binUnread ? 'runRemoval.resultNotVisibleBinUnread' : 'runRemoval.resultNotVisible',
      count: said.notVisible ?? 0,
    },
    { key: 'runRemoval.resultNotReached', count: said.notReached ?? 0 },
  ]
    .filter(({ count }) => count > 0)
    .map(({ key, count }) => counted(t, key, count));
  return (
    <div data-testid="forge-removal-result-relations" className="text-text-secondary">
      <span className="font-mono text-text-primary">{RELATION_OBJECT}</span>
      {colon()}
      {parts.join(' · ')}
      <p className="ml-3 mt-0.5">{t('runRemoval.relations.resultNote', { org })}</p>
      {said.reasons.length > 0 && (
        <ul className="ml-3 mt-0.5 list-disc list-inside wrap-break-word">
          {said.reasons.map((reason) => (
            <li key={reason}>{removalReasonText(reason, t)}</li>
          ))}
        </ul>
      )}
    </div>
  );
};

/** Whether a run's mark is of a removal that had no record of it to take, only relations to empty. */
export function markOfRelationsAlone(mark: ForgeUndoMark): boolean {
  return mark.deleted + mark.alreadyGone === 0 && mark.relationsLeft !== undefined;
}

/** What a run's line says of them once a removal marked it: how many are left, or that none is. */
export function relationsMarkPart(t: TFunction, mark: ForgeUndoMark): string | undefined {
  if (mark.relationsLeft === undefined) return undefined;
  if (mark.relationsLeft > 0) {
    return counted(t, 'runRemoval.relations.markLeft', mark.relationsLeft);
  }
  return markOfRelationsAlone(mark) ? undefined : t('runRemoval.relations.markDone');
}
