/**
 * Files an earlier version wrote, kept as it wrote them: what the readers of
 * today are held to. Each is a real file of a run on real orgs; its record and
 * org Ids, aliases and paths are replaced with invented ones of the same shape
 * and, where a file holds the fingerprint of its run, that version computed it
 * again from them. A file written by hand holds what its author thought of,
 * and a reader that refused every real one passed its tests.
 *
 * Lives under `src/test/`: data, not a suite.
 */

import { copyFileSync } from 'node:fs';
import { join } from 'node:path';

/** The files kept, by what they are. */
export const WRITTEN_BY_1951 = {
  /**
   * The journal of a clone of the command line, `--template` and
   * `--anonymize-everything`, stopped once its account and its contact were
   * written: 200 objects, 1 205 lookups, 103 of them without a name.
   */
  stoppedClone: 'sandforge-clone-2026-12-30T07-19-32-295Z-ccad70af.ndjson',
  /** How it ended, kept beside it. */
  stoppedCloneEnd: 'sandforge-clone-2026-12-30T07-19-32-295Z-ccad70af.end.json',
  /** The template it was given: the fields of a standard clone. */
  template: 'template.json',
  /**
   * The summary `--json` printed of the same clone, ended: an account and two
   * contacts created, everything asked for, and the account's name among the
   * 77 fields it names as copied.
   */
  cloneOfEverything: 'clone-everything.summary.json',
} as const;

/** The path of a file 1.95.1 wrote: read there, never written. */
export function writtenBy1951(name: keyof typeof WRITTEN_BY_1951): string {
  return join(__dirname, 'writtenBy', '1.95.1', WRITTEN_BY_1951[name]);
}

/** A copy of it in `dir`, under its own name, for what writes beside or into it. */
export function copyOf1951(name: keyof typeof WRITTEN_BY_1951, dir: string): string {
  const copy = join(dir, WRITTEN_BY_1951[name]);
  copyFileSync(writtenBy1951(name), copy);
  return copy;
}
