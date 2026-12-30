import { describe, it, expect, vi } from 'vitest';
import { runNoteWords } from '@sandforge/shared';
import { MAX_STATEMENT_URI_CHARS, uriLength } from '../../../core/common/wideRead.js';
import { selectRows, type FakeRow } from '../../../test/fakeSoql.js';
import { RecordScopeCache } from '../RecordScopeCache.js';
import type { LeftOutRows } from '../ScopedSoqlBuilder.js';
import {
  leftOutForAParent,
  leftOutUnderItself,
  noteWhatFiltersKeepOut,
  type LeftOutInput,
  type RowsRead,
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

  it('names the filter that may keep the record outside, and counts every row where the clone holds none', async () => {
    const asked: string[] = [];
    const none: LeftOutRows = {
      ...leftOut,
      held: [{ field: 'AccountId', ids: new Set(), objects: ['Account'] }],
    };
    const filtered = new Set(['Account', 'Case']);
    const said = await note({
      leftOut: none,
      filtered,
      count: async (soql) => {
        asked.push(soql);
        return 2;
      },
    });

    expect(asked).toEqual([
      "SELECT COUNT() FROM AccountContactRelation WHERE (ContactId IN ('003A', '003B')) " +
        'AND (AccountId != null)',
    ]);
    expect(said?.samples[0].messages[0]).toMatch(
      /Account records brings them\. The filter on Account may be what keeps those records out\.$/,
    );
    const one = await note({ filtered });
    expect(one?.samples[0].messages[0]).toMatch(/may be what keeps that record out\.$/);
    const uncounted = await note({ filtered, count: () => Promise.reject(new Error('refused')) });
    expect(uncounted?.samples[0].messages[0]).toMatch(/may be what keeps those records out\.$/);
  });

  it('says that a record which can name a user comes for one when the clone keeps the same owners', async () => {
    const contacts = { field: 'MemberId', ids: new Set(['003A']), objects: ['Contact'] };
    const members: LeftOutRows = {
      under: [{ field: 'ParentId', ids: new Set(['500A']) }],
      held: [{ ...contacts, namesUsersToo: true }],
      catalog: [],
    };
    const way = 'One that names a user comes when the clone keeps the same owners (--owners same).';

    const counted = await note({ objectApiName: 'CaseTeamMember', leftOut: members });
    const refused = await note({
      objectApiName: 'CaseTeamMember',
      leftOut: members,
      count: async () => Promise.reject(new Error('QUERY_TIMEOUT')),
    });

    for (const said of [counted, refused]) {
      expect(said?.samples[0].messages[0]).toContain(way);
    }
    // The page says each of them in its own language.
    expect(
      [counted, refused].map((said) =>
        runNoteWords(said?.samples[0].messages[0] ?? '')?.words.map(({ key }) => key),
      ),
    ).toEqual([
      ['runNotes.forge.leftOut.underAParent', 'runNotes.forge.leftOut.usersKept'],
      ['runNotes.forge.leftOut.uncounted', 'runNotes.forge.leftOut.usersKept'],
    ]);
    // Kept already, the ones left out name a contact: nothing of it is said.
    const kept = await note({
      objectApiName: 'CaseTeamMember',
      leftOut: { ...members, held: [contacts] },
    });
    expect(kept?.samples[0].messages[0]).not.toContain('--owners');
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

  it('asks nothing when the read leaves nothing out, and says it could not count when the org refuses', async () => {
    const count = vi.fn(async () => {
      throw new Error('QUERY_TIMEOUT');
    });

    expect(await note({ leftOut: undefined, count })).toBeUndefined();
    expect(count).not.toHaveBeenCalled();
    expect((await note({ count }))?.samples).toEqual([
      {
        recordSummary: 'AccountContactRelation: left out, not counted',
        messages: [
          'The AccountContactRelation records under the records cloned that name, in AccountId, ' +
            'a record outside the clone could not be counted: any such record was left out, as ' +
            'it cannot be written without it. A clone that starts from those Account records ' +
            'brings them.',
        ],
      },
    ]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('QUERY_TIMEOUT'));
  });
});

describe('leftOutForAParent, with more records in scope than a statement can name', () => {
  // An account with six hundred contacts: written out, their ids alone take
  // more than a query URI holds.
  const ACCOUNT = '001000000000001AAA';
  const OTHER_ACCOUNT = '001000000000002AAA';
  const contactIds = (n: number) =>
    Array.from({ length: n }, (_, i) => `003${String(i + 1).padStart(12, '0')}AAA`);
  const contacts = contactIds(600);
  const ofTheAccount = (ids: readonly string[]): LeftOutRows => ({
    under: [
      { field: 'AccountId', ids: new Set([ACCOUNT]) },
      { field: 'ContactId', ids: new Set(ids) },
    ],
    held: [
      { field: 'AccountId', ids: new Set([ACCOUNT]), objects: ['Account'] },
      { field: 'ContactId', ids: new Set(ids), objects: ['Contact'] },
    ],
    catalog: [],
  });
  const relation = (n: number, AccountId: string, ContactId: string): FakeRow => ({
    Id: `07k${String(n).padStart(12, '0')}AAA`,
    AccountId,
    ContactId,
  });
  const tables = {
    AccountContactRelation: [
      relation(1, ACCOUNT, contacts[0]),
      relation(2, ACCOUNT, contacts[599]),
      // A contact of the account's relation to another account.
      relation(3, OTHER_ACCOUNT, contacts[599]),
      // The account's relations to two contacts of another account.
      relation(4, ACCOUNT, '003000000009998AAA'),
      relation(5, ACCOUNT, '003000000009999AAA'),
      // Nothing of the clone's.
      relation(6, OTHER_ACCOUNT, '003000000009999AAA'),
    ],
  };
  const records = tables.AccountContactRelation.slice(0, 2);

  it('counts what it leaves out in statements that each fit a query URI', async () => {
    const asked: string[] = [];
    const said = await leftOutForAParent({
      objectApiName: 'AccountContactRelation',
      leftOut: ofTheAccount(contacts),
      records,
      count: async (soql) => {
        asked.push(soql);
        return selectRows(tables, soql).length;
      },
    });

    expect(said?.samples[0].recordSummary).toBe('AccountContactRelation: 3 left out');
    expect(asked.length).toBeGreaterThan(1);
    for (const soql of asked) expect(uriLength(soql)).toBeLessThanOrEqual(MAX_STATEMENT_URI_CHARS);
  });

  it('says it could not count, and asks nothing, when the counts would take too many requests', async () => {
    const count = vi.fn(async () => 0);

    const said = await leftOutForAParent({
      objectApiName: 'AccountContactRelation',
      leftOut: ofTheAccount(contactIds(20_000)),
      records,
      count,
    });

    expect(count).not.toHaveBeenCalled();
    expect(said?.samples[0].recordSummary).toBe('AccountContactRelation: left out, not counted');
  });
});

describe('leftOutUnderItself', () => {
  const said = async (overrides: Partial<UnderItselfInput> = {}) =>
    leftOutUnderItself({
      objectApiName: 'Case',
      field: 'ParentId',
      records: [{ Id: '500A' }, { Id: '500B', ParentId: '500A' }],
      reached: new Set(['500A', '500B']),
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

  it('says nothing when none is left out, or when none was cloned', async () => {
    expect(await said({ count: async () => 1 })).toBeUndefined();
    expect(await said({ records: [] })).toBeUndefined();
  });

  it('asks nothing of the records under one the clone only read because another names it', async () => {
    const count = vi.fn(async () => 3);

    expect(await said({ reached: new Set(), count })).toBeUndefined();
    expect(await said({ reached: undefined, count })).toBeUndefined();
    expect(count).not.toHaveBeenCalled();
  });

  it('says it could not count them when the org refuses the count, and how to have them', async () => {
    const refused = vi.fn(async () => {
      throw new Error('QUERY_TIMEOUT');
    });

    const note = await said({ count: refused });
    const child = await said({ count: refused, isRoot: false });

    expect(note).toMatchObject({ stage: 'scope', failedCount: 0 });
    expect(note?.samples).toEqual([
      {
        recordSummary: 'Case: left out under ParentId, not counted',
        messages: [
          'The Case records that name one of those cloned in ParentId could not be counted: any ' +
            'there is was left out, as a clone does not go down a lookup of an object at itself. ' +
            'A query that chooses them as well brings them, each under its parent.',
        ],
      },
    ]);
    expect(child?.samples[0].messages[0]).toMatch(/A clone that starts from them brings them\.$/);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('(ParentId) could not be counted'));
  });

  it('asks ten counts at most, and says "at least" past them', async () => {
    const records = Array.from({ length: 8000 }, (_, i) => ({
      Id: `500${String(i).padStart(15, '0')}`,
    }));
    const count = vi.fn(async () => 1);

    const note = await said({ records, count, reached: new Set(records.map((r) => r.Id)) });

    expect(count).toHaveBeenCalledTimes(10);
    expect(note?.samples[0].recordSummary).toBe('Case: at least 10 left out under ParentId');
  });
});

describe('noteWhatFiltersKeepOut', () => {
  /** The records noted as not written, of a run that filters contacts, accounts and regions. */
  const noted = (overrides: Partial<Record<keyof RowsRead, unknown>> = {}, config = {}) => {
    const scopeCache = new RecordScopeCache();
    scopeCache.add('Contact', ['003NAMED', '003READ']);
    scopeCache.add('Account', ['001OTHER']);
    scopeCache.add('Region__c', ['a0R1']);
    scopeCache.add('Case', ['500NAMED']);
    const why: Record<string, string | undefined> = {};
    noteWhatFiltersKeepOut({
      config: {
        rootObjectApiName: 'Account',
        referenceFallback: 'nullify',
        referenceDataObjects: new Set(['Region__c']),
        objectSoqlFilters: { Account: 'x', Contact: 'y', Region__c: 'z' },
        ...config,
      },
      scopeCache,
      failedObjects: new Set(),
      cappedObjects: new Set(),
      askedForRowsThatNeedThem: new Map([['Contact', new Set(['003ASKED'])]]),
      idsRead: new Set(['003READ']),
      notWritten: { noteOne: (id: string, reason?: string) => (why[id] = reason) },
      ...overrides,
    } as unknown as RowsRead);
    return why;
  };

  it('notes the records named or asked by id that a filter kept out, with the filter to change', () => {
    const why = 'the filter on Contact keeps it out of the clone.';
    expect(noted()).toEqual({ '003NAMED': why, '003ASKED': why });
  });

  it('notes none of an object that failed or that the cap on each object cut, where another reason holds', () => {
    expect(noted({ cappedObjects: new Set(['Contact']) })).toEqual({});
    expect(noted({ failedObjects: new Set(['Contact']) })).toEqual({});
  });

  it('notes none of a run that copies the parents its rows miss', () => {
    expect(noted({}, { expandOrphanParents: true })).toEqual({});
  });
});
