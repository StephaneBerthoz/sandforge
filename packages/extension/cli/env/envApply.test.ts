import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EnvState } from '@sandforge/shared';

vi.mock('../../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../sfSession.js', () => ({ loadOrg: vi.fn(), makeConn: vi.fn() }));
vi.mock('../sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('../sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(),
}));
vi.mock('../../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));

import {
  acquireOrgLock,
  organizationKey,
} from '../../src/modules/checkpoint/OrgCheckpointStore.js';
import { refusedLine, refusedSummary } from '../runRefused.js';
import type { CommandRunner } from '../scriptRunner.js';
import { EnvWorld, dryRunsIn, previewsIn } from '../testing/envWorld.js';
import {
  applyPlan,
  applySteps,
  notTakenCode,
  removalSubjectOf,
  runResultLines,
  stoppedRunWords,
  usersRunOf,
  withEmailsAccepted,
  withOtherMaskingAccepted,
  type EnvStepDeps,
} from './envApply.js';
import { readEnvFile, type EnvFileResolved } from './envFile.js';
import { readUsersRemoval } from './kinds/users.js';
import type { EnvTarget } from './envGuards.js';
import { acquireEnvLock } from './envLock.js';
import { classifyResources, envPlan, type EnvDryRun, type EnvPlanInput } from './envPlan.js';
import { newEnvState, openEnvStore, runStarted, stepEnded, type EnvStore } from './envState.js';

/*
 * Applying a plan on the memory org: each step runs `sandforge-seed`'s own
 * `main` in this process, its records written there, its summary kept beside
 * the state, its exit code read by the table the apply ends each step by.
 */

const ORG_ID = '00D000000000009AAA';
const OTHER_USER = '005000000000009AAA';
const T0 = Date.parse('2026-10-25T09:00:00.000Z');
const TARGET: EnvTarget = {
  alias: 'TGT',
  organizationId: ORG_ID,
  kind: 'developer',
  username: 'test-user@example.com',
};
const BUDGET = {
  apiRequests: { remaining: 14_000, max: 15_000 },
  storage: { remainingMB: 5, maxMB: 5 },
  emails: {},
};

interface Over {
  accounts?: number;
  /** Records each REST call of the contacts sends: 1 lets a test stop between two. */
  contactsBatch?: number;
  assets?: { recordTypes?: string[] };
}

/** Assets alone, then accounts, then contacts drawn from them. */
function document(over: Over = {}) {
  const named = (field: string, value: string) => [
    { fieldApiName: field, ruleType: 'static', config: { staticValue: value } },
  ];
  return {
    version: 1,
    name: 'case-flow',
    resources: {
      assets: {
        kind: 'seed',
        seed: 3,
        objects: [
          {
            object: 'Asset',
            count: 1,
            fields: named('Name', 'SFENV asset'),
            ...(over.assets?.recordTypes !== undefined
              ? { recordTypes: over.assets.recordTypes }
              : {}),
          },
        ],
      },
      accounts: {
        kind: 'seed',
        seed: 1,
        objects: [
          { object: 'Account', count: over.accounts ?? 2, fields: named('Name', 'SFENV account') },
        ],
      },
      contacts: {
        kind: 'seed',
        seed: 2,
        dependsOn: ['accounts'],
        objects: [
          {
            object: 'Contact',
            count: 2,
            fields: named('LastName', 'SFENV contact'),
            ...(over.contactsBatch !== undefined ? { batchSize: over.contactsBatch } : {}),
          },
        ],
        relations: [
          {
            lookup: 'Contact.AccountId',
            parents: { object: 'Account', existing: { where: "Name = 'SFENV account'", limit: 2 } },
            distribution: { mode: 'perParent', count: 1 },
          },
        ],
      },
    },
  };
}

let dir: string;
let journalDir: string;
let fileFolder: string;
let locksDir: string;
let journalBefore: string | undefined;
let world: EnvWorld;
let store: EnvStore;
let said: string[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  dir = mkdtempSync(join(tmpdir(), 'sandforge-env-apply-'));
  journalDir = join(dir, 'journal');
  locksDir = join(dir, 'locks');
  fileFolder = join(dir, 'project');
  mkdirSync(join(fileFolder, '.git'), { recursive: true });
  journalBefore = process.env['SANDFORGE_JOURNAL_DIR'];
  process.env['SANDFORGE_JOURNAL_DIR'] = journalDir;
  // Half a minute between two scripts, by the org's clock: past the leeway a
  // removal gives a run's end, so a change made after an apply reads as one.
  world = new EnvWorld({
    organizationId: ORG_ID,
    sandbox: false,
    edition: 'Developer Edition',
    tick: () => vi.setSystemTime(Date.now() + 30_000),
  });
  const opened = openEnvStore({ journalDir, fileFolder });
  if (!('store' in opened)) throw new Error(opened.refusal);
  store = opened.store;
  said = [];
});

