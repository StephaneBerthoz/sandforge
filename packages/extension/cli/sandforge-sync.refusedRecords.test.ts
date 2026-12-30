/**
 * A run of an SFDMU export whose contacts are found by their account and
 * their last name, the account being read alone (`Readonly`): the accounts
 * the target does not hold leave their contacts out, which the dry run counts
 * refused as the run then refuses them, and which `--json` says on stderr as
 * the command says them without it.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import type { ForgeTargetAutomation } from '@sandforge/shared';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  })),
  makeConn: vi.fn(),
}));
const QUIET: ForgeTargetAutomation = {
  objectsRead: ['Contact'],
  objects: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 0,
};
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({ read: async () => QUIET }),
}));

import { makeConn } from './sfSession.js';
import { main } from './sandforge-sync.js';
import { DONE_EXIT, PARTIAL_EXIT } from './exitCodes.js';

type Row = Record<string, unknown>;

const field = (name: string, type: string, over: Row = {}) => ({
  name,
  type,
  createable: true,
  updateable: true,
  filterable: true,
  queryable: true,
  nillable: true,
  defaultedOnCreate: false,
  length: 80,
  referenceTo: [],
  picklistValues: [],
  ...over,
});
const describing = (name: string, fields: Row[]) => ({
  name,
  createable: true,
  updateable: true,
  queryable: true,
  deletable: true,
  recordTypeInfos: [],
  childRelationships: [],
  fields: [field('Id', 'id', { createable: false, updateable: false }), ...fields],
});
const DESCRIBED: Readonly<Record<string, ReturnType<typeof describing>>> = {
  Account: describing('Account', [field('Name', 'string')]),
  Contact: describing('Contact', [
    field('LastName', 'string', { nillable: false }),
    field('AccountId', 'reference', { referenceTo: ['Account'], relationshipName: 'Account' }),
  ]),
};

const idOf = (prefix: string, org: 'SR' | 'TG', n: number) =>
  `${prefix}${org}${String(n).padStart(10, '0')}AAA`;

/** An org over `held`, which finds its records by the IN lists asked and refuses an id it has not issued. */
function orgOf(held: Record<string, Row[]>, organization: string) {
  const sent: Row[] = [];
  let made = 100;
  const page = (records: unknown[]) => ({ records, totalSize: records.length, done: true });
  const describe = async (name: string) => DESCRIBED[name] ?? describing(name, []);
  const query = async (soql: string) => {
    if (soql.includes('FROM Organization')) return page([{ Id: organization, IsSandbox: true }]);
    const object = / FROM (\w+)/.exec(soql)?.[1] ?? '';
    const lists = [...soql.matchAll(/(\w+) IN \(([^)]*)\)/g)].map(([, name, list]) => ({
      name,
      values: new Set([...list.matchAll(/'([^']*)'/g)].map(([, value]) => value.toLowerCase())),
    }));
    const found = (held[object] ?? []).filter((row) =>
      lists.every(({ name, values }) => values.has(String(row[name]).toLowerCase())),
    );
    return /COUNT\(\)/.test(soql)
      ? { records: [], totalSize: found.length, done: true }
      : page(found.map((row) => ({ ...row })));
  };
  const conn = {
    version: '66.0',
    request: async () => ({
      DataStorageMB: { Max: 200, Remaining: 150 },
      DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
      SingleEmail: { Max: 5_000, Remaining: 5_000 },
    }),
    query,
    queryMore: async () => page([]),
    describe,
    sobject: (name: string) => ({
      describe: () => describe(name),
      create: async (records: Row[]) =>
        records.map((record) => {
          sent.push(record);
          const account = record.AccountId;
          if (typeof account === 'string' && !held.Account.some(({ Id }) => Id === account)) {
            return {
              success: false,
              errors: [
                {
                  statusCode: 'INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY',
                  message: `insufficient access rights on cross-reference id: ${account.slice(0, 15)}`,
                  fields: [],
                },
              ],
            };
          }
          const id = idOf('003', 'TG', made++);
          (held[name] ??= []).push({ ...record, Id: id });
          return { id, success: true, errors: [] };
        }),
      update: async (records: Array<{ Id: string }>) =>
        records.map((record) => ({ id: record.Id, success: true, errors: [] })),
    }),
    identity: async () => ({
      user_id: '005000000000007AAA',
      organization_id: organization,
    }),
    tooling: { query: async () => page([]), queryMore: async () => page([]) },
  };
  return { conn, held, sent };
}

