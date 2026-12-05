/**
 * A script for `sandforge-clone.exit.test.ts`: takes the lock of the journal
 * it is given as a removal from the command line takes it, and the run lock
 * of a pipeline beside it, says on stdout which lock files are there, then
 * leaves with `process.exit(PARTIAL_EXIT)`, as a removal that left records
 * leaves: every `finally` that would let the locks go is skipped. `held`
 * takes them as this process; `as-another` as another process of the
 * machine, alive, as a test takes a lock in another process's name.
 */
import { existsSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import {
  acquirePipelineRunLock,
  pipelineRunLockFileOf,
} from '../../src/modules/automation/PipelineRunLock.js';
import { PARTIAL_EXIT } from '../exitCodes.js';
import { forgeRunLockFileOf, lockForgeRun } from '../../src/modules/forge/ForgeRunLock.js';

const [mode, journal] = process.argv.slice(2);
if (journal === undefined || (mode !== 'held' && mode !== 'as-another')) {
  writeSync(2, 'usage: lockExitProbe.ts held|as-another <journal>\n');
  process.exit(2);
}

const options =
  mode === 'as-another'
    ? { self: { host: hostname(), pid: process.ppid, startedAt: new Date().toISOString() } }
    : {};
// Beside `forge-runs/`, as under the folder of the journals.
const pipelines = join(dirname(journal), '..', 'pipelines');
const run = lockForgeRun(
  journal,
  { journalId: 'run-a', ranFrom: 'commandLine', target: 'TGT', removes: true },
  options,
);
const pipeline = acquirePipelineRunLock(
  pipelines,
  'nightly',
  { ranFrom: 'commandLine', triggeredBy: 'manual' },
  options,
);
if (!('lock' in run) || !('lock' in pipeline)) {
  writeSync(2, 'a lock was not taken\n');
  process.exit(1);
}
// Written at once: the exit that follows would drop what a pipe had not taken.
const files = [forgeRunLockFileOf(journal), pipelineRunLockFileOf(pipelines, 'nightly')];
writeSync(1, `${JSON.stringify({ held: files.filter((file) => existsSync(file)) })}\n`);
process.exit(PARTIAL_EXIT);
