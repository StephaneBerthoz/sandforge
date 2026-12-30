/**
 * Every refusal of `sandforge-sync` before its first write, played the four
 * ways a pipeline meets it (`testing/refusalContract.ts`): its exit code, its
 * JSON and its line, no record Id said and nothing written, through the real
 * orchestrator over a pair of fake orgs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { SyncConfig } from '@sandforge/shared';
import { noFieldClassified } from '../src/test/noFieldClassified.js';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));
// Nothing of the target's automation runs on the accounts.
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({
    read: async () => ({
      objectsRead: ['Account'],
      objects: [{ objectApiName: 'Account', flows: [], triggers: [] }],
      bypassGrants: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 0,
    }),
  }),
}));

import { loadOrg, makeConn } from './sfSession.js';
import { SfSessionError } from './sfFailure.js';
import { FAILED_EXIT } from './exitCodes.js';
import { main } from './sandforge-sync.js';
import { syncRunLockIn } from '../src/modules/sync/syncRunLock.js';
import {
  BAD_LINE_EXIT,
  playRefusal,
  playRow,
  recordWrites,
  type ArrangedOrgs,
  type RefusalRow,
} from './testing/refusalContract.js';

/** The two accounts of the source, by the Ids no line may say. */
const SOURCE_IDS = ['001000000000001AAA', '001000000000002AAA'];

const field = (name: string, type: string, over: Record<string, unknown> = {}) => ({
  name,
  type,
  createable: true,
  updateable: true,
  queryable: true,
  nillable: true,
  defaultedOnCreate: false,
  length: 80,
  referenceTo: [],
  picklistValues: [],
  ...over,
});

/** The orgs of one play, each way they can be told apart. */
interface SyncOrgs {
  /** What the target's Organization record says; `unread` when it will not say. */
  target?: { IsSandbox: boolean; OrganizationType?: string } | 'unread';
  /** Whether the target takes accounts at all. */
  createable?: boolean;
  /** What the target's `/limits` says. */
  limits?: Record<string, unknown>;
  /** Why the source gave no count of its accounts, which it gives all the same when they are read. */
  countFails?: string;
  /** Why the source would not say how it classifies its fields in Setup. */
  classificationFails?: string;
  /** The accounts the target holds. */
  held?: Array<Record<string, unknown>>;
  /**
   * Why sf could not show TGT, when it could not: made as sf is asked, as
   * the real one is, which notes its code as it is made.
   */
  session?: () => SfSessionError;
}

/** What an org answers a user who may not read `FieldDefinition`. */
const UNCLASSIFIED = "INVALID_TYPE: sObject type 'FieldDefinition' is not supported.";

const ROOMY = {
  DataStorageMB: { Max: 200, Remaining: 150 },
  FileStorageMB: { Max: 200, Remaining: 150 },
  DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
  SingleEmail: { Max: 5_000, Remaining: 5_000 },
};

/**
 * A source of two accounts and an empty target, set up as `over` says: what
 * either is sent that writes is named in the play's writes.
 */