afterEach(() => {
  process.env['SANDFORGE_JOURNAL_DIR'] = journalBefore;
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function resolvedOf(doc: unknown = document()): EnvFileResolved {
  const read = readEnvFile(doc, fileFolder, {});
  if ('refusals' in read) throw new Error(JSON.stringify(read.refusals));
  return read.resolved;
}

const place = () => ({ store, journalDir, dir, alias: 'TGT' });

function deps(over: Partial<EnvStepDeps> = {}): EnvStepDeps {
  return {
    runner: world.runner,
    store,
    locksDir,
    journalDir,
    orgNow: async () => new Date().toISOString(),
    say: (line) => said.push(line),
    sandforgeVersion: '1.68.0',
    onStop: () => () => undefined,
    ...over,
  };
}

/** The plan as the command line reads it, with the dry runs it read. */
async function planned(
  resolved: EnvFileResolved,
  over: Partial<EnvPlanInput> = {},
): Promise<{
  plan: ReturnType<typeof envPlan>;
  dryRuns: Record<string, EnvDryRun>;
  state?: EnvState;
}> {
  const state = await store.read(ORG_ID, 'case-flow');
  const previews = await previewsIn(world, place(), state);
  const drafts = classifyResources({ resolved, state, previews, ...over });
  const dryRuns =
    over.dryRuns ??
    (await dryRunsIn(
      world,
      place(),
      resolved,
      drafts.filter((d) => d.action === 'create' || d.action === 'replace').map((d) => d.resource),
    ));
  const plan = envPlan({
    resolved,
    org: { organizationId: ORG_ID, kind: 'developer', alias: 'TGT' },
    state,
    previews,
    dryRuns,
    budget: BUDGET,
    ...over,
  });
  return { plan, dryRuns, ...(state !== undefined ? { state } : {}) };
}

/** Plan, then apply, as `apply --yes` does. */
async function apply(
  resolved: EnvFileResolved = resolvedOf(),
  over: Partial<EnvPlanInput> = {},
  stepDeps: Partial<EnvStepDeps> = {},
) {
  const { plan, dryRuns, state } = await planned(resolved, over);
  return applyPlan(deps(stepDeps), {
    plan,
    resolved,
    target: TARGET,
    state,
    dryRuns: over.dryRuns ?? dryRuns,
    acceptAutomation: false,
  });
}

/**
 * The scripts' lines since `from`: runs, previews, removals and verifications
 * as `run`, `preview`, `remove`, `verify`.
 */
function linesSince(from: number): string[] {
  return world.calls.slice(from).map((call) => {
    // Read with `/` whatever the platform wrote: Windows's paths have `\`.
    const file = (call.args[call.args.indexOf('--template-file') + 1] ?? '').replace(/\\/g, '/');
    const named = /templates\/([a-z-]+)\.\d+\.json$/.exec(file)?.[1];
    if (call.args.includes('--preview')) return 'preview';
    if (call.args.includes('--verify')) {
      const subject = (call.args[call.args.indexOf('--verify') + 1] ?? '').replace(/\\/g, '/');
      return `verify ${/runs\/([a-z-]+)\//.exec(subject)?.[1] ?? subject}`;
    }
    if (call.args.includes('--remove')) {
      const subject = (call.args[call.args.indexOf('--remove') + 1] ?? '').replace(/\\/g, '/');
      return `remove ${/runs\/([a-z-]+)\//.exec(subject)?.[1] ?? /env-case-flow-([a-z]+)-/.exec(subject)?.[1] ?? subject}`;
    }
    if (call.args.includes('--dry-run')) return 'dry-run';
    return `run ${named ?? '?'}`;
  });
}

const runsSince = (from: number) =>
  linesSince(from).filter((line) => line.startsWith('run ') || line.startsWith('remove '));

describe('applying a plan', () => {
  it('writes ahead: before the seed is spawned, the state names its run, applying, on disk', async () => {
    const seen: Array<{ status?: string; runId?: string; spawned?: string }> = [];
    const watching: CommandRunner = async (script, args, signal) => {
      const runId = args[args.indexOf('--run-id') + 1];
      if (!args.includes('--dry-run') && !args.includes('--remove') && !args.includes('--verify')) {
        const onDisk = JSON.parse(
          readFileSync(join(store.folderOf(ORG_ID, 'case-flow'), 'state.json'), 'utf8'),
        ) as EnvState;
        const name = Object.entries(onDisk.resources).find(([, r]) =>
          r.runs.some((run) => run.runId === runId),
        );
        seen.push({
          status: name?.[1].status,
          runId: name?.[1].runs.at(-1)?.runId,
          spawned: runId,
        });
      }
      return world.runner(script, args, signal);
    };

    const outcome = await apply(resolvedOf(), {}, { runner: watching });

    expect(outcome.exitCode).toBe(0);
    expect(seen).toHaveLength(3);
    for (const step of seen) {
      expect(step.status).toBe('applying');
      expect(step.runId).toBe(step.spawned);
    }
  });

  it('runs each resource after what it depends on, holds it to its dry run, and keeps each summary', async () => {
    const from = world.calls.length;

    const outcome = await apply();

    expect(outcome.exitCode).toBe(0);
    expect(outcome.result.status).toBe('success');
    expect(runsSince(from)).toEqual(['run assets', 'run accounts', 'run contacts']);
    expect(
      outcome.result.steps.map((s) => [s.resource, s.phase, s.run, s.exitCode, s.status]),
    ).toEqual([
      ['assets', 'run', 1, 0, 'applied'],
      ['accounts', 'run', 1, 0, 'applied'],
      ['contacts', 'run', 1, 0, 'applied'],
    ]);
    const state = await store.read(ORG_ID, 'case-flow');
    expect(state?.resources['accounts']).toMatchObject({
      status: 'applied',
      runs: [
        {
          n: 1,
          runId: expect.stringMatching(/^env-case-flow-accounts-1-/),
          summary: 'runs/accounts/1.summary.json',
          seed: 1,
          exitCode: 0,
          objects: [{ objectApiName: 'Account', created: 2, refused: 0 }],
        },
      ],
    });
    expect(existsSync(store.fileOf(ORG_ID, 'case-flow', 'runs/accounts/1.summary.json'))).toBe(
      true,
    );
    expect(
      world
        .records('Contact')
        .map((c) => c['AccountId'])
        .sort(),
    ).toEqual(
      world
        .records('Account')
        .map((a) => a['Id'])
        .sort(),
    );
  });

  it('applied twice is applied once: the second spawns no script that writes, and leaves the serial', async () => {
    await apply();
    const serial = (await store.read(ORG_ID, 'case-flow'))?.serial;
    const counts = ['Asset', 'Account', 'Contact'].map((o) => world.records(o).length);
    const from = world.calls.length;

    const again = await apply();

    expect(again.exitCode).toBe(0);
    expect(again.result.steps).toEqual([]);
    expect(again.result.plan.actions.map((a) => a.action)).toEqual(['keep', 'keep', 'keep']);
    expect(linesSince(from).every((line) => line === 'preview')).toBe(true);
    expect((await store.read(ORG_ID, 'case-flow'))?.serial).toBe(serial);
    expect(['Asset', 'Account', 'Contact'].map((o) => world.records(o).length)).toEqual(counts);
    expect(said).toContain('nothing to do: the org holds the environment as the file describes it');
  });

  it('names what drifted when it writes nothing, and what replaces it, and never says the org holds the environment', async () => {
    await apply();
    const [account] = world.records('Account');
    world.org.edit('Account', String(account?.['Id']), { Name: 'Renamed' }, OTHER_USER);

    const again = await apply();

    expect(again.exitCode).toBe(0);
    expect(again.result.steps).toEqual([]);
    expect(said).toContain(
      'nothing was written, but TGT no longer holds the environment as applied: 1 resource ' +
        'drifted (accounts), which an apply leaves as it is.',
    );
    expect(said).toContain(
      'To apply it again: env apply with --replace accounts or --replace-drifted.',
    );
    expect(said.join('\n')).not.toContain('nothing to do');
    // The line it names is the line that works.
    const replaced = await apply(resolvedOf(), { replaceDrifted: true });
    expect(replaced.result.steps.length).toBeGreaterThan(0);
  });

  it('gives each record type of a resource to the seed through --record-type, by DeveloperName', async () => {
    const outcome = await apply(resolvedOf(document({ assets: { recordTypes: ['Hardware'] } })));

    expect(outcome.exitCode).toBe(0);
    const run = world.calls.find(
      (call) => call.args.includes('--record-type') && !call.args.includes('--dry-run'),
    );
    expect(
      run?.args.slice(run.args.indexOf('--record-type'), run.args.indexOf('--record-type') + 2),
    ).toEqual(['--record-type', 'Asset=Hardware']);
    expect(world.records('Asset').map((a) => a['RecordTypeId'])).toEqual(['012000000000010AAA']);
  });
});

describe('the verification of a seed resource’s run', () => {
  it('verifies each seed run that ended from the summary it printed, in the org it wrote to', async () => {
    const from = world.calls.length;

    const outcome = await apply();

    expect(outcome.exitCode).toBe(0);
    expect(linesSince(from).filter((line) => !line.startsWith('dry-run'))).toEqual([
      'run assets',
      'verify assets',
      'run accounts',
      'verify accounts',
      'run contacts',
      'verify contacts',
    ]);
    const verify = world.calls.slice(from).find((call) => call.args.includes('--verify'));
    expect(verify?.args.slice(verify.args.indexOf('--target'))).toEqual([
      '--target',
      'TGT',
      '--json',
    ]);
    expect(said).toContain('assets: verifying run 1');
    expect(outcome.result.steps.map((s) => [s.resource, s.status])).toEqual([
      ['assets', 'applied'],
      ['accounts', 'applied'],
      ['contacts', 'applied'],
    ]);
  });

  /** The world's runner, the verification of `resource`'s run answering `verdict` with two addresses someone reads. */
  const answered =
    (verdict: 'partial' | 'unstable', resource: string): CommandRunner =>
    async (script, args, signal) => {
      const ran = await world.runner(script, args, signal);
      const subject = (args[args.indexOf('--verify') + 1] ?? '').replace(/\\/g, '/');
      if (!args.includes('--verify') || !subject.includes(`/${resource}/`)) return ran;
      const answer = JSON.parse(ran.stdout) as {
        result: { verdict: string; contactPoints: Record<string, unknown> };
      };
      answer.result.verdict = verdict;
      answer.result.contactPoints = {
        reachable: 2,
        fields: [{ objectApiName: 'Contact', field: 'Email', values: 2 }],
      };
      return { ...ran, code: verdict === 'partial' ? 3 : 4, stdout: JSON.stringify(answer) };
    };

  it('ends a run its verification finds short partial, saying what it found, exit 3', async () => {
    const outcome = await apply(resolvedOf(), {}, { runner: answered('partial', 'contacts') });

    expect(outcome.exitCode).toBe(3);
    expect(outcome.result.steps.map((s) => [s.resource, s.status])).toEqual([
      ['assets', 'applied'],
      ['accounts', 'applied'],
      ['contacts', 'partial'],
    ]);
    expect(said).toContain(
      'contacts: its verification found 2 contact point(s) someone can be reached at (Contact.Email)',
    );
  });

  it('says what a verification found of the resource, never of the first object its run wrote', async () => {
    const outcome = await apply(resolvedOf(), {}, { runner: answered('partial', 'accounts') });

    const step = outcome.result.steps.find((s) => s.resource === 'accounts');
    const found =
      'its verification found 2 contact point(s) someone can be reached at (Contact.Email)';
    expect(step?.reason).toBe(found);
    expect(step?.objects.map((object) => [object.object, object.reason])).toEqual([
      ['Account', undefined],
    ]);
    const lines = runResultLines(outcome.result, 'apply');
    expect(lines).toContain(`      accounts: ${found}`);
    expect(lines.filter((line) => line.includes(found))).toHaveLength(1);
  });

  it('ends a run whose verification found no two readings that agreed partial, and stops the apply, exit 4', async () => {
    const outcome = await apply(resolvedOf(), {}, { runner: answered('unstable', 'accounts') });

    expect(outcome.exitCode).toBe(4);
    expect(outcome.result.steps.map((s) => [s.resource, s.status])).toEqual([
      ['assets', 'applied'],
      ['accounts', 'partial'],
    ]);
  });
});

describe('how a step ends, and what the apply then does', () => {
  it('0 short of what its dry run counted: partial, the others go on, what depends on it is skipped, exit 3', async () => {
    const resolved = resolvedOf();
    const { dryRuns } = await planned(resolved);
    const accounts = dryRuns['accounts'];
    if (
      accounts === undefined ||
      !('answer' in accounts) ||
      accounts.answer.tool !== 'sandforge-seed'
    )
      throw new Error('no dry run');
    accounts.answer.result.totalRecordsCreated = 5;

    const outcome = await apply(resolved, { dryRuns });

    expect(outcome.exitCode).toBe(3);
    expect(outcome.result.status).toBe('partial');
    expect(outcome.result.steps.map((s) => [s.resource, s.status])).toEqual([
      ['assets', 'applied'],
      ['accounts', 'partial'],
    ]);
    expect(outcome.result.steps[1]?.reason).toBe(
      'it created 2 record(s) of the 5 its dry run counted',
    );
    expect(outcome.result.skipped).toEqual([
      { resource: 'contacts', why: 'it depends on accounts (partial)' },
    ]);
    expect(world.records('Contact')).toEqual([]);
  });

  it('3, records refused: partial, its run kept, what depends on it skipped, exit 3', async () => {
    let sent = 0;
    // The first account the run sends is refused, the second taken.
    world.refuseCreate = (object) =>
      object === 'Account' && sent++ === 0 ? 'A validation rule refused it' : undefined;

    const outcome = await apply();

    expect(outcome.exitCode).toBe(3);
    const accounts = outcome.result.steps.find((s) => s.resource === 'accounts');
    expect(accounts).toMatchObject({ exitCode: 3, status: 'partial' });
    expect(accounts?.objects[0]).toMatchObject({ created: 1, refused: 1 });
    expect(outcome.result.skipped?.map((s) => s.resource)).toEqual(['contacts']);
    expect((await store.read(ORG_ID, 'case-flow'))?.resources['accounts']?.status).toBe('partial');
  });

  it('1 before anything was written: failed, the apply stops there, exit 1', async () => {
    world.refuseCreate = () => 'A validation rule refused it';
    const from = world.calls.length;

    const outcome = await apply();

    expect(outcome.exitCode).toBe(1);
    expect(outcome.result.status).toBe('failure');
    expect(outcome.result.steps.map((s) => [s.resource, s.exitCode, s.status])).toEqual([
      ['assets', 1, 'failed'],
    ]);
    expect(runsSince(from)).toEqual(['run assets']);
  });

  it('names each resource a stopped apply did not run, in its answer and its lines, with where it stopped', async () => {
    world.refuseCreate = () => 'A validation rule refused it';

    const outcome = await apply();

    expect(outcome.result.steps.map((s) => s.resource)).toEqual(['assets']);
    expect(outcome.result.skipped).toEqual([
      { resource: 'accounts', why: 'the apply stopped at assets' },
      { resource: 'contacts', why: 'the apply stopped at assets' },
    ]);
    expect(runResultLines(outcome.result, 'apply').slice(-3)).toEqual([
      '  accounts: not run, the apply stopped at assets',
      '  contacts: not run, the apply stopped at assets',
      `apply: failure; state serial ${outcome.result.state.serial}`,
    ]);
  });

  it('1 once another step wrote: failed, the apply stops, and is partial, exit 3', async () => {
    world.refuseCreate = (object) => (object === 'Account' ? 'Refused' : undefined);

    const outcome = await apply();

    expect(outcome.exitCode).toBe(3);
    expect(outcome.result.steps.map((s) => [s.resource, s.exitCode, s.status])).toEqual([
      ['assets', 0, 'applied'],
      ['accounts', 1, 'failed'],
    ]);
    expect(world.records('Contact')).toEqual([]);
  });

  it('2, a line the seed refuses: failed, the apply stops before writing, exit 1', async () => {
    // What a run refuses its line for, its dry run refuses first: the plan
    // blocks it. A run refusing a line its dry run took stops the apply.
    const refusing: CommandRunner = async (script, args, signal) =>
      !args.includes('--dry-run') && !args.includes('--remove')
        ? {
            code: 2,
            stdout: '',
            stderr: '--record-type Asset=Nope: Asset has no record type Nope.\n',
          }
        : world.runner(script, args, signal);

    const outcome = await apply(resolvedOf(), {}, { runner: refusing });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.result.steps.map((s) => [s.resource, s.exitCode, s.status])).toEqual([
      ['assets', 2, 'failed'],
    ]);
    expect(world.records('Asset')).toEqual([]);
  });

  it('carries a seed’s refusal before its first write into the step, in its own words, said on stderr alone', async () => {
    // The org's storage spent between the dry run and the run: the seed's
    // gate refuses the run before it writes, and says so on stderr alone.
    const limits = {
      DataStorageMB: { Max: 5, Remaining: 5 },
      DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
      SingleEmail: { Max: 15, Remaining: 15 },
    };
    world = new EnvWorld({
      organizationId: ORG_ID,
      sandbox: false,
      edition: 'Developer Edition',
      limits,
      tick: () => vi.setSystemTime(Date.now() + 30_000),
    });
    let said = '';
    const spent: CommandRunner = async (script, args, signal) => {
      const real = !args.includes('--dry-run') && !args.includes('--remove');
      if (real) limits.DataStorageMB = { Max: 5, Remaining: 0 };
      const ran = await world.runner(script, args, signal);
      if (real) said = ran.stderr;
      return ran;
    };

    const outcome = await apply(resolvedOf(), {}, { runner: spent });

    expect(outcome.exitCode).toBe(1);
    const [step] = outcome.result.steps;
    expect(step).toMatchObject({ resource: 'assets', exitCode: 1, status: 'failed', objects: [] });
    expect(step?.answer).toBeUndefined();
    const last = said.trim().split('\n').at(-1);
    expect(last).toMatch(/storage/);
    expect(step?.refusal).toBe(last);
    expect(runResultLines(outcome.result, 'apply')).toContain(`      ${last ?? ''}`);
    expect(world.records('Asset')).toEqual([]);
  });

  it('names no record Id of a refusal a script said on stderr: the step and its lines count each one', async () => {
    // Only the lines relayed live were rid of their Ids: the step's refusal,
    // taken from the same stderr, carried them into the answer a pipeline's
    // log and an agent read.
    const refusing: CommandRunner = async (script, args, signal) =>
      !args.includes('--dry-run') && !args.includes('--remove')
        ? {
            code: 1,
            stdout: '',
            stderr:
              'Refused: the parent 001000000000042 of 003000000000042AAA is gone. Nothing was written.\n',
          }
        : world.runner(script, args, signal);

    const outcome = await apply(resolvedOf(), {}, { runner: refusing });

    expect(outcome.exitCode).toBe(1);
    const [step] = outcome.result.steps;
    expect(step?.refusal).toBe(
      'Refused: the parent [1 record Id] of [1 record Id] is gone. Nothing was written.',
    );
    const shown = [JSON.stringify(outcome.result), ...runResultLines(outcome.result, 'apply')];
    for (const text of shown) {
      expect(text).not.toContain('001000000000042');
      expect(text).not.toContain('003000000000042');
    }
    // The Organization Id names the org, as the apply's own lines do.
    expect(JSON.stringify(outcome.result)).toContain(ORG_ID);
  });

  it('stops at a seed refused for the emails the org delivers, exit 1, its words in the step and nothing written', async () => {
    const message =
      'TGT delivers every email its automation sends (Setup > Deliverability: All email). ' +
      'Nothing was written. Add --accept-emails to seed all the same.';
    const refused = { code: 'EMAILS_NOT_ACCEPTED', message };
    const line = refusedLine(refused);
    const from = world.calls.length;
    const refusing: CommandRunner = async (script, args, signal) =>
      args.includes('--dry-run') || args.includes('--remove')
        ? world.runner(script, args, signal)
        : {
            code: 1,
            stdout: refusedSummary({ tool: script, target: 'TGT', elapsedMs: 1 }, refused),
            stderr: `${line}\n`,
          };

    const outcome = await apply(resolvedOf(), {}, { runner: refusing });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.result.status).toBe('failure');
    expect(outcome.result.steps).toEqual([
      expect.objectContaining({ resource: 'assets', status: 'failed', refusal: line }),
    ]);
    // A refusal is no summary misread: nothing is said of one that could not be read.
    expect(said.filter((each) => each.includes('sandforge-seed'))).toEqual([]);
    expect(runsSince(from)).toEqual([]);
    expect(world.records('Asset')).toEqual([]);
  });

  it('hands the line’s --accept-emails to the runs of a seed, a clone and a masking, and to no other script', async () => {
    const resolved = resolvedOf();
    const { plan, dryRuns, state } = await planned(resolved);
    const lines: string[][] = [];
    const runner: CommandRunner = async (script, args, signal) => {
      lines.push([...args]);
      // The seed of this test's own host reads no such flag: what it was handed is what counts.
      return world.runner(
        script,
        args.filter((arg) => arg !== '--accept-emails'),
        signal,
      );
    };

    const outcome = await applyPlan(deps({ runner }), {
      plan,
      resolved,
      target: TARGET,
      state,
      dryRuns,
      acceptAutomation: false,
      acceptEmails: true,
    });

    expect(outcome.exitCode).toBe(0);
    expect(lines.length).toBeGreaterThan(0);
    // A verification writes nothing, and sends no email.
    const [verifications, runs] = [
      lines.filter((line) => line.includes('--verify')),
      lines.filter((line) => !line.includes('--verify')),
    ];
    expect(verifications.length).toBeGreaterThan(0);
    for (const line of runs) expect(line).toContain('--accept-emails');
    for (const line of verifications) expect(line).not.toContain('--accept-emails');
    expect(withEmailsAccepted({ script: 'sandforge-clone', args: ['--json'] }, true).args).toEqual([
      '--json',
      '--accept-emails',
    ]);
    expect(withEmailsAccepted({ script: 'sandforge-seed', args: [] }, false).args).toEqual([]);
    expect(
      withEmailsAccepted({ script: 'sandforge-dataops', args: ['--json'] }, true).args,
    ).toEqual(['--json', '--accept-emails']);
    // The masking under way beside it, on the masking's line alone.
    expect(
      withOtherMaskingAccepted({ script: 'sandforge-dataops', args: ['--json'] }, true).args,
    ).toEqual(['--json', '--accept-other-masking']);
    expect(
      withOtherMaskingAccepted({ script: 'sandforge-dataops', args: ['--json'] }, false).args,
    ).toEqual(['--json']);
    expect(withOtherMaskingAccepted({ script: 'sandforge-seed', args: [] }, true).args).toEqual([]);
    // A frozen load is refused for its emails as a seed and a clone are.
    expect(withEmailsAccepted({ script: 'sandforge-frozen', args: ['--json'] }, true).args).toEqual(
      ['--json', '--accept-emails'],
    );
  });

  it('carries a seed’s refusal its answer gives into the step, in its words: parents deleted between its dry run and its run', async () => {
    const drawing = {
      version: 1,
      name: 'case-flow',
      resources: {
        accounts: {
          kind: 'seed',
          seed: 1,
          objects: [
            {
              object: 'Account',
              count: 2,
              fields: [
                { fieldApiName: 'Name', ruleType: 'static', config: { staticValue: 'SFENV a' } },
              ],
            },
          ],
        },
        contacts: {
          kind: 'seed',
          seed: 2,
          objects: [
            {
              object: 'Contact',
              count: 2,
              fields: [
                {
                  fieldApiName: 'LastName',
                  ruleType: 'static',
                  config: { staticValue: 'SFENV c' },
                },
              ],
            },
          ],
          relations: [
            {
              lookup: 'Contact.AccountId',
              parents: { from: 'accounts.Account' },
              distribution: { mode: 'perParent', count: 1 },
            },
          ],
        },
      },
    };
    // An account the accounts' run created, deleted once its ids are handed to the contacts.
    let deleted = '';
    const deleting: CommandRunner = async (script, args, signal) => {
      const line = args.join(' ').replace(/\\/g, '/');
      if (!args.includes('--dry-run') && line.includes('templates/contacts')) {
        deleted = String(world.records('Account')[0]?.['Id']);
        world.org.trash('Account', deleted);
      }
      return world.runner(script, args, signal);
    };

    const outcome = await apply(resolvedOf(drawing), {}, { runner: deleting });

    expect(outcome.exitCode).toBe(3);
    const contacts = outcome.result.steps.find((step) => step.resource === 'contacts');
    expect(contacts).toMatchObject({ exitCode: 1, status: 'failed', objects: [] });
    // Its answer said it, as the seed's result of no object of the template.
    expect(JSON.stringify(contacts?.answer)).toContain('"objectApiName":"validation"');
    // The Id it names is counted, as the line relayed live counts it.
    expect(deleted).toMatch(/^001/);
    expect(contacts?.refusal).toBe(
      `1 of the 2 Account record(s) the relation on Contact.AccountId names are no longer in ` +
        `the org: [1 record Id]. Nothing was written. Run again what created them, or give the ` +
        'ids of Account records the org holds.',
    );
    expect(world.records('Contact')).toEqual([]);
  });

  it('carries a removal’s refusal before its first delete into the step, in the script’s words', async () => {
    await apply();
    const resolved = resolvedOf(document({ accounts: 3 }));
    // The summary the removal is given, gone between the plan and the removal.
    const unread: CommandRunner = async (script, args, signal) => {
      if (args.includes('--remove') && !args.includes('--preview')) {
        const at = args.indexOf('--remove') + 1;
        const missing = [...args];
        missing[at] = join(dir, 'gone.summary.json');
        return world.runner(script, missing, signal);
      }
      return world.runner(script, args, signal);
    };

    const outcome = await apply(resolved, {}, { runner: unread });

    const removal = outcome.result.steps.find((step) => step.phase === 'remove');
    expect(removal).toMatchObject({ resource: 'contacts', exitCode: 2, status: 'applied' });
    expect(removal?.answer).toBeUndefined();
    expect(removal?.refusal).toMatch(/^--remove .+gone\.summary\.json cannot be read: ENOENT/);
    expect(outcome.exitCode).toBe(1);
    // Each resource named once, its removal and its run both left.
    expect(outcome.result.skipped).toEqual([
      { resource: 'accounts', why: 'the apply stopped at the removal of contacts' },
      { resource: 'contacts', why: 'the apply stopped at the removal of contacts' },
    ]);
  });

  it('blocks a resource whose dry run did not answer, and the apply with it, before any write', async () => {
    const resolved = resolvedOf(document({ assets: { recordTypes: ['Nope'] } }));
    const from = world.calls.length;

    const outcome = await apply(resolved);

    expect(outcome.exitCode).toBe(1);
    expect(outcome.result.plan.actions[0]).toMatchObject({
      resource: 'assets',
      action: 'blocked',
      refusal: expect.stringContaining(
        'its dry run did not answer: exit 2: --record-type Asset=Nope: Asset has no record type Nope',
      ),
    });
    expect(runsSince(from)).toEqual([]);
    expect(world.records('Asset')).toEqual([]);
  });

  it('a script that cannot be started once another wrote: the apply stops, partial, naming what it did not run', async () => {
    const failing: CommandRunner = async (script, args, signal) => {
      const real = !args.includes('--dry-run') && !args.includes('--remove');
      if (real && args.join(' ').replace(/\\/g, '/').includes('templates/accounts'))
        throw new Error('spawn EAGAIN');
      return world.runner(script, args, signal);
    };

    const outcome = await apply(resolvedOf(), {}, { runner: failing });

    expect(outcome.exitCode).toBe(3);
    expect(outcome.result.steps.map((s) => [s.resource, s.status])).toEqual([
      ['assets', 'applied'],
    ]);
    expect(outcome.result.skipped).toEqual([
      { resource: 'contacts', why: 'the apply stopped on an error: spawn EAGAIN' },
    ]);
    expect((await store.read(ORG_ID, 'case-flow'))?.resources['accounts']?.status).toBe('applying');
  });

  it('4, unstable: partial, the apply stops, exit 4', async () => {
    const unstable: CommandRunner = async (script, args, signal) => {
      const ran = await world.runner(script, args, signal);
      const real = !args.includes('--dry-run') && !args.includes('--remove');
      return real && args.join(' ').replace(/\\/g, '/').includes('accounts')
        ? { ...ran, code: 4 }
        : ran;
    };

    const outcome = await apply(resolvedOf(), {}, { runner: unstable });

    expect(outcome.exitCode).toBe(4);
    expect(outcome.result.steps.map((s) => [s.resource, s.status])).toEqual([
      ['assets', 'applied'],
      ['accounts', 'partial'],
    ]);
  });
});

