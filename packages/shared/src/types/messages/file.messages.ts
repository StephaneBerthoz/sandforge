import type { BaseMessage } from './base.messages.js';

/**
 * Saving a file the user asked for.
 *
 * Every export in the product used to build a Blob, create a detached `<a>`,
 * click it, revoke the object URL on the very next line, and toast "CSV file
 * downloaded successfully" — with no branch, no response and nothing to
 * branch on. Nine buttons across Monitor, Sync, Seed, Settings, Autopilot,
 * DataOps and the Forge log stream did exactly that.
 *
 * Two things were wrong with it. A VS Code webview is sandboxed without
 * `allow-downloads`, so the click frequently saved nothing at all; and the
 * object URL was revoked synchronously after the click, so even where a
 * download could start it could be reading a URL that no longer resolved. The
 * user was told a file existed, was never told where, and often had none.
 *
 * The host is the only side that can open a real Save dialog and write to
 * disk, so the export asks it to, and reports the path it comes back with —
 * or the reason it did not.
 */

/** Ask the extension host to write `content` to a user-chosen location. */
export interface FileSaveRequest extends BaseMessage {
  type: 'file:save';
  payload: {
    /** Pre-filled name in the Save dialog, e.g. `sandforge-limits-2026-09-09.csv`. */
    suggestedName: string;
    /**
     * The file just saved this one goes beside, by the path its save answered:
     * the dialog opens in its folder. Left out, it opens in the project's
     * folder, or in the home folder of a window with none.
     */
    beside?: string;
    /** File contents. Text only: every current caller exports CSV, JSON or a log. */
    content: string;
    /**
     * Extensions offered by the dialog's filter, without the dot, e.g. `["csv"]`.
     * Omitted lets the host pick from `suggestedName`.
     */
    extensions?: string[];
  };
}

/**
 * What a disk refuses a file for, which the page says with what to do about
 * it: a place the user may not write, a disk with no room left, a folder that
 * is not there, a file another program holds, a place that is on no disk, or
 * anything else, said in the disk's own words. `tooLong` is SandForge's own:
 * past the most an export writes, no disk was asked.
 */
export type SaveRefusedWhy =
  | 'denied'
  | 'full'
  | 'missing'
  | 'inUse'
  | 'notOnDisk'
  | 'other'
  | 'tooLong';

/** A file that was not written. */
export interface SaveRefused {
  status: 'error';
  /** The words of the error, in English. */
  message: string;
  /** Why the disk refused it; absent where what the file was made of failed. */
  why?: SaveRefusedWhy;
  /** Where it was to go, with `why`. */
  path?: string;
}

/**
 * Outcome of a save.
 *
 * `cancelled` is a first-class answer, not an error: dismissing the dialog is a
 * normal thing to do, and reporting it as a failure would be the same lie in
 * the other direction.
 */
export interface FileSaveResponse extends BaseMessage {
  type: 'file:save:response';
  payload: { status: 'saved'; path: string } | { status: 'cancelled' } | SaveRefused;
}
