import { describe, expect, it } from 'vitest';
import { readThroughWords } from './mcpRunWouldBeRefused.js';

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
    expect(readThroughWords(run, run.script === 'sandforge-pipeline' ? 2 : 1, answer)).toMatch(
      /^read through, nothing written: the run it is of would be refused/,
    );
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
    expect(
      readThroughWords(run, run.script === 'sandforge-pipeline' ? 2 : 1, answer),
    ).toBeUndefined();
  });

  it('is not said of a dry run stopped part way, whatever it had listed by then', () => {
    expect(readThroughWords(CLONE, 130, { dryRun: true, ...REFUSALS })).toBeUndefined();
  });
});

describe('what the exit line of a call that only says what a run would do says', () => {
  const removal = (...flags: string[]) => ({
    script: 'sandforge-clone',
    args: ['--remove', 'run.json', ...flags],
  });

  it('says a run that would leave records left none yet, and nothing of one that did', () => {
    const wouldLeave = /^read through, nothing written: the run it is of would leave records/;
    expect(readThroughWords(removal('--preview', '--json'), 3, {})).toMatch(wouldLeave);
    expect(readThroughWords(removal('--sweep-list'), 3, {})).toMatch(wouldLeave);
    expect(readThroughWords(removal('--yes'), 3, {})).toBeUndefined();
  });

  it('leaves done to the words of every call', () => {
    expect(readThroughWords(removal('--preview', '--json'), 0, {})).toBeUndefined();
  });

  it.each([
    [
      'an emptying',
      { script: 'sandforge-empty', args: ['--target', 'SB', '--objects', 'Account', '--dry-run'] },
      { action: 'empty', dryRun: true, wouldEnd: 'failure' },
    ],
    [
      'the undo of an emptying',
      { script: 'sandforge-empty', args: ['--target', 'SB', '--undo', 'em-1', '--dry-run'] },
      { runId: 'em-1', dryRun: true, preview: { runId: 'em-1', wouldEnd: 'failure' } },
    ],
    [
      'a rewind',
      { script: 'sandforge-checkpoint', args: ['rewind', '--org', 'SB', '--dry-run', '--json'] },
      { command: 'rewind', refusals: [], wouldEnd: 'failure' },
    ],
  ])(
    'says of %s nothing refuses that it would fail, and names no refusal',
    (_what, run, answer) => {
      const words = readThroughWords(run, 1, answer);

      expect(words).toMatch(/nothing refuses the run .* it would change nothing in the org/);
      expect(words).not.toContain('would be refused');
      // Refused besides, it is: a refusal is what an agent answers first.
      expect(readThroughWords(run, 1, { ...answer, ...REFUSALS })).toContain('would be refused');
    },
  );
});

describe('a dry run whose records would all fail', () => {
  const SEED = {
    script: 'sandforge-seed',
    args: ['--target', 'SB', '--object', 'Contract:3', '--dry-run', '--json'],
  };
  /** What a seed's dry run answers, of objects with these counts of records it would lose. */
  const seeded = (...failed: number[]) => ({
    dryRun: true,
    result: {
      status: 'failure',
      objectResults: failed.map((recordsFailed) => ({ recordsCreated: 0, recordsFailed })),
    },
  });
  /** What a clone's dry run answers, of a source it read but for these objects. */
  const cloned = (failedCount: number, ...failedReads: string[]) => ({
    dryRun: true,
    result: { status: 'failure', wouldInsertCount: 0, failedCount, failedReads },
  });

  it.each([
    ['a seed', SEED, seeded(3)],
    ['a seed one object of which plans no record', SEED, seeded(0, 3)],
    ['a clone', CLONE, cloned(2)],
  ])('is read through: %s', (_what, run, answer) => {
    expect(readThroughWords(run, 1, answer)).toMatch(
      /^read through, nothing written: the run it is of would fail/,
    );
  });

  it('is said refused of one the run would not begin either', () => {
    expect(readThroughWords(SEED, 1, { ...seeded(3), ...REFUSALS })).toContain('would be refused');
  });

  it.each([
    ['a seed that planned nothing, its template not holding', SEED, 1, seeded()],
    ['a seed that lost no record', SEED, 1, seeded(0)],
    ['a clone whose source was not read whole', CLONE, 1, cloned(2, 'Contact')],
    ['a clone that lost no record', CLONE, 1, cloned(0)],
    ['a dry run refused itself', SEED, 1, { ...seeded(3), refused: { code: 'USAGE' } }],
    ['a dry run stopped on an error', SEED, 1, { ...seeded(3), error: { code: 'FAILED' } }],
    ['a dry run stopped part way', SEED, 130, seeded(3)],
    [
      'the seed itself, every record refused',
      { ...SEED, args: ['--target', 'SB', '--object', 'Contract:3', '--json'] },
      1,
      { ...seeded(3), dryRun: false },
    ],
  ])('is not said of %s', (_what, run, code, answer) => {
    expect(readThroughWords(run, code, answer)).toBeUndefined();
  });
});
