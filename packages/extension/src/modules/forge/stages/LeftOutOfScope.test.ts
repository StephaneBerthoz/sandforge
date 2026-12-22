import { describe, it, expect, vi } from 'vitest';
import type { LeftOutRows } from '../ScopedSoqlBuilder.js';
import {
  leftOutForAParent,
  leftOutUnderItself,
  type LeftOutInput,
  type UnderItselfInput,
} from './LeftOutOfScope.js';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn, error: vi.fn(), debug: vi.fn() },
}));

/** What the read of an account's relations leaves out: those at another account. */
const leftOut: LeftOutRows = {
  under: [{ field: 'ContactId', ids: new Set(['003A', '003B']) }],
  held: [{ field: 'AccountId', ids: new Set(['001A']), objects: ['Account'] }],
  catalog: [],
};

const note = (overrides: Partial<LeftOutInput> = {}) =>
  leftOutForAParent({
    objectApiName: 'AccountContactRelation',
    leftOut,
    records: [],
    count: async () => 1,
    ...overrides,
  });

describe('leftOutForAParent', () => {
  it('counts the records under those cloned whose other parent is outside, and names the way to have them', async () => {
    const asked: string[] = [];
    const said = await note({
      filter: 'IsActive = true',
      count: async (soql) => {
        asked.push(soql);
        return 1;
      },
    });

    expect(asked).toEqual([
      "SELECT COUNT() FROM AccountContactRelation WHERE (ContactId IN ('003A', '003B')) " +
        "AND (AccountId NOT IN ('001A')) AND (IsActive = true)",
    ]);
    expect(said).toMatchObject({ stage: 'scope', failedCount: 0 });
    expect(said?.samples).toEqual([
      {
        recordSummary: 'AccountContactRelation: 1 left out',
        messages: [
          '1 AccountContactRelation record under the records cloned was left out: it names, in ' +
            'AccountId, a record outside the clone, which it cannot be written without. A clone ' +
            'that starts from that Account record brings it.',
        ],
      },
    ]);
  });

  it('does not count a record the run holds all the same', async () => {
    const records = [{ Id: '07k1', ContactId: '003A', AccountId: '001B' }];

    expect(await note({ records })).toBeUndefined();
    expect((await note({ records, count: async () => 3 }))?.samples[0].recordSummary).toBe(
      'AccountContactRelation: 2 left out',
    );
  });

  it('adds up what several statements count under one lookup, and says "at least" under several', async () => {
    // More contacts than one query URI holds.
    const many = new Set(
      Array.from({ length: 1300 }, (_, i) => `003${String(i).padStart(15, '0')}`),
    );
    const one = await note({
      leftOut: { ...leftOut, under: [{ field: 'ContactId', ids: many }] },
      count: async () => 2,
    });
    expect(one?.samples[0].recordSummary).toBe('AccountContactRelation: 6 left out');

    const several = await note({
      leftOut: {
        ...leftOut,
        under: [
          { field: 'ContactId', ids: many },
          { field: 'Second__c', ids: many },
        ],
      },
      count: async () => 2,
    });
    expect(several?.samples[0].recordSummary).toBe('AccountContactRelation: at least 2 left out');
  });

  it('asks nothing when the read leaves nothing out, and logs a count the org refuses', async () => {
    const count = vi.fn(async () => {
      throw new Error('QUERY_TIMEOUT');
    });

    expect(await note({ leftOut: undefined, count })).toBeUndefined();
    expect(count).not.toHaveBeenCalled();
    expect(await note({ count })).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('QUERY_TIMEOUT'));
  });
});

describe('leftOutUnderItself', () => {
  const said = async (overrides: Partial<UnderItselfInput> = {}) =>
    leftOutUnderItself({
      objectApiName: 'Case',
      field: 'ParentId',
      records: [{ Id: '500A' }, { Id: '500B', ParentId: '500A' }],
      count: async () => 3,
      isRoot: true,
      ...overrides,
    });

  it('counts the records under those cloned, but the ones the clone holds', async () => {
    const asked: string[] = [];
    const note = await said({
      filter: 'IsClosed = false',
      count: async (soql) => {
        asked.push(soql);
        return 3;
      },
    });

    expect(asked).toEqual([
      "SELECT COUNT() FROM Case WHERE (ParentId IN ('500A', '500B')) AND (IsClosed = false)",
    ]);
    expect(note?.samples).toEqual([
      {
        recordSummary: 'Case: 2 left out under ParentId',
        messages: [
          '2 Case records under those cloned were left out: each names one of them in ParentId, ' +
            'and a clone does not go down a lookup of an object at itself. A query that chooses ' +
            'those Case records as well brings them, each under its parent.',
        ],
      },
    ]);
  });

  it('says nothing when none is left out, when none was cloned, or when the org refuses the count', async () => {
    const refused = vi.fn(async () => {
      throw new Error('QUERY_TIMEOUT');
    });

    expect(await said({ count: async () => 1 })).toBeUndefined();
    expect(await said({ records: [] })).toBeUndefined();
    expect(await said({ count: refused })).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('(ParentId) could not be counted'));
  });

  it('asks ten counts at most, and says "at least" past them', async () => {
    const records = Array.from({ length: 8000 }, (_, i) => ({
      Id: `500${String(i).padStart(15, '0')}`,
    }));
    const count = vi.fn(async () => 1);

    const note = await said({ records, count });

    expect(count).toHaveBeenCalledTimes(10);
    expect(note?.samples[0].recordSummary).toBe('Case: at least 10 left out under ParentId');
  });
});
