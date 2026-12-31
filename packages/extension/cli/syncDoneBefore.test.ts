import { describe, expect, it } from 'vitest';
import type { SyncExecutionResult } from '@sandforge/shared';
import { typedWord } from './invocation.js';
import { failureAnswer } from './jsonFailure.js';
import { readRunSummary, runOfSummary } from './sandforge-sync.js';
import { syncCreatedJson, syncStoppedLines } from './syncDoneBefore.js';
import { memoryCreations } from './syncRecorders.js';

const ACCOUNT = '001000000000001AAA';
const RUN_FILE = '/home/ci/sync-runs/r1.ndjson';
const RUN = {
  source: 'SRC',
  target: 'DEV',
  targetOrgId: '00D000000000002AAA',
  startedAt: '2026-12-30T08:00:00.000Z',
  finishedAt: '2026-12-30T08:01:00.000Z',
  matchFields: {},
};

/** What a run that created an account keeps. */
function anAccount(changed = false) {
  const kept = memoryCreations('r1');
  kept.note('Account', [ACCOUNT]);
  if (changed) kept.changedAsItWrote?.('Account', [ACCOUNT]);
  return kept;
}

const answered = () =>
  failureAnswer({ tool: 'sandforge-sync', exitCode: 1, stderr: 'Limit exceeded.\n' });

describe('syncStoppedLines', () => {
  it('says nothing of a run whose file holds no line', () => {
    expect(
      syncStoppedLines(memoryCreations('r0'), { ...RUN, runFile: undefined }, undefined),
    ).toEqual([]);
    expect(answered()).toEqual({
      tool: 'sandforge-sync',
      exitCode: 1,
      refused: { code: 'FAILED', message: 'Limit exceeded.' },
    });
  });

  it('says each object’s counts, then what takes back what was written, and its answer is what --remove reads', () => {
    const result = {
      status: 'failure',
      objectResults: [
        { objectApiName: 'Account', processed: 1, success: 1, failed: 0, skipped: 0 },
        { objectApiName: 'Contact', processed: 2, success: 0, failed: 2, skipped: 0 },
      ],
    } as unknown as SyncExecutionResult;

    expect(syncStoppedLines(anAccount(), { ...RUN, runFile: RUN_FILE }, result)).toEqual([
      '  Account: 1 processed, 1 succeeded, 0 failed, 0 skipped',
      '  Contact: 2 processed, 0 succeeded, 2 failed, 0 skipped',
      `the run stopped on an error; what it created is kept in ${RUN_FILE}, and ` +
        `--remove ${typedWord(RUN_FILE)} deletes it, and gives back what it wrote over`,
    ]);

    const read = readRunSummary(JSON.stringify(answered()));
    expect('summary' in read && runOfSummary(read.summary)).toMatchObject({
      runId: 'r1',
      targetOrgId: 'DEV',
      created: [{ objectApiName: 'Account', ids: [ACCOUNT] }],
    });
  });
});

describe('syncCreatedJson', () => {
  it('names what the run created, its file and the keys it matched on, and nothing it did not do', () => {
    const matchFields = { Account: 'Ext__c' };

    expect(syncCreatedJson(anAccount(), { runFile: RUN_FILE, matchFields })).toMatchObject({
      runId: 'r1',
      runFile: RUN_FILE,
      matchFields,
      objects: [{ objectApiName: 'Account', ids: [ACCOUNT] }],
    });
    const without = syncCreatedJson(anAccount(), { matchFields });
    for (const key of [
      'runFile',
      'changedAsItWrote',
      'overwritten',
      'deleted',
      'notComingBack',
      'wentAlong',
      'relationsKept',
    ]) {
      expect(without).not.toHaveProperty(key);
    }
  });

  it('names those someone had changed before it wrote to them again, which its removal keeps too', () => {
    const changedBefore = [
      {
        objectApiName: 'Account',
        records: 1,
        by: [],
        before: [{ id: ACCOUNT, at: '2026-12-30T08:00:30.000Z', by: '005000000000002AAA' }],
      },
    ];
    const kept = anAccount();
    for (const found of changedBefore) kept.changedBefore?.(found);
    expect(syncStoppedLines(kept, { ...RUN, runFile: RUN_FILE }, undefined)).toHaveLength(1);
    const read = readRunSummary(JSON.stringify(answered()));
    expect('summary' in read && runOfSummary(read.summary)).toMatchObject({ changedBefore });
    expect(syncCreatedJson(anAccount(), { matchFields: {} })).not.toHaveProperty('changedBefore');
  });

  it('names what the org deleted along with what the run deleted, which its removal says comes back', () => {
    const wentAlong = [
      { objectApiName: 'Task', rows: [{ id: '00T000000000001AAA', under: ACCOUNT }] },
    ];
    const kept = anAccount();
    kept.deleted?.('Account', [ACCOUNT]);
    kept.wentAlong?.('Task', wentAlong[0].rows);

    expect(syncStoppedLines(kept, { ...RUN, runFile: RUN_FILE }, undefined)).toHaveLength(1);
    const read = readRunSummary(JSON.stringify(answered()));
    expect('summary' in read && runOfSummary(read.summary)).toMatchObject({ wentAlong });
  });

  it('names the records someone changed as it wrote, which its removal keeps', () => {
    expect(
      syncStoppedLines(anAccount(true), { ...RUN, runFile: RUN_FILE }, undefined),
    ).toHaveLength(1);
    const read = readRunSummary(JSON.stringify(answered()));
    expect('summary' in read && runOfSummary(read.summary)).toMatchObject({
      changedAsItWrote: [ACCOUNT],
    });
  });
});