describe('a stopped apply', () => {
  it.each(['seed', 'forge', 'frozen', 'replay'] as const)(
    'says of a %s that the next apply deletes what the run created, and nothing else',
    (kind) => {
      expect(stoppedRunWords(kind)).toMatch(
        /^its run was stopped; the state keeps it applying, and its .+: apply again deletes what the run created in the org and runs it whole$/,
      );
    },
  );

  it('says of a masking and of a users run that nothing they did is deleted', () => {
    expect(stoppedRunWords('mask')).toContain('apply again masks what its condition selects');
    expect(stoppedRunWords('users')).toContain('apply again converges from it');
    for (const kind of ['mask', 'users'] as const) {
      expect(stoppedRunWords(kind)).not.toContain('delete');
    }
  });

  it('keeps the resource applying with its stopped run, says the stop, and exits as the signal', async () => {
    let stopped = false;
    world.onCreate = (object) => {
      if (object === 'Contact' && !stopped) {
        stopped = true;
        process.emit('SIGTERM');
      }
    };

    const outcome = await apply(
      resolvedOf(document({ contactsBatch: 1 })),
      {},
      { onStop: undefined },
    );

    expect(outcome.exitCode).toBe(143);
    expect(outcome.result.status).toBe('cancelled');
    expect(said.join('\n')).toContain('stopped by SIGTERM');
    expect(said).toContain(
      'contacts: its run was stopped; the state keeps it applying, and its run file what it ' +
        'wrote: apply again deletes what the run created in the org and runs it whole',
    );
    const state = await store.read(ORG_ID, 'case-flow');
    expect(state?.resources['contacts']).toMatchObject({
      status: 'applying',
      runs: [{ n: 1, exitCode: 143 }],
    });
    expect(world.records('Contact')).toHaveLength(1);
  });

  it('replaces the stopped resource from what its run kept on the next apply, and ends as one apply would', async () => {
    let stopped = false;
    world.onCreate = (object) => {
      if (object === 'Contact' && !stopped) {
        stopped = true;
        process.emit('SIGTERM');
      }
    };
    const resolved = resolvedOf(document({ contactsBatch: 1 }));
    await apply(resolved, {}, { onStop: undefined });
    world.onCreate = undefined;
    const from = world.calls.length;

    const again = await apply(resolved);

    expect(again.exitCode).toBe(0);
    expect(again.result.plan.actions.map((a) => [a.resource, a.action])).toEqual([
      ['assets', 'keep'],
      ['accounts', 'keep'],
      ['contacts', 'replace'],
    ]);
    expect(runsSince(from)).toEqual(['remove contacts', 'run contacts']);
    expect(world.records('Contact')).toHaveLength(2);
    const state = await store.read(ORG_ID, 'case-flow');
    expect(state?.resources['contacts']).toMatchObject({
      status: 'applied',
      runs: [{ n: 1 }, { n: 2, exitCode: 0 }],
    });
  });

  it('a stop between two steps starts none after it', async () => {
    let stop: ((signal: 'SIGINT') => void) | undefined;
    const outcome = await apply(
      resolvedOf(),
      {},
      {
        onStop: (hear) => {
          stop = hear;
          return () => undefined;
        },
        orgNow: async () => {
          if (world.records('Asset').length > 0) stop?.('SIGINT');
          return new Date().toISOString();
        },
      },
    );

    expect(outcome.exitCode).toBe(130);
    expect(outcome.result.skipped?.map((s) => s.resource)).toEqual(['accounts', 'contacts']);
  });

  it('a stop once the last step ended cuts nothing: every resource applied, exit 0, and it says so', async () => {
    let stop: ((signal: 'SIGTERM') => void) | undefined;
    const outcome = await apply(
      resolvedOf(),
      {},
      {
        onStop: (hear) => {
          stop = hear;
          return () => undefined;
        },
        orgNow: async () => {
          if (world.records('Contact').length === 2) stop?.('SIGTERM');
          return new Date().toISOString();
        },
      },
    );

    expect(outcome.exitCode).toBe(0);
    expect(outcome.result.status).toBe('success');
    expect(outcome.result.skipped).toBeUndefined();
    const state = await store.read(ORG_ID, 'case-flow');
    expect(Object.values(state?.resources ?? {}).map((each) => each.status)).toEqual([
      'applied',
      'applied',
      'applied',
    ]);
    expect(said.at(-1)).toBe(
      'the stop cut nothing of the apply short: it ends as it would have without it',
    );
  });

  it('a stop that kept the last step from its verification ends on its code: what it wrote was not read back', async () => {
    let stop: ((signal: 'SIGTERM') => void) | undefined;
    const outcome = await apply(
      resolvedOf(),
      {},
      {
        onStop: (hear) => {
          stop = hear;
          return () => undefined;
        },
        runner: async (script, args, signal, more) => {
          if (!args.includes('--verify') || world.records('Contact').length === 0) {
            return world.runner(script, args, signal, more);
          }
          stop?.('SIGTERM');
          return { code: 130, stdout: '', stderr: '' };
        },
      },
    );

    expect(outcome.exitCode).toBe(143);
    expect(outcome.result.steps.at(-1)).toMatchObject({
      resource: 'contacts',
      status: 'applied',
      reason: 'not verified: its verification ended 130 without an answer',
    });
  });
});

