import type { TFunction } from 'i18next';
import { syncNoteWords, type SyncNoteWords } from '@sandforge/shared';

/** One sentence of a note, the lists it holds said before it. */
function sentence(t: TFunction, { key, params }: SyncNoteWords): string {
  const held = Object.entries(params).map(([name, value]): [string, string | number] => [
    name,
    typeof value === 'object' ? listed(t, value) : value,
  ]);
  return t(key, Object.fromEntries(held));
}

/** The items of a list, one after the other. */
function listed(t: TFunction, items: readonly SyncNoteWords[]): string {
  return items
    .map((item) => sentence(t, item))
    .reduceRight((rest, first) => t('sync.simulation.notes.andThen', { first, rest }));
}

/**
 * A note of a Sync's simulation in the language of the panel. The run writes
 * its notes in English, for the command line too: one no wording recognizes
 * is given back as it was written.
 *
 * @param t - The panel's translator.
 * @param note - The note as the simulation holds it.
 */
export function syncNoteText(t: TFunction, note: string): string {
  return (
    syncNoteWords(note)
      ?.map((words) => sentence(t, words))
      .join(' ') ?? note
  );
}
