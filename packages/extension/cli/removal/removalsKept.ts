import {
  removalStateOf,
  type SyncRunRemovalState,
} from '../../src/modules/sync/SyncRunCreations.js';
import { extractErrorMessage } from '../../src/core/common/extractErrorMessage.js';
import { savedText } from '../savedText.js';

/** What to do of a file beside a summary that does not read. */
export const REMOVALS_ASIDE =
  'Move it aside to have the run read as one no removal deleted anything of.';

/** What the file beside a summary says of its removals: what they did, or why it says nothing. */
export type RemovalsKept =
  /** No removal kept anything there. */
  | { none: true }
  /** It is of another run than the summary's. */
  | { ofAnother: true }
  | { state: SyncRunRemovalState }
  /** It is there and does not read, in words that follow its path. */
  | { unread: string };

/**
 * What the removals of the run `runId` did, as `file` keeps it beside the
 * run's summary (`run.removals.json` for `run.json`). A file that is there and
 * does not read is said, never taken for none: a removal would take what an
 * earlier one wrote to a record for a change made since the run, and a
 * verification would look for the records an earlier one deleted.
 */
export function removalsKept(file: string, runId: string | undefined): RemovalsKept {
  let text: string;
  try {
    text = savedText(file);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return { none: true };
    return { unread: `cannot be read: ${extractErrorMessage(err)}` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { unread: 'does not read as what earlier removals did: it is not JSON.' };
  }
  if ((raw as { runId?: unknown } | null)?.runId !== runId) return { ofAnother: true };
  const read = removalStateOf(raw);
  return 'state' in read
    ? read
    : { unread: `does not read as what earlier removals did (${read.unread}).` };
}