function syncOrgs(over: SyncOrgs = {}): ArrangedOrgs {
  const writes: string[] = [];
  const page = (records: unknown[]) => ({ records, totalSize: records.length, done: true });
  const described = {
    name: 'Account',
    createable: over.createable ?? true,
    updateable: over.createable ?? true,
    recordTypeInfos: [],
    fields: [field('Id', 'id', { createable: false, updateable: false }), field('Name', 'string')],
  };
  const conn = (side: 'source' | 'target') => ({
    version: '66.0',
    query: async (soql: string) => {
      if (soql.includes('FROM Organization')) {
        if (side === 'target' && over.target === 'unread') {
          throw new Error('INSUFFICIENT_ACCESS: the user cannot read Organization');
        }
        const kind = side === 'target' && typeof over.target === 'object' ? over.target : {};
        return page([{ Id: '00D000000000002AAA', IsSandbox: true, ...kind }]);
      }
      if (/COUNT\(\)/.test(soql)) {
        if (side === 'source' && over.countFails !== undefined) throw new Error(over.countFails);
        return { records: [], totalSize: side === 'source' ? 2 : 0, done: true };
      }
      if (soql.includes('FROM Account') && side === 'source') {
        return page(SOURCE_IDS.map((Id, n) => ({ Id, Name: `Account ${n + 1}` })));
      }
      if (/ FROM Account WHERE Id IN /.test(soql)) return page(over.held ?? []);
      return page([]);
    },
    queryMore: async () => page([]),
    sobject: () => ({
      describe: async () => described,
      create: async (records: unknown[]) =>
        records.map(() => ({ id: '001000000000010AAA', success: true, errors: [] })),
    }),
    describe: async () => described,
    tooling: {
      query: async (soql: string) => {
        if (side === 'source' && over.classificationFails !== undefined) {
          throw new Error(over.classificationFails);
        }
        return noFieldClassified(soql);
      },
      queryMore: async () => page([]),
    },
    request: async () => (side === 'target' ? (over.limits ?? ROOMY) : ROOMY),
  });
  const source = recordWrites(conn('source'), writes);
  const target = recordWrites(conn('target'), writes);
  vi.mocked(loadOrg).mockImplementation(async (alias: string) => {
    if (alias === 'TGT' && over.session !== undefined) throw over.session();
    return {
      alias,
      username: `${alias}@example.invalid`,
      accessToken: 'token',
      instanceUrl: 'https://example.invalid',
    };
  });
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? source : target) as unknown as Connection,
  );
  return { writes };
}

/** A sync of the accounts of SRC into TGT, with `extra`. */
const lineOf = (...extra: string[]): string[] => [
  '--source',
  'SRC',
  '--target',
  'TGT',
  '--object',
  'Account',
  ...extra,
];

let dir: string;
let arranged: SyncOrgs;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-contract-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
  // No sf on the PATH: a test that reached it would fail, never run it.
  vi.stubEnv('PATH', dir);
  arranged = {};
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** A configuration file that keys an object both ways, which no run takes. */
function twoKeys(): string {
  const file = join(dir, 'two-keys.sandforge-sync.json');
  writeFileSync(
    file,
    JSON.stringify({
      id: 'two-keys',
      name: 'Two keys',
      description: '',
      sourceOrgId: '00D000000000001AAA',
      targetOrgId: '00D000000000002AAA',
      direction: 'source_to_target',
      mode: 'full',
      objects: [
        {
          objectApiName: 'Account',
          operation: 'upsert',
          externalIdField: 'Ext_Id__c',
          matchKey: ['Name'],
          fieldMappings: [],
          transformRules: [],
          excludedFields: [],
          addOnFields: [],
          insertOrder: 0,
        },
      ],
      conflictStrategy: 'source_wins',
      enableRollback: false,
    }),
  );
  return file;
}

/**
 * A saved configuration of the accounts, and the file of an earlier run of it
 * into TGT that a kill stopped during a call of two accounts, in the
 * command's folder of runs: what the call wrote was never answered.
 */
function leftPartWay(): string {
  const file = join(dir, 'left-part-way.sandforge-sync.json');
  writeFileSync(
    file,
    JSON.stringify({
      id: 'left-part-way',
      name: 'Left part way',
      description: '',
      direction: 'source_to_target',
      mode: 'full',
      objects: [
        {
          objectApiName: 'Account',
          operation: 'insert',
          fieldMappings: [],
          transformRules: [],
          excludedFields: [],
          addOnFields: [],
          insertOrder: 0,
        },
      ],
      conflictStrategy: 'source_wins',
      enableRollback: false,
    }),
  );
  const runs = join(dir, 'sync-runs');
  mkdirSync(runs, { recursive: true });
  const at = new Date(Date.now() - 60_000).toISOString();
  writeFileSync(
    join(runs, 'sandforge-sync-left-part-way.ndjson'),
    [
      {
        run: {
          runId: 'sandforge-sync-left-part-way',
          configId: 'left-part-way',
          configName: 'Left part way',
          sourceOrgId: 'SRC',
          targetOrgId: '00D000000000002AAA',
          targetAlias: 'TGT',
          targetOrganizationId: '00D000000000002AAA',
          startedAt: at,
          answersNameJobs: true,
          writer: { pid: process.pid, hostStartedAt: at },
        },
      },
      { sending: { object: 'Account', rows: 2, at } },
    ]
      .map((line) => JSON.stringify(line))
      .join('\n') + '\n',
  );
  return file;
}

