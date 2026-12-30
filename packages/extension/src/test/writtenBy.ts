/**
 * Files an earlier version wrote, kept as it wrote them: what the readers of
 * today are held to. Each is a real file of a run on real orgs; its record and
 * org Ids, aliases and paths are replaced with invented ones of the same shape
 * and, where a file holds the fingerprint of its run, that version computed it
 * again from them. The two files the panel alone keeps, its store and its
 * removal plans, were written by the stores of 1.95.1 themselves, given what
 * such runs left. A file written by hand holds what its author thought of, and
 * a reader that refused every real one passed its tests.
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
  /**
   * What the panel and the commands keep in their store: a masking template,
   * the log of data subjects' requests, a set of slices, the templates an
   * import left, the confirmation of a rewind step, a sync and what its runs
   * wrote, the testers and the steps done of a refresh, the plan of a trigger.
   */
  panelStore: 'panel-store.json',
  /** The removal plan of a clone of the panel. */
  removalPlans: 'forge-removal-plans.json',
  /** A seed's run dropped to make room, as its line says it. */
  seedRunsDropped: 'seed-runs-dropped.ndjson',
} as const;

/** The files kept of the versions before it, whose shapes it wrote too, by what they are. */
export const WRITTEN_EARLIER = {
  /** A sync of everything anonymized: its run file, what its removal did, its summary. */
  syncRun: '1.94.0/sync-run.ndjson',
  syncRemoval: '1.94.0/sync-run.removal.json',
  syncSummary: '1.94.0/sync.summary.json',
  /** A seed of two accounts and three contacts, removed since: the same, and the file beside its summary. */
  seedRun: '1.94.0/seed-run.ndjson',
  seedRemoval: '1.94.0/seed-run.removal.json',
  seedSummary: '1.94.0/seed.summary.json',
  seedSummaryRemovals: '1.94.0/seed.summary.removals.json',
  /** What a load of a frozen dataset left once its removal took its records. */
  frozenMapping: '1.94.0/frozen-mapping.json',
  /** The record of the replays of a checkpoint, two maskings of an org, the links of a sync's runs. */
  replay: '1.93.0/replay.json',
  dataChanges: '1.93.0/data-changes.ndjson',
  syncLinks: '1.93.0/sync-links.ndjson',
  /** The second run of `sandforge users` in an org. */
  usersRun: '1.88.0/users-run.json',
} as const;

/** The path of a file a version before 1.95.1 wrote: read there, never written. */
export function writtenEarlier(name: keyof typeof WRITTEN_EARLIER): string {
  return join(__dirname, 'writtenBy', ...WRITTEN_EARLIER[name].split('/'));
}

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
