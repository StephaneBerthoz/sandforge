/**
 * Every refusal of a `sandforge-frozen` load before its first write, played
 * the four ways a pipeline meets it (`testing/refusalContract.ts`): its exit
 * code, its JSON and its line, no record Id said and nothing written, a
 * dataset frozen by the module's own writer loaded through the Load tab's own
 * handler into the memory org of `testing/envWorld.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { ForgeTargetAutomation } from '@sandforge/shared';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(),
}));
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import { organizationKey } from '../src/modules/checkpoint/OrgCheckpointStore.js';
import { STAGING_FILE } from '../src/modules/checkpoint/stagingMarks.js';
import { findRepoRoot } from '../src/modules/frozendataset/SasPathGuard.js';
import { referenceIdMappingFileName } from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import { loadOrg, makeConn } from './sfSession.js';
import { SfSessionError } from './sfFailure.js';
import { DONE_EXIT, FAILED_EXIT } from './exitCodes.js';
import { main } from './sandforge-frozen.js';
import { DEVELOPER_LIMITS, EnvWorld, type EnvWorldOptions } from './testing/envWorld.js';
import { freezeDataset } from './testing/frozenDataset.js';
import {
  BAD_LINE_EXIT,
  playRefusal,
  recordWrites,
  type ArrangedOrgs,
  type RefusalRow,
} from './testing/refusalContract.js';

/** A flow after save on the creation of a contact, which sends nothing. */
const FOLLOWING_UP = {
  objectsRead: ['Account', 'Contact'],
  objects: [
    {
      objectApiName: 'Contact',
      flows: [
        {
          apiName: 'Contact_Follow_Up',
          label: 'Contact follow-up',
          timing: 'afterSave',
          startsOn: 'create',
          condition: 'read',
          permissions: [],
          messages: [],
        },
      ],
      triggers: [],
    },
  ],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 0,
} as unknown as ForgeTargetAutomation;

/** The org of one play, each way it can be told apart. */
interface FrozenOrg {
  /** What the world's org is: a sandbox, unless it says an edition. */
  world?: EnvWorldOptions;
  /** What it runs as the records go in. */
  automation?: ForgeTargetAutomation;
  /**
   * Why sf could not show TGT, when it could not: made as sf is asked, as
   * the real one is, which notes its code as it is made.
   */
  session?: () => SfSessionError;
  /** What is changed of the dataset frozen for the play, in its folder. */
  dataset?: (datasetDir: string) => void;
  /** What the sas holds before the play, in its folder. */
  sas?: (sasDir: string) => void;
}

/**
 * The journal of an earlier load of the sas into TGT, killed during its call
 * of two contacts: its account's call answered, the contacts' never did, and
 * the org may hold them, in no file.
 */
function killedDuringACall(sasDir: string): void {
  mkdirSync(sasDir, { recursive: true });
  const startedAt = '2026-10-01T10:00:00.000Z';
  const file = join(
    sasDir,
    referenceIdMappingFileName(new EnvWorld().organizationId).replace(
      /\.json$/,
      `.load-${Date.parse(startedAt)}.ndjson`,
    ),
  );
  const lines = [
    // A process that is not running: the window whose load was killed.
    { journal: { startedAt, pid: 2_147_483_646 } },
    { at: '2026-10-01T10:00:01.000Z', object: 'Account', sending: 1 },
    {
      at: '2026-10-01T10:00:01.500Z',
      object: 'Account',
      created: [['Account-000001', '001000000000001AAA']],
    },
    { at: '2026-10-01T10:00:02.000Z', object: 'Contact', sending: 2 },
  ];
  writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
}

/**
 * The dataset's accounts without their name, which the world's org requires
 * (`Account.Name`, not nillable) and the configuration gives no default for.
 */
function withoutAccountNames(datasetDir: string): void {
  const file = join(datasetDir, 'data', 'Account.json');
  const data = JSON.parse(readFileSync(file, 'utf8')) as {
    records: Array<{ fields: Record<string, unknown> }>;
  };
  for (const record of data.records) delete record.fields.Name;
  writeFileSync(file, `${JSON.stringify(data)}\n`);
}

/** The dataset's accounts and contacts without the name the world's org requires of each. */
function withoutAnyName(datasetDir: string): void {
  withoutAccountNames(datasetDir);
  const file = join(datasetDir, 'data', 'Contact.json');
  const data = JSON.parse(readFileSync(file, 'utf8')) as {
    records: Array<{ fields: Record<string, unknown> }>;
  };
  for (const record of data.records) delete record.fields.LastName;
  writeFileSync(file, `${JSON.stringify(data)}\n`);
}

/**
 * A sas folder inside this repository, which the command refuses before it
 * makes it: made first, its store was written there before the handler's
 * guard refused it.
 */
const SAS_IN_REPO = join(findRepoRoot(process.cwd()), `.contract-sas-${process.pid}`);

