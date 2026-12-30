/**
 * A `sandforge-seed` run whose file refuses the line of a call says so under
 * its code (`RUN_FILE_UNWRITTEN`): refused, exit 1, when no call had gone,
 * played the four ways a pipeline meets a refusal; partial otherwise, its
 * code under `result.stopped` and on its line. It read as a seed the person
 * cancelled, said nothing, and exited 0.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
import type { SfSessionError } from './sfFailure.js';
import { DONE_EXIT, FAILED_EXIT } from './exitCodes.js';
import { main } from './sandforge-seed.js';
import { runInProcess } from './testing/envWorld.js';
import { playRefusal, recordWrites, type ArrangedOrgs } from './testing/refusalContract.js';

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
function seedOrg(over: SeedOrg = {}, onCreate: () => void = () => undefined): ArrangedOrgs {
  const writes: string[] = [];
  let made = 0;
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const conn = recordWrites(
    {
      sobject: (name: string) => ({
        describe: async () =>
          name === 'Knowledge__kav' && over.knowledgeBody !== undefined
            ? knowledgeOf(over.knowledgeBody)
            : ASSET,
        create: async (sent: unknown[]) => {
          onCreate();
          return sent.map(() => ({
            id: `02i${String(++made).padStart(12, '0')}AAA`,
            success: true,
            errors: [],
          }));
        },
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

/** The folder of the runs, a file where the folder goes: no run's file can be begun in it. */
function runsFolderRefused(): void {
  writeFileSync(join(dir, 'seed-runs'), 'not a folder');
}

/** The run's file, gone, a folder in its place: no line of it is taken after. */
function runFileRefused(): void {
  const runs = join(dir, 'seed-runs');
  for (const name of readdirSync(runs).filter((file) => file.endsWith('.ndjson'))) {
    rmSync(join(runs, name));
    mkdirSync(join(runs, name));
  }
}

describe('sandforge-seed, a run whose file refuses the line of a call', () => {
  it('is refused before its first write, played the four ways a pipeline meets it, nothing sent', async () => {
    const breaches = await playRefusal(
      {
        tool: 'sandforge-seed',
        run: main,
        arrange: () => {
          rmSync(join(dir, 'seed-runs'), { recursive: true, force: true });
          runsFolderRefused();
          return seedOrg();
        },
      },
      {
        name: "a run's file the disk will not take",
        code: 'RUN_FILE_UNWRITTEN',
        line: lineOf(),
        exit: FAILED_EXIT,
        // A dry run writes no file of a run: it goes.
        dryRun: { as: 'goes', exit: DONE_EXIT },
        coded: true,
      },
    );

    expect(breaches).toEqual([]);
  });

  it('stops before the call whose line the disk refused once it wrote, partial, its code in its result and on its line', async () => {
    const sent: number[] = [];
    seedOrg({}, () => {
      sent.push(sent.length + 1);
      runFileRefused();
    });

    const ran = await runInProcess(() =>
      main(['node', 'sandforge-seed.ts', ...lineOf('--batch-size', '5', '--json')]),
    );

    // The second call of five never went.
    expect(sent).toEqual([1]);
    expect(ran.code).toBe(DONE_EXIT);
    const answer = JSON.parse(ran.stdout) as {
      refused?: unknown;
      result: { status: string; cancelled?: boolean; stopped?: { code: string } };
    };
    expect(answer.refused).toBeUndefined();
    expect(answer.result).toMatchObject({
      status: 'partial',
      stopped: { code: 'RUN_FILE_UNWRITTEN' },
    });
    // No cancel stopped it: nobody asked for one.
    expect(answer.result.cancelled).toBeUndefined();
    expect(ran.stderr).toContain("refused (RUN_FILE_UNWRITTEN): The run's file could not take");
    expect(ran.stderr).toMatch(
      /\nnot written, or refused: \d+ \w+.*; the same seed made again takes nothing up/,
    );
  });
});