/** The copy an earlier run made of the first account, whose name it anonymized. */
const ANONYMIZED_COPY = { Id: '001000000000020AAA', Name: 'Nettle & Sons' };

/**
 * A sync of the accounts matched on their name, once an earlier run of the
 * line copied one of them into TGT and anonymized it, its file in the
 * command's folder of runs.
 */
function matchedOnAnonymizedName(): string[] {
  const runs = join(dir, 'sync-runs');
  mkdirSync(runs, { recursive: true });
  const at = new Date(Date.now() - 60_000).toISOString();
  writeFileSync(
    join(runs, 'sandforge-sync-anonymized.ndjson'),
    [
      {
        run: {
          runId: 'sandforge-sync-anonymized',
          configId: 'sandforge-sync',
          configName: 'sandforge-sync',
          sourceOrgId: 'SRC',
          targetOrgId: '00D000000000002AAA',
          targetAlias: 'TGT',
          targetOrganizationId: '00D000000000002AAA',
          startedAt: at,
          answersNameJobs: true,
          namesNotAsRead: true,
        },
      },
      { notAsRead: { object: 'Account', anonymized: ['Name'] } },
      { created: { object: 'Account', ids: [ANONYMIZED_COPY.Id], at } },
      { copies: { object: 'Account', pairs: [[SOURCE_IDS[0], ANONYMIZED_COPY.Id]] } },
      { end: { at, status: 'success' } },
    ]
      .map((line) => JSON.stringify(line))
      .join('\n') + '\n',
  );
  return ['--source', 'SRC', '--target', 'TGT', '--object', 'Account:Name'];
}

/**
 * A configuration that inserts accounts, saved in the store of the line, with
 * another run of it into the target going on: this process holds its lock.
 */
function heldByAnotherRun(): string {
  const file = join(dir, 'held.sandforge-sync.json');
  writeFileSync(
    file,
    JSON.stringify({
      id: 'held',
      name: 'Held',
      description: '',
      direction: 'source_to_target',
      mode: 'full',
      objects: [
        {
          objectApiName: 'Account',
          operation: 'insert',
          fieldMappings: [],
          transformRules: [],
          excludedFields: [],
          addOnFields: [],
          insertOrder: 0,
        },
      ],
      conflictStrategy: 'source_wins',
      enableRollback: false,
    }),
  );
  syncRunLockIn({
    storagePath: join(dir, 'store'),
    ranFrom: 'commandLine',
    target: '00D000000000002AAA',
    isSaved: () => true,
    log: () => undefined,
  })({
    id: 'held',
    name: 'Held',
    objects: [{ objectApiName: 'Account', operation: 'insert' }],
  } as unknown as SyncConfig);
  return file;
}