/** A project's repository the command does not run from, and a sas inside it. */
const PROJECT = join(tmpdir(), `sandforge-contract-project-${process.pid}`);
const SAS_IN_PROJECT = join(PROJECT, 'sas');

/** A dataset folder inside this repository, which the command refuses before it reads it. */
const DATASET_IN_REPO = join(findRepoRoot(process.cwd()), `.contract-dataset-${process.pid}`);

/** The memory org, set up as `over` says, every write it is sent named. */
function frozenOrg(over: FrozenOrg = {}): ArrangedOrgs {
  const writes: string[] = [];
  over.dataset?.(datasetDir);
  over.sas?.(join(dir, 'sas'));
  const world = new EnvWorld(over.world);
  if (over.automation !== undefined) world.automation = over.automation;
  const made = vi.mocked(makeConn).getMockImplementation();
  vi.mocked(makeConn).mockImplementation((session) =>
    recordWrites(made?.(session) as Connection, writes),
  );
  const got = vi.mocked(getJsforceConnection).getMockImplementation();
  vi.mocked(getJsforceConnection).mockImplementation(async (...args) =>
    recordWrites((await got?.(...args)) as Connection, writes),
  );
  const refused = over.session;
  if (refused !== undefined) {
    vi.mocked(loadOrg).mockImplementation(async () => {
      throw refused();
    });
  }
  return { writes };
}

let dir: string;
let config: string;
let datasetDir: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-frozen-contract-'));
  mkdirSync(join(PROJECT, '.git'), { recursive: true });
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
  datasetDir = await freezeDataset(join(dir, 'dataset'), {
    accounts: 2,
    perAccount: 1,
    mark: 'contract',
  });
  config = join(dir, 'frozen.json');
  writeFileSync(
    config,
    JSON.stringify({
      rootObject: 'Account',
      axes: [],
      edgeCases: [],
      sasDir: join(dir, 'sas'),
      datasetDir,
    }),
  );
  // No sf on the PATH: a test that reached it would fail, never run it.
  vi.stubEnv('PATH', dir);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
  // Never made by a run that holds the contract: taken away if one made it.
  rmSync(SAS_IN_REPO, { recursive: true, force: true });
  rmSync(DATASET_IN_REPO, { recursive: true, force: true });
  rmSync(PROJECT, { recursive: true, force: true });
});

/** The mark the editor keeps of the memory org, a sandbox it marks Staging. */
function markStaging(): void {
  const folder = join(
    dir,
    'journal',
    'checkpoints',
    organizationKey(new EnvWorld().organizationId),
  );
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, STAGING_FILE),
    JSON.stringify({ staging: true, at: '2026-10-01T10:00:00.000Z' }),
  );
}

/** A load of the dataset into TGT, with `extra`; its dry run drops --yes. */
const loadOf = (...extra: string[]) => ({
  line: ['load', '--config', '<config>', '--target', 'TGT', '--yes', ...extra],
  dryLine: ['load', '--config', '<config>', '--target', 'TGT', '--dry-run', ...extra],
});

