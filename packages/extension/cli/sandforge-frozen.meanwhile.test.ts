import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({
    alias,
    username: 'someone@example.invalid',
    instanceUrl: 'https://target.example.invalid',
    accessToken: 'token',
  })),
  makeConn: vi.fn(),
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

import { makeConn } from './sfSession.js';
import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import { SasReferenceIdMappingStore } from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import {
  MEMORY_ORG_USER,
  MemoryRemovalOrg,
  type MemoryOrgRequest,
} from '../src/test/memoryRemovalOrg.js';
import { main } from './sandforge-frozen.js';

/*
 * `frozen remove` of a load whose records someone changed while it was still
 * writing, by its command line: a colleague's change is kept, counted, and
 * ends on exit 3, at each removal; what the target's own automation dated
 * anew goes, whoever it writes as named.
 */

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = '00D000000000009AAA';
const COLLEAGUE = fakeId('005', 77);
const INTEGRATION = fakeId('005', 66);
const ACCOUNTS = [1, 2, 3].map((n) => fakeId('001', n));
const CONTACTS = [1, 2, 3, 4, 5, 6].map((n) => fakeId('003', n));

/** The load wrote for five minutes, as the target dated it. */
const at = (time: string): string => `2026-10-20T${time}.000Z`;

interface Answer {
  status?: string;
  objects: Array<{ objectApiName: string }>;
  userNames?: Record<string, string>;
}

let sasDir: string;
let configPath: string;
let org: MemoryRemovalOrg;
let stdout: string;

beforeEach(async () => {
  sasDir = mkdtempSync(join(tmpdir(), 'sandforge-frozen-meanwhile-cli-'));
  configPath = join(sasDir, 'frozen.json');
  writeFileSync(
    configPath,
    JSON.stringify({ rootObject: 'Account', axes: [], edgeCases: [], sasDir }),
  );
  org = new MemoryRemovalOrg({
    Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
  });
  const by = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
  for (const Id of ACCOUNTS) org.add('Account', { Id, ...by }, at('10:01:00'));
  for (const [n, Id] of CONTACTS.entries()) {
    org.add('Contact', { Id, AccountId: ACCOUNTS[n % 3], ...by }, at('10:03:00'));
  }
  org.add('Organization', { Id: ORG_ID, IsSandbox: true });
  for (const [Id, Name] of [
    [MEMORY_ORG_USER, 'Load'],
    [COLLEAGUE, 'A colleague'],
    [INTEGRATION, 'Data integration'],
  ]) {
    org.add('User', { Id, UserType: 'Standard', Name });
  }
  const nothing = { totalSize: 0, done: true, records: [] };
  const conn = {
    version: '66.0',
    request: (asked: MemoryOrgRequest) => org.request(asked),
    // Nothing fires as the removal deletes, no flow and no trigger.
    query: async (soql: string, options?: { scanAll?: boolean }) =>
      soql.includes('FROM FlowDefinitionView')
        ? nothing
        : options?.scanAll
          ? org.queryAll(soql)
          : org.query(soql),
    tooling: { query: async () => nothing, queryMore: async () => nothing },
    describe: (name: string) => org.describe(name),
    describeGlobal: () => org.describeGlobal(),
    soap: {
      getServerTimestamp: async () => ({ timestamp: await org.serverTime() }),
      getUserInfo: async () => ({ userId: await org.userId() }),
    },
    sobject: (name: string) => ({
      destroy: (ids: string[]) => org.destroy(name, ids),
      update: (records: Array<Record<string, unknown>>) => org.update(name, records),
    }),
  };
  vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
  vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);

  const keys = (prefix: string, ids: string[]): Array<[string, string]> =>
    ids.map((record, n) => [`${prefix}-${n + 1}`, record]);
  const accounts = keys('Account', ACCOUNTS);
  const contacts = keys('Contact', CONTACTS);
  await new SasReferenceIdMappingStore(sasDir, {
    orgId: ORG_ID,
    organizationId: ORG_ID,
    now: () => new Date(at('10:05:00')),
  }).persist(new Map([...accounts, ...contacts]), {
    created: [
      { objectApiName: 'Account', referenceIds: accounts.map(([key]) => key) },
      { objectApiName: 'Contact', referenceIds: contacts.map(([key]) => key) },
    ],
    startedAt: new Date(at('10:00:00')),
    writtenBetween: { first: at('10:01:00'), last: at('10:05:00') },
    runUserId: MEMORY_ORG_USER,
  });

  stdout = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
    stdout += chunk;
    return true;
  }) as never);
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  process.exitCode = undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  rmSync(sasDir, { recursive: true, force: true });
});

/** The step `remove`, with `flags`: its exit code, and what it printed. */
async function remove(...flags: string[]): Promise<{ code: number; said: string; json: Answer }> {
  stdout = '';
  process.exitCode = undefined;
  const line = ['remove', '--config', configPath, '--target', 'TGT', '--yes', ...flags];
  await main(['node', 'sandforge-frozen.ts', ...line]);
  const json = (flags.includes('--json') ? JSON.parse(stdout) : {}) as Answer;
  return { code: Number(process.exitCode ?? 0), said: stdout, json };
}
function changed(object: string, record: string, time: string, by: string): void {
  org.edit(object, record, { Description: 'changed' }, by);
  org.touch(object, record, at(time));
}
/** An integration that writes to each record three seconds after the load made it. */
function integrated(): void {
  for (const id of ACCOUNTS) changed('Account', id, '10:01:03', INTEGRATION);
  for (const id of CONTACTS) changed('Contact', id, '10:03:03', INTEGRATION);
}
const ids = (object: string): string[] => org.all(object).map((row) => row.Id);

describe('sandforge frozen remove, of records someone changed as they were loaded', () => {
  it('keeps a colleague’s, says so and exits 3, again at the next, and takes it with --include-changed', async () => {
    changed('Contact', CONTACTS[0], '10:04:00', COLLEAGUE);

    const said = await remove('--preview');
    // As the removal of the same line ends, run next.
    expect(said.code).toBe(3);
    expect(said.said).toContain('1 kept, changed by someone else while the load was still writing');
    expect(said.said).toContain('  Account: 2 to delete, 1 kept for records that stay (Contact)');

    const first = await remove();
    expect(first.code).toBe(3);
    expect(first.said).toContain(
      '1 kept, changed by someone else while the load was still writing',
    );
    expect(ids('Contact')).toEqual([CONTACTS[0]]);
    expect(ids('Account')).toEqual([ACCOUNTS[0]]);

    const second = await remove('--json');
    expect(second.code).toBe(3);
    expect(second.json.objects).toContainEqual(
      expect.objectContaining({ objectApiName: 'Contact', deleted: 0, keptChangedDuring: 1 }),
    );
    expect(ids('Contact')).toEqual([CONTACTS[0]]);

    expect((await remove('--include-changed')).code).toBe(0);
    expect([...ids('Contact'), ...ids('Account')]).toEqual([]);
  });

  it('takes what an integration dated anew, exits 0, and names it', async () => {
    integrated();

    const { code, json } = await remove('--json');

    expect(code).toBe(0);
    expect(json.status).toBe('success');
    expect(json.objects).toContainEqual(
      expect.objectContaining({
        objectApiName: 'Contact',
        deleted: 6,
        redatedByAutomation: { count: 6, users: [INTEGRATION] },
      }),
    );
    expect(json.userNames).toEqual({ [INTEGRATION]: 'Data integration' });
    expect([...ids('Contact'), ...ids('Account')]).toEqual([]);
  });
});
