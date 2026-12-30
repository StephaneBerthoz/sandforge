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

  it('says a call whose answer never came, and a job left unanswered', () => {
    const broken = [{ objectApiName: 'Contact', rows: 200, at: AT }];
    expect(
      keptReactionRun(run({ brokenCalls: broken } as Partial<SyncRunKept>), inputOf),
    ).toHaveProperty('callsOpen', true);
    const jobs = [{ objectApiName: 'Contact', rows: 200, job: '750000000000001AAA' }];
    expect(keptReactionRun(run({ jobs } as Partial<SyncRunKept>), inputOf)).toHaveProperty(
      'callsOpen',
      true,
    );
  });

  it('tells its sweep how many rows of which object no answer came for', async () => {
    const input = { created: [], unansweredRows: undefined };
    const read = (over: object) => {
      const told = keptReactionRun(run(over), async () => input as never);
      if ('refused' in told) throw new Error(told.refused);
      return told.inputOf({} as never, {} as never);
    };
    expect(
      await read({ brokenCalls: [{ objectApiName: 'Event', rows: 5, at: AT }] }),
    ).toMatchObject({
      calledObjects: ['Event'],
      unansweredRows: [{ objectApiName: 'Event', rows: 5 }],
    });
    expect(await read({})).toEqual(input);
  });

  it('says a removal of it', () => {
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
  const kept = { writing: () => false, openCalls: () => [], inputOf: vi.fn() };
  const EVENTS = { objectApiName: 'Event', rows: 5 };

  it('refuses a clone the history lost, or recorded before it kept what it created', () => {
    expect(cloneReactionRun(undefined, kept)).toBe(REACTION_NOT_KEPT);
    expect(cloneReactionRun({ ...entry, idRemapCreated: undefined }, kept)).toBe(REACTION_NOT_KEPT);
  });

  it('refuses one whose journal a part still writes', () => {
    expect(cloneReactionRun(entry, { ...kept, writing: () => true })).toBe(REACTION_RUNNING);
  });

  it('says the calls its journal names, and a journal gone names none', () => {
    expect(cloneReactionRun(entry, { ...kept, openCalls: () => [EVENTS] })).toHaveProperty(
      'callsOpen',
      true,
    );
    const gone = (): never => {
      throw new Error('no such file');
    };
    expect(cloneReactionRun(entry, { ...kept, openCalls: gone })).toHaveProperty(
      'callsOpen',
      false,
    );
  });

  it('tells its sweep the rows its journal names no answer of, and those its entry does where there is no journal', async () => {
    const lost = { objectApiName: 'Lead', sourceIds: ['s1', 's2'], sample: [], error: 'cut' };
    const LEADS = { objectApiName: 'Lead', rows: 2 };
    // What the entry says of the call was so as the run ended.
    const read = async (over: object, openCalls: () => (typeof EVENTS)[]) => {
      const told = cloneReactionRun(
        { ...entry, mayHaveBeenWritten: [lost], ...over } as unknown as ForgeExecutionResult,
        { ...kept, openCalls, inputOf: async () => ({ unansweredRows: [LEADS] }) as never },
      );
      if ('refused' in told) throw new Error(told.refused);
      const input = await told.inputOf({} as never, {} as never);
      return [told.callsOpen, input.unansweredRows, input.calledObjects];
    };
    expect(await read({}, () => [EVENTS])).toEqual([true, [EVENTS], ['Event']]);
    // A resume settled it since: the journal names none.
    expect(await read({}, () => [])).toEqual([false, [], undefined]);
    expect(await read({ journalId: undefined }, () => [EVENTS])).toEqual([true, [LEADS], ['Lead']]);
  });

  it('fails the read of a clone whose ids are gone, in the words that say so', async () => {
    const run = cloneReactionRun(entry, {
      ...kept,
      inputOf: async () => ({ gone: 'the journal that held its ids is gone' }),
    });
    if ('refused' in run) throw new Error(run.refused);
    await expect(run.inputOf({} as never, {} as never)).rejects.toThrow(
      'the file of this machine that kept the ids of its records is gone',
    );
  });
});
