import { describe, expect, it } from 'vitest';
import { failureAnswer } from './jsonFailure.js';
import { seedStoppedLines } from './seedDoneBefore.js';

const RUN = {
  target: 'DEV',
  targetOrgId: undefined,
  seed: 7,
  startedAt: '2026-12-30T08:00:00.000Z',
  finishedAt: '2026-12-30T08:01:00.000Z',
  runFile: '/home/ci/seed-runs/r1.ndjson',
};

describe('seedStoppedLines', () => {
  it('says each object’s records, then what deletes them, and leaves them to the failure’s answer', () => {
    const created = [
      { objectApiName: 'Account', ids: ['001000000000001AAA', '001000000000002AAA'] },
      { objectApiName: 'Contact', ids: ['003000000000001AAA'] },
    ];

    const changedAsItWrote = ['003000000000001AAA'];
    expect(seedStoppedLines('r1', { ...RUN, changedAsItWrote }, created)).toEqual([
      '  Account: 2 created',
      '  Contact: 1 created',
      `the seed stopped on an error; what it created is kept in ${RUN.runFile}, and ` +
        `--remove ${RUN.runFile} deletes it`,
    ]);
    const answer = failureAnswer({ tool: 'sandforge-seed', exitCode: 1, stderr: 'no room\n' });
    expect(answer).toMatchObject({
      seed: 7,
      dryRun: false,
      runFile: RUN.runFile,
      changedAsItWrote,
      result: { operationId: 'r1', status: 'failure', totalRecordsCreated: 3 },
    });
    expect(answer).not.toHaveProperty('targetOrgId');
  });
});
