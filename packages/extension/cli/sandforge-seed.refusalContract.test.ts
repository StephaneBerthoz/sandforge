/**
 * Every refusal of `sandforge-seed` before its first write, played the four
 * ways a pipeline meets it (`testing/refusalContract.ts`): its exit code, its
 * JSON and its line, no record Id said and nothing written, against a fake
 * org that describes assets.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));
// Nothing of the org's automation runs on assets.
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({
    read: async () => ({ objectsRead: ['Asset'], objects: [], unread: [] }),
  })),
}));

import { loadOrg, makeConn } from './sfSession.js';
import { SfSessionError } from './sfFailure.js';
import { DONE_EXIT, FAILED_EXIT } from './exitCodes.js';
import { main } from './sandforge-seed.js';
import {
  BAD_LINE_EXIT,
  playRefusal,
  recordWrites,
  type ArrangedOrgs,
  type RefusalRow,
} from './testing/refusalContract.js';

/** Asset, as the fake org describes it: a name to fill, nothing else required. */
const ASSET = {
  name: 'Asset',
  createable: true,
  recordTypeInfos: [],
  fields: [
    { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
    { name: 'Name', type: 'string', createable: true, nillable: false, length: 80 },
  ].map((f) => ({ referenceTo: [], defaultedOnCreate: false, picklistValues: [], ...f })),
};

const ROOMY = {
  DataStorageMB: { Max: 200, Remaining: 150 },
  FileStorageMB: { Max: 200, Remaining: 150 },
  DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
  SingleEmail: { Max: 5_000, Remaining: 5_000 },
};

/** The org of one play, each way it can be told apart. */
interface SeedOrg {
  /** What its Organization record says; `unread` when it will not say. */
  kind?: { IsSandbox: boolean; OrganizationType?: string } | 'unread';
  /** What its `/limits` says. */
  limits?: Record<string, unknown>;
  /**
   * Why sf could not show TGT, when it could not: made as sf is asked, as
   * the real one is, which notes its code as it is made.
   */
  session?: () => SfSessionError;
  /**
   * The length of the rich text field an admin added to Knowledge for the
   * article's body, when the org has Knowledge: 256 at the least, as Setup
   * allows a rich text area.
   */
  knowledgeBody?: number;
}

/** Knowledge's article version, as an org with a rich text field for the body describes it. */
const knowledgeOf = (length: number) => ({
  name: 'Knowledge__kav',
  createable: true,
  recordTypeInfos: [],
  fields: [
    { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
    { name: 'Title', type: 'string', createable: true, nillable: false, length: 255 },
    { name: 'UrlName', type: 'string', createable: true, nillable: false, length: 255 },
    {
      name: 'Body__c',
      type: 'textarea',
      extraTypeInfo: 'richtextarea',
      createable: true,
      nillable: true,
      length,
    },
  ].map((f) => ({ referenceTo: [], defaultedOnCreate: false, picklistValues: [], ...f })),
});

/** An org that describes Asset and holds none, set up as `over` says. */
function seedOrg(over: SeedOrg = {}): ArrangedOrgs {
  const writes: string[] = [];
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const conn = recordWrites(
    {
      sobject: (name: string) => ({
        describe: async () =>
          name === 'Knowledge__kav' && over.knowledgeBody !== undefined
            ? knowledgeOf(over.knowledgeBody)
            : ASSET,
        create: async (sent: unknown[]) => sent.map(() => ({ success: true, errors: [] })),
      }),
      describe: async () => ASSET,
      describeGlobal: async () => ({
        sobjects: [
          { name: 'Asset', createable: true },
          ...(over.knowledgeBody !== undefined
            ? [{ name: 'Knowledge__kav', createable: true }]
            : []),
        ],
      }),
      query: async (soql: string) => {
        if (!soql.includes('FROM Organization')) return page([]);
        if (over.kind === 'unread') {
          throw new Error('INSUFFICIENT_ACCESS: the user cannot read Organization');
        }
        return page([{ Id: '00D000000000002AAA', IsSandbox: true, ...over.kind }]);
      },
      tooling: { query: async () => page([]) },
      request: async (request: string | { url?: string }) => {
        const url = typeof request === 'string' ? request : (request.url ?? '');
        return url.endsWith('/limits') ? (over.limits ?? ROOMY) : {};
      },
    },
    writes,
  );
  vi.mocked(loadOrg).mockImplementation(async (alias: string) => {
    if (over.session !== undefined) throw over.session();
    return {
      alias,
      username: `${alias}@example.invalid`,
      accessToken: 'token',
      instanceUrl: 'https://example.invalid',
    };
  });
  vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
  return { writes };
}

/** Ten assets into TGT, with `extra`. */
const lineOf = (...extra: string[]): string[] => [
  '--target',
  'TGT',
  '--object',
  'Asset:10',
  '--locale',
  'en_US',
  '--seed',
  '7',
  ...extra,
];

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-seed-contract-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
  // No sf on the PATH: a test that reached it would fail, never run it.
  vi.stubEnv('PATH', dir);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** A template file that holds no template. */
function hollowTemplate(): string {
  const file = join(dir, 'hollow.json');
  writeFileSync(file, JSON.stringify({ objects: 'none' }));
  return file;
}

/** The table: each refusal a seed meets before its first write, with the org it meets it on. */
const ROWS: Array<RefusalRow & { org?: SeedOrg; lineIs?: () => string[] }> = [
  {
    name: 'a flag it does not read',
    code: 'USAGE',
    line: lineOf('--no-such-flag'),
    exit: BAD_LINE_EXIT,
    dryRun: { as: 'refused', exit: BAD_LINE_EXIT },
    coded: false,
  },
  {
    name: 'a template file that holds no template',
    code: 'USAGE',
    line: [],
    lineIs: () => ['--target', 'TGT', '--template-file', hollowTemplate()],
    exit: BAD_LINE_EXIT,
    dryRun: { as: 'refused', exit: BAD_LINE_EXIT },
    coded: false,
  },
  {
    name: 'an org sf does not know',
    code: 'ORG_UNKNOWN',
    line: lineOf(),
    org: {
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
    name: 'a production org',
    code: 'PRODUCTION_TARGET',
    line: lineOf(),
    org: { kind: { IsSandbox: false, OrganizationType: 'Enterprise Edition' } },
    exit: FAILED_EXIT,
    // Read all the same, which only reads, and named first.
    dryRun: { as: 'listed', exit: DONE_EXIT },
    coded: false,
  },
  {
    name: 'an org that will not say what it is',
    code: 'ORG_UNTYPED',
    line: lineOf(),
    org: { kind: 'unread' },
    exit: FAILED_EXIT,
    dryRun: { as: 'refused', exit: FAILED_EXIT },
    coded: false,
  },
  {
    name: 'more data storage than the org has left',
    code: 'SEED_STORAGE_EXCEEDED',
    line: lineOf(),
    org: { limits: { ...ROOMY, DataStorageMB: { Max: 5, Remaining: 0 } } },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: DONE_EXIT },
    coded: true,
  },
  {
    // Compiled for the org it seeds: the facts of an article that do not
    // fit the field the org gives its body refuse the scenario before any
    // write, a dry run too, as a bad line.
    name: 'a scenario that cannot be compiled for the org: the body field it offers is too short',
    code: 'USAGE',
    line: [],
    lineIs: () => ['--target', 'TGT', '--scenario', 'retail-orders'],
    org: { knowledgeBody: 256 },
    exit: BAD_LINE_EXIT,
    dryRun: { as: 'refused', exit: BAD_LINE_EXIT },
    coded: false,
  },
  {
    name: 'more API requests than the org has left today',
    code: 'API_BUDGET_EXCEEDED',
    line: lineOf(),
    org: { limits: { ...ROOMY, DailyApiRequests: { Max: 15_000, Remaining: 1 } } },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: DONE_EXIT },
    coded: true,
  },
];

describe('sandforge-seed, refused before its first write, the four ways a pipeline meets it', () => {
  it.each(ROWS)('$name: $code', async (row) => {
    const org = row.org ?? {};
    const line = row.lineIs?.() ?? row.line;

    const breaches = await playRefusal(
      { tool: 'sandforge-seed', run: main, arrange: () => seedOrg(org) },
      { ...row, line },
    );

    expect(breaches).toEqual(row.known ?? []);
  });

  it('says of a scenario the org cannot compile which fact does not fit where, and writes nothing', async () => {
    const { writes } = seedOrg({ knowledgeBody: 256 });
    let said = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      said += chunk;
      return true;
    }) as never);
    vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);

    await expect(
      main(['node', 'sandforge-seed.ts', '--target', 'TGT', '--scenario', 'retail-orders']),
    ).rejects.toThrow('exit 2');

    expect(said).toMatch(
      /The scenario cannot be compiled: pack\.topics\[\d+\]\.article\.facts\[\d+\]: the fact /,
    );
    expect(said).toContain('in the 256 characters of Body__c');
    expect(writes).toEqual([]);
  });
});
