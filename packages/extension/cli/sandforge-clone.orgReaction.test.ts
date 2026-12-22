/**
 * The read a real `sandforge clone` makes as it ends of what the target's
 * automation did (`orgReactionCli.ts`): an account and its contact cloned
 * into a target whose flow opens a task on each account it creates and whose
 * trigger queues a job that fails. Its lines on stderr with --json,
 * `orgReaction` in the summary and in the entry of this machine's audit
 * trail; none on a dry run, which prices it as its `observe` part.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Connection, DescribeSObjectResult } from 'jsforce';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { loadOrg, makeConn } from './sfSession.js';
import { auditTrailFolderOf, diskAuditTrail } from '../src/modules/audit/diskAuditTrail.js';
import { ORG_REACTION_MOST, orgReactionHelp } from '../src/modules/audit/orgReaction.js';
import { selectRows, type FakeRow } from '../src/test/fakeSoql.js';
import { tiedTargetOrg } from '../src/test/tiedTargetOrg.js';
import { main } from './sandforge-clone';

class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const ACCOUNT = '001000000000001AAA';
const CONTACT = '003000000000001AAA';
const SOURCE_ORG = '00D000000000001AAA';
const TARGET_ORG = '00D000000000002AAA';
const RUN_USER = '005000000000009AAA';
const CANARY = 'W67 leak canary';

function argv(...extra: string[]): string[] {
  return [
    'node',
    'sandforge-clone.ts',
    '--record',
    ACCOUNT,
    '--source',
    'SRC',
    '--target',
    'TGT',
    '--skip-preflight',
    '--json',
    ...extra,
  ];
}

function object(
  name: string,
  keyPrefix: string,
  fields: Array<Record<string, unknown>>,
  childRelationships: Array<Record<string, unknown>> = [],
): DescribeSObjectResult {
  return {
    name,
    keyPrefix,
    createable: true,
    recordTypeInfos: [],
    childRelationships,
    fields: [
      { name: 'Id', type: 'id', createable: false, nillable: false },
      ...fields.map((f) => ({ type: 'string', createable: true, nillable: true, ...f })),
    ].map((f) => ({ referenceTo: [], relationshipName: null, cascadeDelete: false, ...f })),
  } as unknown as DescribeSObjectResult;
}

const DESCRIBES: Record<string, DescribeSObjectResult> = {
  Account: object(
    'Account',
    '001',
    [{ name: 'Name' }],
    [{ childSObject: 'Contact', field: 'AccountId', relationshipName: 'Contacts' }],
  ),
  Contact: object('Contact', '003', [
    { name: 'LastName' },
    { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
  ]),
};

const ROWS: Record<string, FakeRow[]> = {
  Account: [{ Id: ACCOUNT, Name: 'Example' }],
  Contact: [{ Id: CONTACT, LastName: 'Key', AccountId: ACCOUNT }],
};

const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });

/** The answers both orgs give the reads of discovery, of the automation and of the org. */
async function common(orgId: string, soql: string) {
  if (soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1') {
    return page([{ Id: orgId, IsSandbox: true }]);
  }
  if (soql === 'SELECT OrganizationType FROM Organization LIMIT 1') {
    return page([{ OrganizationType: 'Enterprise Edition' }]);
  }
  if (
    / ProcessType = 'Workflow'| FROM FlowDefinitionView | FROM DuplicateRule | FROM UserSetupEntityAccess | FROM RecordType /.test(
      soql,
    )
  ) {
    return page([]);
  }
  return undefined;
}

function source() {
  return {
    sobject: (name: string) => ({ describe: async () => DESCRIBES[name] }),
    describeGlobal: async () => ({
      sobjects: Object.values(DESCRIBES).map(({ name, keyPrefix }) => ({ name, keyPrefix })),
    }),
    query: async (soql: string) => {
      const said = await common(SOURCE_ORG, soql);
      if (said) return said;
      const counted = /^SELECT COUNT\(\) FROM (\w+)$/.exec(soql);
      if (counted) return { totalSize: (ROWS[counted[1]] ?? []).length, done: true, records: [] };
      return page(selectRows(ROWS, soql));
    },
    queryMore: async () => page([]),
    tooling: { query: async () => page([]), queryMore: async () => page([]) },
    request: async () => ({}),
    metadata: { read: async () => [] },
    identity: async () => ({ user_id: '005000000000001AAA' }),
  };
}

/**
 * A sandbox whose flow opens a task on each account the run creates and whose
 * trigger queues a job per account, which fails. What it holds is a tied org,
 * as a sweep reads it.
 */