describe('replacing', () => {
  it('takes back the last applied first, then runs in order, for a resource --replace names and what depends on it', async () => {
    await apply();
    const ids = world.records('Account').map((a) => a['Id']);
    const from = world.calls.length;

    const outcome = await apply(resolvedOf(), { replace: ['accounts'] });

    expect(outcome.exitCode).toBe(0);
    expect(applySteps(outcome.result.plan, undefined).length).toBeGreaterThan(0);
    expect(runsSince(from)).toEqual([
      'remove contacts',
      'remove accounts',
      'run accounts',
      'run contacts',
    ]);
    expect(world.records('Account')).toHaveLength(2);
    expect(world.records('Account').map((a) => a['Id'])).not.toEqual(ids);
    expect(world.records('Contact')).toHaveLength(2);
    expect(world.records('Asset')).toHaveLength(1);
  });

  it('takes a run back once: a later replace leaves alone the runs an earlier one took back whole', async () => {
    // Each replace took back every earlier run again, a script started and
    // the org read for each: four empty removals before the fifth run.
    await apply();
    await apply(resolvedOf(), { replace: ['accounts'] });
    const from = world.calls.length;

    const outcome = await apply(resolvedOf(), { replace: ['accounts'] });

    expect(outcome.exitCode).toBe(0);
    expect(runsSince(from)).toEqual([
      'remove contacts',
      'remove accounts',
      'run accounts',
      'run contacts',
    ]);
    const kept = (await store.read(ORG_ID, 'case-flow'))?.resources['accounts']?.runs ?? [];
    expect(kept.map((run) => [run.n, run.takenBack === true])).toEqual([
      [1, true],
      [2, true],
      [3, false],
    ]);
  });

  it('replaces what --replace-drifted asks, naming the changed records the removal keeps, exit 3', async () => {
    await apply();
    const [account] = world.records('Account');
    world.org.edit('Account', String(account?.['Id']), { Name: 'Renamed' }, OTHER_USER);

    const outcome = await apply(resolvedOf(), { replaceDrifted: true });

    expect(outcome.exitCode).toBe(3);
    const removal = outcome.result.steps.find(
      (s) => s.resource === 'accounts' && s.phase === 'remove',
    );
    expect(removal).toMatchObject({ exitCode: 3, status: 'partial' });
    expect(removal?.objects[0]).toMatchObject({ deleted: 1, kept: 1 });
    expect(removal?.objects[0]?.reason).toContain('1 changed since the run, kept');
    expect(
      world
        .records('Account')
        .map((a) => a['Name'])
        .sort(),
    ).toEqual(['Renamed', 'SFENV account', 'SFENV account']);
  });

  it('gives back records of it gone by the flag its last line names, after which the org holds the environment', async () => {
    await apply();
    const [account] = world.records('Account');
    world.org.trash('Account', String(account?.['Id']), OTHER_USER);
    said = [];
    expect((await apply()).exitCode).toBe(0);
    expect(said.join('\n')).toMatch(
      /^To apply (?:it|them) again: env apply with .*--replace-drifted/m,
    );

    const replaced = await apply(resolvedOf(), { replaceDrifted: true });

    expect(replaced.exitCode).toBe(0);
    expect(world.records('Account')).toHaveLength(2);
    said = [];
    expect((await apply()).result.plan.totals.drifted).toBe(0);
    expect(said).toContain('nothing to do: the org holds the environment as the file describes it');
  });

  it('takes back what the file no longer names, and keeps the rest', async () => {
    await apply();
    const doc = document();
    delete (doc.resources as Record<string, unknown>)['assets'];

    const outcome = await apply(resolvedOf(doc));

    expect(outcome.exitCode).toBe(0);
    expect(outcome.result.steps.map((s) => [s.resource, s.phase, s.status])).toEqual([
      ['assets', 'remove', 'destroyed'],
    ]);
    expect(world.records('Asset')).toEqual([]);
    expect((await store.read(ORG_ID, 'case-flow'))?.resources['assets']?.status).toBe('destroyed');
  });
});

