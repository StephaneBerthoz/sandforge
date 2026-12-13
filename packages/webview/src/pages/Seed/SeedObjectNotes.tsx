import React from 'react';
import type { SeedObjectResult } from '@sandforge/shared';

/**
 * Whether the card of an object says something of how the run wrote it
 * beside its errors: how a limit of the target's automation made it cut its
 * calls, and what that cost (`SeedObjectResult.notes`).
 */
export function hasNotes(result: Pick<SeedObjectResult, 'notes'>): boolean {
  return (result.notes?.length ?? 0) > 0;
}

/**
 * The notes of an object's card, each a sentence of the run's, in the order
 * it said them, under its counts and apart from its errors. Said among the
 * errors, the note of a seed that wrote every record was grouped as a refusal.
 */
export const SeedObjectNotes: React.FC<{
  result: Pick<SeedObjectResult, 'notes'>;
  testId: string;
}> = ({ result, testId }) => {
  if (!hasNotes(result)) return null;
  return (
    <ul
      className="flex flex-col gap-0.5 text-[10px] text-(--sf-text-secondary)"
      data-testid={testId}
    >
      {(result.notes ?? []).map((note, at) => (
        <li key={`${at}-${note}`}>{note}</li>
      ))}
    </ul>
  );
};
