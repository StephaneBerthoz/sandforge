import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import type { Connection, DescribeSObjectResult } from 'jsforce';
import { noFieldClassified } from '../src/test/noFieldClassified.js';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});
vi.mock('./prompt.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./prompt.js')>();
  return { ...actual, confirm: vi.fn() };
});
// The removal is the real one; a test may have it take the records of an org
// in miniature, told what the run wrote.
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/forge/ForgeRunRemoval.js')>();
  return { ...actual, removalOrg: vi.fn(actual.removalOrg) };
});

import { askSf } from '../src/core/connection/sfRun.js';
import { loadOrg, makeConn } from './sfSession.js';
import { typedWord } from './invocation.js';
import { confirm } from './prompt.js';
import {
  cliRunSetup,
  cloneInputLine,
  cloneInputOf,
  cloneSubjectOf,
  discoveryRequestsLine,
  lostJobsBeforeTheMute,
  main,
  parseArgs,
  parseRunSummary,
  personAccountsAsBusinessLine,
  removalPlan,
  runSummaryOfFile,
  wholeOrgGateLines,
  wholeOrgGraphLine,
  wholeOrgRefusalWords,
  wholeOrgRunConfig,
  wholeOrgSweepLine,
  wholeOrgWriteDeps,
} from './sandforge-clone';
import { cloneApiRequestsJson } from './clone/apiRequests';
import { shortTextsLine } from '../src/modules/forge/ForgeAnonymizer.js';
import { UNATTRIBUTED_TAG } from '../src/modules/forge/ForgeRunStore.js';
import { LostBulkJobs } from '../src/modules/forge/lostBulkJobs.js';
import { BulkJobLostError } from '../src/modules/forge/forgeBulkWrite.js';
import { BulkApiManager } from '../src/core/engine/BulkApiManager.js';
import { keepStagingMark } from '../src/modules/checkpoint/stagingMarks.js';
import { READ_AS_SOQL } from '../src/core/metadata/readAs.js';
import { removalOrg, type RemovalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import { forgeDryRunCount, readForgeDryRun } from './env/kinds/forge.js';
import { CLONE_ORG_RELAY } from './relayWords.js';
import { clonePlanRunLine, dryRunPlanOf, keepClonePlan } from './mcpClonePlans.js';
import { RELAYED_BY_VARIABLE } from './scriptRunner.js';

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const SOURCE_ORG = '00D000000000001AAA';
const TARGET_ORG = '00D000000000002AAA';
const RUN_USER = '005000000000009AAA';

/** A clone of the whole org of SRC into TGT, with `extra` flags. */
function argv(...extra: string[]): string[] {
  return [
    'node',
    'sandforge-clone.ts',
    '--depth',
    'all',
    '--source',
    'SRC',
    '--target',
    'TGT',
    '--skip-preflight',
    ...extra,
  ];
}

/** Run the command and return the exit code it stopped on, or the error it threw. */
async function run(args: string[]): Promise<number | undefined | Error> {
  try {
    await main(args);
    return undefined;
  } catch (err: unknown) {
    if (err instanceof ExitCalled) return err.code;
    return err as Error;
  }
}

/** An object as both fake orgs describe it. */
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
    [{ name: 'Name' }, { name: 'Phone', type: 'phone' }],
    [
      { childSObject: 'Contact', field: 'AccountId', relationshipName: 'Contacts' },
      { childSObject: 'ns__Policy__c', field: 'ns__Account__c', relationshipName: 'Policies' },
    ],
  ),
  Contact: object('Contact', '003', [
    { name: 'LastName' },
    { name: 'Email', type: 'email' },
    { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
  ]),
  // An object of a managed package: written as any other, no mute reaches it.
  ns__Policy__c: object('ns__Policy__c', 'a01', [
    { name: 'Name' },
    { name: 'ns__Account__c', type: 'reference', referenceTo: ['Account'] },
  ]),
  Ticket__c: object('Ticket__c', 'a02', [{ name: 'Name' }]),
  Task: object('Task', '00T', [{ name: 'Subject' }]),
};

/** The objects each org lists: the source's own `Legacy__c` the target lacks, `User` is setup. */
function globalOf(withLegacy: boolean) {
  return [
    ...Object.values(DESCRIBES).map(({ name, keyPrefix }) => ({ name, keyPrefix })),
    { name: 'User', keyPrefix: '005' },
    ...(withLegacy ? [{ name: 'Legacy__c', keyPrefix: 'a03' }] : []),
  ].map((entry) => ({
    ...entry,
    queryable: true,
    createable: true,
    updateable: true,
    deletable: true,
    customSetting: false,
    layoutable: true,
  }));
}

/** `count` tickets, each its own name. */
function tickets(count: number): Array<Record<string, string>> {
  return Array.from({ length: count }, (_, i) => ({
    Id: `a02${String(i + 1).padStart(12, '0')}AAA`,
    Name: `Ticket ${i + 1}`,
  }));
}

/** The records of the source. */
function sourceRows(ticketCount = 2): Record<string, Array<Record<string, string>>> {
  return {
    Account: [
      { Id: '001000000000001AAA', Name: 'One', Phone: '+33 1 00 00 00 01' },
      { Id: '001000000000002AAA', Name: 'Two', Phone: '+33 1 00 00 00 02' },
      { Id: '001000000000003AAA', Name: 'Three', Phone: '+33 1 00 00 00 03' },
    ],
    Contact: [
      {
        Id: '003000000000001AAA',
        LastName: 'A',
        Email: 'a@x.test',
        AccountId: '001000000000001AAA',
      },
      {
        Id: '003000000000002AAA',
        LastName: 'B',
        Email: 'b@x.test',
        AccountId: '001000000000002AAA',
      },
      {
        Id: '003000000000003AAA',
        LastName: 'C',
        Email: 'c@x.test',
        AccountId: '001000000000003AAA',
      },
      {
        Id: '003000000000004AAA',
        LastName: 'D',
        Email: 'd@x.test',
        AccountId: '001000000000003AAA',
      },
    ],
    ns__Policy__c: [
      { Id: 'a01000000000001AAA', Name: 'P1', ns__Account__c: '001000000000001AAA' },
      { Id: 'a01000000000002AAA', Name: 'P2', ns__Account__c: '001000000000002AAA' },
    ],
    Ticket__c: tickets(ticketCount),
    Task: [],
  };
}

/** What `/limits` says of a sandbox with room to spare. */
const LIMITS = {
  DataStorageMB: { Max: 1_000, Remaining: 900 },
  DailyApiRequests: { Max: 100_000, Remaining: 90_000 },
  DailyBulkApiBatches: { Max: 15_000, Remaining: 15_000 },
  FileStorageMB: { Max: 1_000, Remaining: 900 },
};

/** Whether `row` meets every `Field = 'value'` and `Id > 'id'` term of `where`. */
function meets(row: Record<string, string>, where: string | undefined): boolean {
  if (!where) return true;
  for (const [, field, value] of where.matchAll(/(\w+) = '([^']*)'/g)) {
    if (row[field] !== value) return false;
  }
  for (const [, after] of where.matchAll(/Id > '([^']*)'/g)) {
    if (!(row['Id'] > after)) return false;
  }
  return true;
}

/** The rows of a CSV a job was sent, every cell as text. */
function csvRows(csv: string): Array<Record<string, string>> {
  const [header, ...lines] = csv.trimEnd().split('\n');
  const columns = header.split(',');
  return lines.map((line) => {
    const cells = line.split(',');
    return Object.fromEntries(columns.map((column, i) => [column, cells[i] ?? '']));
  });
}

/**
 * An org: a sandbox unless `sandbox` says otherwise, holding `rows`. Each
 * create call is kept with its rows, each Bulk API job with what it was sent;
 * each statement read, but its Organization record's. A job answers every
 * row it was sent written, with `extra` more records no row was sent for.
 */
