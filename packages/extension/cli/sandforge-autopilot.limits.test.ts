import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(actual.loadOrg), makeConn: vi.fn(actual.makeConn) };
});
// What the target's reader finds: the trigger's own refusal is its answer.
vi.mock('./sandforge-clone.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({
    read: async () => ({
      objectsRead: [],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 0,
    }),
  }),
}));

import { countingConnection, largeOrg } from '../src/test/largeOrg';
import { limitTriggerOrg } from '../src/test/limitTriggerOrg';
import { loadOrg, makeConn } from './sfSession.js';
import { main } from './sandforge-autopilot';

/** The command line, after the script's own two words. */
const argv = (...rest: string[]) => [
  'node',
  'sandforge-autopilot.ts',
  '--source',
  'SRC',
  '--target',
  'TGT',
  '--object',
  'Contact',
  '--compliance',
  'none',
  ...rest,
];

/**
 * A source of twenty accounts and their forty contacts, and a target whose
 * trigger passes a Salesforce limit on a call of more than twenty, `remaining`
 * of its daily requests left.
 */
function orgs(remaining: number) {
  const org = largeOrg({ customObjects: 0 });
  const source = countingConnection(org);
  const target = countingConnection(org);
  const triggered = limitTriggerOrg({ above: 20 });
  const limits = async () => ({
    DataStorageMB: { Max: 200, Remaining: 150 },
    DailyApiRequests: { Max: 15_000, Remaining: remaining },
    SingleEmail: { Max: 15, Remaining: 15 },
  });
  /** An update held to a date goes by the REST call that takes one, to the same trigger. */
  const rest = async (sent: { method?: string; body?: string } | string) => {
    if (typeof sent === 'string' || sent.method !== 'PATCH') return limits();
    const { records } = JSON.parse(sent.body ?? '') as {
      records: Array<{ attributes: { type: string }; id: string } & Record<string, unknown>>;
    };
    return triggered.connection
      .sobject(records[0].attributes.type)
      .update(records.map(({ attributes: _type, id: Id, ...values }) => ({ Id, ...values })));
  };
  const targetConn = {
    ...target.conn,
    query: async (soql: string) => {
      const own = triggered.written.filter(({ id }) => soql.includes(`'${id}'`));
      if (!soql.includes('FROM Organization') && own.length === 0) return target.conn.query(soql);
      // Of what the run wrote, what it wrote there.
      const records = soql.includes('FROM Organization')
        ? [{ Id: '00D000000000001AAA', IsSandbox: true }]
        : own.map(({ id: Id, row }) => ({ ...row, Id }));
      return { records, totalSize: records.length, done: true as const };
    },
    request: rest,
    sobject: (name: string) => ({
      ...target.conn.sobject(name),
      create: triggered.connection.sobject(name).create,
      update: triggered.connection.sobject(name).update,
    }),
  };
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  }));
  vi.mocked(makeConn).mockImplementation(
    (session) =>
      (session.alias === 'SRC' ? { ...source.conn, request: limits } : targetConn) as never,
  );
  return triggered;
}

describe('sandforge-autopilot — an object whose trigger passes a Salesforce limit', () => {
  let out: string[];

  beforeEach(() => {
    out = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  it('writes its records in smaller calls, names every one it created, and says what they cost', async () => {
    const target = orgs(14_000);

    await main(argv('--json'));

    const { result, created } = JSON.parse(out.join('')) as {
      result: {
        status: string;
        objectOutcomes: Record<string, { written: number }>;
        smallerCalls?: unknown;
      };
      created: Record<string, string[]>;
    };
    expect(result.status).toBe('success');
    expect(result.objectOutcomes.Contact.written).toBe(40);
    expect(target.rest).toContain(40);
    // Whatever call each went in: what takes the run back.
    const ids = Object.values(created).flat();
    expect(new Set(ids)).toEqual(new Set(target.written.map(({ id }) => id)));
    expect(ids).toHaveLength(new Set(ids).size);
    expect(created.Contact).toHaveLength(40);
    expect(result.smallerCalls).toEqual([
      {
        objectApiName: 'Contact',
        write: 'insert',
        notes: [expect.stringContaining('on a call of 40: sent 20 at a time')],
        cost: expect.objectContaining({ from: 40, size: 20, refusedAlone: 0, notTried: 0 }),
      },
    ]);

    out.length = 0;
    orgs(14_000);
    await main(argv());

    const said = out.join('');
    expect(said).toContain(
      "large calls refused for a Salesforce limit of the target's automation, tried again in " +
        "smaller calls within what the day's API requests allow:",
    );
    expect(said).toMatch(/ {4}Contact, inserts: Ledger_Trigger hit Too many SOQL queries/);
  });

  it("spends no request the target's day does not leave: the records stay refused, and it says why", async () => {
    // The run is priced at ten requests, of eleven left: none to split with.
    const { rest } = orgs(11);

    await main(argv('--json'));

    const { result } = JSON.parse(out.join('')) as {
      result: {
        objectOutcomes: Record<string, { written: number; failed: number }>;
        smallerCalls: Array<{ notes: string[] }>;
      };
    };
    // The accounts, three lookups they owed, then the contacts: refused, and not sent again.
    expect(rest).toEqual([20, 3, 40]);
    expect(result.objectOutcomes.Contact).toMatchObject({ written: 0, failed: 40 });
    expect(result.smallerCalls[0].notes.join(' ')).toContain(
      'what the org has left today allowed the run none',
    );
  });
});
