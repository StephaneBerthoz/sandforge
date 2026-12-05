import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { PARTIAL_EXIT } from './exitCodes.js';
import { forgeRunLockFileOf } from '../src/modules/forge/ForgeRunLock.js';
import { pipelineRunLockFileOf } from '../src/modules/automation/PipelineRunLock.js';

/*
 * The locks a command holds, as it ends with `process.exit`, in a process of
 * its own: the tests of the command line run it with an `exit` that throws,
 * and that throw runs every `finally` a real exit skips. A removal that left
 * records took the lock of the run's journal and exited 3 holding it; a
 * `--resume` refused once it held the lock did the same, and the lock file
 * stayed, read as the run still writing as long as its number named a live
 * process. A probe (`testing/lockExitProbe.ts`), run under tsx's loader as
 * the scripts run, takes a Forge journal's lock and a pipeline's, then exits.
 */

const PROBE = join(__dirname, 'testing', 'lockExitProbe.ts');
/** Long enough for tsx to start on a loaded Windows runner. */
const STARTS_WITHIN = 120_000;

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A journal's path in a folder of its own, beside the folder of the pipelines. */
function journalIn(): { dir: string; journal: string } {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-lock-exit-'));
  made.push(dir);
  return { dir, journal: join(dir, 'forge-runs', 'run-a.ndjson') };
}

/** The probe run to its exit: its code, and the lock files it said were there before it. */
function probe(
  mode: 'held' | 'as-another',
  journal: string,
): { code: number | null; held: string[] } {
  const ran = spawnSync(process.execPath, ['--import', 'tsx', PROBE, mode, journal], {
    cwd: __dirname,
    encoding: 'utf8',
    timeout: STARTS_WITHIN,
    windowsHide: true,
  });
  if (ran.error) throw ran.error;
  const said = ran.stdout.trim();
  if (said === '') throw new Error(`the probe said nothing: ${ran.stderr}`);
  return { code: ran.status, held: (JSON.parse(said) as { held: string[] }).held };
}

/** The lock files left in `dir`, at any depth. */
function locksLeftIn(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.lock'))
    .map((name) => join(dir, name))
    .sort();
}

describe('the locks a command holds, as it ends with process.exit', () => {
  it(
    'are all let go, its exit code kept',
    () => {
      const { dir, journal } = journalIn();
      const files = [
        forgeRunLockFileOf(journal),
        pipelineRunLockFileOf(join(dir, 'pipelines'), 'nightly'),
      ];

      const ended = probe('held', journal);

      // Both were held when the process exited, and both went with it.
      expect(ended.held.sort()).toEqual(files.sort());
      expect(ended.code).toBe(PARTIAL_EXIT);
      expect(locksLeftIn(dir)).toEqual([]);
    },
    STARTS_WITHIN,
  );

  it(
    'leave a lock taken in another process’s name as that process holds it',
    () => {
      // Positive control: a lock left on the disk is seen. One a test takes
      // as another process, alive, is that process's to let go.
      const { dir, journal } = journalIn();

      const ended = probe('as-another', journal);

      expect(ended.code).toBe(PARTIAL_EXIT);
      expect(locksLeftIn(dir)).toEqual(
        [
          forgeRunLockFileOf(journal),
          pipelineRunLockFileOf(join(dir, 'pipelines'), 'nightly'),
        ].sort(),
      );
    },
    STARTS_WITHIN,
  );
});
