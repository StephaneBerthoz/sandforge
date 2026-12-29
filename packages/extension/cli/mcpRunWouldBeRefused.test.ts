import { describe, expect, it } from 'vitest';
import { runWouldBeRefused } from './mcpRunWouldBeRefused.js';

const CLONE = {
  script: 'sandforge-clone',
  args: ['--record', '001', '--target', 'SB', '--dry-run', '--json'],
};
const REFUSALS = {
  wouldBeRefused: ['more records than --max-total'],
  wouldBeRefusedCodes: ['MAX_TOTAL_EXCEEDED'],
};

describe('a call whose run would be refused', () => {
  it.each([
    ['a dry run', CLONE, { dryRun: true, ...REFUSALS }],
    [
      'the preview of a removal',
      { script: 'sandforge-seed', args: ['--remove', 'run.json', '--preview', '--json'] },
      { action: 'remove-preview', refusals: ['its automation'], refusalCodes: ['AUTOMATION'] },
    ],
    [
      'the dry run of a replay',
      { script: 'sandforge-checkpoint', args: ['replay', '--target', 'SB', '--dry-run'] },
      { command: 'replay', refusals: ['too many records'], refusalCodes: ['MAX_RECORDS'], exit: 1 },
    ],
    [
      'the estimate of a checkpoint, its scope read or not',
      { script: 'sandforge-checkpoint', args: ['take', '--org', 'SB', '--estimate', '--json'] },
      { mode: 'all', refusal: { code: 'TOO_MANY_RECORDS', message: 'too many' } },
    ],
    [
      'the plan of a pipeline',
      { script: 'sandforge-pipeline', args: ['plan', '--file', 'nightly.json', '--json'] },
      { steps: [{ name: 'Load' }], refusals: [{ code: 'PRODUCTION_TARGET' }], exit: 2 },
    ],
  ])('is read through: %s', (_what, run, answer) => {
    expect(runWouldBeRefused(run, run.script === 'sandforge-pipeline' ? 2 : 1, answer)).toBe(true);
  });

  it.each([
    ['a dry run nothing would refuse', CLONE, { dryRun: true }],
    ['a dry run whose list is empty', CLONE, { dryRun: true, wouldBeRefused: [], refusals: [] }],
    ['a dry run refused itself', CLONE, { refused: { code: 'USAGE', message: 'no' } }],
    [
      'a dry run stopped on an error',
      CLONE,
      { dryRun: true, ...REFUSALS, error: { code: 'FAILED', message: 'no answer' } },
    ],
    ['a dry run that printed no answer', CLONE, undefined],
    [
      'the run itself, refused before it wrote',
      { script: 'sandforge-checkpoint', args: ['rewind', '--org', 'SB', '--yes', '--json'] },
      { refusal: { code: 'RECREATE' }, ...REFUSALS },
    ],
    [
      'an estimate that failed',
      { script: 'sandforge-checkpoint', args: ['take', '--org', 'SB', '--estimate', '--json'] },
      { refusal: { code: 'FAILED', message: 'no answer' } },
    ],
    [
      'a pipeline file that does not read',
      { script: 'sandforge-pipeline', args: ['plan', '--file', 'nightly.json', '--json'] },
      { refusals: [{ code: 'FILE_UNREADABLE', message: 'no' }], exit: 2 },
    ],
    [
      'the plan of a pipeline an org of which was not reached',
      { script: 'sandforge-pipeline', args: ['plan', '--file', 'nightly.json', '--json'] },
      { pipeline: { id: 'p1' }, steps: [], refusals: [{ code: 'ORG_NOT_CONNECTED' }], exit: 2 },
    ],
    [
      'the run of a pipeline',
      { script: 'sandforge-pipeline', args: ['run', '--file', 'nightly.json', '--json'] },
      { steps: [{ name: 'Load' }], refusals: [{ code: 'PRODUCTION_TARGET' }], exit: 2 },
    ],
  ])('is not said of %s', (_what, run, answer) => {
    expect(runWouldBeRefused(run, run.script === 'sandforge-pipeline' ? 2 : 1, answer)).toBe(false);
  });

  it('is not said of a dry run stopped part way, whatever it had listed by then', () => {
    expect(runWouldBeRefused(CLONE, 130, { dryRun: true, ...REFUSALS })).toBe(false);
  });
});