describe('refused before its first step', () => {
  it('writes nothing when the plan refuses', async () => {
    const resolved = resolvedOf();
    const { plan, dryRuns } = await planned(resolved, { refusal: 'No state, no flag.' });
    const from = world.calls.length;

    const outcome = await applyPlan(deps(), {
      plan,
      resolved,
      target: TARGET,
      state: undefined,
      dryRuns,
      acceptAutomation: false,
    });

    expect(outcome).toMatchObject({ exitCode: 1, result: { refusal: 'No state, no flag.' } });
    expect(world.calls.length).toBe(from);
    expect(await store.read(ORG_ID, 'case-flow')).toBeUndefined();
  });

  it('refuses while another apply holds the org, naming it', async () => {
    const held = acquireEnvLock(locksDir, ORG_ID, { operation: 'destroy', env: 'case-flow' });
    if (!('lock' in held)) throw new Error('not taken');
    try {
      const outcome = await apply();

      expect(outcome.exitCode).toBe(1);
      expect(outcome.result.refusal).toContain(
        'a destroy of case-flow is under way on this machine',
      );
      expect(world.records('Asset')).toEqual([]);
    } finally {
      held.lock.release();
    }
  });

  it('refuses a state that moved since the plan, another apply having run', async () => {
    const resolved = resolvedOf();
    const { plan, dryRuns } = await planned(resolved);
    await apply(resolved);

    const outcome = await applyPlan(deps(), {
      plan,
      resolved,
      target: TARGET,
      state: undefined,
      dryRuns,
      acceptAutomation: false,
    });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.result.refusal).toContain('changed since the plan');
    expect(outcome.result.refusalCodes).toEqual(['STATE_MOVED']);
  });

  it('starts no step while a checkpoint act of the org runs', async () => {
    const held = acquireOrgLock(locksDir, ORG_ID, { operation: 'rewind' });
    if (!('lock' in held)) throw new Error('not taken');
    try {
      const outcome = await apply();

      expect(outcome.exitCode).toBe(1);
      expect(said.join('\n')).toContain('A checkpoint rewind of this org is under way');
      expect(world.records('Asset')).toEqual([]);
      expect(outcome.result.skipped?.map((s) => [s.resource, s.why.slice(0, 27)])).toEqual([
        ['assets', 'A checkpoint rewind of this'],
        ['accounts', 'the apply stopped at assets'],
        ['contacts', 'the apply stopped at assets'],
      ]);
    } finally {
      held.lock.release();
    }
  });
});

