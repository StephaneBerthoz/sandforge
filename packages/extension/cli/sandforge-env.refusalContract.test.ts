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
vi.mock('../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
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
  ranToItsExit,
  recordWrites,
  type ArrangedOrgs,
  type RefusalRow,
} from './testing/refusalContract.js';
import { acquireEnvLock } from './env/envLock.js';
import { runnerWithCheckpoints } from './testing/envCheckpointWorld.js';
import type { CommandRunner } from './scriptRunner.js';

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

/** What a pipeline reads of an answer's refusal: `jq -r '(.refused // .refusal).code'`, and `jq -r .refused.code`. */
function codesRead(stdout: string): { either: unknown; refused: unknown } {
  const answer = JSON.parse(stdout) as {
    refused?: { code?: unknown };
    refusal?: { code?: unknown } | string;
  };
  const either = answer.refused ?? answer.refusal;
  return {
    either: either !== null && typeof either === 'object' ? either.code : undefined,
    refused: answer.refused?.code,
  };
}

describe('sandforge env, every answer that refuses, read by its code whatever its shape', () => {
  // Each answer env gives a refusal in: a verb stopped by a guard, whose
  // `refusal` is an object; a plan, and an apply or a destroy refused at it
  // or by their own guard, whose `refusal` is a sentence. A real gate read
  // `.refusal` as an object of one and a string of the other in one command:
  // `jq -r '(.refused // .refusal).code'` failed on the string.
  const situations: Array<{
    name: string;
    line: string[];
    code: string;
    exit: number;
    org?: EnvOrg;
    standsIn?: typeof cloneRefusesItsRoot;
    fileIs?: Record<string, unknown>;
    journalInProject?: true;
    /** What happens first: an apply that held the org, a lock another holds. */
    before?: () => Promise<() => void>;
    /** The runner of the scripts, in place of the world's. */
    runner?: () => CommandRunner;
  }> = [
    {
      name: 'a journal directory inside the repository (a guard, its refusal an object)',
      line: ['plan', '--org', 'TGT', '--json'],
      code: 'STORE_IN_REPOSITORY',
      exit: BAD_LINE_EXIT,
      journalInProject: true,
    },
    {
      name: 'a production org (a guard)',
      line: ['apply', '--org', 'TGT', '--yes', '--json'],
      code: 'PRODUCTION',
      exit: FAILED_EXIT,
      org: { world: { sandbox: false, edition: 'Enterprise Edition' } },
    },
    {
      name: 'a plan of an org this machine keeps no state of (its refusal a sentence)',
      line: ['plan', '--org', 'TGT', '--json'],
      code: 'NO_STATE',
      exit: DONE_EXIT,
      org: { world: { sandbox: false, edition: 'Developer Edition', scratch: false } },
    },
    {
      name: 'an apply refused at its plan for that',
      line: ['apply', '--org', 'TGT', '--yes', '--json'],
      code: 'NO_STATE',
      exit: FAILED_EXIT,
      org: { world: { sandbox: false, edition: 'Developer Edition', scratch: false } },
    },
    {
      name: 'a plan that blocks a resource its script refused',
      line: ['plan', '--org', 'TGT', '--json'],
      code: 'ROOT_NEVER_CREATED',
      exit: DONE_EXIT,
      org: { world: { source: { alias: 'SRC' } } },
      standsIn: cloneRefusesItsRoot,
      fileIs: CLONES_A_LICENSE,
    },
    {
      name: 'a plan refused for a seed past the storage left and for the day’s sum',
      line: ['plan', '--org', 'TGT', '--json'],
      code: 'SEED_STORAGE_EXCEEDED',
      exit: DONE_EXIT,
      org: { world: { limits: { ...DEVELOPER_LIMITS, DataStorageMB: { Max: 5, Remaining: 0 } } } },
    },
    {
      name: 'an apply refused at its plan for that',
      line: ['apply', '--org', 'TGT', '--yes', '--json'],
      code: 'SEED_STORAGE_EXCEEDED',
      exit: FAILED_EXIT,
      org: { world: { limits: { ...DEVELOPER_LIMITS, DataStorageMB: { Max: 5, Remaining: 0 } } } },
    },
    {
      name: 'a destroy refused at its plan: a trigger runs as the records go',
      line: ['destroy', '--org', 'TGT', '--yes', '--json'],
      code: 'AUTOMATION_NOT_ACCEPTED',
      exit: FAILED_EXIT,
      before: async () => {
        const applied = await ranToItsExit(() =>
          run(['node', 'sandforge-env.ts', 'apply', '--org', 'TGT', '--yes']),
        );
        if (applied.code !== DONE_EXIT) throw new Error(applied.stderr);
        world.automation = {
          objectsRead: ['Account'],
          objects: [
            {
              objectApiName: 'Account',
              flows: [],
              triggers: [{ name: 'AccountGuard', events: ['beforeDelete'] }],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 0,
          requests: 1,
        } as unknown as typeof world.automation;
        return () => undefined;
      },
    },
    {
      // The checkpoint script refuses the take before the first write: the
      // apply said it in a sentence alone.
      name: 'an apply whose checkpoint before the first write was not taken',
      line: ['apply', '--org', 'TGT', '--yes', '--json'],
      code: 'RUN_WRITING',
      exit: FAILED_EXIT,
      fileIs: {
        version: 1,
        name: 'contract',
        checkpoint: { before: true },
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
          },
        },
      },
      runner: () => {
        const checkpoints = runnerWithCheckpoints(world, { locksDir });
        return async (script, args, signal, options) =>
          script === 'sandforge-checkpoint' && args[0] === 'take' && !args.includes('--estimate')
            ? {
                code: FAILED_EXIT,
                stdout: JSON.stringify({
                  refusal: { code: 'RUN_WRITING', message: 'A run writes to the org.' },
                }),
                stderr: '',
              }
            : checkpoints(script, args, signal, options);
      },
    },
    {
      // A rewind refused in its run: the lock another holds.
      name: 'a reset refused by another that holds the org',
      line: ['reset', '--org', 'TGT', '--yes', '--json'],
      code: 'LOCKED',
      exit: FAILED_EXIT,
      fileIs: {
        version: 1,
        name: 'contract',
        checkpoint: { after: 'baseline' },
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
          },
        },
      },
      runner: () => runnerWithCheckpoints(world, { locksDir }),
      before: async () => {
        // An apply first, for the checkpoint taken after it that the reset rewinds to.
        const runner = runnerWithCheckpoints(world, { locksDir });
        const applied = await ranToItsExit(() =>
          main(['node', 'sandforge-env.ts', 'apply', '--org', 'TGT', '--yes'], {
            runner,
            journalDir,
            locksDir,
            onStop: () => () => undefined,
            cwd: project,
          }),
        );
        if (applied.code !== DONE_EXIT) throw new Error(applied.stderr);
        const held = acquireEnvLock(locksDir, '00D000000000009EAA', {
          operation: 'apply',
          env: 'contract',
          alias: 'TGT',
        });
        if (!('lock' in held)) throw new Error('not taken');
        return () => held.lock.release();
      },
    },
    {
      name: 'an apply refused by another that holds the org',
      line: ['apply', '--org', 'TGT', '--yes', '--json'],
      code: 'LOCKED',
      exit: FAILED_EXIT,
      before: async () => {
        const held = acquireEnvLock(locksDir, '00D000000000009EAA', {
          operation: 'apply',
          env: 'contract',
          alias: 'TGT',
        });
        if (!('lock' in held)) throw new Error('not taken');
        return () => held.lock.release();
      },
    },
    {
      name: 'a destroy refused by another that holds the org',
      line: ['destroy', '--org', 'TGT', '--yes', '--json'],
      code: 'LOCKED',
      exit: FAILED_EXIT,
      before: async () => {
        // An apply first, for a state the destroy reads before it is refused.
        const applied = await ranToItsExit(() =>
          run(['node', 'sandforge-env.ts', 'apply', '--org', 'TGT', '--yes']),
        );
        if (applied.code !== DONE_EXIT) throw new Error(applied.stderr);
        const held = acquireEnvLock(locksDir, '00D000000000009EAA', {
          operation: 'apply',
          env: 'contract',
          alias: 'TGT',
        });
        if (!('lock' in held)) throw new Error('not taken');
        return () => held.lock.release();
      },
    },
  ];

  it.each(situations)('$name: $code', async (situation) => {
    if (situation.fileIs !== undefined) writeEnvFile(undefined, situation.fileIs);
    standIn = situation.standsIn;
    envOrg(situation.org ?? {});
    const release = (await situation.before?.()) ?? (() => undefined);
    const runner = situation.runner?.() ?? world.runner;
    try {
      const ran = await ranToItsExit(() =>
        main(['node', 'sandforge-env.ts', ...situation.line], {
          runner: async (script, args, signal, options) =>
            standIn?.(script, args) ?? runner(script, args, signal, options),
          journalDir: situation.journalInProject ? join(project, 'journal') : journalDir,
          locksDir,
          onStop: () => () => undefined,
          cwd: project,
        }),
      );

      expect(ran.code).toBe(situation.exit);
      expect(codesRead(ran.stdout)).toEqual({ either: situation.code, refused: situation.code });
    } finally {
      release();
    }
  });
});

