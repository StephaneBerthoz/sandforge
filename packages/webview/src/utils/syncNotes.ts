import type { TFunction } from 'i18next';
import { syncNoteWords, type SyncNoteValue, type SyncNoteWords } from '@sandforge/shared';
import { runTimeText } from './runTime';

/** One sentence of a note, the lists it holds said before it. */
function sentence(t: TFunction, { key, params }: SyncNoteWords): string {
  const held = Object.entries(params).map(([name, value]): [string, string | number] => [
    name,
    heldText(t, name, value),
  ]);
  return t(key, Object.fromEntries(held));
}

/** What a sentence holds under a name: `time` is when a run began, said on this machine's clock. */
function heldText(t: TFunction, name: string, value: SyncNoteValue): string | number {
  if (typeof value === 'object') return listed(t, value);
  // Most often the org's words, and some of the run's own.
  if (name === 'why') return syncNoteText(t, String(value));
  return name === 'time' ? runTimeText(t, String(value)) : value;
}

/** The items of a list, one after the other. */
function listed(t: TFunction, items: readonly SyncNoteWords[]): string {
  return items
    .map((item) => sentence(t, item))
    .reduceRight((rest, first) => t('syncNotes.andThen', { first, rest }));
}

/**
 * A note of a Sync's simulation or run in the language of the panel. The run writes
 * its notes in English, for the command line too: one no wording recognizes
 * is given back as it was written.
 *
 * @param t - The panel's translator.
 * @param note - The note as the simulation or the run holds it.
 */
export function syncNoteText(t: TFunction, note: string): string {
  return (
    syncNoteWords(note)
      ?.map((words) => sentence(t, words))
      .join(' ') ?? note
  );
}