describe('what an apply says', () => {
  it('names each step, what it created, and what it did not run', async () => {
    const resolved = resolvedOf();
    const { dryRuns } = await planned(resolved);
    const accounts = dryRuns['accounts'];
    if (accounts !== undefined && 'answer' in accounts && accounts.answer.tool === 'sandforge-seed')
      accounts.answer.result.totalRecordsCreated = 5;

    const outcome = await apply(resolved, { dryRuns });

    expect(runResultLines(outcome.result, 'apply')).toEqual([
      '',
      '  assets run 1: exit 0, applied  Asset 1 created',
      '  accounts run 1: exit 0, partial  Account 2 created',
      '      accounts: it created 2 record(s) of the 5 its dry run counted',
      '  contacts: not run, it depends on accounts (partial)',
      `apply: partial; state serial ${outcome.result.state.serial}`,
    ]);
  });

  it('says of a users removal the assignments and memberships it deleted, apart from the users it put back, by what it put back', async () => {
    const { plan } = await planned(resolvedOf());
    const user = (n: number) => `00500000000000${n}AAA`;
    const answer = readUsersRemoval(
      JSON.stringify({
        org: { organizationId: ORG_ID, kind: 'sandbox', username: 'admin@acme.com.uat' },
        run: 1,
        status: 'success',
        users: [
          {
            username: 'jane.qa@acme.com.uat',
            userId: user(1),
            undone: [
              { what: 'group', name: 'QA_Team', type: 'Regular', to: 'removed' },
              { what: 'permissionSet', name: 'QA_Tools', to: 'removed' },
              { what: 'frozen', from: false, to: true },
            ],
          },
          {
            username: 'paul.qa@acme.com.uat',
            userId: user(2),
            undone: [
              { what: 'permissionSetGroup', name: 'Support_Bundle', to: 'removed' },
              { what: 'active', from: true, to: false },
              { what: 'profile', from: 'QA Tester', to: 'Standard User' },
            ],
          },
          {
            username: 'erp.integration@acme.com.uat',
            userId: user(3),
            undone: [{ what: 'frozen', from: true, to: false }],
          },
          // Its accesses alone taken back: no user of it put back.
          {
            username: 'ops.qa@acme.com.uat',
            userId: user(4),
            undone: [{ what: 'permissionSet', name: 'QA_Tools', to: 'removed' }],
          },
        ],
        apiRequests: 6,
      }),
    );
    const removed = (counts: Record<string, number>) =>
      Object.entries(counts).map(([object, deleted]) => ({
        object,
        created: 0,
        refused: 0,
        deleted,
        kept: 0,
      }));
    const step = {
      resource: 'testers',
      action: 'delete' as const,
      phase: 'remove' as const,
      run: 1,
      script: 'sandforge-users' as const,
      exitCode: 0,
      status: 'destroyed' as const,
      objects: removed({ GroupMember: 1, PermissionSetAssignment: 3 }),
      answer,
    };

    const lines = runResultLines(
      { plan, steps: [step], status: 'success', state: { serial: 5 } },
      'destroy',
    );
    // A run cut short: what was read of the call it was cut in, beside what it kept.
    const cutShort = 'run 1 never read the answer of a call that had 2 change(s) to make';
    expect(
      runResultLines(
        {
          plan,
          steps: [{ ...step, answer: { ...answer, answer: { ...answer.answer, cutShort } } }],
          status: 'success',
          state: { serial: 5 },
        },
        'destroy',
      ),
    ).toContain(`      ${cutShort}`);
    // Nothing of its users put back: the deletions alone.
    const accessesAlone = runResultLines(
      {
        plan,
        steps: [
          {
            ...step,
            objects: removed({ PermissionSetAssignment: 1 }),
            answer: {
              ...answer,
              answer: { ...answer.answer, users: answer.answer.users.slice(3) },
            },
          },
        ],
        status: 'success',
        state: { serial: 5 },
      },
      'destroy',
    );

    expect(lines).toEqual([
      '',
      '  testers removal of run 1: exit 0, destroyed  GroupMember 1 deleted; ' +
        'PermissionSetAssignment 3 deleted; User 3 put back: 2 freeze(s), 1 activation(s), ' +
        '1 profile(s)',
      'destroy: success; state serial 5',
    ]);
    expect(accessesAlone[1]).toBe(
      '  testers removal of run 1: exit 0, destroyed  PermissionSetAssignment 1 deleted',
    );
    expect(lines.join('\n')).not.toContain('change(s)');
  });
});