describe('sandforge env plan, a clone whose dry run failed with no JSON of its own', () => {
  /** The clone's dry run, ended on a failure answered as it exits (`jsonFailure.ts`), its stack on stderr. */
  const failing =
    (code: string, message: string): typeof cloneRefusesItsRoot =>
    (script, args) =>
      script === 'sandforge-clone' && args.includes('--dry-run')
        ? {
            code: FAILED_EXIT,
            stdout: JSON.stringify({
              tool: script,
              exitCode: FAILED_EXIT,
              refused: { code, message },
            }),
            stderr:
              `FATAL: Error: ${message}\n` +
              '    at typeOrg (/home/dev/sandforge/packages/extension/cli/clone/remove.ts:274:11)\n',
          }
        : undefined;

  /** The plan of the file that clones the license, from SRC to TGT, with --json. */
  async function planOf(standsIn: typeof cloneRefusesItsRoot) {
    writeEnvFile(undefined, CLONES_A_LICENSE);
    standIn = standsIn;
    envOrg({ world: { source: { alias: 'SRC' } } });
    const ran = await ranToItsExit(() =>
      run(['node', 'sandforge-env.ts', 'plan', '--org', 'TGT', '--json']),
    );
    return {
      ran,
      plan: JSON.parse(ran.stdout) as Record<string, unknown> & {
        actions: Array<Record<string, unknown>>;
      },
    };
  }

  it('blocks the resource under the code its target could not be typed under, in the failure’s words, no frame of a stack', async () => {
    const { ran, plan } = await planOf(
      failing(
        'ORG_UNTYPED',
        'The org gave no Organization record: whether it is a sandbox cannot be told.',
      ),
    );

    expect(ran.code).toBe(DONE_EXIT);
    expect(plan.actions[0]).toMatchObject({ action: 'blocked', refusalCodes: ['ORG_UNTYPED'] });
    expect(plan['refused']).toMatchObject({ code: 'ORG_UNTYPED' });
    expect(String(plan.actions[0]?.['refusal'])).toBe(
      'its own dry run says a real run would be refused: The org gave no Organization record: ' +
        'whether it is a sandbox cannot be told.',
    );
    expect(ran.stdout).not.toMatch(/\bat typeOrg|\/home\/dev/);
  });

  it('says a fault in its reason, never a frame of its stack, and no refusal a real run would meet', async () => {
    const { plan, ran } = await planOf(failing('FAILED', 'FATAL: TypeError: x is not a function'));

    expect(plan.actions[0]).toMatchObject({
      action: 'blocked',
      refusal: 'its dry run did not answer: exit 1: FATAL: TypeError: x is not a function',
    });
    expect(plan['refusalCodes']).toEqual(['RESOURCE_BLOCKED']);
    expect(ran.stdout).not.toMatch(/\bat typeOrg|\/home\/dev/);
  });
});
