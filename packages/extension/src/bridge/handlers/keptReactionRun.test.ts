import { describe, expect, it, vi } from 'vitest';
import type { ForgeExecutionResult } from '@sandforge/shared';

import type { SyncRunKept } from '../../modules/sync/SyncRunCreations.js';
import {
  REACTION_NOT_KEPT,
  REACTION_RUNNING,
  cloneReactionRun,
  keptReactionRun,
} from './keptReactionRun.js';

const ACCOUNT = '001000000000001AAA';
const USER = '005000000000007AAA';
const AT = '2026-09-20T10:02:00.000Z';

const run = (over: Partial<SyncRunKept> = {}): SyncRunKept =>
  ({
    runId: 'run-1',
    targetOrgId: 'org-dev',
    runUserId: USER,
    created: [{ objectApiName: 'Account', ids: [ACCOUNT] }],
    end: { at: AT, status: 'success' },
    ...over,
  }) as SyncRunKept;

describe('keptReactionRun', () => {
  const inputOf = vi.fn();

  it('names the run’s org and user, and reads nothing itself', () => {
    expect(keptReactionRun(run(), inputOf)).toMatchObject({
      targetOrgId: 'org-dev',
      runUserId: USER,
      takenBack: false,
      callsOpen: false,
    });
    expect(inputOf).not.toHaveBeenCalled();
  });

  it('takes a run that only wrote over records, and refuses one that only deleted', () => {
    const over = [{ objectApiName: 'Account', ids: [ACCOUNT], backup: 'b-1' }];
    expect(keptReactionRun(run({ created: [], overwritten: over }), inputOf)).toHaveProperty(
      'inputOf',
    );
    expect(keptReactionRun(run({ created: [] }), inputOf)).toHaveProperty(
      'code',
      'NOTHING_WRITTEN',
    );
  });

  it('says a call whose answer never came, a job left unanswered, and a removal', () => {
    const broken = [{ objectApiName: 'Contact', rows: 200, at: AT }];
    expect(
      keptReactionRun(run({ brokenCalls: broken } as Partial<SyncRunKept>), inputOf),
    ).toHaveProperty('callsOpen', true);
    const jobs = [{ objectApiName: 'Contact', rows: 200, job: '750000000000001AAA' }];
    expect(keptReactionRun(run({ jobs } as Partial<SyncRunKept>), inputOf)).toHaveProperty(
      'callsOpen',
      true,
    );
    const undo = { removedAt: AT, deleted: 1, alreadyGone: 0, kept: 0, refused: 0 };
    expect(keptReactionRun(run({ removal: { undo } }), inputOf)).toHaveProperty('takenBack', true);
  });
});

describe('cloneReactionRun', () => {
  const entry = {
    forgeId: 'forge-1',
    targetOrgId: 'org-dev',
    runUserId: USER,
    journalId: 'journal-1',
    idRemapCreated: { Account: ['src-1'] },
  } as unknown as ForgeExecutionResult;
  const kept = { writing: () => false, callsOpen: () => 0, inputOf: vi.fn() };

  it('refuses a clone the history lost, or recorded before it kept what it created', () => {
    expect(cloneReactionRun(undefined, kept)).toBe(REACTION_NOT_KEPT);
    expect(cloneReactionRun({ ...entry, idRemapCreated: undefined }, kept)).toBe(REACTION_NOT_KEPT);
  });

  it('refuses one whose journal a part still writes', () => {
    expect(cloneReactionRun(entry, { ...kept, writing: () => true })).toBe(REACTION_RUNNING);
  });

  it('says the calls its journal names, and a journal gone names none', () => {
    expect(cloneReactionRun(entry, { ...kept, callsOpen: () => 2 })).toHaveProperty(
      'callsOpen',
      true,
    );
    const gone = (): number => {
      throw new Error('no such file');
    };
    expect(cloneReactionRun(entry, { ...kept, callsOpen: gone })).toHaveProperty(
      'callsOpen',
      false,
    );
  });

  it('fails the read of a clone whose ids are gone, in the words that say so', async () => {
    const run = cloneReactionRun(entry, {
      ...kept,
      inputOf: async () => ({ gone: 'the journal that held its ids is gone' }),
    });
    if ('refused' in run) throw new Error(run.refused);
    await expect(run.inputOf({} as never, {} as never)).rejects.toThrow('held its ids is gone');
  });
});
