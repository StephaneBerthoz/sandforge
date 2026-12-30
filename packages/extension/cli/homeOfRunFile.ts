/**
 * The folder a run's file is kept in, with all its writer keeps of it: the
 * journal folder of the command lines, or the storage folder of the extension.
 *
 * What a command needs beside a run's file — the values it wrote over, the
 * other runs of the org, the copies of its configuration — it looked for in
 * its own journal folder alone. Given the file of a run of a page, whose path
 * the page shows, it found nothing there, and said it had been deleted.
 */

import { basename, dirname, resolve } from 'node:path';
import { SEED_RUNS_DIR } from '../src/modules/seed/SeedRunCreations.js';
import { SYNC_RUNS_DIR } from '../src/modules/sync/SyncRunCreations.js';

/** The folders the runs' files are written in, under the home: a sync's, a seed's, a clone's journal. */
const RUN_FOLDERS: ReadonlySet<string> = new Set([SYNC_RUNS_DIR, SEED_RUNS_DIR, 'forge-runs']);

/**
 * That folder, from the file's path alone: undefined for a file taken out of
 * the folder its runs are written in, beside which nothing says what is.
 */
export function homeOfRunFile(file: string): string | undefined {
  const folder = dirname(resolve(file));
  return RUN_FOLDERS.has(basename(folder)) ? dirname(folder) : undefined;
}