function target() {
  const tied = tiedTargetOrg(RUN_USER);
  tied.shape('Account', {
    children: [
      { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
      { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
    ],
  });
  tied.shape('Contact', {
    fields: [
      'Id',
      'LastName',
      'CreatedById',
      'CreatedDate',
      'LastModifiedDate',
      'LastModifiedById',
      'SystemModstamp',
    ],
    references: { AccountId: ['Account'] },
  });
  tied.shape('Task', {
    fields: ['Id', 'Subject', 'CreatedById', 'CreatedDate', 'LastModifiedDate', 'LastModifiedById'],
    references: { WhatId: ['Account'] },
  });
  tied.shape('AsyncApexJob', {
    fields: [
      'Id',
      'JobType',
      'Status',
      'NumberOfErrors',
      'ExtendedStatus',
      'CreatedById',
      'CreatedDate',
    ],
  });
  tied.shape('User', { fields: ['Id', 'UserType', 'CreatedById', 'CreatedDate'] });
  let made = 0;
  const conn = {
    ...tied.conn,
    sobject: (name: string) => ({
      describe: async () => DESCRIBES[name],
      create: async (records: Array<Record<string, unknown>>) => {
        const at = new Date().toISOString();
        return records.map((record) => {
          made++;
          const id = `${DESCRIBES[name].keyPrefix}${String(900 + made).padStart(12, '0')}AAA`;
          tied.add(name, {
            ...record,
            Id: id,
            CreatedById: RUN_USER,
            CreatedDate: at,
            LastModifiedDate: at,
            LastModifiedById: RUN_USER,
            SystemModstamp: at,
          });
          if (name === 'Account') {
            tied.add('Task', {
              Id: `00T${String(made).padStart(12, '0')}AAA`,
              Subject: CANARY,
              WhatId: id,
              CreatedById: RUN_USER,
              CreatedDate: at,
              LastModifiedDate: at,
              LastModifiedById: RUN_USER,
            });
            tied.add('AsyncApexJob', {
              Id: `707${String(made).padStart(12, '0')}AAA`,
              JobType: 'Queueable',
              Status: 'Failed',
              NumberOfErrors: 1,
              ExtendedStatus: `First error: ${CANARY}`,
              CreatedById: RUN_USER,
              CreatedDate: at,
            });
          }
          return { id, success: true, errors: [] };
        });
      },
    }),
    query: async (soql: string, options?: { scanAll?: boolean }) => {
      const said = await common(TARGET_ORG, soql);
      if (said) return said;
      try {
        return await tied.conn.query(soql, options);
      } catch {
        return page([]);
      }
    },
    queryMore: async () => page([]),
    tooling: { query: async () => page([]), queryMore: async () => page([]) },
    request: async (request: string | { method?: string; url: string; body?: string }) => {
      const asked = typeof request === 'string' ? { url: request } : request;
      return asked.url.includes('/composite') ? tied.conn.request(asked) : {};
    },
    metadata: { read: async () => [] },
  };
  return { tied, conn };
}

describe('sandforge clone, what the target did after the run', () => {
  let stdout: string;
  let errors: string[];

  beforeEach(() => {
    stdout = '';
    errors = [];
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      errors.push(String(line));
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
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  function withOrgs() {
    const tgt = target();
    const orgs = { SRC: source(), TGT: tgt.conn };
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: 'ci.user@example.com',
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
      accessToken: 'token',
    }));
    vi.mocked(makeConn).mockImplementation(
      (org) => orgs[org.alias as 'SRC' | 'TGT'] as unknown as Connection,
    );
    return tgt.tied;
  }

  it('says the read in its --help', async () => {
    await expect(main(['node', 'sandforge-clone.ts', '--help'])).rejects.toThrow(ExitCalled);

    expect(stdout).toContain(`\n\n${orgReactionHelp()}\n\n`);
  });

  it('gives orgReaction in --json, its lines on stderr, and keeps its counts in the audit trail', async () => {
    withOrgs();
    const trail = () => diskAuditTrail(auditTrailFolderOf(), () => undefined).read();
    const before = trail().length;

    await main(argv());

    const summary = JSON.parse(stdout) as Record<string, unknown>;
    expect(summary['orgReaction']).toMatchObject({
      made: [{ objectApiName: 'Task', count: 1 }],
      jobs: [{ jobType: 'Queueable', status: 'Failed', count: 1, errors: 1 }],
    });
    expect((summary['orgReaction'] as { requests: number }).requests).toBeLessThanOrEqual(
      ORG_REACTION_MOST,
    );
    expect(errors.join('\n')).toContain(
      "made by the target's automation, tied to the run's records: Task: 1",
    );
    const [entry] = trail().slice(before);
    expect(entry).toMatchObject({
      action: 'forge_execute',
      orgReaction: { made: [{ objectApiName: 'Task', count: 1 }] },
    });
    expect([stdout, errors.join('\n'), JSON.stringify(entry)].join('\n')).not.toContain(CANARY);
  });

  it('reads nothing after a dry run, and prices the read as its observe part', async () => {
    const tied = withOrgs();

    await main(argv('--dry-run'));

    const summary = JSON.parse(stdout) as {
      orgReaction?: unknown;
      apiRequests: { target: { parts?: { observe?: number } } };
    };
    expect(summary.orgReaction).toBeUndefined();
    expect(summary.apiRequests.target.parts?.observe).toBe(ORG_REACTION_MOST);
    expect(tied.queries.some((soql) => soql.includes('AsyncApexJob'))).toBe(false);
  });
});
