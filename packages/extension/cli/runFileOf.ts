import { existsSync, readFileSync } from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import { SYNC_RUNS_DIR } from '../src/modules/sync/SyncRunCreations.js';
import { journalDirOf } from './journalDir.js';

/** A run id as `--remove` takes one: what names its file in the command's directory. */
const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;

/**
 * The file of the run `value` names, when it names one: a run's file, whose
 * first line names its run, or the id of a run whose file is in the command's
 * own directory (`SANDFORGE_JOURNAL_DIR`, `sync-runs/`). Undefined for
 * anything else, a summary included. The seed command's runs keep the same
 * files under `seed-runs/`.
 *
 * @param runsDir - The folder of the command's runs, under `journalDir`.
 */
export function runFileOf(
  value: string,
  journalDir: string = journalDirOf(),
  runsDir: string = SYNC_RUNS_DIR,
): string | undefined {
  if (existsSync(value)) {
    let first: string | undefined;
    try {
      first = readFileSync(value, 'utf8')
        .split('\n')
        .find((line) => line.trim() !== '');
    } catch {
      return undefined;
    }
    let head: unknown;
    try {
      head = JSON.parse(first ?? '');
    } catch {
      return undefined;
    }
    return typeof head === 'object' && head !== null && 'run' in head
      ? resolvePath(value)
      : undefined;
  }
  if (!RUN_ID_RE.test(value)) return undefined;
  const file = join(journalDir, runsDir, `${value}.ndjson`);
  return existsSync(file) ? file : undefined;
}