function fakeOrg({
  id,
  sandbox = true,
  rows = {},
  limits = LIMITS,
  withLegacy = false,
  refuse = new Set<string>(),
  extra = [],
  interruptOn,
  dieOn,
  dieWith = () => new Error('The org is gone.'),
  dieOnce = false,
  refuseUpdate,
  firstId = 0,
}: {
  id: string;
  sandbox?: boolean;
  rows?: Record<string, Array<Record<string, string>>>;
  limits?: Record<string, unknown>;
  withLegacy?: boolean;
  /** The values of `LastName` whose insert the org refuses. */
  refuse?: ReadonlySet<string>;
  extra?: Array<Record<string, string>>;
  /** The object whose first create a Ctrl-C comes during, as a person stops the run. */
  interruptOn?: string;
  /** The object whose first create the org never answers, nor any write after it, throwing `dieWith()`. */
  dieOn?: string;
  dieWith?: () => Error;
  /** Whether the org answers again after that one call. */
  dieOnce?: boolean;
  /** Why the org refuses every update, while it does. */
  refuseUpdate?: string;
  /** Where the ids the org gives start: a second run gives ids of its own. */
  firstId?: number;
}) {
  let dead = false;
  let diedBefore = false;
  const read: string[] = [];
  const creates: Array<{ name: string; rows: Array<Record<string, unknown>> }> = [];
  const jobs: Array<{ object: string; operation: string; rows: number }> = [];
  const updates: Array<{ name: string; rows: Array<Record<string, unknown>> }> = [];
  let made = firstId;
  let interrupted = false;
  const idOf = (name: string): string =>
    `${DESCRIBES[name]?.keyPrefix ?? 'a09'}9${String(made++).padStart(11, '0')}AAA`;
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const conn = {
    version: '62.0',
    sobject: (name: string) => ({
      describe: async () => DESCRIBES[name],
      create: async (records: Array<Record<string, unknown>>) => {
        const died = !dead && name === dieOn && !diedBefore;
        diedBefore ||= died;
        dead ||= died && !dieOnce;
        if (!dead && !died) creates.push({ name, rows: records });
        if (name === interruptOn && !interrupted) {
          interrupted = true;
          process.emit('SIGINT', 'SIGINT');
        }
        if (dead || died) throw dieWith();
        return records.map((record) =>
          refuse.has(String(record['LastName']))
            ? {
                success: false,
                errors: [{ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'Refused' }],
              }
            : { id: idOf(name), success: true, errors: [] },
        );
      },
      update: async (records: Array<Record<string, unknown>>) => {
        if (dead) throw dieWith();
        if (refuseUpdate !== undefined) {
          const errors = [
            { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: refuseUpdate },
          ];
          return records.map(() => ({ success: false, errors }));
        }
        updates.push({ name, rows: records });
        return records.map((record) => ({ id: record['Id'], success: true, errors: [] }));
      },
    }),
    describe$: async (name: string) => DESCRIBES[name],
    describeGlobal: async () => ({ sobjects: globalOf(withLegacy) }),
    userInfo: undefined as { id: string } | undefined,
    // As jsforce asks who the session is: the org's root for the identity
    // URL, once, the user kept on the connection.
    identity: async (): Promise<{ user_id: string }> => {
      if (!conn.userInfo) await conn.request('/services/data/v62.0');
      conn.userInfo = { id: RUN_USER };
      return { user_id: RUN_USER };
    },
    query: async (soql: string) => {
      if (soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1') {
        return page([{ Id: id, IsSandbox: sandbox }]);
      }
      if (soql === 'SELECT OrganizationType FROM Organization LIMIT 1') {
        return page([sandbox ? {} : { OrganizationType: 'Enterprise Edition' }]);
      }
      read.push(soql);
      // An administrator reads encrypted fields masked until given the permission.
      if (soql === 'SELECT PermissionsViewEncryptedData FROM UserPermissionAccess') {
        return page([{ PermissionsViewEncryptedData: false }]);
      }
      const statement = /FROM (\w+)(?: WHERE (.*?))?(?: ORDER BY [\w ,]+)?(?: LIMIT \d+)?$/.exec(
        soql,
      );
      const held = (rows[statement?.[1] ?? ''] ?? []).filter((row) => meets(row, statement?.[2]));
      if (/^SELECT COUNT\(\)/.test(soql))
        return { totalSize: held.length, done: true, records: [] };
      return page(held.map((row) => ({ ...row })));
    },
    queryMore: async () => page([]),
    tooling: {
      query: async (soql: string) => noFieldClassified(soql),
      queryMore: async () => page([]),
      describeGlobal: async () => ({ sobjects: [{ name: 'ApexClass' }] }),
    },
    request: async (request: string | { url: string }) => {
      const url = typeof request === 'string' ? request : request.url;
      if (url === '/limits') return limits;
      if (url.endsWith('/limits/recordCount')) {
        return {
          sObjects: Object.entries(rows).map(([name, held]) => ({ name, count: held.length })),
        };
      }
      return {};
    },
    bulk2: {
      createJob: (options: { object: string; operation: string }) => {
        let csv = '';
        let jobId: string | undefined;
        const job = { object: options.object, operation: options.operation, rows: 0 };
        jobs.push(job);
        const results = () => ({
          successfulResults: [...csvRows(csv), ...extra].map((row) => ({
            sf__Id: idOf(options.object),
            sf__Created: 'true',
            ...row,
          })),
          failedResults: [],
          unprocessedRecords: [],
        });
        const info = () => ({
          id: jobId,
          state: 'JobComplete',
          numberRecordsProcessed: csvRows(csv).length + extra.length,
          numberRecordsFailed: 0,
        });
        return {
          get id() {
            return jobId;
          },
          open: async () => {
            jobId = '750000000000001AAA';
          },
          uploadData: async (data: string) => {
            csv = data;
            job.rows = csvRows(csv).length;
          },
          close: async () => undefined,
          abort: async () => undefined,
          check: async () => info(),
          getAllResults: async () => results(),
        };
      },
      job: () => ({
        check: async () => ({ id: '750000000000001AAA', state: 'JobComplete' }),
        getSuccessfulResults: async () => [],
        getAllResults: async () => ({
          successfulResults: [],
          failedResults: [],
          unprocessedRecords: [],
        }),
        abort: async () => undefined,
      }),
    },
  };
  return { conn: conn as unknown as Connection, read, creates, updates, jobs };
}

/** Both fake orgs answering for SRC and TGT: the source holds the records, the target none. */
function withFakeOrgs(
  options: {
    source?: Partial<Parameters<typeof fakeOrg>[0]>;
    target?: Partial<Parameters<typeof fakeOrg>[0]>;
  } = {},
) {
  const orgs = {
    SRC: fakeOrg({ id: SOURCE_ORG, rows: sourceRows(), withLegacy: true, ...options.source }),
    TGT: fakeOrg({ id: TARGET_ORG, ...options.target }),
  };
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: '',
    instanceUrl: `https://${alias.toLowerCase()}.example.com`,
    accessToken: 'token',
  }));
  vi.mocked(makeConn).mockImplementation((org) => orgs[org.alias as keyof typeof orgs].conn);
  return orgs;
}

/** What the dry run of the whole org gives under `wholeOrg`. */
interface WholeOrgJson {
  wouldInsert: Array<{ objectApiName: string; rows: number; jobs: number; byRest: number }>;
  totalRows: number;
  requests: { target: { estimate: number }; source: { estimate: number } };
  leftOut: {
    objects: Array<{ objectApiName: string; reason: string }>;
    counts: Array<{ reason: string; count: number }>;
  };
  personalAsIs: Array<{ objectApiName: string; fields: string[] }>;
  managedPackages: string[];
}

