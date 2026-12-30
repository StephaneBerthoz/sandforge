import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SeedObjectResult } from '@sandforge/shared';
import { useRunNoteText } from '../../utils/useRunNotes';
import { SeedLimitNote } from './SeedLimitNote';

/** What an object's card says of how the run wrote it, its errors aside. */
export type SeedObjectSaid = Pick<
  SeedObjectResult,
  'notes' | 'contactPointForms' | 'contactPointsReplaced' | 'limitCost'
>;

/** Whether the object has a line of its own in the list: its cost for a limit is drawn beside it. */
function hasLines(result: SeedObjectSaid): boolean {
  return [result.notes, result.contactPointForms, result.contactPointsReplaced].some(
    (lines) => (lines?.length ?? 0) > 0,
  );
}

/**
 * Whether the card of an object says something of how the run wrote it
 * beside its errors: how a limit of the target's automation made it cut its
 * calls, and what that cost (`SeedObjectResult.limitCost`); its notes; the
 * addresses and numbers of its template it replaced, and those it drew a rule
 * of the target refused in their first form.
 */
export function hasNotes(result: SeedObjectSaid): boolean {
  return hasLines(result) || result.limitCost !== undefined;
}

/**
 * The notes of an object's card, each a sentence of the run's, in the order
 * it said them, under its counts and apart from its errors; and what a limit
 * of the target's automation cost it, in the page's language. Said among the
 * errors, the note of a seed that wrote every record was grouped as a refusal.
 *
 * @param keepOffered - Whether the run's options offer to keep the addresses
 *   and numbers its template sets, which the line of those replaced then names.
 */
export const SeedObjectNotes: React.FC<{
  result: SeedObjectSaid;
  testId: string;
  keepOffered?: boolean;
}> = ({ result, testId, keepOffered = false }) => {
  const { t } = useTranslation();
  const noteText = useRunNoteText();
  if (!hasNotes(result)) return null;
  const replaced = result.contactPointsReplaced ?? [];
  const forms = result.contactPointForms ?? [];
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      {hasLines(result) && (
        <ul className="flex flex-col gap-0.5 text-[11px] text-(--sf-text-secondary)">
          {replaced.length > 0 && (
            <li data-testid={`${testId}-contact-points`}>
              {t('seed.templateContactPoints.replaced', {
                fields: replaced.map(({ field }) => field).join(', '),
              })}
              {keepOffered &&
                ` ${t('seed.templateContactPoints.wayOut', {
                  option: t('runResults.contactPoints.keep'),
                })}`}
            </li>
          )}
          {(result.notes ?? []).map((note, at) => (
            <li key={`${at}-${note}`}>{noteText(note)}</li>
          ))}
          {forms.length > 0 && (
            <li data-testid={`${testId}-refused-forms`}>
              <p>{t('runResults.contactPoints.title')}</p>
              <p>{t('runResults.contactPoints.refusedForms')}</p>
              <ul className="flex flex-col gap-0.5">
                {forms.map(({ field, otherForm, withoutField }) => (
                  <li key={field}>
                    <span className="font-mono text-(--sf-text-primary)">{field}</span>
                    {` — ${t('runResults.contactPoints.refusedOtherForm', { count: otherForm })}, ${t(
                      'runResults.contactPoints.refusedWithoutField',
                      { count: withoutField },
                    )}`}
                  </li>
                ))}
              </ul>
            </li>
          )}
        </ul>
      )}
      {result.limitCost && <SeedLimitNote cost={result.limitCost} testId={`${testId}-limit`} />}
    </div>
  );
};