/** The table: each refusal a sync meets before its first write, with the orgs it meets it on. */
const ROWS: Array<RefusalRow & { orgs?: SyncOrgs; lineIs?: () => string[] }> = [
  {
    name: 'a flag it does not read',
    code: 'USAGE',
    line: lineOf('--no-such-flag'),
    exit: BAD_LINE_EXIT,
    dryRun: { as: 'refused', exit: BAD_LINE_EXIT },
    coded: false,
  },
  {
    name: 'a configuration file that keys an object both ways',
    code: 'USAGE',
    line: [],
    lineIs: () => [
      '--config-file',
      twoKeys(),
      '--store',
      join(dir, 'store'),
      '--source',
      'SRC',
      '--target',
      'TGT',
    ],
    exit: BAD_LINE_EXIT,
    dryRun: { as: 'refused', exit: BAD_LINE_EXIT },
    coded: false,
  },
  {
    name: 'a target sf does not know',
    code: 'ORG_UNKNOWN',
    line: lineOf(),
    orgs: {
      session: () =>
        new SfSessionError(
          'TGT',
          'sf does not know TGT: run "sf alias list" to see the aliases it knows.',
          'ORG_UNKNOWN',
        ),
    },
    exit: FAILED_EXIT,
    dryRun: { as: 'refused', exit: FAILED_EXIT },
    coded: false,
  },
  {
    name: 'a production target',
    code: 'PRODUCTION_TARGET',
    line: lineOf(),
    orgs: { target: { IsSandbox: false, OrganizationType: 'Enterprise Edition' } },
    exit: FAILED_EXIT,
    // Read all the same, as a seed's dry run reads one, and named.
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: false,
  },
  {
    name: 'a target that will not say what org it is',
    code: 'ORG_UNTYPED',
    line: lineOf(),
    orgs: { target: 'unread' },
    exit: FAILED_EXIT,
    // Refused as the real run is, as a seed's dry run refuses one.
    dryRun: { as: 'refused', exit: FAILED_EXIT },
    coded: false,
  },
  {
    name: 'files it may not copy, the run anonymizing them',
    code: 'FILES_NOT_ACCEPTED',
    refusalClass: 'SyncFilesRefusedError',
    line: lineOf('--files', '--anonymize-everything'),
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'an object the target takes no record of',
    code: 'SYNC_TARGET_UNWRITABLE',
    refusalClass: 'SyncRunRefused',
    line: lineOf(),
    orgs: { createable: false },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'more data storage than the target has left',
    code: 'SYNC_STORAGE_EXCEEDED',
    refusalClass: 'SyncRunRefused',
    line: lineOf(),
    orgs: { limits: { ...ROOMY, DataStorageMB: { Max: 5, Remaining: 0 } } },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'an earlier run of the saved configuration killed during a call',
    code: 'SYNC_EARLIER_RUN_OPEN',
    refusalClass: 'SyncRunRefused',
    line: [],
    lineIs: () => [
      '--config-file',
      leftPartWay(),
      '--store',
      join(dir, 'store'),
      '--source',
      'SRC',
      '--target',
      'TGT',
    ],
    exit: FAILED_EXIT,
    // Stopped there, as the run is: what the earlier run left would be copied again.
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'accounts matched on the name an earlier run anonymized',
    code: 'SYNC_KEY_ANONYMIZED',
    refusalClass: 'SyncRunRefused',
    line: [],
    lineIs: matchedOnAnonymizedName,
    orgs: { held: [ANONYMIZED_COPY] },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'another run of the saved configuration going on, sharing its store',
    code: 'SYNC_ALREADY_RUNNING',
    refusalClass: 'SyncRunRefused',
    line: [],
    lineIs: () => [
      '--config-file',
      heldByAnotherRun(),
      '--store',
      join(dir, 'store'),
      '--source',
      'SRC',
      '--target',
      'TGT',
    ],
    exit: FAILED_EXIT,
    // Both orgs read all the same: a run started now would be refused.
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'more API requests than the target has left today',
    code: 'API_BUDGET_EXCEEDED',
    refusalClass: 'SyncRunRefused',
    line: lineOf(),
    orgs: { limits: { ...ROOMY, DailyApiRequests: { Max: 15_000, Remaining: 1 } } },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'records the source gave up on counting, though it gives them when read',
    code: 'SYNC_COUNT_UNREAD',
    refusalClass: 'SyncRunUncounted',
    line: lineOf(),
    orgs: { countFails: 'QUERY_TIMEOUT: Your query request was running for too long.' },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'accounts to anonymize whose classification the source does not give',
    code: 'CLASSIFICATION_UNREAD',
    refusalClass: 'SyncRunRefused',
    line: lineOf('--anonymize-everything'),
    orgs: { classificationFails: UNCLASSIFIED },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'records not counted, the call to the source having reached no org',
    code: 'ORG_TEMPORARILY_UNREACHABLE',
    refusalClass: 'SyncRunUncounted',
    line: lineOf(),
    orgs: { countFails: 'getaddrinfo ENOTFOUND example.invalid' },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
];

describe('sandforge-sync, refused before its first write, the four ways a pipeline meets it', () => {
  it.each(ROWS)('$name: $code', async (row) => {
    arranged = row.orgs ?? {};
    const line = row.lineIs?.() ?? row.line;

    const breaches = await playRefusal(
      { tool: 'sandforge-sync', run: main, arrange: () => syncOrgs(arranged) },
      { ...row, line },
    );

    expect(breaches).toEqual(row.known ?? []);
  });

  it('goes through, and says what goes as read, once the accounts are accepted by name as the refusal says', async () => {
    const refused = {
      name: 'accounts to anonymize whose classification the source does not give',
      code: 'CLASSIFICATION_UNREAD',
      exit: FAILED_EXIT,
      dryRun: { as: 'listed' as const, exit: FAILED_EXIT },
      coded: true,
    };
    const orgs = {
      tool: 'sandforge-sync',
      run: main,
      arrange: () => syncOrgs({ classificationFails: UNCLASSIFIED }),
    };
    const plays = await playRow(orgs, { ...refused, line: lineOf('--anonymize-everything') });
    for (const { run, writes } of plays) {
      const said = `${run.stdout}\n${run.stderr}`;
      expect(said).toContain(UNCLASSIFIED);
      expect(said).toContain('--accept-unread-classification Account');
      expect(said).toContain('View Setup and Configuration');
      expect(writes).toEqual([]);
    }

    const accepted = await playRow(orgs, {
      ...refused,
      line: lineOf('--anonymize-everything', '--accept-unread-classification', 'account'),
    });
    for (const { run } of accepted) {
      const said = `${run.stdout}\n${run.stderr}`;
      expect(said).not.toContain('CLASSIFICATION_UNREAD');
      expect(said).toContain(UNCLASSIFIED);
      expect(run.code).toBe(0);
    }
    expect(accepted.map(({ writes }) => writes.length > 0)).toEqual([false, false, true, true]);
  });

  it('ends a dry run whose records could not be counted on what gets the count through, never on "A real run would go"', async () => {
    const [text, json] = await playRow(
      {
        tool: 'sandforge-sync',
        run: main,
        arrange: () =>
          syncOrgs({
            countFails: 'QUERY_TIMEOUT: Your query request was running for too long.',
          }),
      },
      {
        name: 'a count the source gave up on',
        code: 'SYNC_COUNT_UNREAD',
        line: lineOf(),
        exit: FAILED_EXIT,
        dryRun: { as: 'listed', exit: FAILED_EXIT },
        coded: true,
      },
    );

    const words =
      'The records to write could not be counted (QUERY_TIMEOUT: Your query request was running ' +
      'for too long.), so nothing was written. Salesforce gave up on the count: filter the ' +
      'object on an indexed field (CreatedDate, SystemModstamp, Id, Name or an External ID) or ' +
      'on a narrower range of CreatedDate, then run it again. A user with View All Data reads ' +
      'the source without its sharing, which is what slows such a count most.';
    for (const { run } of [text, json]) {
      const said = `${run.stdout}\n${run.stderr}`;
      expect(said).toContain(
        `A real run would be refused, 1 reason:\n  SYNC_COUNT_UNREAD: ${words}`,
      );
      expect(said).not.toContain('A real run would go');
    }
    expect(JSON.parse(json.run.stdout)).toMatchObject({
      dryRun: true,
      wouldBeRefused: [words],
      wouldBeRefusedCodes: ['SYNC_COUNT_UNREAD'],
      simulation: { objects: [{ objectApiName: 'Account', insert: 2 }] },
    });
  });
});