function orgs() {
  const source = orgOf(
    {
      Account: [
        { Id: idOf('001', 'SR', 1), Name: 'Acme' },
        { Id: idOf('001', 'SR', 2), Name: 'Globex' },
      ],
      Contact: [
        { Id: idOf('003', 'SR', 1), LastName: 'Lee', AccountId: idOf('001', 'SR', 1) },
        { Id: idOf('003', 'SR', 2), LastName: 'Fay', AccountId: idOf('001', 'SR', 2) },
        { Id: idOf('003', 'SR', 3), LastName: 'Orr', AccountId: idOf('001', 'SR', 2) },
      ],
    },
    '00D000000000001AAA',
  );
  const target = orgOf(
    { Account: [{ Id: idOf('001', 'TG', 1), Name: 'Acme' }], Contact: [] },
    '00D000000000002AAA',
  );
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? source.conn : target.conn) as unknown as Connection,
  );
  return { source, target };
}

describe('sandforge sync of contacts whose account the target does not hold', () => {
  let dir: string;
  let out: string[];
  let err: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-refused-'));
    writeFileSync(
      join(dir, 'export.json'),
      JSON.stringify({
        objects: [
          {
            query:
              'SELECT Id, Name FROM Account WHERE Id IN (SELECT AccountId FROM Contact WHERE LastName != null)',
            operation: 'Readonly',
            externalId: 'Name',
          },
          {
            query: 'SELECT Id, LastName, AccountId FROM Contact',
            operation: 'Upsert',
            externalId: 'Account.Name;LastName',
          },
        ],
      }),
    );
    out = [];
    err = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      err.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  const run = async (...rest: string[]) => {
    out.length = 0;
    err.length = 0;
    process.exitCode = undefined;
    const line = ['--sfdmu', join(dir, 'export.json'), '--source', 'SRC', '--target', 'TGT'];
    await main(['node', 'sandforge-sync.ts', ...line, ...rest]);
    return Number(process.exitCode ?? DONE_EXIT);
  };

  it('is told by its dry run what it then does, and never sends the source’s id', async () => {
    const { target } = orgs();

    await run('--dry-run', '--json');
    const { simulation } = JSON.parse(out.join('')) as {
      simulation: { objects: Array<Record<string, unknown>> };
    };
    expect(simulation.objects[0]).toMatchObject({
      insert: 1,
      refused: 2,
      refusedFor: [{ code: 'MATCH_KEY_PARENT_NOT_FOUND', rows: 2 }],
    });

    const exit = await run('--json');
    const { result } = JSON.parse(out.join('')) as {
      result: { status: string; objectResults: Array<Record<string, unknown>> };
    };
    expect(result.status).toBe('partial');
    expect(result.objectResults[0]).toMatchObject({ success: 1, failed: 2 });
    expect(exit).toBe(DONE_EXIT);
    expect(target.sent.map(({ AccountId }) => AccountId)).toEqual([idOf('001', 'TG', 1)]);
  });

  it('says the refusals on stderr under --json as on stdout without it', async () => {
    orgs();
    await run();
    const said = out.join('');
    const lines = said.split('\n').filter((line) => /processed|MATCH_KEY_PARENT/.test(line));
    expect(lines).toHaveLength(3);

    orgs();
    const exit = await run('--json', '--fail-on-partial');
    // As many times as there: among the lines the run ends on, and not above them too.
    const times = (text: string, line: string) => text.split(`${line}\n`).length - 1;
    for (const line of lines) expect(times(err.join(''), line)).toBe(times(said, line));
    expect(err.join('')).toContain('Partial run: 2 records in 1 object (Contact 2)');
    expect(exit).toBe(PARTIAL_EXIT);
  });

  it('says them there to the reader of a command that relays it, whose own words end the run', async () => {
    vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge env apply');
    orgs();
    await run('--json');
    expect(err.join('')).toContain('Contact: ');
    expect(err.join('')).toContain('MATCH_KEY_PARENT_NOT_FOUND');
    expect(err.join('')).not.toContain('Partial run');
  });

  it('says nothing more there of a run that wrote every record', async () => {
    const { target } = orgs();
    target.held.Account.push({ Id: idOf('001', 'TG', 2), Name: 'Globex' });
    await run('--json');
    expect(target.held.Contact).toHaveLength(3);
    expect(err.join('')).not.toContain('processed');
  });
});