/** The table: each refusal a load meets before its first write, with the org it meets it on. */
const ROWS: Array<RefusalRow & { org?: FrozenOrg }> = [
  {
    name: 'a flag it does not read',
    code: 'USAGE',
    ...loadOf('--no-such-flag'),
    exit: BAD_LINE_EXIT,
    dryRun: { as: 'refused', exit: BAD_LINE_EXIT },
    coded: false,
  },
  {
    name: 'its question, with no terminal to answer it',
    code: 'NO_TERMINAL',
    line: ['load', '--config', '<config>', '--target', 'TGT'],
    exit: BAD_LINE_EXIT,
    // A dry run asks nothing.
    dryRun: { as: 'goes', exit: DONE_EXIT },
    coded: false,
  },
  {
    name: 'a target sf does not know',
    code: 'ORG_UNKNOWN',
    ...loadOf(),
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
    name: 'a production target',
    code: 'PRODUCTION_TARGET',
    refusalClass: 'LoadGuardError',
    ...loadOf(),
    org: { world: { sandbox: false, edition: 'Enterprise Edition' } },
    exit: FAILED_EXIT,
    // Read all the same, which only reads, and named first, as a seed's dry run names it.
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'a sandbox the editor marks Staging, which no load goes into',
    code: 'STAGING_ORG',
    refusalClass: 'LoadGuardError',
    ...loadOf(),
    org: { sas: () => markStaging() },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'automation the target runs on insert, not accepted',
    code: 'AUTOMATION_NOT_ACCEPTED',
    ...loadOf(),
    org: { automation: FOLLOWING_UP },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'more data storage than the target has left',
    code: 'FROZEN_STORAGE_EXCEEDED',
    ...loadOf(),
    org: { world: { limits: { ...DEVELOPER_LIMITS, DataStorageMB: { Max: 5, Remaining: 0 } } } },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'more records than --max-total',
    code: 'MAX_RECORDS',
    refusalClass: 'LoadRecordsExceededError',
    ...loadOf('--max-total', '1'),
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'a field the target requires, which the dataset leaves empty and the configuration does not cover',
    code: 'LOAD_CONFIG',
    // Thrown too for a placeholder the target refused once the load wrote —
    // purged, or created a first placeholder —: the cause of a
    // FrozenLoadFailedError then, its error without `written: 0`, which no
    // command reads as a refusal (sandforge-frozen.automation.test.ts).
    refusalClass: 'LoadConfigError',
    ...loadOf(),
    org: { dataset: withoutAccountNames },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'a dataset that lost a file its manifest counts',
    code: 'DATASET_INCOMPLETE',
    refusalClass: 'DatasetIncompleteError',
    ...loadOf(),
    org: {
      // Each of the four ways arranges the org again, on the folder already short.
      dataset: (datasetDir) => rmSync(join(datasetDir, 'data', 'Contact.json'), { force: true }),
    },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'a call an earlier load of the sas into the target stopped during, which nothing settled',
    code: 'FROZEN_EARLIER_LOAD_OPEN',
    refusalClass: 'FrozenEarlierLoadOpenError',
    ...loadOf('--reload'),
    org: { sas: killedDuringACall },
    exit: FAILED_EXIT,
    // Read from the sas before the handler is asked anything, and named after
    // a production target, as the real run meets them.
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'a sas inside the repository the command runs from',
    code: 'SAS_PATH_REFUSED',
    refusalClass: 'InsideRepoPathError',
    line: ['load', '--config', '<config>', '--target', 'TGT', '--yes', '--sas-dir', SAS_IN_REPO],
    dryLine: [
      'load',
      '--config',
      '<config>',
      '--target',
      'TGT',
      '--dry-run',
      '--sas-dir',
      SAS_IN_REPO,
    ],
    exit: FAILED_EXIT,
    // Refused before anything is read, as the real run is.
    dryRun: { as: 'refused', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'a sas inside a repository the command does not run from',
    code: 'SAS_PATH_REFUSED',
    ...loadOf('--sas-dir', SAS_IN_PROJECT),
    exit: FAILED_EXIT,
    dryRun: { as: 'refused', exit: FAILED_EXIT },
    coded: true,
  },
  {
    // Refused by the handler alone, it ended as the panel's error
    // "! frozen:load:error … [SAS_PATH_REFUSED]", with no "refused" and no
    // coded line.
    name: 'a dataset inside the repository the command runs from',
    code: 'SAS_PATH_REFUSED',
    ...loadOf('--dataset', DATASET_IN_REPO),
    exit: FAILED_EXIT,
    dryRun: { as: 'refused', exit: FAILED_EXIT },
    coded: true,
  },
];

describe('sandforge-frozen load, refused before its first write, the four ways a pipeline meets it', () => {
  it.each(ROWS)('$name: $code', async (row) => {
    const org = row.org ?? {};
    const withConfig = (line: readonly string[] | undefined) =>
      line?.map((word) => (word === '<config>' ? config : word));

    const breaches = await playRefusal(
      { tool: 'sandforge-frozen', run: main, arrange: () => frozenOrg(org) },
      { ...row, line: withConfig(row.line) ?? [], dryLine: withConfig(row.dryLine) },
    );

    expect(breaches).toEqual(row.known ?? []);
    // Nothing made inside the repository either.
    expect(existsSync(SAS_IN_REPO)).toBe(false);
    expect(existsSync(SAS_IN_PROJECT)).toBe(false);
    expect(existsSync(DATASET_IN_REPO)).toBe(false);
  });
});

describe('sandforge-frozen load, refused for the fields its configuration does not cover', () => {
  it.each([
    ['the load', '--yes', 'refused (LOAD_CONFIG): '],
    ['its dry run', '--dry-run', 'a load would be refused (LOAD_CONFIG): '],
  ])('%s names each of them on its own line', async (_name, flag, opening) => {
    frozenOrg({ dataset: withoutAnyName });
    let said = '';
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, 'write').mockImplementation(((chunk: string) => {
        said += chunk;
        return true;
      }) as never);
    }
    try {
      await main(['node', 's', 'load', '--config', config, '--target', 'TGT', flag]);
      expect(process.exitCode).toBe(FAILED_EXIT);
    } finally {
      process.exitCode = undefined;
    }

    const lines = said.split('\n');
    const at = lines.findIndex((line) => line.startsWith(opening));
    expect(lines[at]).toMatch(/ never silently excluded:$/);
    expect(lines.slice(at + 1, at + 3)).toEqual([
      expect.stringMatching(/^- requiredFieldDefaults\["Account\.Name"\]: /),
      expect.stringMatching(/^- requiredFieldDefaults\["Contact\.LastName"\]: /),
    ]);
  });
});