describe('a frozen resource’s steps, and a draw’s', () => {
  /** A state of one resource applied, its one run as given. */
  function stateOf(
    name: string,
    kind: 'seed' | 'frozen',
    run: Partial<EnvState['resources'][string]['runs'][number]>,
  ): EnvState {
    const state = newEnvState({
      env: 'case-flow',
      org: { organizationId: ORG_ID, kind: 'developer', username: 'test-user@example.com' },
      fileDigest: 'a'.repeat(64),
      sandforgeVersion: '1.68.0',
    });
    return stepEnded(
      runStarted(state, {
        resource: name,
        kind,
        fingerprint: 'b'.repeat(64),
        dependsOn: [],
        run: {
          script: kind === 'frozen' ? 'sandforge-frozen' : 'sandforge-seed',
          startedAt: new Date(T0).toISOString(),
          ...run,
        },
      }),
      { resource: name, status: 'applied' },
    );
  }

  it('replaces a frozen resource in one run, a reload, with no removal of its own; a seed’s replace takes its runs back first', () => {
    const state = stateOf('claims', 'frozen', { sas: 'frozen/claims' });
    const plan = envPlan({
      resolved: resolvedOf(),
      org: { organizationId: ORG_ID, kind: 'developer', alias: 'TGT' },
      state,
      previews: {},
      dryRuns: {},
      budget: BUDGET,
    });
    const replacing = {
      ...plan,
      actions: [
        {
          resource: 'claims',
          kind: 'frozen' as const,
          action: 'replace' as const,
          why: 'replaced',
          objects: [],
        },
      ],
    };

    expect(applySteps(replacing, state)).toEqual([
      { phase: 'run', resource: 'claims', action: 'replace' },
    ]);
    const seeded = stateOf('claims', 'seed', {});
    expect(
      applySteps(
        { ...replacing, actions: [{ ...replacing.actions[0]!, kind: 'seed' as const }] },
        seeded,
      ),
    ).toEqual([
      { phase: 'remove', resource: 'claims', action: 'replace' },
      { phase: 'run', resource: 'claims', action: 'replace' },
    ]);
  });

  it('takes a frozen run back from the configuration it was given, which names its sas, never from its summary', async () => {
    const run = { n: 1, sas: 'frozen/claims', summary: 'runs/claims/1.summary.json' };
    const where = { organizationId: ORG_ID, env: 'case-flow' };
    const kept = { store, journalDir };

    expect(removalSubjectOf(run, where, kept)).toBeUndefined();
    const config = await store.writeFile(ORG_ID, 'case-flow', 'templates/claims.1.json', '{}');
    await store.writeFile(ORG_ID, 'case-flow', 'runs/claims/1.summary.json', '{}');
    expect(removalSubjectOf(run, where, kept)).toBe(config);
    // Positive control: a seed's run is taken back from its summary.
    expect(removalSubjectOf({ n: 1, summary: 'runs/claims/1.summary.json' }, where, kept)).toBe(
      store.fileOf(ORG_ID, 'case-flow', 'runs/claims/1.summary.json'),
    );
  });

  it('refuses a draw whose resource’s records cannot be read before its script starts: nothing spawned, nothing written, exit 1', async () => {
    const drawing = {
      version: 1,
      name: 'case-flow',
      resources: {
        accounts: {
          kind: 'seed',
          objects: [
            {
              object: 'Account',
              count: 1,
              fields: [
                { fieldApiName: 'Name', ruleType: 'static', config: { staticValue: 'SFENV a' } },
              ],
            },
          ],
        },
        contacts: {
          kind: 'seed',
          objects: [
            {
              object: 'Contact',
              count: 1,
              fields: [
                {
                  fieldApiName: 'LastName',
                  ruleType: 'static',
                  config: { staticValue: 'SFENV c' },
                },
              ],
            },
          ],
          relations: [
            {
              lookup: 'Contact.AccountId',
              parents: { from: 'accounts.Account' },
              distribution: { mode: 'perParent', count: 1 },
            },
          ],
        },
      },
    };
    const read = readEnvFile(drawing, fileFolder, {});
    if ('refusals' in read) throw new Error(JSON.stringify(read.refusals));
    // The accounts applied, their run's summary gone.
    const state = await store.update(
      stateOf('accounts', 'seed', { summary: 'runs/accounts/1.summary.json' }),
      (s) => s,
    );
    const plan = {
      ...envPlan({
        resolved: read.resolved,
        org: { organizationId: ORG_ID, kind: 'developer', alias: 'TGT' },
        state,
        previews: {},
        dryRuns: {},
        budget: BUDGET,
      }),
      actions: [
        {
          resource: 'contacts',
          kind: 'seed' as const,
          action: 'create' as const,
          why: 'not applied',
          objects: [],
        },
      ],
      refusal: undefined,
    };
    delete plan.refusal;

    const outcome = await applyPlan(deps(), {
      plan,
      resolved: read.resolved,
      target: TARGET,
      state,
      dryRuns: {},
      acceptAutomation: false,
    });

    expect(outcome.exitCode).toBe(1);
    expect(world.calls).toEqual([]);
    expect(outcome.result.skipped).toEqual([
      {
        resource: 'contacts',
        why: 'the relation on Contact.AccountId draws its parents from accounts, whose records cannot be read: accounts: its run keeps no record of what it created',
      },
    ]);
    expect(world.records('Contact')).toEqual([]);
  });
});

