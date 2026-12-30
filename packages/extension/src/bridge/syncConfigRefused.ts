/**
 * A request whose Sync configuration does not hold, refused with what was not
 * done of it: a run, a simulation, a save, or the import of a file.
 *
 * The schema of a configuration (`syncConfigPayloadSchema`) ends its reasons
 * on "The sync was not started", which a file refused as it was imported said
 * too, where nobody had asked for a sync.
 */
import type { UnreadKeyIssue } from '@sandforge/shared';
import type { z } from 'zod';

/** What was asked of a configuration, and refused. */
export type SyncConfigAsked = 'run' | 'simulation' | 'save' | 'import';

/** What was not done of it. */
export const SYNC_CONFIG_UNDONE: Readonly<Record<SyncConfigAsked, string>> = {
  run: 'The sync was not started.',
  simulation: 'Nothing was simulated.',
  save: 'The configuration was not saved.',
  import: 'The file was not imported.',
};

/** How many reasons are said: the first ones a configuration fails on. */
const REASONS_SAID = 3;

/** The end of a reason that says no sync was started, and what that spares, after a semicolon or on its own. */
const NOT_STARTED = /[.;,]? *the (?:sync|run) was not started(?:,? so [^.]*)?\.\s*$/i;

/** The reasons, each with where it is, then what was not done. */
function saidOf(asked: SyncConfigAsked, issues: readonly { at: string; said: string }[]): string {
  const reasons = issues.map(({ at, said }) => (at === '' ? said : `${at}: ${said}`));
  // A reason that is no sentence, as a type that does not match, is closed as one.
  const closed = reasons.map((said) => (/[.!?]$/.test(said) ? said : `${said}.`));
  return [...closed, SYNC_CONFIG_UNDONE[asked]].join(' ');
}

/**
 * What a configuration sent to be saved is sent for: imported, it comes with
 * the file it was read from, whatever that file holds.
 */
export function syncConfigSentFor(msg: object): 'import' | 'save' {
  const payload: unknown = 'payload' in msg ? msg.payload : undefined;
  return typeof payload === 'object' && payload !== null && 'file' in payload ? 'import' : 'save';
}

/** What a payload whose configuration fails its schema is refused with, `asked` being what it was sent for. */
export function syncConfigRefusedAs(asked: SyncConfigAsked): (error: z.ZodError) => string {
  return (error) =>
    saidOf(
      asked,
      error.issues.slice(0, REASONS_SAID).map(({ path, message }) => ({
        at: path.join('.') || '(root)',
        said: message.replace(NOT_STARTED, '.'),
      })),
    );
}

/** What an imported file with keys no run reads is refused with, each named with what to write instead. */
export function syncFileKeysRefused(unread: readonly UnreadKeyIssue[]): string {
  return saidOf(
    'import',
    // Each names its object and its key itself.
    unread.map(({ message }) => ({ at: '', said: message })),
  );
}
