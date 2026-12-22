import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Connection, DescribeSObjectResult } from 'jsforce';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { loadOrg, makeConn } from './sfSession.js';
import { selectRows, type FakeRow } from '../src/test/fakeSoql.js';
import { READ_AS_SOQL } from '../src/core/metadata/readAs.js';
import { main } from './sandforge-clone';

/*
 * Read by a user without View All Data, in an org whose sharing is private,
 * discovery counts and the run copies what that user sees: the clone said
 * its counts and its copy whole. The command says how it reads the source,
 * once, as a backup, a sync and a frozen extraction say it.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const ACCOUNT = '001000000000001AAA';

/** The line said of a source read by a user without View All Data. */
const BOUNDED =
  'the user SandForge reads SRC as has no View All Data: what that user cannot see is ' +
  'neither counted nor copied';

const ROWS: Record<string, FakeRow[]> = {
  Account: [{ Id: ACCOUNT, Name: 'Example' }],
};

/**
 * An org holding the account above, a sandbox running nothing, whose user
 * holds View All Data as `viewAllData` says — or whose org refuses the read —
 * every statement it is sent kept in `asked`.
 */
function fakeOrg(viewAllData: boolean | 'refused') {
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const account = {
    name: 'Account',
    keyPrefix: '001',
    createable: true,
    recordTypeInfos: [],
    childRelationships: [],
    fields: [
      { name: 'Id', type: 'id', createable: false, nillable: false },
      { name: 'Name', type: 'string', createable: true, nillable: false },
    ].map((f) => ({ referenceTo: [], relationshipName: null, cascadeDelete: false, ...f })),
  } as unknown as DescribeSObjectResult;
  const asked: string[] = [];
  const conn = {
    sobject: () => ({
      describe: async () => account,
      create: async (records: Array<Record<string, unknown>>) =>
        records.map((_record, i) => ({ id: `00100000000090${i}AAA`, success: true, errors: [] })),
    }),
    identity: async () => ({ user_id: '005000000000001AAA' }),
    describeGlobal: async () => ({ sobjects: [{ name: 'Account', keyPrefix: '001' }] }),
    query: async (soql: string) => {
      asked.push(soql);
      if (soql === READ_AS_SOQL) {
        if (viewAllData === 'refused') {
          throw Object.assign(new Error("sObject type 'UserPermissionAccess' is not supported."), {
            errorCode: 'INVALID_TYPE',
          });
        }
        return page([{ PermissionsViewAllData: viewAllData }]);
      }
      if (soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1') {
        return page([{ Id: '00D000000000002AAA', IsSandbox: true }]);
      }
      if (
        / FROM (FlowDefinitionView|DuplicateRule|UserSetupEntityAccess|RecordType) /.test(soql) ||
        soql.includes(" ProcessType = 'Workflow'") ||
        / WHERE CreatedById = | WHERE Id IN .*CreatedDate|CreatedDate.* WHERE Id IN /.test(soql)
      ) {
        return page([]);
      }
      const counted = /^SELECT COUNT\(\) FROM (\w+)$/.exec(soql);
      if (counted) return { totalSize: (ROWS[counted[1]] ?? []).length, done: true, records: [] };
      return page(selectRows(ROWS, soql));
    },
    queryMore: async () => page([]),
    tooling: { query: async () => page([]), queryMore: async () => page([]) },
    request: async () => ({}),
    metadata: { read: async () => [] },
  };
  return { conn: conn as unknown as Connection, asked };
}

describe('sandforge-clone: how the source is read', () => {
  let said: string[];
  let stdout: string;
  let orgs: Record<'SRC' | 'TGT', ReturnType<typeof fakeOrg>>;

  /** The source's user holds View All Data as `source` says; the target's always does. */
  function withOrgs(source: boolean | 'refused'): void {
    orgs = { SRC: fakeOrg(source), TGT: fakeOrg(true) };
    vi.mocked(makeConn).mockImplementation((org) => orgs[org.alias as 'SRC' | 'TGT'].conn);
  }

  /** Run the command; the exit code it stopped on, if it stopped on one. */
  async function run(...extra: string[]): Promise<number | undefined> {
    try {
      await main([
        'node',
        'sandforge-clone.ts',
        '--record',
        ACCOUNT,
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--skip-preflight',
        ...extra,
      ]);
      return undefined;
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
  }

  beforeEach(() => {
    said = [];
    stdout = '';
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: '',
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
      accessToken: 'token',
    }));
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      said.push(String(line));
    });
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      said.push(String(line));
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('says once, on its dry run, that a source read without View All Data is counted and copied as its user sees it', async () => {
    withOrgs(false);

    expect(await run('--dry-run')).toBeUndefined();

    expect(said.filter((line) => line === BOUNDED)).toHaveLength(1);
    // Asked once, of the source alone.
    expect(orgs.SRC.asked.filter((soql) => soql === READ_AS_SOQL)).toHaveLength(1);
    expect(orgs.TGT.asked).not.toContain(READ_AS_SOQL);
  });

  it('gives under readAs in --json how it read the source, and says the line beside', async () => {
    withOrgs(false);

    expect(await run('--json')).toBeUndefined();

    const document = JSON.parse(stdout) as { readAs?: unknown; result: { successCount: number } };
    expect(document.readAs).toEqual({ viewAllData: false });
    expect(document.result.successCount).toBe(1);
    expect(said).toContain(BOUNDED);
  });

  it('says nothing of a source read with View All Data, and gives it under readAs', async () => {
    withOrgs(true);

    expect(await run('--json', '--dry-run')).toBeUndefined();

    expect((JSON.parse(stdout) as { readAs?: unknown }).readAs).toEqual({ viewAllData: true });
    expect(said.join('\n')).not.toContain('View All Data');
  });

  it('says permissions not read, and goes on, when the source refuses the read', async () => {
    withOrgs('refused');

    expect(await run('--json', '--dry-run')).toBeUndefined();

    const reason = "INVALID_TYPE: sObject type 'UserPermissionAccess' is not supported.";
    expect((JSON.parse(stdout) as { readAs?: unknown }).readAs).toEqual({ unread: reason });
    expect(said).toContain(
      'permissions not read: whether the user SandForge reads SRC as has View All Data is not ' +
        `known (${reason}); without it, what that user cannot see is neither counted nor copied`,
    );
  });
});
