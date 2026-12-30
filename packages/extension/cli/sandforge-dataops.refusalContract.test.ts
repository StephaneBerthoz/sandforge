/**
 * Every refusal of a `sandforge-dataops` masking before its first write,
 * played the four ways a pipeline meets it (`testing/refusalContract.ts`):
 * its exit code, its JSON and its line, no record Id said and nothing
 * written, the panel's own DataOps handler run against the memory org of
 * `testing/envWorld.ts`, which holds contacts a sandbox copied from
 * production.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
import { TargetAutomationReader } from '../src/modules/forge/TargetAutomationReader.js';
import { loadOrg, makeConn } from './sfSession.js';
import { SfSessionError } from './sfFailure.js';
import { DONE_EXIT, FAILED_EXIT } from './exitCodes.js';
import { fileConfigStore } from './fileConfigStore.js';
import { main } from './sandforge-dataops.js';
import { EnvWorld, type EnvWorldOptions } from './testing/envWorld.js';
import {
  BAD_LINE_EXIT,
  asItExits,
  breachesOf,
  forgetNotedRefusals,
  lineOf,
  playRefusal,
  ranToItsExit,
  recordWrites,
  type ArrangedOrgs,
  type PlayMode,
  type RefusalRow,
} from './testing/refusalContract.js';

/** A flow after save on the update of a contact, which sends nothing. */
const ON_UPDATE = {
  objectsRead: ['Contact'],
  objects: [
    {
      objectApiName: 'Contact',
      flows: [
        {
          apiName: 'Contact_Touched',
          label: 'Contact touched',
          timing: 'afterSave',
          startsOn: 'update',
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
interface MaskedOrg {
  /** What the world's org is: a sandbox, unless it says an edition. */
  world?: EnvWorldOptions;
  /** What it runs as the records are written over. */
  automation?: ForgeTargetAutomation;
  /**
   * Why sf could not show TGT, when it could not: made as sf is asked, as
   * the real one is, which notes its code as it is made.
   */
  session?: () => SfSessionError;
}

/**
 * The memory org, two contacts copied from production in it, set up as
 * `over` says: every write it is sent named.
 */
function maskedOrg(over: MaskedOrg = {}): ArrangedOrgs {
  const writes: string[] = [];
  const world = new EnvWorld({ sandbox: true, scratch: true, ...over.world });
  world.copyIn('Contact', [
    { LastName: 'Copied', Email: 'ada@example.com', Phone: '+33 1 00 00 00 01' },
    { LastName: 'Copied', Email: 'grace@example.com', Phone: '+33 1 00 00 00 02' },
  ]);
  // Read by the handler's own reader, as the panel reads it.
  if (over.automation !== undefined) {
    vi.spyOn(TargetAutomationReader.prototype, 'read').mockResolvedValue(over.automation);
  }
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
let rules: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-dataops-contract-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
  rules = join(dir, 'contact-points.json');
  writeFileSync(
    rules,
    JSON.stringify({
      name: 'contact-points',
      rules: [
        { fieldPattern: 'Contact.Email', ruleType: 'fake' },
        { fieldPattern: 'Contact.Phone', ruleType: 'mask', config: { maskKeepLast: 2 } },
      ],
    }),
  );
  // No sf on the PATH: a test that reached it would fail, never run it.
  vi.stubEnv('PATH', dir);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** A masking of the copied contacts of TGT, with `extra`; its dry run drops --yes. */
const maskingOf = (...extra: string[]) => {
  const line = [
    'anonymize',
    '--org',
    'TGT',
    '--object',
    'Contact',
    '--where',
    "LastName = 'Copied'",
    '--rules',
    '<rules>',
    '--store',
    '<store>',
  ];
  return { line: [...line, '--yes', ...extra], dryLine: [...line, '--dry-run', ...extra] };
};

/** The line `--anonymize-everything` masks one object with, as the command gives it. */
const everythingOf = (object: string) => {
  const line = ['anonymize', '--org', 'TGT', '--object', object, '--anonymize-everything'];
  const kept = [...line, '--store', '<store>'];
  return { line: [...kept, '--yes'], dryLine: [...kept, '--dry-run'] };
};

/** The table: each refusal a masking meets before its first write, with the org it meets it on. */
const ROWS: Array<RefusalRow & { org?: MaskedOrg; rules?: readonly object[] }> = [
  {
    name: 'a flag it does not read',
    code: 'USAGE',
    ...maskingOf('--no-such-flag'),
    exit: BAD_LINE_EXIT,
    dryRun: { as: 'refused', exit: BAD_LINE_EXIT },
    coded: false,
  },
  {
    name: 'its question, with no terminal to answer it',
    code: 'NO_TERMINAL',
    line: maskingOf().dryLine.filter((word) => word !== '--dry-run'),
    dryLine: maskingOf().dryLine,
    exit: BAD_LINE_EXIT,
    // A dry run asks nothing.
    dryRun: { as: 'goes', exit: DONE_EXIT },
    coded: false,
  },
  {
    name: 'an org sf does not know',
    code: 'ORG_UNKNOWN',
    ...maskingOf(),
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
    ...maskingOf(),
    org: { world: { sandbox: false, edition: 'Enterprise Edition' } },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'the users, whom no masking writes, by the line',
    code: 'OBJECT_NEVER_MASKED',
    ...everythingOf('User'),
    exit: FAILED_EXIT,
    dryRun: { as: 'refused', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'the org’s own record, which no masking writes, whatever the case of the line',
    code: 'OBJECT_NEVER_MASKED',
    ...everythingOf('organization'),
    exit: FAILED_EXIT,
    dryRun: { as: 'refused', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'the users, by a rule of the file beside those of the object the line names',
    code: 'OBJECT_NEVER_MASKED',
    ...maskingOf(),
    rules: [
      { fieldPattern: 'Contact.Email', ruleType: 'fake' },
      { fieldPattern: 'User.Email', ruleType: 'fake' },
    ],
    exit: FAILED_EXIT,
    dryRun: { as: 'refused', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'automation the org runs on update, not accepted',
    code: 'AUTOMATION_NOT_ACCEPTED',
    ...maskingOf(),
    org: { automation: ON_UPDATE },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
];

describe('sandforge-dataops anonymize, refused before its first write, the four ways a pipeline meets it', () => {
  it.each(ROWS)('$name: $code', async (row) => {
    const org = row.org ?? {};
    const store = join(dir, 'store');
    if (row.rules) writeFileSync(rules, JSON.stringify({ name: 'both', rules: row.rules }));
    const placed = (line: readonly string[] | undefined) =>
      line?.map((word) => (word === '<rules>' ? rules : word === '<store>' ? store : word));

    const breaches = await playRefusal(
      { tool: 'sandforge-dataops', run: main, arrange: () => maskedOrg(org) },
      { ...row, line: placed(row.line) ?? [], dryLine: placed(row.dryLine) },
    );

    expect(breaches).toEqual(row.known ?? []);
  });
});

/** What the line of a restore, and its end without a dry run, share. */
const RESTORE = {
  line: ['anonymize', '--org', 'TGT', '--restore', 'snap-1', '--store', '<store>', '--yes'],
  exit: FAILED_EXIT,
  dryRun: { as: 'refused', exit: BAD_LINE_EXIT },
  coded: true,
} as const satisfies Partial<RefusalRow>;

/**
 * A restore takes no dry run (`--restore … --dry-run` is a line refused,
 * exit 2): its refusals are played the two ways a real run is, against the
 * same memory org. That of a production org was the guard's question
 * answered no, said as the user's cancel, under no code; that of a snapshot
 * whose records are gone, a restore of nothing said "completed".
 */
const RESTORES: Array<RefusalRow & { org?: MaskedOrg; kept?: (store: string) => void }> = [
  {
    ...RESTORE,
    name: 'a production org',
    code: 'PRODUCTION_TARGET',
    org: { world: { sandbox: false, edition: 'Enterprise Edition' } },
  },
  {
    ...RESTORE,
    name: 'a snapshot whose records are no longer on this machine',
    code: 'BACKUP_RECORDS_GONE',
    refusalClass: 'RecordsGoneError',
    // Listed, and no file of its records in the folder.
    kept: (store) => {
      mkdirSync(store, { recursive: true });
      fileConfigStore(join(store, 'snapshots.json')).set(
        'backup:snap-1',
        {
          operationId: 'snap-1',
          orgId: 'TGT',
          objects: [{ objectApiName: 'Contact', recordCount: 2, truncated: false }],
          totalRecords: 2,
          timestamp: '2026-11-20T08:00:00.000Z',
        },
        'backups',
      );
    },
  },
];

describe('sandforge-dataops anonymize --restore, refused before its first write, the two ways a pipeline runs it', () => {
  it.each(
    RESTORES.flatMap((row) =>
      (['real run', 'real run --json'] as PlayMode[]).map((mode) => ({ ...row, mode })),
    ),
  )('$name, $mode: $code', async ({ mode, org, kept, ...asked }) => {
    const store = join(dir, 'store');
    const row = { ...asked, line: asked.line.map((word) => (word === '<store>' ? store : word)) };
    kept?.(store);
    const orgs = maskedOrg(org);
    forgetNotedRefusals();
    const argv = lineOf(row, mode);
    const ran = await ranToItsExit(() => main(['node', 'sandforge-dataops.ts', ...argv]));

    const breaches = breachesOf('sandforge-dataops', row, {
      mode,
      run: asItExits('sandforge-dataops', argv, ran),
      writes: [...orgs.writes],
    });

    expect(breaches).toEqual([]);
  });

  it('takes no dry run: the line is refused, exit 2', async () => {
    const ran = await ranToItsExit(() =>
      main([
        'node',
        'sandforge-dataops.ts',
        'anonymize',
        '--org',
        'TGT',
        '--restore',
        'snap-1',
        '--dry-run',
      ]),
    );
    expect(ran.code).toBe(BAD_LINE_EXIT);
    expect(ran.stderr).toContain('--restore puts a snapshot back as it is: drop --dry-run.');
  });
});
