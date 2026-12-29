import { describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';

import { ORG_REACTION_MOST } from '../src/modules/audit/orgReaction.js';
import { commandOf, typedWord } from './invocation.js';
import {
  observePartOf,
  orgReactionJson,
  orgReactionSaid,
  overBudgetOf,
  readOrgReaction,
  seedRunForReaction,
  sweepListLater,
} from './orgReactionCli.js';

/** A connection that fails the test if anything is sent through it. */
function silent(): Connection {
  const sent = vi.fn(() => {
    throw new Error('nothing is sent');
  });
  return { query: sent, request: sent, describe: sent, describeGlobal: sent } as never;
}

describe('observePartOf', () => {
  it('prices the read at its budget for a run that writes, and nothing for one that does not', () => {
    expect(observePartOf(true)).toEqual({ observe: ORG_REACTION_MOST });
    expect(observePartOf(false)).toEqual({});
  });
});

describe('overBudgetOf', () => {
  it('says what the org has left only when the gate let the run through without the read', () => {
    expect(overBudgetOf({ verdict: 'near', observeSkipped: true, remaining: 12 })).toEqual({
      overBudget: { remaining: 12 },
    });
    expect(overBudgetOf({ verdict: 'fits', remaining: 9_000 })).toEqual({});
    expect(overBudgetOf({ verdict: 'unread' })).toEqual({});
  });
});

describe('seedRunForReaction', () => {
  const known = {
    runId: 'seed-1',
    startedAt: '2026-11-20T08:00:00.000Z',
    objectResults: [
      { objectApiName: 'Account', createdIds: ['a1', 'a2', 'a3'] },
      { objectApiName: 'Contact', createdIds: ['c1'] },
      { objectApiName: 'Case', createdIds: [] },
    ],
  };

  it('adds to what the file holds each record the run saw created that the file does not', () => {
    const kept = {
      runId: 'seed-1',
      startedAt: '2026-11-20T08:00:00.000Z',
      created: [{ objectApiName: 'Account', ids: ['a1', 'a2'] }],
      firstWrittenAt: '2026-11-20T08:00:01.000Z',
    } as never;

    expect(seedRunForReaction(kept, known)).toEqual({
      runId: 'seed-1',
      startedAt: '2026-11-20T08:00:00.000Z',
      created: [
        { objectApiName: 'Account', ids: ['a1', 'a2', 'a3'] },
        { objectApiName: 'Contact', ids: ['c1'] },
      ],
      firstWrittenAt: '2026-11-20T08:00:01.000Z',
    });
  });

  it('goes by what the run saw created when it kept no file', () => {
    expect(seedRunForReaction(undefined, known).created).toEqual([
      { objectApiName: 'Account', ids: ['a1', 'a2', 'a3'] },
      { objectApiName: 'Contact', ids: ['c1'] },
    ]);
  });
});

describe('readOrgReaction', () => {
  it('sends nothing for a run Ctrl-C stopped, or one its gate let through without the read', async () => {
    const ask = {
      conn: silent(),
      context: 'sandforge seed',
      runUserId: '005000000000001AAA',
      inputOf: async () => {
        throw new Error('no input is read');
      },
    };

    expect(await readOrgReaction({ ...ask, interrupted: true })).toMatchObject({
      notObserved: 'stopped',
      requests: 0,
    });
    expect(await readOrgReaction({ ...ask, overBudget: { remaining: 7 } })).toMatchObject({
      notObserved: 'apiBudget',
      requests: 0,
    });
  });
});

describe('what a run says of the read', () => {
  it('names the --sweep-list line of the run’s removal that counts later what jobs still make', () => {
    const file = '/runs/seed run.ndjson';

    expect(sweepListLater('seed', file, 'TGT')).toBe(
      `${commandOf('seed')} --remove ${typedWord(file)} --target TGT --sweep-list`,
    );
    expect(sweepListLater('clone', undefined, 'TGT')).toContain('--remove <its --json summary>');
  });

  it('says nothing, and gives nothing in --json, for a run that did not read', () => {
    expect(orgReactionSaid(undefined, 'sync', undefined, 'TGT')).toEqual([]);
    expect(orgReactionJson(undefined)).toEqual({});
  });

  it('says the read after a blank line, and gives it under orgReaction', () => {
    const reaction = {
      readAfterMs: 0,
      made: [],
      late: [],
      untied: [],
      handWork: [],
      jobs: [],
      looked: 0,
      notLooked: 0,
      unread: [],
      requests: 0,
      notObserved: 'noUser' as const,
      reason: 'the user the run wrote as is not known',
    };

    expect(orgReactionSaid(reaction, 'seed', undefined, 'TGT')).toEqual([
      '',
      'after the run: not observed: the user the run wrote as is not known',
    ]);
    expect(orgReactionJson(reaction)).toEqual({ orgReaction: reaction });
  });
});
