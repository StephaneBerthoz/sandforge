import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SeedObjectResult } from '@sandforge/shared';

/** What an object's card says of how the run wrote it, its errors aside. */
export type SeedObjectSaid = Pick<SeedObjectResult, 'notes' | 'contactPointsReplaced'>;

/**
 * Whether the card of an object says something of how the run wrote it
 * beside its errors: how a limit of the target's automation made it cut its
 * calls, and what that cost (`SeedObjectResult.notes`); the addresses and
 * numbers of its template it replaced.
 */
export function hasNotes(result: SeedObjectSaid): boolean {
  return (result.notes?.length ?? 0) > 0 || (result.contactPointsReplaced?.length ?? 0) > 0;
}

/**
 * The notes of an object's card, each a sentence of the run's, in the order
 * it said them, under its counts and apart from its errors. Said among the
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
  if (!hasNotes(result)) return null;
  const replaced = result.contactPointsReplaced ?? [];
  return (
    <ul
      className="flex flex-col gap-0.5 text-[10px] text-(--sf-text-secondary)"
      data-testid={testId}
    >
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
        <li key={`${at}-${note}`}>{note}</li>
      ))}
    </ul>
  );
};
