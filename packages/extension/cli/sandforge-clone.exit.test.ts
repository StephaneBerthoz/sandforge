import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { PARTIAL_EXIT } from './exitCodes.js';
import { forgeRunLockFileOf } from '../src/modules/forge/ForgeRunLock.js';
import { pipelineRunLockFileOf } from '../src/modules/automation/PipelineRunLock.js';
import { paced } from '../src/test/runnerPace.js';

/*
 * The locks a command holds, as it ends with `process.exit`, in a process of
 * its own: the tests of the command line run it with an `exit` that throws,
 * and that throw runs every `finally` a real exit skips. A removal that left
 * records took the lock of the run's journal and exited 3 holding it; a
 * `--resume` refused once it held the lock did the same, and the lock file
 * stayed, read as the run still writing as long as its number named a live
 * process. A probe (`testing/lockExitProbe.ts`), run under tsx's loader as
 * the scripts run, takes a Forge journal's lock and a pipeline's, then exits;
 * the command itself is run too, on a removal that exits holding the lock
 * before any org is reached.
 */

const PROBE = join(__dirname, 'testing', 'lockExitProbe.ts');
const CLONE = join(__dirname, 'sandforge-clone.ts');
/**
 * Loaded before the command: the listener that lets the locks go at the exit
 * is never set, as before it was. What the command leaves without it is what
 * the listener takes away.
 */
const WITHOUT_EXIT_RELEASE = `data:text/javascript,${encodeURIComponent(
  'const once = process.once.bind(process);' +
    "process.once = (event, listener) => event === 'exit' && listener.name === 'letGoAtExit'" +
    ' ? process : once(event, listener);',
)}`;
/** Long enough for tsx to start on a loaded Windows runner. */
const STARTS_WITHIN = paced(120_000);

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

describe('a removal from the command line, which exits holding the lock of the run’s journal', () => {
  /**
   * `sandforge-clone --remove` of a summary that names no org id and another
   * org than `--target`: refused with exit 2 once the journal's lock is taken,
   * before any org is reached. The command runs in a process of its own, with
   * no Salesforce CLI on its path and the journals in the test's folder.
   */
  function removeInItsOwnProcess(
    dir: string,
    journal: string,
    loaded: string[] = [],
  ): { code: number | null; stderr: string } {
    const summary = join(dir, 'run.summary.json');
    writeFileSync(
      summary,
      JSON.stringify({
        tool: 'sandforge-clone',
        version: 1,
        source: 'SRC',
        target: 'OTHER',
        dryRun: false,
        elapsedMs: 1_000,
        journal,
        part: 0,
        result: {
          remapTable: {},
          existingSourceIds: [],
          updatedSourceIds: [],
          createdByObject: [],
        },
      }),
    );
    const noSf = join(dir, 'no-sf');
    mkdirSync(noSf);
    const env: NodeJS.ProcessEnv = { ...process.env, SANDFORGE_JOURNAL_DIR: dir };
    // Windows names it Path: every spelling goes, so the child reads this one alone.
    for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') delete env[name];
    env['PATH'] = noSf;
    const ran = spawnSync(
      process.execPath,
      ['--import', 'tsx', ...loaded, CLONE, '--remove', summary, '--target', 'TGT'],
      { cwd: __dirname, encoding: 'utf8', env, timeout: STARTS_WITHIN, windowsHide: true },
    );
    if (ran.error) throw ran.error;
    return { code: ran.status, stderr: ran.stderr };
  }

  it(
    'leaves no lock file once it exited',
    () => {
      const { dir, journal } = journalIn();

      const ended = removeInItsOwnProcess(dir, journal);

      expect(ended.stderr).toContain(
        'The run wrote to OTHER, and its records are deleted from that org only',
      );
      expect(ended.code).toBe(2);
      expect(locksLeftIn(dir)).toEqual([]);
    },
    STARTS_WITHIN,
  );

  it(
    'left it, the listener of the exit not set',
    () => {
      // Positive control: the command does exit holding the lock, which a
      // test whose exit throws lets go in the `finally` the real exit skips.
      const { dir, journal } = journalIn();

      const ended = removeInItsOwnProcess(dir, journal, ['--import', WITHOUT_EXIT_RELEASE]);

      expect(ended.code).toBe(2);
      expect(locksLeftIn(dir)).toEqual([forgeRunLockFileOf(journal)]);
    },
    STARTS_WITHIN,
  );
});
