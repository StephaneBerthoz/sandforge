import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SeedExecutionResult, SeedObjectResult } from '@sandforge/shared';
import { Badge } from '../../components/ui/Badge';
import { useRunNoteText } from '../../utils/useRunNotes';
import { formatNumber } from '../../utils/formatters';

/**
 * How many of the object's records the run linked to one the platform wrote
 * itself, when it sent none and the org refused none: the contact roles of a
 * seed whose every role went to the one the platform wrote with its
 * opportunity, or the relations of its contacts with their own accounts. 0
 * for any other object.
 */
function linkedOnly(result: SeedObjectResult): number {
  if (result.recordsCreated > 0 || result.recordsFailed > 0) return 0;
  return result.writtenByThePlatform?.records ?? 0;
}

/**
 * Whether the run skipped the object before anything was sent for it: it
 * wrote and failed nothing, and its errors say why. The orchestrator reads a
 * skip the same way. An object whose records were all linked to the platform's
 * was not skipped, whatever note comes with them.
 */
export function wasSkipped(result: SeedObjectResult): boolean {
  return (
    result.recordsCreated === 0 &&
    result.recordsFailed === 0 &&
    result.errors.length > 0 &&
    linkedOnly(result) === 0
  );
}

/**
 * The contact roles of an object the run linked to the one the platform wrote
 * with their opportunity, or the relations it linked to the one the org holds
 * of the contact and the account, which its counts leave out, with what the
 * target refused of the fields generated for them: the line of its card. Quick Seed's
 * and a scenario's cards said it in their badge alone. Nothing for an object
 * whose records the platform wrote none of; a relation linked to another one
 * of the run is among its notes instead.
 */
export const SeedWrittenByThePlatformLine: React.FC<{
  result: SeedObjectResult;
  testId: string;
}> = ({ result, testId }) => {
  const { t } = useTranslation();
  const noteText = useRunNoteText();
  const written = result.writtenByThePlatform;
  const count = written ? written.records - (written.toAnotherOfTheRun ?? 0) : 0;
  if (!written || count === 0) return null;
  return (
    <p className="text-[10px] text-(--sf-text-secondary)" data-testid={testId}>
      {t(
        result.objectApiName === 'AccountContactRelation'
          ? 'seed.results.relationsLinked'
          : 'seed.results.writtenByThePlatform',
        { count, given: written.given },
      )}
      {written.refusal !== undefined && (
        <>
          {` ${t('seed.results.writtenByThePlatformRefused')} `}
          <span className="font-mono wrap-break-word">{noteText(written.refusal)}</span>
        </>
      )}
    </p>
  );
};

/**
 * An object's count in a seed's results: created of sent, "Skipped" for an
 * object the run wrote nothing of, whose card says why, or how many it linked
 * to the records the platform wrote.
 *
 * A skipped object read "0/0" on a green badge, under a run called partial
 * for it: Knowledge articles on a new Developer Edition, which has no
 * Knowledge. An optional one is skipped in a neutral badge, the run not being
 * the worse for it. A role object whose every role was linked to the one the
 * platform wrote with its opportunity read the same green "0/0": it says
 * linked, as its card does, and warns as a refusal does when the target
 * refused some linked role the fields generated for it.
 *
 * One a stop cut, or never reached, counts out of all it was to create and
 * warns: cut after 6 of its 10 records, it read a green "6/6".
 */
export const SeedObjectBadge: React.FC<{
  result: SeedObjectResult;
  /** The records of it a stop kept from being sent. */
  notSent?: number;
}> = ({ result, notSent = 0 }) => {
  const { t } = useTranslation();
  const linked = linkedOnly(result);
  if (linked > 0) {
    return (
      <Badge variant={result.writtenByThePlatform?.refusal !== undefined ? 'warning' : 'success'}>
        {t('seed.objectStatus.linked', { count: linked })}
      </Badge>
    );
  }
  if (wasSkipped(result)) {
    return (
      <Badge variant={result.optional ? 'default' : 'warning'}>
        {t('seed.objectStatus.skipped')}
      </Badge>
    );
  }
  return (
    <Badge variant={result.recordsFailed + notSent > 0 ? 'warning' : 'success'}>
      {formatNumber(result.recordsCreated)}/
      {formatNumber(result.recordsCreated + result.recordsFailed + notSent)}
    </Badge>
  );
};

/**
 * A seed's objects as its results list them: each it reached, with how many
 * of its records a stop kept from being sent, then each the stop came before,
 * which wrote nothing. Listed alone, those it reached read as the whole seed.
 */
export function seedObjectsOf(
  results: readonly SeedObjectResult[],
  notSent: SeedExecutionResult['notSent'] = [],
): Array<{ result: SeedObjectResult; notSent?: number }> {
  const kept = new Map(notSent.map((object) => [object.objectApiName, object.recordCount]));
  const names = new Set(results.map((result) => result.objectApiName));
  return [
    ...results.map((result) => ({ result, notSent: kept.get(result.objectApiName) })),
    ...notSent
      .filter(({ objectApiName }) => !names.has(objectApiName))
      .map(({ objectApiName, recordCount }) => ({
        result: { objectApiName, recordsCreated: 0, recordsFailed: 0, createdIds: [], errors: [] },
        notSent: recordCount,
      })),
  ];
}
