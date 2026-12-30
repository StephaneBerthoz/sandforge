import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(actual.loadOrg), makeConn: vi.fn(actual.makeConn) };
});
const readAutomation = vi.hoisted(() => vi.fn());
vi.mock('./sandforge-clone.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({ read: readAutomation }),
}));

import { loadOrg, makeConn } from './sfSession.js';
import { main } from './sandforge-autopilot';
import { fitConnection, fitOrg, lookupField } from '../src/test/fitOrg';
import { describeOf, type LargeOrgRow } from '../src/test/largeOrg';

/*
 * Accounts and contacts that point at each other, the source requiring
 * neither lookup and the target taking no account without its contact: a run
 * wrote the accounts first, and the target refused every one of them. Where it
 * takes no contact without its account either, no order writes both.
 */

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ROWS: Record<string, LargeOrgRow[]> = {
  Account: [
    { Id: id('001', 1), Name: 'One', Primary_Contact__c: id('003', 1) },
    { Id: id('001', 2), Name: 'Two', Primary_Contact__c: id('003', 2) },
  ],
  Contact: [
    { Id: id('003', 1), Name: 'Of One', AccountId: id('001', 1) },
    { Id: id('003', 2), Name: 'Of Two', AccountId: id('001', 2) },
  ],
};

const argv = (...rest: string[]) =>
  ['node', 'sandforge-autopilot.ts', '--source', 'SRC', '--target', 'TGT'].concat(
    ['--object', 'Account', '--object', 'Contact'],
    rest,
  );

/** The lookup of each object at the other. */
const LOOKUPS: Readonly<Record<string, { field: string; at: string }>> = {
  Account: { field: 'Primary_Contact__c', at: 'Contact' },
  Contact: { field: 'AccountId', at: 'Account' },
};

/**
 * The two orgs, the target taking no record of the objects `requiredOf` names
 * without its lookup; what it took is given back, in the order it took it.
 */
function orgs(requiredOf: readonly string[]): string[] {
  const inTarget = fitOrg({});
  for (const [name, { field: lookup, at }] of Object.entries(LOOKUPS)) {
    const object = inTarget.objects.get(name);
    if (!object) continue;
    object.fields = [
      ...object.fields.filter((field) => field.name !== lookup),
      lookupField(lookup, [at], requiredOf.includes(name)),
    ];
  }
  const source = fitConnection(fitOrg(ROWS));
  const target = fitConnection(inTarget);
  const written: string[] = [];
  const targetConn = {
    ...target.conn,
    query: async (soql: string) =>
      soql.includes('FROM Organization')
        ? { records: [{ Id: '00D000000000001AAA', IsSandbox: true }], totalSize: 1, done: true }
        : target.conn.query(soql),
    request: vi.fn(async () => ({
      DataStorageMB: { Max: 200, Remaining: 150 },
      DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
    })),
    sobject: (name: string) => ({
      describe: async () => describeOf(inTarget, name),
      create: async (records: Array<Record<string, unknown>>) =>
        records.map((record) => {
          const { field } = LOOKUPS[name];
          if (requiredOf.includes(name) && !record[field]) {
            const missing = `Required fields are missing: [${field}]`;
            return {
              success: false,
              errors: [
                {
                  statusCode: 'REQUIRED_FIELD_MISSING',
                  message: missing,
                  fields: [field],
                },
              ],
            };
          }
          written.push(name);
          return { id: id('zzz', written.length), success: true, errors: [] };
        }),
      update: async (records: Array<{ Id: string }>) =>
        records.map((record) => ({ id: record.Id, success: true, errors: [] })),
    }),
  };
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  }));
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? source.conn : targetConn) as never,
  );
  return written;
}

describe('sandforge-autopilot — the order of objects that point at each other', () => {
  let out: string[];

  beforeEach(() => {
    out = [];
    const keep = (chunk: unknown): boolean => {
      out.push(String(chunk));
      return true;
    };
    vi.spyOn(process.stdout, 'write').mockImplementation(keep);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    readAutomation.mockReset();
    readAutomation.mockResolvedValue({
      objectsRead: ['Account', 'Contact'],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 4,
    });
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  /** The objects of the wave the plan prints, in its order. */
  const waveShown = (): string[] =>
    (/^ {2}wave 1: (.+)$/m.exec(out.join(''))?.[1] ?? '').split(', ');

  it.each([
    ['alone requires a lookup', ['Account'], ['Contact', 'Account']],
    ['requires no more than the source', [], ['Account', 'Contact']],
  ])(
    'is the one the plan shows and the run writes, when the target %s',
    async (_, required, order) => {
      const written = orgs(required);

      await main(argv());

      expect(waveShown()).toEqual(order);
      expect([...new Set(written)]).toEqual(order);
      // Every record is in, none refused for the lookup it was sent without.
      expect(written).toHaveLength(4);
      expect(out.join('')).toContain('status:  success');
    },
  );

  it('says before the run that no record goes in where the target requires the lookup both ways', async () => {
    const written = orgs(['Account', 'Contact']);

    await main(argv('--dry-run'));

    const said = out.join('');
    expect(said).toContain('Account.Primary_Contact__c (reference): ');
    expect(said).toContain('no order writes both');
    expect(said).toContain(
      'left out for them: up to 2 Account records; up to 2 Contact records naming Account',
    );
    expect(process.exitCode).toBe(1);

    // As its run ends.
    out.length = 0;
    await main(argv());

    expect(written).toEqual([]);
    expect(out.join('')).toContain('status:  failure');
    expect(process.exitCode).toBe(1);
  });
});
