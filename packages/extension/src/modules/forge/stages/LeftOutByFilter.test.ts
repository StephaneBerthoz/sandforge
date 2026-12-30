import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ForgeGraph } from '@sandforge/shared';
import { selectRows, type FakeRow } from '../../../test/fakeSoql.js';
import type { ExecutionObjectError, ReadOptions } from '../ForgeExecutor.js';
import { RecordScopeCache } from '../RecordScopeCache.js';
import { ScopedSoqlBuilder } from '../ScopedSoqlBuilder.js';
import { sayWhatFiltersLeftOut } from './LeftOutByFilter.js';
import type { RowsRead } from './LeftOutOfScope.js';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn, error: vi.fn(), debug: vi.fn() },
}));

beforeEach(() => warn.mockClear());

/** The cases of an account: three open and two closed, and a closed one of another account. */
const CASES: FakeRow[] = [
  ...['1', '2', '3'].map((n) => ({ Id: `500${n}`, AccountId: '001A', Status: 'Open' })),
  ...['4', '5'].map((n) => ({ Id: `500${n}`, AccountId: '001A', Status: 'Closed' })),
  { Id: '5006', AccountId: '001Z', Status: 'Closed' },
];

const lookup = (name: string, to: string) => ({
  name,
  queryable: true,
  createable: true,
  isReference: true,
  referenceTo: [to],
  nillable: true,
});

interface Over {
  filters?: Record<string, string>;
  rows?: FakeRow[];
  /** The ids of the accounts in scope; none of a clone of whole tables. */
  accounts?: string[] | null;
  contacts?: string[];
  failed?: string[];
  archived?: boolean;
  count?: () => Promise<number>;
}

async function said({
  filters = { Case: "Status = 'Open'" },
  rows = CASES,
  accounts = ['001A'],
  contacts = [],
  failed = [],
  archived = false,
  count,
}: Over = {}) {
  const errors: ExecutionObjectError[] = [];
  const asked: { soql: string; options?: ReadOptions }[] = [];
  const cache = accounts && new RecordScopeCache();
  if (accounts) cache?.addRead('Account', accounts);
  cache?.addRead('Contact', contacts);
  const id = { name: 'Id', queryable: true, createable: false, isReference: false };
  const run = {
    config: {
      isScoped: accounts !== null,
      excludedObjects: new Set(),
      referenceDataObjects: new Set(),
      fieldExclusions: {},
      referenceFallback: 'nullify',
      objectSoqlFilters: filters,
      ...(accounts ? { rootObjectApiName: 'Account', rootRecordId: '001A' } : {}),
    },
    sourceOrgId: 'src',
    graph: {
      nodes: ['Account', 'Contact', 'Case'].map((objectApiName) => ({
        objectApiName,
        included: true,
      })),
      edges: [
        { sourceObject: 'Account', targetObject: 'Case' },
        { sourceObject: 'Contact', targetObject: 'Case' },
      ],
    } as ForgeGraph,
    preread: new Map(
      ['Account', 'Contact', 'Case'].map((object) => [
        object,
        {
          fieldInfos:
            object === 'Case'
              ? [id, lookup('AccountId', 'Account'), lookup('ContactId', 'Contact')]
              : [id],
          records: [],
        },
      ]),
    ),
    failedObjects: new Set(failed),
    notCreatable: new Set(),
    readObjects: new Set(['Account', 'Contact', 'Case']),
    scopedBuilder: accounts ? new ScopedSoqlBuilder() : null,
    scopeCache: cache,
    errors,
  } as unknown as RowsRead;
  await sayWhatFiltersLeftOut(
    run,
    {
      countRecords: async (_org, soql, options) => {
        asked.push({ soql, ...(options ? { options } : {}) });
        if (count) return count();
        // The reader of the fake org takes no statement without a WHERE.
        return soql.includes(' WHERE ') ? selectRows({ Case: rows }, soql).length : rows.length;
      },
    },
    () => archived,
  );
  return { errors, asked, words: errors.flatMap(({ samples }) => samples[0].messages) };
}

describe('the records the filter on an object leaves out', () => {
  it('are counted among those under the records cloned, and said with the way to have them', async () => {
    const { errors, words } = await said();

    expect(words).toEqual([
      '2 Case records under the records cloned were left out by the filter on Case. A clone ' +
        'without that filter reads them.',
    ]);
    expect(errors[0]).toMatchObject({ objectApiName: 'Case', stage: 'scope', failedCount: 0 });
    expect(errors[0].samples[0].recordSummary).toBe('Case: 2 left out by its filter');
  });

  it('are counted once each when they are under two of the records cloned', async () => {
    const rows = CASES.map((row) => ({ ...row, ContactId: '003A' }));

    // The case of the other account is one of the contact's.
    expect((await said({ rows, contacts: ['003A'] })).words).toEqual([
      expect.stringMatching(/^3 Case records under/),
    ]);
  });

  it('are counted among the whole table of a clone of whole tables', async () => {
    const { words, asked } = await said({ accounts: null });

    expect(words).toEqual([
      '3 Case records were left out by the filter on Case. A clone without that filter reads them.',
    ]);
    expect(asked.map(({ soql }) => soql)).toEqual([
      'SELECT COUNT() FROM Case',
      "SELECT COUNT() FROM Case WHERE (Status = 'Open')",
    ]);
  });

  it('are counted with the archived rows, but the deleted ones, where the run reads those', async () => {
    const { asked } = await said({ accounts: null, archived: true });

    expect(asked).toEqual([
      { soql: 'SELECT COUNT() FROM Case WHERE IsDeleted = false', options: { all: true } },
      {
        soql: "SELECT COUNT() FROM Case WHERE (Status = 'Open') AND IsDeleted = false",
        options: { all: true },
      },
    ]);
  });

  it('are "at least" past the most counts asked, and as many as under one lookup when under two', async () => {
    const accounts = Array.from({ length: 30_000 }, (_, i) => `001${i}`.padEnd(18, 'A'));
    let asked = 0;
    // One left out by each statement.
    const count = async () => (asked++ % 2 === 0 ? 3 : 2);

    expect((await said({ accounts, count })).words).toEqual([
      expect.stringMatching(/^At least 1 Case record under/),
    ]);
    expect(asked).toBe(50);
  });

  it('says it could not count them, and that any there is was left out', async () => {
    const { words } = await said({
      count: async () => {
        throw new Error('timed out');
      },
    });

    expect(words).toEqual([
      'The Case records under the records cloned that the filter on Case leaves out could not be ' +
        'counted: any there is was left out. A clone without that filter reads them.',
    ]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('timed out'));
  });

  it('are nothing without a filter, for a filter that keeps every row, of the roots or of an object that failed', async () => {
    expect((await said({ filters: {} })).asked).toEqual([]);
    expect((await said({ filters: { Case: 'AccountId != null' } })).errors).toEqual([]);
    expect((await said({ filters: { Account: "Name = 'Acme'" } })).asked).toEqual([]);
    expect((await said({ failed: ['Case'] })).asked).toEqual([]);
    expect((await said({ accounts: [] })).asked).toEqual([]);
  });
});