describe('sandforge-clone --depth all, a clone of the whole org', () => {
  let stdout: string[];
  let stderr: string[];
  let printed: string[];

  beforeEach(() => {
    vi.clearAllMocks();
    stdout = [];
    stderr = [];
    printed = [];
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr.push(String(chunk));
      return true;
    });
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      printed.push(String(line));
    });
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      stderr.push(`${String(line)}\n`);
    });
    vi.mocked(askSf).mockImplementation(() => {
      throw new Error('sf org display reached');
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('its command line', () => {
    it('reads --depth all as a clone of the whole org: no record, no table, no question answered unless --yes', () => {
      const args = parseArgs(argv());

      expect(args).toMatchObject({
        depth: 'all',
        record: undefined,
        tables: undefined,
        anonymize: false,
        anonymizeGiven: false,
        yes: false,
        files: undefined,
      });
      expect(cloneInputOf(args)).toEqual({ inputMode: 'org' });
      expect(cloneInputLine(args)).toBe('the whole org');
      expect(wholeOrgRunConfig(args)).toMatchObject({ inputMode: 'org', depth: 'all' });
      expect(wholeOrgRunConfig(args)).not.toHaveProperty('customDepth');
      expect(cliRunSetup(args, TARGET_ORG)).toMatchObject({ depth: 'all', record: undefined });
      expect(parseArgs(argv('--yes', '--no-anonymize'))).toMatchObject({
        yes: true,
        anonymize: false,
        anonymizeGiven: true,
      });
    });

    it.each([
      ['--record', ['--record', '001000000000001AAA'], 'it starts from no record'],
      ['--object', ['--object', 'Account'], 'it starts from no table'],
      ['--where', ['--object', 'Account', '--where', "Name = 'x'"], 'it starts from no table'],
      ['--custom-depth', ['--custom-depth', '3'], 'it walks no depth'],
      ['--max-nodes', ['--max-nodes', '120'], 'refused past 1950 rather than cut'],
      ['--max', ['--max', '10'], 'it copies every row of what it takes'],
      ['--expand-orphans', ['--expand-orphans'], 'every parent it reaches is in the org'],
      ['--rehearse', ['--rehearse'], 'a rehearsal holds every row it prepares'],
      ['--upsert', ['--upsert'], 'its writes go as Bulk API jobs that insert'],
      ['--anonymize', ['--anonymize', '--no-anonymize'], 'give one of them'],
    ])('refuses %s with exit 2, in its words, before any org is reached', (flag, extra, why) => {
      expect(() => parseArgs(argv(...extra))).toThrow(ExitCalled);

      expect(vi.mocked(process.exit)).toHaveBeenCalledWith(2);
      expect(askSf).not.toHaveBeenCalled();
      expect(stderr.join('')).toContain(
        `--depth all clones the whole org, and does not go with ${flag}: `,
      );
      expect(stderr.join('')).toContain(why);
    });

    it('refuses a --template, whose choices are a walk’s, before any org is reached', () => {
      const dir = mkdtempSync(join(tmpdir(), 'sandforge-clone-all-template-'));
      try {
        const template = join(dir, 'template.json');
        writeFileSync(
          template,
          JSON.stringify({
            id: 't',
            name: 't',
            description: '',
            config: {
              inputMode: 'record',
              recordId: '001000000000001AAA',
              depth: 'direct',
              anonymizePII: false,
              skipEmpty: true,
              batchSize: 'auto',
            },
            objectCount: 0,
            recordCount: 0,
            createdAt: '2026-11-01T09:00:00.000Z',
            lastUsedAt: '2026-11-01T09:00:00.000Z',
          }),
        );

        expect(() => parseArgs(argv('--template', template))).toThrow(ExitCalled);
        expect(vi.mocked(process.exit)).toHaveBeenCalledWith(2);
        expect(stderr.join('')).toContain('does not go with --template: a template holds');
        expect(askSf).not.toHaveBeenCalled();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('refuses --yes with any other depth, which asks nothing, and takes --no-anonymize with any', () => {
      const args = [
        'node',
        'x',
        '--record',
        '001000000000001AAA',
        '--source',
        'S',
        '--target',
        'T',
      ];

      // A production source is anonymized at every depth unless told.
      expect(parseArgs([...args, '--no-anonymize'])).toMatchObject({
        anonymize: false,
        anonymizeGiven: true,
      });
      expect(() => parseArgs([...args, '--yes'])).toThrow(ExitCalled);
      expect(vi.mocked(process.exit)).toHaveBeenCalledWith(2);
      expect(stderr.join('')).toContain('--yes goes with --depth all');
    });

    it('names the whole org in what a removal calls the run, a few objects by name past a dozen', () => {
      const many = Array.from({ length: 14 }, (_, i) => ({ objectApiName: `O${i}__c` }));

      expect(cloneSubjectOf({ wholeOrg: true })).toBe('the whole org');
      expect(cloneSubjectOf({ wholeOrg: true, objects: many })).toBe(
        `the whole org (${many
          .slice(0, 12)
          .map((o) => o.objectApiName)
          .join(', ')} and 2 more object(s))`,
      );
      // A clone of tables keeps its names, as before.
      expect(cloneSubjectOf({ objects: [{ objectApiName: 'Account' }] })).toBe('Account');
    });
  });

  describe('its graph line', () => {
    it('says an object the target creates and does not let edit or delete apart from one it does not let write', () => {
      const line = wholeOrgGraphLine(
        {
          nodes: [],
          edges: [],
          totalRecords: 0,
          estimatedSizeMB: 0,
          estimatedDurationSeconds: 0,
          leftOut: [
            { objectApiName: 'AccountPartner', reason: 'createOnly', detail: 'noEdit' },
            { objectApiName: 'BusinessHours', reason: 'createOnly', detail: 'noDelete' },
            { objectApiName: 'AssetAction', reason: 'notWritable', detail: 'feature' },
          ],
        },
        { waves: [], cycleResolutions: [] },
        'SRC',
      );

      expect(line).toContain(
        '3 left out (2 creatable but not editable or deletable in the target, 1 not writable in the target)',
      );
    });
  });

  describe('its listing', () => {
    it('lists the objects it would copy, and what it leaves of the source with why, reading no row', async () => {
      const orgs = withFakeOrgs();

      expect(await run(argv('--list-objects', '--json'))).toBeUndefined();

      const listing = JSON.parse(stdout.join('')) as {
        wholeOrg?: boolean;
        objects: Array<{ objectApiName: string; included: boolean }>;
        leftOut: { objects: Array<{ objectApiName: string; reason: string }> };
      };
      expect(listing.wholeOrg).toBe(true);
      expect(listing.objects.map((o) => o.objectApiName)).toEqual([
        'Account',
        'Contact',
        'ns__Policy__c',
        'Ticket__c',
      ]);
      expect(listing.leftOut.objects).toContainEqual({
        objectApiName: 'Legacy__c',
        reason: 'missingInTarget',
      });
      expect(orgs.SRC.read.every((soql) => soql.startsWith('SELECT COUNT()'))).toBe(true);
    });
  });

  describe('its dry run', () => {
    it('counts no owner, reading no record, as its help says, whatever --owners asks', async () => {
      withFakeOrgs();

      expect(await run(argv('--dry-run', '--json', '--owners', 'same'))).toBeUndefined();

      const summary = JSON.parse(stdout.join('')) as Record<string, unknown>;
      expect(summary['dryRun']).toBe(true);
      expect(summary).not.toHaveProperty('owners');
      expect(stderr.join('')).not.toMatch(/^owners \(/m);
    });

    it('stops at the write gate once the source is counted, saying what each object would take, reading no row and writing nothing', async () => {
      const orgs = withFakeOrgs();

      expect(await run(argv('--dry-run', '--json'))).toBeUndefined();

      const summary = JSON.parse(stdout.join('')) as {
        dryRun: boolean;
        anonymize: boolean;
        wholeOrg: WholeOrgJson;
        wouldBeRefused?: string[];
      };
      expect(summary.dryRun).toBe(true);
      expect(summary.wholeOrg.wouldInsert).toEqual([
        { objectApiName: 'Contact', rows: 4, jobs: 0, byRest: 4 },
        { objectApiName: 'Account', rows: 3, jobs: 0, byRest: 3 },
        { objectApiName: 'ns__Policy__c', rows: 2, jobs: 0, byRest: 2 },
        { objectApiName: 'Ticket__c', rows: 2, jobs: 0, byRest: 2 },
      ]);
      expect(summary.wholeOrg.totalRows).toBe(11);
      // What it leaves of the source, each with why.
      expect(summary.wholeOrg.leftOut.objects).toEqual(
        expect.arrayContaining([
          { objectApiName: 'Legacy__c', reason: 'missingInTarget' },
          { objectApiName: 'Task', reason: 'empty' },
          expect.objectContaining({ objectApiName: 'User', reason: 'setup' }),
        ]),
      );
      // A sandbox source, nothing said: the personal fields go as they are, and say so.
      expect(summary.anonymize).toBe(false);
      expect(summary.wholeOrg.personalAsIs).toEqual([
        { objectApiName: 'Account', fields: ['Phone'] },
        { objectApiName: 'Contact', fields: ['LastName', 'Email'] },
      ]);
      expect(summary.wholeOrg.managedPackages).toEqual(['ns__Policy__c']);
      expect(summary).not.toHaveProperty('wouldBeRefused');
      // Its counts, and no row: no statement of the source selects a field,
      // but its record types and how the user it reads it as reads it.
      expect(orgs.SRC.read.filter((soql) => /^SELECT (?!COUNT\(\))/.test(soql))).toEqual([
        READ_AS_SOQL,
        expect.stringContaining('FROM RecordType'),
      ]);
      expect(orgs.TGT.creates).toEqual([]);
      expect(orgs.TGT.jobs).toEqual([]);
      expect(stderr.join('')).toContain('graph: the whole of SRC, 4 object(s) to copy');
      expect(stderr.join('')).toContain(
        'managed packages: 1 object(s) written, whose triggers and flows no mute reaches: ns__Policy__c',
      );
    });

    it('says in its --json what each org was sent, discovery’s among it, beside what its gate priced, never under it', async () => {
      const orgs = withFakeOrgs();
      // Each request either org took through its connection, as the org counts it.
      const taken = { SRC: 0, TGT: 0 };
      for (const alias of ['SRC', 'TGT'] as const) {
        const conn = orgs[alias].conn as unknown as {
          request: (...args: unknown[]) => Promise<unknown>;
        };
        const answer = conn.request.bind(conn);
        conn.request = async (...args: unknown[]) => {
          taken[alias]++;
          return answer(...args);
        };
      }

      expect(await run(argv('--dry-run', '--json'))).toBeUndefined();

      const summary = JSON.parse(stdout.join('')) as {
        apiRequests: {
          target: { estimate: number; sent: number };
          source: { estimate: number; sent: number };
          discovery: { source: number; target: number };
        };
      };
      expect(summary.apiRequests.target.sent).toBe(taken.TGT);
      expect(summary.apiRequests.source.sent).toBe(taken.SRC);
      // Discovery read the source's record counts, in one request; nothing of
      // the target went through its connection's request.
      expect(summary.apiRequests.discovery).toEqual({ source: 1, target: 0 });
      // Priced with what was sent before its gate, as sent.
      expect(summary.apiRequests.target.estimate).toBeGreaterThanOrEqual(taken.TGT);
      expect(summary.apiRequests.source.estimate).toBeGreaterThanOrEqual(taken.SRC);
      const said = stderr.join('');
      expect(said).toContain(discoveryRequestsLine({ source: 1, target: 0 }, 'SRC', 'TGT'));
      expect(said).toContain("of them, sent already by discovery: 0 of TGT's and 1 of SRC's");
    });

    it('counts an object of two thousand records or more as a Bulk API job, and the batches it takes', async () => {
      withFakeOrgs({ source: { rows: sourceRows(2_500) } });

      expect(await run(argv('--dry-run', '--json', '--max-total', '5000'))).toBeUndefined();

      const summary = JSON.parse(stdout.join('')) as {
        wholeOrg: WholeOrgJson & { bulkBatches?: { estimate: number } };
      };
      expect(summary.wholeOrg.wouldInsert[0]).toEqual({
        objectApiName: 'Ticket__c',
        rows: 2_500,
        jobs: 1,
        byRest: 0,
      });
      expect(summary.wholeOrg.bulkBatches?.estimate).toBeGreaterThan(0);
    });

    it('says the same of the org twice, its requests aside', async () => {
      withFakeOrgs();
      expect(await run(argv('--dry-run', '--json'))).toBeUndefined();
      const first = JSON.parse(stdout.join('')) as { wholeOrg: WholeOrgJson };
      stdout = [];
      withFakeOrgs();
      expect(await run(argv('--dry-run', '--json'))).toBeUndefined();
      const second = JSON.parse(stdout.join('')) as { wholeOrg: WholeOrgJson };

      expect(second.wholeOrg).toEqual(first.wholeOrg);
    });

    it('gives the question its run asks on a terminal before it writes, word for word, and none when a real run would be refused', async () => {
      // Agreed to without a terminal, as the MCP server's clone_org is, a run
      // given --yes asks nothing: the dry run is where its question is read.
      withFakeOrgs();
      expect(await run(argv('--dry-run', '--json'))).toBeUndefined();
      const question = (JSON.parse(stdout.join('')) as { wholeOrg: { question?: string } }).wholeOrg
        .question;
      expect(question).toMatch(/^Write 11 record\(s\) of 4 object\(s\) of SRC into TGT, /);
      expect(question).toContain('1 object(s) of managed packages');
      expect(question).toContain('3 personal field(s) of 2 object(s) copied as they are?');

      const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
      Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
      try {
        stdout = [];
        const declined = withFakeOrgs();
        vi.mocked(confirm).mockResolvedValueOnce(false);
        expect(await run(argv('--json'))).toBe(1);
        expect(vi.mocked(confirm).mock.calls[0]?.[0]).toBe(question);
        expect(declined.TGT.creates).toEqual([]);
      } finally {
        if (tty) Object.defineProperty(process.stdin, 'isTTY', tty);
        else delete (process.stdin as { isTTY?: boolean }).isTTY;
      }

      stdout = [];
      withFakeOrgs();
      expect(await run(argv('--dry-run', '--json', '--max-total', '5'))).toBe(1);
      expect(JSON.parse(stdout.join('')).wholeOrg).not.toHaveProperty('question');
    });

    it('exits 1, nothing written, when a real run would be refused, naming each refusal under its code', async () => {
      const orgs = withFakeOrgs({
        target: {
          limits: { ...LIMITS, DataStorageMB: { Max: 1_000, Remaining: 0 } },
        },
      });

      expect(await run(argv('--dry-run', '--json', '--max-total', '5'))).toBe(1);

      const summary = JSON.parse(stdout.join('')) as {
        wouldBeRefused: string[];
        wouldBeRefusedCodes: string[];
      };
      expect(summary.wouldBeRefusedCodes).toEqual(['MAX_TOTAL_EXCEEDED', 'STORAGE_EXCEEDED']);
      expect(summary.wouldBeRefused[0]).toContain(
        'The clone of the whole org would write 11 records, more than the 5 --max-total holds it to',
      );
      expect(orgs.TGT.creates).toEqual([]);
    });

    it('exits 1 on a dry run to a production target, which it reads all the same, naming PRODUCTION_TARGET as a real run is refused', async () => {
      // It ended on 0 with nothing a real run would be refused for: the dry
      // run did not type the target.
      const orgs = withFakeOrgs({ target: { sandbox: false } });

      expect(await run(argv('--dry-run', '--json'))).toBe(1);

      const summary = JSON.parse(stdout.join('')) as {
        wouldBeRefused: string[];
        wouldBeRefusedCodes: string[];
      };
      expect(summary.wouldBeRefusedCodes).toEqual(['PRODUCTION_TARGET']);
      expect(summary.wouldBeRefused[0]).toBe(
        'TGT is a production org (its Organization record says IsSandbox false, edition ' +
          'Enterprise Edition): sandforge clone writes to sandboxes and Developer Edition orgs ' +
          'only. Nothing was written; --dry-run, which only reads, runs against it.',
      );
      expect(stderr.join('')).toContain(
        `a real run would be refused (PRODUCTION_TARGET): ${summary.wouldBeRefused[0]}`,
      );
      expect(orgs.TGT.creates).toEqual([]);
    });

    it('offers a sample that fits, --fit share, when every record takes more data storage than the target has left, a dry run as a run', async () => {
      for (const flags of [['--dry-run'], ['--yes']]) {
        stdout = [];
        stderr = [];
        const orgs = withFakeOrgs({
          target: { limits: { ...LIMITS, DataStorageMB: { Max: 1_000, Remaining: 0 } } },
        });

        expect(await run(argv(...flags, '--json'))).toBe(1);

        const answer = JSON.parse(stdout.join('')) as {
          wouldBeRefused?: string[];
          wouldBeRefusedCodes?: string[];
          refused?: { code: string; message: string };
        };
        const said =
          flags[0] === '--dry-run'
            ? answer.wouldBeRefused?.[answer.wouldBeRefusedCodes?.indexOf('STORAGE_EXCEEDED') ?? -1]
            : answer.refused?.code === 'STORAGE_EXCEEDED'
              ? answer.refused.message
              : undefined;
        // As the panel offers a sample on the same refusal; the records per
        // object no clone of the whole org takes are no way out.
        expect(said).toContain(
          'TGT has 0 MB left of 1000 MB: copy a sample of the org that fits it (--fit share, ' +
            'its dry run first), leave objects out (--exclude-object) or narrow them (--filter), ' +
            'or free data storage in TGT.',
        );
        expect(said).not.toContain('lower the records per object');
        expect(orgs.TGT.creates).toEqual([]);
      }
    });

    it('gives what its gate counted as a dry run of tables does, which an environment reads and holds its run to', async () => {
      withFakeOrgs();

      expect(await run(argv('--dry-run', '--json'))).toBeUndefined();

      const printed = stdout.join('');
      const summary = JSON.parse(printed) as {
        result: { wouldInsertCount: number; failedCount: number };
        writePlan: { totalRows: number; objects: Array<{ objectApiName: string; rows: number }> };
        wholeOrg: WholeOrgJson;
      };
      expect(summary.writePlan.totalRows).toBe(summary.wholeOrg.totalRows);
      expect(summary.result).toEqual({
        wouldInsertCount: summary.wholeOrg.totalRows,
        failedCount: 0,
      });
      // Read by the environment's own reader, as its plan reads it: it read
      // neither, and counted a clone of the whole org as one that never came
      // to count.
      const counted = forgeDryRunCount(readForgeDryRun(printed));
      expect(counted.refusal).toBeUndefined();
      expect(counted.total).toBe(summary.wholeOrg.totalRows);
      expect(counted.objects.map(({ object, wouldCreate }) => [object, wouldCreate])).toEqual(
        summary.writePlan.objects.map(({ objectApiName, rows }) => [objectApiName, rows]),
      );
    });

    it('says which orgs its aliases named, which --planned-orgs holds its run to', async () => {
      withFakeOrgs();
      expect(await run(argv('--dry-run', '--json'))).toBeUndefined();
      const { sourceOrgId, targetOrgId } = JSON.parse(stdout.join('')) as Record<string, string>;
      expect([sourceOrgId, targetOrgId]).toEqual([SOURCE_ORG, TARGET_ORG]);
      const planned = ['--planned-orgs', `${sourceOrgId},${targetOrgId}`, '--yes', '--json'];

      // The target's sandbox refreshed since: nothing is read of the source, nor written.
      stderr = [];
      const moved = withFakeOrgs({ target: { id: '00D000000000003AAA' } });
      expect(await run(argv(...planned))).toBe(1);
      expect(stderr.join('')).toMatch(/^refused \(ORG_MOVED\): TGT answers as org/m);
      expect(moved.TGT.creates).toEqual([]);

      const same = withFakeOrgs();
      await run(argv(...planned));
      expect(same.TGT.creates).not.toEqual([]);
    });

    it('says on a dry run given --planned-orgs that its real run would be refused, and says nothing between the orgs planned', async () => {
      const ids = `${SOURCE_ORG},${TARGET_ORG}`;
      const dryRun = async () => {
        stdout = [];
        stderr = [];
        const code = await run(argv('--planned-orgs', ids, '--dry-run', '--json'));
        return { code, answer: JSON.parse(stdout.join('')) as Record<string, unknown> };
      };

      withFakeOrgs({ target: { id: '00D000000000003AAA' } });
      const moved = await dryRun();
      expect(moved.answer['wouldBeRefusedCodes']).toEqual(['ORG_MOVED']);
      expect(moved.answer['wouldBeRefused']).toEqual([
        expect.stringMatching(/^TGT answers as org 00D000000000003AAA, and the target planned was/),
      ]);
      expect(stderr.join('')).toMatch(/would be refused \(ORG_MOVED\): TGT answers as org/);
      expect(moved.code).toBe(1);

      withFakeOrgs();
      const same = await dryRun();
      expect(same.answer).not.toHaveProperty('wouldBeRefusedCodes');
      expect(stderr.join('')).not.toContain('ORG_MOVED');
      expect(same.code).toBeUndefined();
    });

    it('refuses --planned-orgs that names no two orgs', async () => {
      withFakeOrgs();
      expect(await run(argv('--planned-orgs', 'SRC,TGT', '--dry-run'))).toBe(2);
      expect(stderr.join('')).toContain('--planned-orgs takes two Organization Ids');
    });

    it('names the fields its records go without once it ran: its dry run reads none of the rows that carry one', async () => {
      const leftOut = async (flag: string) => {
        const orgs = withFakeOrgs();
        const describeAs = (
          org: 'SRC' | 'TGT',
          shown: (described: DescribeSObjectResult) => DescribeSObjectResult,
        ): void => {
          const conn = orgs[org].conn as unknown as {
            sobject: (name: string) => { describe: () => Promise<DescribeSObjectResult> };
            describe$: (name: string) => Promise<DescribeSObjectResult>;
          };
          const { sobject, describe$ } = conn;
          conn.sobject = (name) => {
            const asked = sobject(name);
            return { ...asked, describe: async () => shown(await asked.describe()) };
          };
          conn.describe$ = async (name) => shown(await describe$(name));
        };
        // The target's account has no Phone, and the user of the source reads
        // the contacts' Email masked: three and four rows have a value.
        describeAs('TGT', (described) => ({
          ...described,
          fields: described.fields.filter(({ name }) => name !== 'Phone'),
        }));
        describeAs('SRC', (described) => ({
          ...described,
          fields: described.fields.map((field) =>
            field.name === 'Email' ? { ...field, type: 'encryptedstring' as const } : field,
          ),
        }));
        stdout.length = 0;
        expect(await run(argv(flag, '--json', '--no-anonymize'))).toBeUndefined();
        const { result } = JSON.parse(stdout.join('')) as { result: Record<string, unknown> };
        return [result['fieldsNotWritten'], result['encryptedFieldsLeftOut']];
      };

      expect(await leftOut('--dry-run')).toEqual([undefined, undefined]);
      expect(await leftOut('--yes')).toEqual([
        [{ objectApiName: 'Account', field: 'Phone', reason: 'absent', rows: 3 }],
        [{ objectApiName: 'Contact', fields: ['Email'] }],
      ]);
    });

    it('leaves out what --exclude-object names before discovery counts or describes it', async () => {
      const orgs = withFakeOrgs();

      expect(
        await run(argv('--dry-run', '--json', '--exclude-object', 'Ticket__c')),
      ).toBeUndefined();

      // Left out after discovery, it was counted and described all the same,
      // and took its place under the 1950 objects one run writes.
      expect(orgs.SRC.read.filter((soql) => /\bFROM Ticket__c\b/.test(soql))).toEqual([]);
      const summary = JSON.parse(stdout.join('')) as { wholeOrg: WholeOrgJson };
      expect(summary.wholeOrg.leftOut.objects).toContainEqual({
        objectApiName: 'Ticket__c',
        reason: 'excludedByUser',
      });
      expect(summary.wholeOrg.wouldInsert.map((object) => object.objectApiName)).not.toContain(
        'Ticket__c',
      );
    });

    it('is refused NOTHING_TO_CLONE, exit 1, when --exclude-object leaves out every object, a dry run as a run', async () => {
      const everyObject = ['Account', 'Contact', 'ns__Policy__c', 'Ticket__c'].flatMap((name) => [
        '--exclude-object',
        name,
      ]);
      const runs = join(String(process.env['SANDFORGE_JOURNAL_DIR']), 'forge-runs');
      const journalsBefore = existsSync(runs) ? readdirSync(runs).length : 0;
      for (const flags of [['--dry-run'], ['--yes']]) {
        stdout = [];
        stderr = [];
        const orgs = withFakeOrgs();

        expect(await run(argv(...flags, '--json', ...everyObject))).toBe(1);

        const answer = JSON.parse(stdout.join('')) as {
          dryRun: boolean;
          refused: { code: string; message: string };
        };
        expect(answer.dryRun).toBe(flags[0] === '--dry-run');
        expect(answer.refused.code).toBe('NOTHING_TO_CLONE');
        expect(answer.refused.message).toContain('4 of them by name');
        expect(stderr.join('')).toContain('refused (NOTHING_TO_CLONE): Nothing to clone');
        expect(stderr.join('')).not.toContain('write gate:');
        expect(orgs.TGT.creates).toEqual([]);
        expect(orgs.TGT.jobs).toEqual([]);
      }
      // No journal kept for a run that has nothing to write.
      expect(existsSync(runs) ? readdirSync(runs).length : 0).toBe(journalsBefore);
    });

    it('anonymizes by default a source its Organization record says is a production org', async () => {
      withFakeOrgs({ source: { sandbox: false } });

      expect(await run(argv('--dry-run', '--json'))).toBeUndefined();

      const summary = JSON.parse(stdout.join('')) as {
        anonymize: boolean;
        personalFieldsCopied: Record<string, string[]>;
        wholeOrg: WholeOrgJson & { question: string };
      };
      expect(summary.anonymize).toBe(true);
      expect(summary.wholeOrg.personalAsIs).toEqual([]);
      expect(stderr.join('')).toContain('anonymize: on, SRC being a production org');
      // The names of the accounts go as they are, and whoever says yes reads so.
      expect(summary.personalFieldsCopied).toEqual({ Account: ['Name'] });
      expect(summary.wholeOrg.question).toContain(
        "; people's names, emails and phone numbers anonymized in the fields SandForge " +
          'recognizes; copied as they are: 1 field(s) of 1 object(s) such as account names, ' +
          'addresses and long texts, every text of one line, and any field SandForge does not ' +
          'recognize',
      );
      expect(summary.wholeOrg.question).not.toContain('no personal field copied as it is');

      stdout = [];
      withFakeOrgs({ source: { sandbox: false } });
      expect(await run(argv('--dry-run', '--json', '--anonymize-everything'))).toBeUndefined();
      const all = JSON.parse(stdout.join('')) as typeof summary;
      expect(all.personalFieldsCopied).toEqual({});
      expect(all.wholeOrg.question).toContain(
        '; names, emails, phone numbers, addresses and texts anonymized in the fields SandForge ' +
          'recognizes; copied as they are: in a text, the first or last name alone of someone the ' +
          'record is not about (but for a last name after a title such as Mrs) and the name of someone whose record the clone does not read, and any field SandForge does not recognize',
      );
      expect(all.wholeOrg.question).not.toContain('every personal field');
      // It reads the names of records it does not copy, and replaces them too.
      expect(stderr.join('')).toContain(shortTextsLine(true, true));
      expect(stderr.join('')).not.toContain('someone it does not copy stays');

      stdout = [];
      withFakeOrgs({ source: { sandbox: false } });
      expect(await run(argv('--dry-run', '--json', '--no-anonymize'))).toBeUndefined();
      const asIs = JSON.parse(stdout.join('')) as { anonymize: boolean; wholeOrg: WholeOrgJson };
      expect(asIs.anonymize).toBe(false);
      expect(asIs.wholeOrg.personalAsIs.length).toBeGreaterThan(0);
    });

    it('refuses --files from a production source anonymized by default until the files are accepted as they are', async () => {
      withFakeOrgs({ source: { sandbox: false } });

      expect(await run(argv('--dry-run', '--files'))).toBe(2);

      expect(stderr.join('')).toContain('--files: SRC is a production org');
      expect(stderr.join('')).toContain('--files-as-is');
    });
  });

  describe('its run', () => {
    it('is refused at its gate, nothing written, when no one is there to answer its question, which names what it would do', async () => {
      const orgs = withFakeOrgs();

      expect(await run(argv('--json'))).toBe(1);

      const refused = (
        JSON.parse(stdout.join('')) as { refused: { code: string; message: string } }
      ).refused;
      expect(refused.code).toBe('CONFIRMATION_UNAVAILABLE');
      expect(refused.message).toContain('11 record(s) of 4 object(s) of SRC into TGT');
      expect(refused.message).toContain('1 object(s) of managed packages');
      expect(refused.message).toContain('3 personal field(s) of 2 object(s) copied as they are');
      expect(refused.message).toContain('give --yes');
      expect(orgs.TGT.creates).toEqual([]);
    });

    it('asks on the terminal, naming what it would do, and writes nothing once declined', async () => {
      const orgs = withFakeOrgs();
      const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
      Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
      try {
        vi.mocked(confirm).mockResolvedValueOnce(false);
        expect(await run(argv('--json'))).toBe(1);
        expect(vi.mocked(confirm)).toHaveBeenCalledWith(
          expect.stringMatching(/^Write 11 record\(s\) of 4 object\(s\) of SRC into TGT/),
          undefined,
          expect.any(AbortSignal),
        );
        expect(JSON.parse(stdout.join('')).refused.code).toBe('WRITE_DECLINED');
        expect(orgs.TGT.creates).toEqual([]);

        // Answered yes, it writes.
        stdout = [];
        const answered = withFakeOrgs();
        vi.mocked(confirm).mockResolvedValueOnce(true);
        expect(await run(argv('--json'))).toBeUndefined();
        expect(answered.TGT.creates.length).toBeGreaterThan(0);
      } finally {
        if (tty) Object.defineProperty(process.stdin, 'isTTY', tty);
        else delete (process.stdin as { isTTY?: boolean }).isTTY;
      }
    });

    describe('of more than 10,000 records, into a sandbox marked Staging', () => {
      const MARKED = 'TGT is a sandbox marked Staging, which may hold real data.';
      const large = () => withFakeOrgs({ source: { rows: sourceRows(10_000) } });

      beforeEach(() => keepStagingMark(TARGET_ORG, true));
      afterEach(() => keepStagingMark(TARGET_ORG, false));

      it('is refused with --yes, nothing written, as its dry run says, unless the line accepts it', async () => {
        const orgs = large();

        expect(await run(argv('--json', '--yes', '--max-total', '20000'))).toBe(1);
        const { refused } = JSON.parse(stdout.join('')) as {
          refused: { code: string; message: string };
        };
        expect(refused.code).toBe('STAGING_UNCONFIRMED');
        expect(refused.message).toContain(MARKED);
        expect(orgs.TGT.creates).toEqual([]);

        stdout = [];
        large();
        expect(await run(argv('--dry-run', '--json', '--max-total', '20000'))).toBe(1);
        expect(JSON.parse(stdout.join('')).wouldBeRefused).toEqual([refused.message]);

        stdout = [];
        large();
        const accepted = argv('--dry-run', '--json', '--max-total', '20000', '--accept-staging');
        expect(await run(accepted)).toBeUndefined();
        expect(JSON.parse(stdout.join('')).wholeOrg.question).toMatch(/^Write 10009 record/);
      });

      it('says so in the one question it asks at a terminal, and writes nothing once declined', async () => {
        const orgs = large();
        const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
        Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
        try {
          vi.mocked(confirm).mockResolvedValueOnce(false);
          expect(await run(argv('--max-total', '20000'))).toBe(1);
        } finally {
          if (tty) Object.defineProperty(process.stdin, 'isTTY', tty);
          else delete (process.stdin as { isTTY?: boolean }).isTTY;
        }
        expect(vi.mocked(confirm).mock.calls.map(([question]) => question)).toEqual([
          expect.stringMatching(/^TGT is a sandbox marked Staging, .* data\. Write 10009 record/),
        ]);
        expect(orgs.TGT.creates).toEqual([]);
      });
    });

    it('stops at a Ctrl-C while its question waits on the terminal: nothing written, no journal left, the exit of a signal', async () => {
      const orgs = withFakeOrgs();
      const runs = join(String(process.env['SANDFORGE_JOURNAL_DIR']), 'forge-runs');
      const journals = (): string[] => (existsSync(runs) ? readdirSync(runs).sort() : []);
      const journalsBefore = journals();
      const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
      Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
      // Ctrl-C on a terminal waiting for the answer: no answer ever comes,
      // unless the question is told the run stopped. A terminal closed, it
      // would read as a no.
      vi.mocked(confirm).mockImplementationOnce(
        (_question, _streams, signal?: AbortSignal) =>
          new Promise<boolean>((resolve) => {
            signal?.addEventListener('abort', () => resolve(false));
            process.emit('SIGINT', 'SIGINT');
            setTimeout(() => resolve(false), 200);
          }),
      );
      try {
        expect(await run(argv('--json'))).toBe(130);
      } finally {
        if (tty) Object.defineProperty(process.stdin, 'isTTY', tty);
        else delete (process.stdin as { isTTY?: boolean }).isTTY;
      }

      // Waiting on the answer, the clone said it stopped and went on waiting;
      // a second Ctrl-C killed it, its journal left without an end.
      expect(stderr.join('')).toContain('the clone stopped before it wrote anything');
      expect(stderr.join('')).not.toContain('WRITE_DECLINED');
      expect(orgs.TGT.creates).toEqual([]);
      expect(stdout.join('')).toBe('');
      expect(journals()).toEqual(journalsBefore);
    });

    it('says its stop at the question on the line after it, with no blank line before what it says next', async () => {
      withFakeOrgs();
      const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
      Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
      const actual = await vi.importActual<typeof import('./prompt.js')>('./prompt.js');
      // The question asked on a terminal that writes where the command's
      // stderr goes, and a Ctrl-C once it waits on the answer.
      vi.mocked(confirm).mockImplementationOnce((question, _streams, signal?: AbortSignal) => {
        const input = Object.assign(new PassThrough(), { isTTY: true });
        const output = new Writable({
          write(chunk: Buffer, _encoding, done) {
            process.stderr.write(String(chunk));
            done();
          },
        });
        const asking = actual.confirm(question, { input, output }, signal);
        process.emit('SIGINT', 'SIGINT');
        return asking;
      });
      try {
        expect(await run(argv('--json'))).toBe(130);
      } finally {
        if (tty) Object.defineProperty(process.stdin, 'isTTY', tty);
        else delete (process.stdin as { isTTY?: boolean }).isTTY;
      }

      // The question's line ended once, by the stop's: a second newline, the
      // question's own as it stopped, left a blank line under it.
      expect(stderr.join('')).toContain(
        '[y/N] \ninterrupted: the clone stops after the call under way, and says what it ' +
          'created (Ctrl-C again ends it at once)\n' +
          'interrupted at its question: the clone stopped before it wrote anything\n',
      );
    });

    it('writes the whole org with --yes, keeps its journal, and leaves a summary its removal reads as the whole org', async () => {
      const orgs = withFakeOrgs();

      expect(await run(argv('--json', '--yes'))).toBeUndefined();

      const text = stdout.join('');
      const document = JSON.parse(text) as {
        wholeOrg?: boolean;
        journal: string;
        result: { status: string; successCount: number };
      };
      expect(document.wholeOrg).toBe(true);
      expect(document.result).toMatchObject({ status: 'success', successCount: 11 });
      expect(orgs.TGT.creates.map((call) => call.name).sort()).toEqual(
        ['Account', 'Contact', 'Ticket__c', 'ns__Policy__c'].sort(),
      );
      expect(stderr.join('')).toContain('--yes: written without the question');

      const parsed = parseRunSummary(text);
      if ('refusal' in parsed) throw new Error(parsed.refusal);
      expect(parsed.summary.wholeOrg).toBe(true);
      expect(wholeOrgSweepLine(parsed.summary, { sweep: false, sweepList: false })).toContain(
        'the sweep is off for a clone of the whole org',
      );
      expect(wholeOrgSweepLine(parsed.summary, { sweep: true, sweepList: false })).toBeUndefined();

      const ofJournal = await runSummaryOfFile(
        document.journal,
        readFileSync(document.journal, 'utf8'),
        'TGT',
      );
      if ('refusal' in ofJournal) throw new Error(ofJournal.refusal);
      expect(ofJournal.summary.wholeOrg).toBe(true);
      expect(ofJournal.summary.record).toBeUndefined();
      expect(cloneSubjectOf(ofJournal.summary)).toBe(
        'the whole org (Account, Contact, Ticket__c, ns__Policy__c)',
      );
      expect(removalPlan(ofJournal.summary).reduce((sum, o) => sum + o.ids.length, 0)).toBe(11);
    });

    it('sends an object of two thousand records as a Bulk API job, and its removal takes what the job wrote that no row was matched to', async () => {
      const made = { Name: 'Made by the target as the job ran' };
      const orgs = withFakeOrgs({ source: { rows: sourceRows(2_000) }, target: { extra: [made] } });

      expect(await run(argv('--json', '--yes', '--max-total', '5000'))).toBeUndefined();

      expect(orgs.TGT.jobs).toEqual([{ object: 'Ticket__c', operation: 'insert', rows: 2_000 }]);
      // The other objects, under two thousand records, by REST.
      expect(orgs.TGT.creates.map((call) => call.name)).not.toContain('Ticket__c');
      const document = JSON.parse(stdout.join('')) as { journal: string };
      const journal = readFileSync(document.journal, 'utf8');
      expect(journal).toContain(`["${UNATTRIBUTED_TAG}","Ticket__c",`);

      const ofJournal = await runSummaryOfFile(document.journal, journal, 'TGT');
      if ('refusal' in ofJournal) throw new Error(ofJournal.refusal);
      const plan = removalPlan(ofJournal.summary);
      const ticketIds = plan.find((o) => o.objectApiName === 'Ticket__c')?.ids ?? [];
      // Each record the job wrote, the one no row was sent for among them.
      expect(ticketIds).toHaveLength(2_001);
      expect(new Set(ticketIds).size).toBe(2_001);
    });

    it('is taken up from its journal once stopped part way, each record written once', async () => {
      const first = withFakeOrgs({ target: { interruptOn: 'Contact' } });

      expect(await run(argv('--json', '--yes'))).toBe(130);

      const stopped = JSON.parse(stdout.join('')) as { interrupted?: boolean; journal: string };
      expect(stopped.interrupted).toBe(true);
      const wroteFirst = first.TGT.creates.map((call) => call.name);
      expect(wroteFirst).toContain('Account');

      stdout = [];
      const second = withFakeOrgs({ target: { firstId: 500 } });
      expect(await run(argv('--json', '--yes', '--resume', stopped.journal))).toBeUndefined();

      const taken = JSON.parse(stdout.join('')) as { result: { status: string } };
      expect(taken.result.status).toBe('success');
      expect(stderr.join('')).toContain(`taking up the run of ${stopped.journal}`);
      // What the first part wrote is linked to, never written again.
      const written = [...first.TGT.creates, ...second.TGT.creates].flatMap((call) =>
        call.rows.map((row) => `${call.name}:${String(row['Name'] ?? row['LastName'])}`),
      );
      expect(written.sort()).toEqual(
        [
          'Account:One',
          'Account:Two',
          'Account:Three',
          'Contact:A',
          'Contact:B',
          'Contact:C',
          'Contact:D',
          'ns__Policy__c:P1',
          'ns__Policy__c:P2',
          'Ticket__c:Ticket 1',
          'Ticket__c:Ticket 2',
        ].sort(),
      );
    });

    describe('when its target goes away part way', () => {
      const sessionExpired = () =>
        Object.assign(new Error('Session expired or invalid'), { errorCode: 'INVALID_SESSION_ID' });
      /** Every record of the source, as a run that nothing stops writes them. */
      const EVERY_RECORD = [
        'Account:One',
        'Account:Two',
        'Account:Three',
        'Contact:A',
        'Contact:B',
        'Contact:C',
        'Contact:D',
        'ns__Policy__c:P1',
        'ns__Policy__c:P2',
        'Ticket__c:Ticket 1',
        'Ticket__c:Ticket 2',
      ].sort();
      const writtenBy = (...orgs: Array<ReturnType<typeof withFakeOrgs>>): string[] =>
        orgs
          .flatMap(({ TGT }) => TGT.creates)
          .flatMap((call) =>
            call.rows.map((row) => `${call.name}:${String(row['Name'] ?? row['LastName'])}`),
          )
          .sort();

      it('stops there, says what it wrote and how it goes on, and the run it is taken up by writes the rest', async () => {
        const first = withFakeOrgs({ target: { dieOn: 'Contact', dieWith: sessionExpired } });

        expect(await run(argv('--json', '--yes'))).toBe(1);

        const stopped = JSON.parse(stdout.join('')) as {
          journal: string;
          error: string;
          result: { successCount: number };
        };
        expect(stopped.error).toContain('Session expired or invalid');
        expect(stopped.result.successCount).toBe(writtenBy(first).length);
        const said = stderr.join('');
        expect(said).toContain('sf org login web --alias TGT');
        expect(said).toContain(`--resume ${typedWord(stopped.journal)}`);
        expect(said).not.toContain('FATAL');

        stdout = [];
        const second = withFakeOrgs({ target: { firstId: 500 } });
        expect(await run(argv('--json', '--yes', '--resume', stopped.journal))).toBeUndefined();

        const taken = JSON.parse(stdout.join('')) as { result: { status: string } };
        expect(taken.result.status).toBe('success');
        expect(writtenBy(first, second)).toEqual(EVERY_RECORD);
      });

      it('leaves every record it did not write to the run it is taken up by, stopped by Ctrl-C as its session ended', async () => {
        const first = withFakeOrgs({
          target: { dieOn: 'Contact', dieWith: sessionExpired, interruptOn: 'Contact' },
        });

        expect(await run(argv('--json', '--yes'))).toBe(130);

        const { journal } = JSON.parse(stdout.join('')) as { journal: string };
        stdout = [];
        const second = withFakeOrgs({ target: { firstId: 500 } });
        expect(await run(argv('--json', '--yes', '--resume', journal))).toBeUndefined();
        expect(writtenBy(first, second)).toEqual(EVERY_RECORD);
      });

      it('names its journal again when the run that took it up stopped where it did, having written nothing, and the next one writes the rest once', async () => {
        const first = withFakeOrgs({ target: { dieOn: 'Contact', dieWith: sessionExpired } });
        expect(await run(argv('--json', '--yes'))).toBe(1);
        const { journal } = JSON.parse(stdout.join('')) as { journal: string };

        stdout = [];
        stderr = [];
        withFakeOrgs({ target: { firstId: 500, dieOn: 'Contact', dieWith: sessionExpired } });
        expect(await run(argv('--json', '--yes', '--resume', journal))).toBe(1);

        const again = JSON.parse(stdout.join('')) as { journal?: string };
        expect(again.journal).toBe(journal);
        expect(existsSync(journal)).toBe(true);
        const said = stderr.join('');
        expect(said).toContain(`--resume ${typedWord(journal)} writes what is left`);
        expect(said).not.toContain('Then run the clone again.');

        stdout = [];
        const third = withFakeOrgs({ target: { firstId: 900 } });
        expect(await run(argv('--json', '--yes', '--resume', journal))).toBeUndefined();
        expect(writtenBy(first, third)).toEqual(EVERY_RECORD);
      });

      it('is still taken up once the target has room again, refused for its storage in between', async () => {
        const first = withFakeOrgs({ target: { dieOn: 'Contact', dieWith: sessionExpired } });
        expect(await run(argv('--json', '--yes'))).toBe(1);
        const { journal } = JSON.parse(stdout.join('')) as { journal: string };
        const kept = readFileSync(journal, 'utf8');

        stdout = [];
        stderr = [];
        const full = withFakeOrgs({
          target: { limits: { ...LIMITS, DataStorageMB: { Max: 1_000, Remaining: 0 } } },
        });
        expect(await run(argv('--json', '--yes', '--resume', journal))).toBe(1);
        const { refused } = JSON.parse(stdout.join('')) as {
          refused: { code: string; message: string };
        };
        expect(refused.code).toBe('STORAGE_EXCEEDED');
        // Neither a sample nor fewer objects: a run taken up is written as it began.
        expect(refused.message).toContain(
          'free data storage in TGT, then take the run up again. Nothing was written.',
        );
        expect(refused.message).toContain('What the run has left to write takes about');
        expect(full.TGT.creates).toEqual([]);
        // What the run its target left wrote stays its journal's, to take up.
        expect(readFileSync(journal, 'utf8').startsWith(kept)).toBe(true);

        stdout = [];
        const third = withFakeOrgs({ target: { firstId: 900 } });
        expect(await run(argv('--json', '--yes', '--resume', journal))).toBeUndefined();
        expect(writtenBy(first, third)).toEqual(EVERY_RECORD);
      });

      it('keeps the journal of a run whose call went without an answer before its session ended, and names it to take the run up', async () => {
        let calls = 0;
        const first = withFakeOrgs({
          target: {
            dieOn: 'Account',
            dieWith: () =>
              calls++ === 0
                ? Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
                : sessionExpired(),
          },
        });
        expect(await run(argv('--json', '--yes'))).toBe(1);

        const stopped = JSON.parse(stdout.join('')) as {
          journal?: string;
          result: {
            successCount: number;
            mayHaveBeenWritten?: Array<{ objectApiName: string; sourceIds: string[] }>;
          };
        };
        expect(first.TGT.creates).toEqual([]);
        expect(stopped.result.successCount).toBe(0);
        expect(stopped.result.mayHaveBeenWritten).toEqual([
          { objectApiName: 'Account', sourceIds: expect.any(Array) },
        ]);
        expect(stopped.result.mayHaveBeenWritten?.[0].sourceIds).toHaveLength(3);
        const journal = String(stopped.journal);
        expect(existsSync(journal)).toBe(true);
        const said = stderr.join('');
        expect(said).toContain(`--resume ${typedWord(journal)} writes what is left`);
        expect(said).not.toContain('Then run the clone again.');

        stdout = [];
        const second = withFakeOrgs({ target: { firstId: 500 } });
        // Eleven minutes on: until ten had passed, the target could still be running the call.
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });
        try {
          expect(await run(argv('--json', '--yes', '--resume', journal))).toBeUndefined();
        } finally {
          vi.useRealTimers();
        }
        expect(writtenBy(second)).toEqual(EVERY_RECORD);
      });

      it('goes on past a call the target refused whole, and is taken up for the records never sent', async () => {
        const first = withFakeOrgs({
          target: {
            dieOn: 'Contact',
            dieOnce: true,
            dieWith: () =>
              Object.assign(new Error('Your request ran too long'), {
                errorCode: 'REQUEST_RUNNING_TOO_LONG',
              }),
          },
        });

        expect(await run(argv('--json', '--yes'))).toBe(3);

        const partial = JSON.parse(stdout.join('')) as {
          journal: string;
          result: { status: string };
        };
        expect(partial.result.status).toBe('partial');
        expect(stderr.join('')).toContain(
          'Contact: a call failed, and the records after it were not sent to TGT. ' +
            `The same line with --resume ${typedWord(partial.journal)} sends them, and nothing twice.`,
        );

        stdout = [];
        const second = withFakeOrgs({ target: { firstId: 500 } });
        expect(await run(argv('--json', '--yes', '--resume', partial.journal))).toBeUndefined();
        expect(writtenBy(first, second)).toEqual(EVERY_RECORD);
      });
    });

    it('is taken up for the contracts the target would not take back past Draft', async () => {
      const statuses = {
        ContractStatus: [
          { Id: '1', ApiName: 'Draft', StatusCode: 'Draft' },
          { Id: '2', ApiName: 'Activated', StatusCode: 'Activated' },
        ],
      };
      const contract = { Id: '800000000000001AAA', Status: 'Activated' };
      DESCRIBES['Contract'] = object('Contract', '800', [
        { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
        { name: 'Status', type: 'picklist', nillable: false },
      ]);
      try {
        const source = {
          rows: {
            ...sourceRows(),
            Contract: [{ ...contract, AccountId: '001000000000001AAA' }],
          },
        };
        const refuseUpdate = 'A contract needs a signature';
        const first = withFakeOrgs({ source, target: { rows: statuses, refuseUpdate } });
        expect(await run(argv('--json', '--yes'))).toBe(3);

        const partial = JSON.parse(stdout.join('')) as { journal: string };
        const written = first.TGT.creates.filter(({ name }) => name === 'Contract');
        expect(written.flatMap(({ rows }) => rows.map((row) => row['Status']))).toEqual(['Draft']);
        expect(stderr.join('')).toContain(
          `Contract: 1 still in Draft in TGT. The same line with --resume ${typedWord(partial.journal)} ` +
            'gives them their status back, once TGT takes it.',
        );

        stdout = [];
        const second = withFakeOrgs({ source, target: { rows: statuses, firstId: 500 } });
        expect(await run(argv('--json', '--yes', '--resume', partial.journal))).toBeUndefined();
        expect(second.TGT.creates).toEqual([]);
        expect(second.TGT.updates).toEqual([
          { name: 'Contract', rows: [{ Id: expect.any(String), Status: 'Activated' }] },
        ]);
      } finally {
        delete DESCRIBES['Contract'];
      }
    });

    it('keeps the user it wrote as in its journal and its summary, and the removal of its journal takes the duplicate record sets the target made of its records', async () => {
      // Live (GC22 D1), the command line kept the user nowhere: the removal
      // of its journal, which reads the sets only when it knows that user,
      // left the two the target's Lead and Contact rules made, empty.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-13T09:07:00.000Z'));
      try {
        withFakeOrgs();
        expect(await run(argv('--json', '--yes'))).toBeUndefined();
        const document = JSON.parse(stdout.join('')) as {
          journal: string;
          result: {
            runUserId?: string;
            remapTable: Record<string, string>;
            createdByObject: Array<{ objectApiName: string; sourceIds: string[] }>;
          };
        };
        expect(document.result.runUserId).toBe(RUN_USER);

        // The target as the run left it: its records, and the set the
        // org's Automated Process user made of two of its contacts, with an
        // item naming each.
        const AUTOMATED = '005000000000003AAA';
        const SET = '0GK000000000001AAA';
        const org = new MemoryRemovalOrg({
          Contact: [
            { childSObject: 'DuplicateRecordItem', field: 'RecordId', cascadeDelete: true },
          ],
        });
        const contacts: string[] = [];
        for (const { objectApiName, sourceIds } of document.result.createdByObject) {
          for (const sourceId of sourceIds) {
            const id = document.result.remapTable[sourceId];
            org.add(objectApiName, { Id: id, CreatedById: RUN_USER, LastModifiedById: RUN_USER });
            if (objectApiName === 'Contact') contacts.push(id);
          }
        }
        const made = { CreatedById: AUTOMATED, LastModifiedById: AUTOMATED };
        org.add('DuplicateRecordSet', { Id: SET, ...made });
        contacts.slice(0, 2).forEach((recordId, n) =>
          org.add('DuplicateRecordItem', {
            Id: `0GL00000000000${n + 1}AAA`,
            RecordId: recordId,
            DuplicateRecordSetId: SET,
            ...made,
          }),
        );
        vi.mocked(removalOrg).mockReturnValue(org as unknown as RemovalOrg);
        stdout = [];

        expect(
          await run([
            'node',
            'sandforge-clone.ts',
            '--remove',
            document.journal,
            '--target',
            'TGT',
            '--json',
          ]),
        ).toBeUndefined();

        expect(org.all('DuplicateRecordSet')).toEqual([]);
        expect(org.all('Contact')).toEqual([]);
        expect(JSON.parse(stdout.join(''))).toMatchObject({
          result: {
            status: 'success',
            objects: expect.arrayContaining([
              expect.objectContaining({ objectApiName: 'DuplicateRecordSet', deleted: 1 }),
            ]),
          },
        });
        const [head] = readFileSync(document.journal, 'utf8').split('\n');
        expect(JSON.parse(head)).toMatchObject({ run: { runUserId: RUN_USER } });
      } finally {
        vi.mocked(removalOrg).mockReset();
        vi.useRealTimers();
      }
    });

    it('is refused at its gate before its question, with --yes too, for what the target has not left, naming each refusal', async () => {
      const orgs = withFakeOrgs({
        target: { limits: { ...LIMITS, DataStorageMB: { Max: 1_000, Remaining: 0 } } },
      });

      expect(await run(argv('--json', '--yes', '--max-total', '5'))).toBe(1);

      const refused = JSON.parse(stdout.join('')) as {
        refused: { code: string; message: string };
        alsoRefused?: Array<{ code: string }>;
      };
      expect(refused.refused.code).toBe('MAX_TOTAL_EXCEEDED');
      expect(refused.alsoRefused?.map((also) => also.code)).toEqual(['STORAGE_EXCEEDED']);
      expect(stderr.join('')).not.toContain('--yes: written without the question');
      expect(orgs.TGT.creates).toEqual([]);
    });

    it('writes the plan of every record the MCP server keeps of its dry run, held to the count of that plan', async () => {
      withFakeOrgs();
      const dryRun = argv('--dry-run', '--json').slice(2);
      expect(await run(['node', 'sandforge-clone.ts', ...dryRun])).toBeUndefined();
      const planned = dryRunPlanOf(JSON.parse(stdout.join('')));
      expect(planned).toMatchObject({ mode: 'whole', totalRows: 11 });
      const journals = String(process.env['SANDFORGE_JOURNAL_DIR']);
      const receipt = await keepClonePlan(journals, {
        source: 'SRC',
        target: 'TGT',
        dryRunArgs: dryRun,
        planned: planned!,
        accepted: [],
      });
      stdout = [];
      stderr = [];
      const summary = join(journals, `${receipt.id}-run.json`);

      const orgs = withFakeOrgs();
      const line = clonePlanRunLine(receipt, { summary });
      expect(line.slice(line.indexOf('--max-total'), line.indexOf('--max-total') + 2)).toEqual([
        '--max-total',
        '11',
      ]);
      expect(await run(['node', 'sandforge-clone.ts', ...line])).toBeUndefined();

      const document = JSON.parse(stdout.join('')) as {
        journal: string;
        result: { status: string };
      };
      expect(document.result.status).toBe('success');
      expect(orgs.TGT.creates.reduce((sum, { rows }) => sum + rows.length, 0)).toBe(11);
      expect(stderr.join('')).toContain('--yes: written without the question: 11 record(s)');
      expect(JSON.parse(readFileSync(summary, 'utf8'))).toMatchObject({
        journal: document.journal,
      });
    });

    it('says to the reader of clone_org that the source grew past the count of its plan, nothing written', async () => {
      // clone_org writes a plan held to the count its dry run gave: past it,
      // the source holds more than was shown, and only a new plan says it.
      vi.stubEnv(RELAYED_BY_VARIABLE, CLONE_ORG_RELAY);
      try {
        const orgs = withFakeOrgs();

        expect(await run(argv('--json', '--yes', '--max-total', '5'))).toBe(1);

        const refused = (JSON.parse(stdout.join('')) as { refused: Record<string, unknown> })
          .refused;
        expect(refused).toEqual({
          code: 'MAX_TOTAL_EXCEEDED',
          message:
            'The clone of the whole org would write 11 records, more than the 5 its plan ' +
            'counted: the source holds more records than when it was planned. Plan again. ' +
            'Nothing was written.',
        });
        expect(orgs.TGT.creates).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('says the gate’s refusals in the command line’s words, its flags for the page and its setting', () => {
      expect(
        wholeOrgRefusalWords(
          'The source would neither sum nor list its files: turn the copy of files off on Review, ' +
            'or run it again.',
        ),
      ).toBe(
        'The source would neither sum nor list its files: leave out --files, or run it again.',
      );
      expect(
        wholeOrgRefusalWords(
          'more than the 50000 rows of one object the sandforge.forge.maxRecordsPerObject ' +
            'setting lets a run hold at once: raise the setting or leave the object out on Review.',
        ),
      ).toBe(
        'more than the 50000 rows of one object --max-records-per-object lets a run hold at ' +
          'once: raise it or leave it out with --exclude-object.',
      );
    });

    it('ends 3 when the target refused part of the org, unasked', async () => {
      withFakeOrgs({ target: { refuse: new Set(['D']) } });

      expect(await run(argv('--json', '--yes'))).toBe(3);

      const document = JSON.parse(stdout.join('')) as { result: { status: string } };
      expect(document.result.status).toBe('partial');
    });
  });

  describe('its Bulk API jobs', () => {
    /** An org whose job is closed and then never answers: lost, the org writing it perhaps still. */
    function losingOrg() {
      const created: string[] = [];
      const conn = {
        bulk2: {
          createJob: (options: { object: string }) => {
            created.push(options.object);
            return {
              // The org gave no id before the answers stopped.
              get id() {
                return undefined;
              },
              open: async () => undefined,
              uploadData: async () => undefined,
              close: async () => undefined,
              abort: async () => undefined,
              check: async () => {
                throw new Error('socket hang up');
              },
              getAllResults: async () => ({}),
            };
          },
        },
      } as unknown as Connection;
      return { conn, created };
    }

    it('notes a job closed and not read back as lost, for the mute to wait on, and counts it written', async () => {
      const { conn } = losingOrg();
      const lost = new LostBulkJobs(async () => 'JobComplete');
      const wrote = vi.fn();
      const deps = wholeOrgWriteDeps(
        new Map([['TGT', conn]]),
        { dryRun: false, applyAssignmentRules: false },
        lost,
        wrote,
      );

      await expect(
        deps.bulkWriteRecords?.('TGT', 'Ticket__c', 'insert', [{ Name: 'T1' }, { Name: 'T2' }], {
          bulkManager: new BulkApiManager(1),
        }),
      ).rejects.toBeInstanceOf(BulkJobLostError);

      expect(lost.since(0, 'TGT')).toEqual([{ orgId: 'TGT', objectApiName: 'Ticket__c' }]);
      expect(wrote).toHaveBeenCalled();
    });

    it('sends no job of a lead or a case while the run applies the assignment rules, and none on a dry run', async () => {
      const { conn, created } = losingOrg();
      const conns = new Map([['TGT', conn]]);
      const manager = { bulkManager: new BulkApiManager(1) };
      const ruled = wholeOrgWriteDeps(
        conns,
        { dryRun: false, applyAssignmentRules: true },
        undefined,
        () => undefined,
      );

      const answer = await ruled.bulkWriteRecords?.('TGT', 'Lead', 'insert', [{}], manager);

      expect(answer?.untouched).toMatchObject({ unsupported: true });
      const dry = wholeOrgWriteDeps(
        conns,
        { dryRun: true, applyAssignmentRules: false },
        undefined,
        () => undefined,
      );
      await expect(
        dry.bulkWriteRecords?.('TGT', 'Ticket__c', 'insert', [{}], manager),
      ).rejects.toThrow('A dry run sends no Bulk API job.');
      expect(created).toEqual([]);
    });

    it('waits for the lost jobs to end before the mute is given back, and names those still running past the wait', async () => {
      const said: string[] = [];
      const states = ['InProgress', 'JobComplete'];
      const ending = new LostBulkJobs(async () => states.shift() ?? 'JobComplete', {
        pollDelay: () => 0,
        sleep: async () => undefined,
      });
      ending.note({ orgId: 'TGT', objectApiName: 'Ticket__c', jobId: '750000000000001AAA' });

      expect(await lostJobsBeforeTheMute(ending, 'TGT', (line) => said.push(line))).toEqual([]);
      expect(states).toEqual([]);
      expect(said).toEqual([
        'waiting for 1 Bulk API job(s) the run could not read back to end, before the mute is given back…',
      ]);

      // A job no read can reach, its id never given: still running, and said.
      const unreadable = new LostBulkJobs(async () => 'JobComplete');
      unreadable.note({ orgId: 'TGT', objectApiName: 'Ticket__c' });
      said.length = 0;
      expect(await lostJobsBeforeTheMute(unreadable, 'TGT', (line) => said.push(line))).toEqual([
        { orgId: 'TGT', objectApiName: 'Ticket__c' },
      ]);
      expect(said[1]).toBe(
        'warning: 1 Bulk API job(s) were still running as the mute was given back: Ticket__c; ' +
          "their records may have gone in with the target's automation on",
      );
      // None lost, none waited for.
      expect(await lostJobsBeforeTheMute(undefined, 'TGT', (line) => said.push(line))).toEqual([]);
    });
  });

  describe('the removal of its journal', () => {
    it('takes the records a job wrote that no row was matched to, with the rest of their object, never one a row maps to', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'sandforge-clone-all-journal-'));
      try {
        const path = join(dir, 'run.ndjson');
        writeFileSync(
          path,
          `${JSON.stringify({
            run: {
              journalId: 'whole-org-run',
              targetOrgId: TARGET_ORG,
              startedAt: '2026-11-12T10:00:00.000Z',
            },
          })}\n${JSON.stringify({ part: { n: 0, startedAt: '2026-11-12T10:00:00.000Z' } })}\n`,
        );
        const mapped = 'a02000000000901AAA';
        const unmatched = 'a02000000000902AAA';
        appendFileSync(
          path,
          `${JSON.stringify(['c', 'a02000000000001AAA', mapped, 'Ticket__c'])}\n`,
        );
        // A job's record no row was matched to, and one a reconciliation
        // matched to its row since: the mapping says the second.
        appendFileSync(
          path,
          `${JSON.stringify([UNATTRIBUTED_TAG, 'Ticket__c', [mapped, unmatched]])}\n`,
        );

        const read = await runSummaryOfFile(path, readFileSync(path, 'utf8'), 'TGT');
        if ('refusal' in read) throw new Error(read.refusal);

        expect(removalPlan(read.summary)).toEqual([
          { objectApiName: 'Ticket__c', ids: [mapped, unmatched] },
        ]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});

describe('what the gate of a clone of the whole org says of its writes', () => {
  it('names the objects its Bulk API jobs write, says the records they carry at most, and that rows alike go by REST', () => {
    // Run for real, the line said one job of 2 522 records and no object: the
    // job carried 2 520 cases, the two alike went by REST.
    const [writes] = wholeOrgGateLines(
      {
        source: 'SRC',
        leftOut: 0,
        targetApi: { estimate: 269 },
        sourceApi: { estimate: 389 },
        bulk: { jobs: 1, jobRows: 2522, restRows: 107 },
        durationSeconds: 60,
        restObjects: ['Account'],
      },
      [],
      'TGT',
      [
        { objectApiName: 'Case', jobs: 1, jobRows: 2522 },
        { objectApiName: 'Account', jobs: 0, jobRows: 0 },
      ],
    );

    expect(writes).toBe(
      '  writes: 1 Bulk API job(s) of 2522 record(s) at most (Case: 1 of 2522; rows of a job ' +
        'carrying the same values go by REST instead), 107 record(s) by REST, 1 object(s) by ' +
        'REST alone; about 1 minute(s) one after another',
    );
  });

  it('counts the records that go by REST when the run sends no Bulk API job at all', () => {
    // Run for real, a sample of 5 139 records over 183 objects, none big
    // enough for a job, said "0 record(s) by REST" of the records it was
    // about to send by REST.
    const [writes] = wholeOrgGateLines(
      {
        source: 'SRC',
        leftOut: 0,
        targetApi: { estimate: 120 },
        sourceApi: { estimate: 240 },
        durationSeconds: 90,
        restObjects: ['Account', 'Contact', 'Case'],
      },
      [],
      'TGT',
      [
        { objectApiName: 'Account', jobs: 0, jobRows: 0, restRows: 40 },
        { objectApiName: 'Contact', jobs: 0, jobRows: 0, restRows: 95 },
        { objectApiName: 'Case', jobs: 0, jobRows: 0, restRows: 12 },
      ],
    );

    expect(writes).toBe(
      '  writes: 0 Bulk API job(s) of 0 record(s) at most, 147 record(s) by REST, 3 object(s) ' +
        'by REST alone; about 2 minute(s) one after another',
    );
  });

  it('says the person accounts a target without any takes as business accounts, as the run says their contacts', () => {
    // Run for real, ten went in so: the run said their contacts went on
    // their own, its dry run nothing.
    expect(personAccountsAsBusinessLine({ personAccountsAsBusiness: 10 }, 'SRC', 'TGT')).toBe(
      "  person accounts: 10 of SRC's go in as business accounts, TGT having none, and their " +
        'contacts as contacts of their own',
    );
    expect(personAccountsAsBusinessLine({}, 'SRC', 'TGT')).toBeUndefined();
  });
});

describe('what a clone says of its API requests', () => {
  it('gives each org what its gate priced and what it was sent, and what discovery sent of a whole org', () => {
    expect(
      cloneApiRequestsJson(
        { target: 220, source: 314 },
        {
          target: {
            verdict: 'fits',
            estimate: 236,
            remaining: 4_000,
            max: 5_000,
            parts: { run: 172, checkpoint: 64 },
          },
          source: { verdict: 'fits', estimate: 330, remaining: 4_500, max: 5_000 },
        },
        { source: 246, target: 4 },
      ),
    ).toEqual({
      target: {
        verdict: 'fits',
        estimate: 236,
        remaining: 4_000,
        max: 5_000,
        parts: { run: 172, checkpoint: 64 },
        sent: 220,
      },
      source: { verdict: 'fits', estimate: 330, remaining: 4_500, max: 5_000, sent: 314 },
      discovery: { source: 246, target: 4 },
    });
    // A run its gate never priced says what it sent alone.
    expect(cloneApiRequestsJson({ target: 3, source: 9 }, {})).toEqual({
      target: { sent: 3 },
      source: { sent: 9 },
    });
  });

  it('says what discovery sent each org before any row is read', () => {
    expect(discoveryRequestsLine({ source: 246, target: 4 }, 'SRC', 'TGT')).toBe(
      'discovery: 246 API request(s) sent to SRC and 4 to TGT, before any row is read',
    );
  });
});
