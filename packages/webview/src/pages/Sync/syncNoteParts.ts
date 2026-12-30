import { withEnglish } from '../../i18n/englishNamespaces';
import { lazyOnce, loadOnce } from '../../utils/loadOnce';

/** The notes of a run, loaded once for their `lazy` and their preload alike (`loadOnce`). */
const loadNoteLines = loadOnce(() =>
  withEnglish(
    () => import('./SyncNoteLines'),
    ['runResults-written', 'sync-results', 'syncNotes'],
  )().then((module) => ({
    default: module.SyncNoteLines,
  })),
);

/**
 * What a run notes of an object, told by the same wordings as a simulation's
 * notes are, and out of what the page parses before it paints as those are.
 * Fetched once the Sync tab has painted ({@link preloadNoteLines}).
 */
export const SyncNoteLines = lazyOnce(loadNoteLines);

/** Fetch the notes of a run without drawing them, as a simulation's results are fetched. */
export function preloadNoteLines(): void {
  loadNoteLines().then(
    () => undefined,
    () => undefined,
  );
}
