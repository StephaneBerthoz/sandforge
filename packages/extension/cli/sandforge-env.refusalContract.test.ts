/**
 * Every refusal of `sandforge env apply` before its first write, played the
 * four ways a pipeline meets it (`testing/refusalContract.ts`) — its dry run
 * is `env plan` —: its exit code, its JSON and its line, no record Id said
 * and nothing written, its scripts `sandforge-seed`'s own `main` in this
 * process against the memory org of `testing/envWorld.ts`.
 *
 * The environment answers its own refusals under `refusal`, in its own words
 * (`PRODUCTION`, `BAD_LINE`…: `EnvRefusalAnswer`), which `ci-examples/README.md`
 * tells a job to read beside `refused`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(),
}));
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));

import { loadOrg, makeConn } from './sfSession.js';
import { SfSessionError } from './sfFailure.js';
import { DONE_EXIT, FAILED_EXIT } from './exitCodes.js';
import { refusedLine, refusedSummary } from './runRefused.js';
import type { CommandRun } from './scriptRunner.js';
import { main } from './sandforge-env.js';
import { DEVELOPER_LIMITS, EnvWorld, type EnvWorldOptions } from './testing/envWorld.js';
import {
  BAD_LINE_EXIT,
  playRefusal,
  recordWrites,
  type ArrangedOrgs,
  type RefusalRow,
} from './testing/refusalContract.js';

/** The org of one play, each way it can be told apart. */
interface EnvOrg {
  /** What the world's org is: a scratch org, unless it says another. */
  world?: EnvWorldOptions;
  /**
   * Why sf could not show TGT, when it could not: made as sf is asked, as
   * the real one is, which notes its code as it is made.
   */
  session?: () => SfSessionError;
}

let dir: string;
let project: string;
let journalDir: string;
let locksDir: string;
let world: EnvWorld;

/** The memory org, set up as `over` says, every write it is sent named. */
function envOrg(over: EnvOrg = {}): ArrangedOrgs {
  const writes: string[] = [];
  world = new EnvWorld({
    organizationId: '00D000000000009EAA',
    sandbox: true,
    scratch: true,
    ...over.world,
  });
  const made = vi.mocked(makeConn).getMockImplementation();
  vi.mocked(makeConn).mockImplementation((session) =>
    recordWrites(made?.(session) as Connection, writes),
  );
  const refused = over.session;
  if (refused !== undefined) {
    vi.mocked(loadOrg).mockImplementation(async () => {
      throw refused();
    });
  }
  return { writes };
}

/** The file: two accounts seeded, or the file `whole` says. */
function writeEnvFile(over: Record<string, unknown> = {}, whole?: Record<string, unknown>): void {
  writeFileSync(
    join(project, 'sandforge.yaml'),
    JSON.stringify(
      whole ?? {
        version: 1,
        name: 'contract',
        resources: {
          accounts: {
            kind: 'seed',
            seed: 1,
            objects: [
              {
                object: 'Account',
                count: 2,
                fields: [
                  {
                    fieldApiName: 'Name',
                    ruleType: 'static',
                    config: { staticValue: 'SFENV account' },
                  },
                ],
              },
            ],
            ...over,
          },
        },
      },
    ),
  );
}

/** The UserLicense a clone is asked to copy, by the Id no line may say. */
const LICENSE_ID = '100000000000001AAA';

/**
 * The clone's refusal of a root no user can create, as it answered its dry
 * run on a real org: by the root's Id. Relayed as the plan's refusal, that
 * Id reached the plan's and the apply's `--json` whole.
 */
const ROOT_REFUSED = {
  code: 'ROOT_NEVER_CREATED',
  message:
    `--record ${LICENSE_ID} (a UserLicense): no user can create UserLicense records in TGT, ` +
    'not even one with Modify All Data. No record was read or written.',
};

/** A file that clones that UserLicense from the uat role's org. */
const CLONES_A_LICENSE = {
  version: 1,
  name: 'contract',
  orgs: { uat: { alias: 'SRC' } },
  resources: { license: { kind: 'forge', source: 'uat', record: { id: LICENSE_ID } } },
};

/** The clone's dry run, refused as above; every other run of a script left to the world. */
function cloneRefusesItsRoot(script: string, args: readonly string[]): CommandRun | undefined {
  if (script !== 'sandforge-clone' || !args.includes('--dry-run')) return undefined;
  return {
    code: FAILED_EXIT,
    stdout: refusedSummary(
      { tool: script, source: 'SRC', target: 'TGT', dryRun: true, elapsedMs: 1 },
      ROOT_REFUSED,
    ),
    stderr: `${refusedLine(ROOT_REFUSED)}\n`,
  };
}

/** What stands in for a script's run in the row being played, when one does. */
let standIn: typeof cloneRefusesItsRoot | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-env-contract-'));
  project = join(dir, 'project');
  mkdirSync(join(project, '.git'), { recursive: true });
  journalDir = join(dir, 'journal');
  locksDir = join(dir, 'locks');
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', journalDir);
  // No sf on the PATH: a test that reached it would fail, never run it.
  vi.stubEnv('PATH', dir);
  writeEnvFile();
  standIn = undefined;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** `env`'s `main`, its scripts run in this process against the world, unless one stands in. */
const run = (argv: string[]): Promise<void> =>
  main(argv, {
    runner: async (script, args, signal, options) =>
      standIn?.(script, args) ?? world.runner(script, args, signal, options),
    journalDir,
    locksDir,
    onStop: () => () => undefined,
    cwd: project,
  });