describe('the run of sandforge users a users run is', () => {
  const where = { organizationId: ORG_ID, env: 'case-flow' };
  const folder = () => join(journalDir, 'users', organizationKey(ORG_ID));
  /** A run file of the script, begun at `startedAt`, taken back whole when `removed`. */
  const begin = (run: number, startedAt: string, removed = false): void => {
    mkdirSync(folder(), { recursive: true });
    writeFileSync(
      join(folder(), `run-${run}.json`),
      JSON.stringify({ run, startedAt, ...(removed ? { removals: [{ status: 'success' }] } : {}) }),
    );
  };
  const launched = { n: 2, startedAt: '2026-10-25T09:00:00.000Z' };

  it('is the one its answer names, kept as its summary', async () => {
    await store.writeFile(ORG_ID, 'case-flow', 'runs/testers/1.summary.json', '{"run":7}');
    const summary = 'runs/testers/1.summary.json';

    expect(usersRunOf({ ...launched, summary }, [], where, { store, journalDir })).toEqual({
      run: 7,
      file: store.fileOf(ORG_ID, 'case-flow', summary),
    });
  });

  it('adopts, for a run stopped before it answered, the one run file begun since it was launched that no other run names', async () => {
    await store.writeFile(ORG_ID, 'case-flow', 'runs/testers/1.summary.json', '{"run":3}');
    const runs = [{ n: 1, summary: 'runs/testers/1.summary.json' }, launched];
    begin(3, '2026-10-25T09:00:30.000Z');
    begin(4, '2026-10-25T09:00:31.000Z');
    // Begun a day before, or taken back whole: not its.
    begin(1, '2026-10-24T09:00:00.000Z');
    begin(5, '2026-10-25T09:00:40.000Z', true);

    expect(usersRunOf(launched, runs, where, { store, journalDir })).toEqual({
      run: 4,
      file: join(folder(), 'run-4.json'),
      adopted: true,
    });
  });

  it('never adopts a run file the state of another environment of the org names, and none while such a state does not read', async () => {
    const bots = newEnvState({
      env: 'uat-bots',
      org: { organizationId: ORG_ID, kind: 'developer', username: 'test-user@example.com' },
      fileDigest: 'a'.repeat(64),
      sandforgeVersion: '1.68.0',
    });
    await store.update(
      runStarted(bots, {
        resource: 'bots',
        kind: 'users',
        fingerprint: 'b'.repeat(64),
        dependsOn: [],
        run: {
          script: 'sandforge-users',
          summary: 'runs/bots/1.summary.json',
          startedAt: '2026-10-25T09:00:29.000Z',
        },
      }),
      (state) => state,
    );
    await store.writeFile(ORG_ID, 'uat-bots', 'runs/bots/1.summary.json', '{"run":3}');
    begin(3, '2026-10-25T09:00:30.000Z');

    expect(usersRunOf({ ...launched, exitCode: 1 }, [], where, { store, journalDir })).toEqual({
      none: true,
    });
    const broken = store.folderOf(ORG_ID, 'uat-qa');
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, 'state.json'), 'null');
    begin(4, '2026-10-25T09:00:31.000Z');
    expect(usersRunOf(launched, [], where, { store, journalDir })).toMatchObject({
      unknown: expect.stringContaining('the state of uat-qa on this org may name'),
    });
  });

  it('is none for a run its script refused before its first write, which begins no file; and names why nobody can say, never guessing', () => {
    expect(usersRunOf({ ...launched, exitCode: 1 }, [], where, { store, journalDir })).toEqual({
      none: true,
    });
    // Stopped, and nothing began since: it may have begun on another machine's clock.
    expect(usersRunOf(launched, [], where, { store, journalDir })).toMatchObject({
      unknown: expect.stringContaining('no run of '),
    });
    begin(3, '2026-10-25T09:00:30.000Z');
    begin(4, '2026-10-25T09:00:31.000Z');
    expect(usersRunOf(launched, [], where, { store, journalDir })).toMatchObject({
      unknown: expect.stringContaining('2 runs of '),
    });
  });
});

describe('notTakenCode', () => {
  it('codes an apply whose checkpoint before the first write was not taken by why', () => {
    // The checkpoint script's own refusal, as a plan names it.
    expect(notTakenCode(1, { refusal: { code: 'RUN_WRITING', message: 'A run writes.' } })).toBe(
      'RUN_WRITING',
    );
    // A stop signal, whatever the script answered.
    expect(notTakenCode(130, { refusal: { code: 'RUN_WRITING', message: 'x' } })).toBe('STOPPED');
    // No answer, or one that names no code a pipeline reads.
    expect(notTakenCode(1, undefined)).toBe('CHECKPOINT_REFUSED');
    expect(notTakenCode(1, { refusal: { code: 'not a code' } })).toBe('CHECKPOINT_REFUSED');
    expect(notTakenCode(1, null)).toBe('CHECKPOINT_REFUSED');
  });
});