/** An apply to TGT, with `extra`; its dry run is the plan. */
const applyOf = (...extra: string[]) => ({
  line: ['apply', '--org', 'TGT', '--yes', ...extra],
  dryLine: ['plan', '--org', 'TGT', ...extra],
});

/** The table: each refusal an apply meets before its first write, with the org it meets it on. */
const ROWS: Array<
  RefusalRow & {
    org?: EnvOrg;
    /** What the seed resource of the file sets, over the two accounts. */
    file?: Record<string, unknown>;
    /** The file, whole, in place of the seed's. */
    fileIs?: Record<string, unknown>;
    /** What stands in for a script's run, as one answered on a real org. */
    standsIn?: typeof cloneRefusesItsRoot;
  }
> = [
  {
    name: 'a flag it does not read',
    code: 'USAGE',
    ...applyOf('--no-such-flag'),
    exit: BAD_LINE_EXIT,
    dryRun: { as: 'refused', exit: BAD_LINE_EXIT },
    coded: false,
  },
  {
    name: 'a file that does not validate',
    code: 'INVALID_FILE',
    ...applyOf(),
    file: { seed: 'one' },
    exit: BAD_LINE_EXIT,
    dryRun: { as: 'refused', exit: BAD_LINE_EXIT },
    coded: false,
  },
  {
    name: 'its question, with no terminal to answer it',
    code: 'NO_TERMINAL',
    line: ['apply', '--org', 'TGT'],
    dryLine: ['plan', '--org', 'TGT'],
    exit: BAD_LINE_EXIT,
    // A plan asks nothing.
    dryRun: { as: 'goes', exit: DONE_EXIT },
    coded: false,
  },
  {
    name: 'an org sf does not know',
    code: 'NOT_CONNECTED',
    ...applyOf(),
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
    code: 'PRODUCTION',
    ...applyOf(),
    org: { world: { sandbox: false, edition: 'Enterprise Edition' } },
    exit: FAILED_EXIT,
    dryRun: { as: 'refused', exit: FAILED_EXIT },
    coded: false,
  },
  {
    name: 'a Developer Edition this machine keeps no state of, without --accept-no-state',
    code: 'NO_STATE',
    ...applyOf(),
    org: { world: { sandbox: false, edition: 'Developer Edition', scratch: false } },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: DONE_EXIT },
    coded: false,
    // Finding L15-C11: a plan and an apply refused at the plan say "refusal"
    // as a sentence, the code under "refusalCodes" beside it: read as
    // ci-examples/README.md reads it, `(.refused // .refusal).code` fails.
    known: [
      'dry run --json: wouldBeRefusedCodes null does not hold NO_STATE',
      'real run --json: refused.code null, where the table says NO_STATE',
    ],
  },
  {
    name: 'a seed past the data storage the org has left',
    code: 'SEED_STORAGE_EXCEEDED',
    ...applyOf(),
    org: { world: { limits: { ...DEVELOPER_LIMITS, DataStorageMB: { Max: 5, Remaining: 0 } } } },
    exit: FAILED_EXIT,
    // A plan answers 0 whatever it found, unless --fail-on-change.
    dryRun: { as: 'listed', exit: DONE_EXIT },
    coded: true,
    // Finding L15-C11, and L15-C12: the plan's own storage gate refuses the
    // apply in a sentence with no code anywhere, the seed's own code under
    // its resource's refusalCodes alone; no line names a code.
    known: [
      'dry run: no "would be refused (SEED_STORAGE_EXCEEDED): …" line',
      'dry run --json: wouldBeRefusedCodes null does not hold SEED_STORAGE_EXCEEDED',
      'dry run --json: no "would be refused (SEED_STORAGE_EXCEEDED): …" line on stderr',
      'real run: no "refused (SEED_STORAGE_EXCEEDED): …" line',
      'real run --json: refused.code null, where the table says SEED_STORAGE_EXCEEDED',
      'real run --json: no "refused (SEED_STORAGE_EXCEEDED): …" line on stderr',
    ],
  },
  {
    // The plan quotes the refusal its clone's dry run answered, which named
    // the root by its Id: each Id is said as a count, in the plan's words,
    // in its --json and in the apply's, as the line relayed live says it.
    name: 'a root no user can create, its clone’s dry run refused by the root’s Id',
    code: 'ROOT_NEVER_CREATED',
    ...applyOf(),
    fileIs: CLONES_A_LICENSE,
    org: { world: { source: { alias: 'SRC' } } },
    standsIn: cloneRefusesItsRoot,
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: DONE_EXIT },
    // The line that names its code is the clone's, relayed live by the
    // runner that spawns it (`envStepRunner`), which a runner in this
    // process is not; the plan's own words name none, as with the storage
    // above.
    coded: false,
    // As the plan refused for no state, the code under "refusalCodes" alone.
    known: [
      'dry run --json: wouldBeRefusedCodes null does not hold ROOT_NEVER_CREATED',
      'real run --json: refused.code null, where the table says ROOT_NEVER_CREATED',
    ],
  },
];

describe('sandforge env apply, refused before its first write, the four ways a pipeline meets it', () => {
  it.each(ROWS)('$name: $code', async (row) => {
    if (row.file !== undefined || row.fileIs !== undefined) writeEnvFile(row.file, row.fileIs);
    standIn = row.standsIn;
    const org = row.org ?? {};

    const breaches = await playRefusal(
      { tool: 'sandforge-env', run, arrange: () => envOrg(org) },
      row,
    );

    expect(breaches).toEqual(row.known ?? []);
  });
});
