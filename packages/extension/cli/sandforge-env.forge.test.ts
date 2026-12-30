import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  envOutputSchema,
  envPlanSchema,
  envRefusalAnswerSchema,
  envRewindResultSchema,
  envRunResultSchema,
  envValidationSchema,
  type EnvPlan,
} from '@sandforge/shared';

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
vi.mock('../src/modules/forge/RunVerifier.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/RunVerifier.js')>()),
  verifiedOrg: vi.fn(),
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

import { changedAsItWrote } from '../src/core/engine/changedAsItWrote.js';
import { markDataChange } from '../src/modules/checkpoint/dataChangeMarks.js';
import { commandOf, typedWord } from './invocation.js';
import type { CommandRunner } from './scriptRunner.js';
import { refusedLine, refusedSummary } from './runRefused.js';
import { ORG_UNKNOWN } from './jsonFailure.js';
import { SfSessionError, doctorSentence } from './sfFailure.js';
import { loadOrg, makeConn } from './sfSession.js';
import { DEVELOPER_LIMITS, EnvWorld } from './testing/envWorld.js';
import { runnerWithCheckpoints } from './testing/envCheckpointWorld.js';
import { openEnvStore } from './env/envState.js';
import { main, type EnvCliDeps } from './sandforge-env.js';

/*
 * Forge resources on the command line, on the memory orgs: each verb run as
 * a terminal or a CI step runs it, its scripts `sandforge-clone`'s and
 * `sandforge-seed`'s own `main` in this process, the clone reading a memory
 * source org and writing the memory target. Every `--json` answer is read
 * with the contract's own schema.
 */

const ORG_ID = '00D000000000009FAA';
const SOURCE_ID = '00D000000000008FAA';
const T0 = Date.parse('2026-10-25T09:00:00.000Z');
const MARK = 'SFENV forge';

/** A file cloning the marked accounts and the contacts under them, from the uat role. */
function file(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    name: 'clone-flow',
    orgs: { uat: { alias: 'SRC' } },
    resources: {
      cloned: {
        kind: 'forge',
        source: 'uat',
        tables: [
          { object: 'Account', where: `Name = '${MARK}'` },
          { object: 'Contact', where: `LastName = '${MARK}'` },
        ],
      },
    },
    ...over,
  };
}

let dir: string;
let project: string;
let fileOf: string;
let journalDir: string;
let locksDir: string;
let journalBefore: string | undefined;
let world: EnvWorld;
let stdout: string[];
let stderr: string[];
let exitCode: number | undefined;

/** The source's marked accounts, a contact under each, and a record of its own. */
function seedTheSource(accounts = 2): void {
  world.seedSource(
    'Account',
    Array.from({ length: accounts }, () => ({ Name: MARK })),
  );
  world.seedSource('Account', [{ Name: 'Not marked' }]);
  for (const account of world.source?.all('Account') ?? []) {
    if (account['Name'] !== MARK) continue;
    world.seedSource('Contact', [{ LastName: MARK, AccountId: account.Id }]);
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  dir = mkdtempSync(join(tmpdir(), 'sandforge-env-forge-'));
  project = join(dir, 'project');
  mkdirSync(join(project, '.git'), { recursive: true });
  fileOf = join(project, 'sandforge.yaml');
  writeFileSync(fileOf, JSON.stringify(file(), null, 2));
  journalDir = join(dir, 'journal');
  locksDir = join(dir, 'locks');
  journalBefore = process.env['SANDFORGE_JOURNAL_DIR'];
  process.env['SANDFORGE_JOURNAL_DIR'] = journalDir;
  world = new EnvWorld({
    organizationId: ORG_ID,
    sandbox: false,
    edition: 'Developer Edition',
    source: { alias: 'SRC', organizationId: SOURCE_ID },
    tick: () => vi.setSystemTime(Date.now() + 30_000),
  });
  seedTheSource();
  stdout = [];
  stderr = [];
  exitCode = undefined;
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdout.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stderr.push(String(chunk));
    return true;
  });
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    exitCode = code;
    throw new Error(`exit ${code}`);
  }) as never);
});

afterEach(() => {
  process.env['SANDFORGE_JOURNAL_DIR'] = journalBefore;
  process.exitCode = undefined;
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const deps = (over: Partial<EnvCliDeps> = {}): EnvCliDeps => ({
  runner: world.runner,
  journalDir,
  locksDir,
  onStop: () => () => undefined,
  cwd: project,
  ...over,
});

/** Run the command, and give back its exit code and its answer, read as JSON. */
async function run(
  args: string[],
  over: Partial<EnvCliDeps> = {},
): Promise<{ code: number; answer: unknown; said: string }> {
  stdout.length = 0;
  stderr.length = 0;
  process.exitCode = undefined;
  exitCode = undefined;
  try {
    await main(['node', 'sandforge-env.ts', ...args], deps(over));
  } catch (err: unknown) {
    if (!(err instanceof Error) || !err.message.startsWith('exit ')) throw err;
  }
  const code = exitCode ?? Number(process.exitCode ?? 0);
  const out = stdout.join('');
  return {
    code,
    answer:
      !args.includes('--json') || out.trim() === '' ? undefined : (JSON.parse(out) as unknown),
    said: stderr.join(''),
  };
}

/** The records of the target named as the source's marked ones are. */
const marked = (object: string): Array<Record<string, unknown>> =>
  world.records(object).filter((row) => row['Name'] === MARK || row['LastName'] === MARK);

/** The state of the file on the target, as this machine keeps it. */
async function stateOf() {
  const opened = openEnvStore({ journalDir, fileFolder: project });
  if (!('store' in opened)) throw new Error(opened.refusal);
  return opened.store.read(ORG_ID, 'clone-flow');
}

/** What a plan says, read with the contract's schema. */
async function plan(...flags: string[]): Promise<{ code: number; plan: EnvPlan; said: string }> {
  const ran = await run(['plan', '--org', 'TGT', '--json', ...flags]);
  return { code: ran.code, plan: envPlanSchema.parse(ran.answer), said: ran.said };
}

describe('validate a forge resource', () => {
  it('checks it offline: its source a role of the file, what it clones named, nothing counted', async () => {
    const { code, answer } = await run(['validate', '--json']);

    expect(code).toBe(0);
    expect(envValidationSchema.parse(answer).resources).toEqual([
      {
        name: 'cloned',
        kind: 'forge',
        dependsOn: [],
        source: 'uat',
        objects: [{ object: 'Account' }, { object: 'Contact' }],
      },
    ]);
    expect(world.calls).toEqual([]);
  });

  it('says what it clones, and from which role, on the terminal', async () => {
    const { code } = await run(['validate']);

    expect(code).toBe(0);
    expect(stdout.join('')).toContain(
      "  cloned: cloned from the uat org: tables Account WHERE Name = '…', Contact WHERE LastName = '…'",
    );
  });
});

describe('reset once DataOps erased a person the clone wrote', () => {
  it('says that replacing the clone copies them again while its source holds them, and goes once it does not', async () => {
    writeFileSync(fileOf, JSON.stringify(file({ checkpoint: { after: 'baseline' } })));
    const over = {
      runner: runnerWithCheckpoints(world, {
        locksDir,
        tick: () => vi.setSystemTime(Date.now() + 30_000),
      }),
    };
    const applied = await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state'], over);
    expect(applied.code, applied.said).toBe(0);
    vi.setSystemTime(Date.now() + 60_000);
    await world.org.destroy('Contact', [String(marked('Contact')[0]?.['Id'])]);
    await markDataChange(
      ORG_ID,
      { kind: 'erased', objects: ['Contact'] },
      { root: join(journalDir, 'checkpoints'), now: new Date() },
    );
    vi.setSystemTime(Date.now() + 60_000);

    const refused = await run(['reset', '--org', 'TGT', '--yes', '--json'], over);

    expect(refused.code, refused.said).toBe(1);
    const { refusal, refusalCodes } = envRewindResultSchema.parse(refused.answer);
    expect(refusalCodes).toEqual(['REWIND_PREDATES_ERASURE']);
    expect(refusal).toContain(
      'reset refused: it may bring back the person erased. Apply again with --replace and one of ' +
        'its resources, and once more if that ends in exit 3, then reset',
    );
    expect(refusal).toContain(
      'Replacing a resource copies again what it is filled from: the source of cloned (forge). ' +
        'Take the person out there first, or leave them out of the resource, or they come back.',
    );
    expect(refusal).not.toContain('brings back no one');

    // The source still holds the person: the replace writes their record in again.
    expect(marked('Contact')).toHaveLength(1);
    const replace = ['apply', '--org', 'TGT', '--yes', '--replace', 'cloned'];
    const again = await run(replace, over);
    expect(again.code, again.said).toBe(0);
    expect(marked('Contact')).toHaveLength(2);

    // Out of the source, they stay out, and the reset goes without them.
    const [person] = world.source?.all('Contact') ?? [];
    await world.source?.destroy('Contact', [String(person?.Id)]);
    const without = await run(replace, over);
    expect(without.code, without.said).toBe(0);
    expect(marked('Contact')).toHaveLength(1);
    const reset = await run(['reset', '--org', 'TGT', '--yes'], over);
    expect(reset.code, reset.said).toBe(0);
    expect(marked('Contact')).toHaveLength(1);
  });
});

describe('destroy once a reset gave back what the clone wrote', () => {
  it('takes the clone back whole: a contact someone renamed and an account someone deleted, back as they were, are the clone’s', async () => {
    const COLLEAGUE = '005000000000003AAA';
    writeFileSync(fileOf, JSON.stringify(file({ checkpoint: { after: 'baseline' } })));
    const over = {
      runner: runnerWithCheckpoints(world, {
        locksDir,
        tick: () => vi.setSystemTime(Date.now() + 30_000),
      }),
    };
    const applied = await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state'], over);
    expect(applied.code, applied.said).toBe(0);
    vi.setSystemTime(Date.now() + 60_000);
    const contacts = marked('Contact').length;
    const accounts = marked('Account').length;
    world.org.edit(
      'Contact',
      String(marked('Contact')[0]?.['Id']),
      { LastName: 'Renamed' },
      COLLEAGUE,
    );
    const alone = marked('Account').at(-1);
    world.org.trash('Account', String(alone?.['Id']), COLLEAGUE);
    vi.setSystemTime(Date.now() + 60_000);
    const reset = await run(
      ['reset', '--org', 'TGT', '--yes', '--accept-people-at-work', '--json'],
      over,
    );
    expect(reset.code, reset.said).toBe(0);
    expect(marked('Contact')).toHaveLength(contacts);
    expect(marked('Account')).toHaveLength(accounts);

    const destroyed = await run(['destroy', '--org', 'TGT', '--yes', '--json'], over);

    expect(destroyed.code, destroyed.said).toBe(0);
    expect(marked('Contact')).toEqual([]);
    expect(marked('Account')).toEqual([]);
  });
});

describe('plan and apply a forge resource', () => {
  it('plans what its dry run counts, per object, from the source its role names, and writes nothing', async () => {
    const { code, plan: planned } = await plan();

    expect(code).toBe(0);
    expect(planned.actions).toEqual([
      expect.objectContaining({
        resource: 'cloned',
        kind: 'forge',
        action: 'create',
        objects: [
          { object: 'Account', wouldCreate: 2 },
          { object: 'Contact', wouldCreate: 2 },
        ],
      }),
    ]);
    // What the clone's gate counted of the org to fill, its reads of it among them.
    const requests = planned.actions[0]?.gates?.apiRequests;
    expect(requests).toBeGreaterThan(0);
    expect(planned.gates.apiRequests).toEqual({
      estimate: requests,
      leftToday: 14_000,
      partial: false,
    });
    expect(world.records('Account')).toEqual([]);
    expect(world.calls.map((call) => call.args.includes('--dry-run'))).toEqual([true]);
    expect(world.calls[0]?.args).toEqual(
      expect.arrayContaining(['--source', 'SRC', '--target', 'TGT', '--template']),
    );
  });

  it('refuses two clones the org has not the requests for together, each of which fits alone, and writes nothing', async () => {
    const { cloned } = file()['resources'] as Record<string, unknown>;
    writeFileSync(fileOf, JSON.stringify(file({ resources: { cloned, again: cloned } }), null, 2));
    const ofBoth = (await plan()).plan.gates.apiRequests.estimate;
    world = new EnvWorld({
      organizationId: ORG_ID,
      sandbox: false,
      edition: 'Developer Edition',
      source: { alias: 'SRC', organizationId: SOURCE_ID },
      limits: { ...DEVELOPER_LIMITS, DailyApiRequests: { Max: 15_000, Remaining: ofBoth - 1 } },
    });
    seedTheSource();

    const { plan: short } = await plan();
    const applied = await run(['apply', '--org', 'TGT', '--yes', '--json', '--accept-no-state']);

    expect(short.actions).toHaveLength(2);
    for (const { action, refusal, gates } of short.actions) {
      expect(gates?.apiRequests).toBeLessThan(ofBoth - 1);
      expect(action).toBe('blocked');
      expect(refusal).toContain(
        `take about ${String(ofBoth)} API requests, and TGT has ${String(ofBoth - 1)} left today`,
      );
    }
    expect(applied.code).toBe(1);
    expect(envRunResultSchema.parse(applied.answer).refusalCodes).toEqual([
      'ENV_API_REQUESTS_EXCEEDED',
    ]);
    expect(world.records('Account')).toEqual([]);
  });

  it('applies it: the clone held to its dry run’s count, its summary beside the state, what it created verified', async () => {
    const { code, answer } = await run([
      'apply',
      '--org',
      'TGT',
      '--yes',
      '--json',
      '--accept-no-state',
    ]);

    expect(code, stderr.join('')).toBe(0);
    const result = envRunResultSchema.parse(answer);
    expect(result.status).toBe('success');
    expect(marked('Account')).toHaveLength(2);
    expect(marked('Contact')).toHaveLength(2);
    const accounts = new Set(marked('Account').map((row) => row['Id']));
    for (const contact of marked('Contact')) expect(accounts.has(contact['AccountId'])).toBe(true);
    // The source's own records stay where they are, and the one not marked is not cloned.
    expect(world.source?.all('Account')).toHaveLength(3);
    expect(world.records('Account').some((row) => row['Name'] === 'Not marked')).toBe(false);

    const runLine = world.calls.find(
      (call) => !call.args.includes('--dry-run') && call.args.includes('--summary'),
    )?.args;
    expect(runLine?.[runLine.indexOf('--max-total') + 1]).toBe('4');
    expect(world.calls.some((call) => call.args.includes('--verify'))).toBe(true);

    const state = await stateOf();
    const cloned = state?.resources['cloned'];
    expect(cloned).toMatchObject({ kind: 'forge', status: 'applied' });
    const runOf = cloned?.runs.at(-1);
    expect(runOf).toMatchObject({
      n: 1,
      script: 'sandforge-clone',
      summary: 'runs/cloned/1.summary.json',
      exitCode: 0,
      objects: [
        { objectApiName: 'Account', created: 2, refused: 0 },
        { objectApiName: 'Contact', created: 2, refused: 0 },
      ],
    });
    expect(runOf?.runId).toBeUndefined();
    const opened = openEnvStore({ journalDir, fileFolder: project });
    if (!('store' in opened)) throw new Error(opened.refusal);
    const summary = opened.store.fileOf(ORG_ID, 'clone-flow', 'runs/cloned/1.summary.json');
    expect(existsSync(summary)).toBe(true);
    expect(JSON.parse(readFileSync(summary, 'utf8'))).toMatchObject({ tool: 'sandforge-clone' });
  });

  it('says of a contact whose account is not in the clone that it goes without it, at the plan and at the apply, still applied', async () => {
    const other = world.source?.all('Account').find((row) => row['Name'] === 'Not marked');
    world.seedSource('Contact', [{ LastName: MARK, AccountId: other?.Id }]);

    const planned = await plan();
    const applied = await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state']);

    expect(planned.plan.actions[0]?.why).toMatch(
      /; Contact: would be written without AccountId on 1 row: the Account it names is not in the clone$/,
    );
    expect(applied.code, applied.said).toBe(0);
    expect(applied.said + stdout.join('')).toMatch(
      /\n {6}Contact: written without AccountId on 1 row: the Account it names is not in the clone/,
    );
    expect((await stateOf())?.resources['cloned']?.status).toBe('applied');
    expect(marked('Contact').filter((row) => (row['AccountId'] ?? null) === null)).toHaveLength(1);
  });

  it('output names the records the clone created in the target, by object, from its summary, reaching no org', async () => {
    await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state']);
    vi.mocked(makeConn).mockClear();
    const from = world.calls.length;

    const ran = await run(['output', '--org', 'TGT', '--json']);

    expect(ran.code, ran.said).toBe(0);
    const records = envOutputSchema.parse(ran.answer).resources['cloned']?.records ?? {};
    expect(new Set(records['Account'])).toEqual(new Set(marked('Account').map((row) => row['Id'])));
    expect(new Set(records['Contact'])).toEqual(new Set(marked('Contact').map((row) => row['Id'])));
    expect(records['Account']).toHaveLength(2);
    // None of the source's ids: the clone's remap table gives the target's.
    for (const source of world.source?.all('Account') ?? []) {
      expect(records['Account']).not.toContain(source['Id']);
    }
    expect(makeConn).not.toHaveBeenCalled();
    expect(world.calls.slice(from)).toEqual([]);
  });

  it('applied twice writes nothing the second time: a plan keeps it, the serial and the records unmoved', async () => {
    await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state']);
    const serial = (await stateOf())?.serial;
    const from = world.calls.length;

    const again = await plan('--fail-on-change');
    const applied = await run(['apply', '--org', 'TGT', '--yes', '--json']);

    expect(again.code).toBe(0);
    expect(again.plan.actions.map((action) => action.action)).toEqual(['keep']);
    expect(applied.code).toBe(0);
    const writing = world.calls
      .slice(from)
      .filter((call) => !call.args.includes('--preview') && !call.args.includes('--dry-run'));
    expect(writing).toEqual([]);
    expect((await stateOf())?.serial).toBe(serial);
    expect(marked('Account')).toHaveLength(2);
  });

  it('holds a run to its plan’s count: a source that grew between the dry run and the run is refused, not written', async () => {
    // Three more marked accounts in the source once the dry run has counted it.
    const growing: CommandRunner = async (script, args, signal) => {
      const ran = await world.runner(script, args, signal);
      if (args.includes('--dry-run')) seedTheSource(3);
      return ran;
    };
    // The apply tells the world's in-process runner what it tells a script it
    // spawns (`envStepRunner`): told nothing, the clone said "raise
    // --max-total", a flag the apply sets itself.
    const applied = await run(['apply', '--org', 'TGT', '--yes', '--json', '--accept-no-state'], {
      runner: growing,
    });

    expect(applied.code).toBe(1);
    const result = envRunResultSchema.parse(applied.answer);
    // The clone's own refusal, as its line says it, its code named: live, the
    // apply's --json gave its exit code and no word of why.
    expect(result.steps).toEqual([
      expect.objectContaining({
        resource: 'cloned',
        phase: 'run',
        exitCode: 1,
        status: 'failed',
        refusal:
          'refused (MAX_TOTAL_EXCEEDED): The run would write 12 records, more than the 4 its ' +
          'plan counted: the source holds more records than when it was planned. Plan again. ' +
          'Nothing was written.',
      }),
    ]);
    const runLine = world.calls.find((call) => call.args.includes('--summary'));
    expect(runLine?.args[runLine.args.indexOf('--max-total') + 1]).toBe('4');
    expect(runLine?.code).toBe(1);
    expect(world.records('Account')).toEqual([]);
    expect(world.records('Contact')).toEqual([]);
  });

  it('replaces it when what it clones changed in the file: its run taken back, then run again', async () => {
    await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state']);
    const first = marked('Account').map((row) => row['Id']);
    writeFileSync(
      fileOf,
      JSON.stringify(
        file({
          resources: {
            cloned: {
              kind: 'forge',
              source: 'uat',
              tables: [{ object: 'Account', where: `Name = '${MARK}'` }],
            },
          },
        }),
      ),
    );

    const replanned = await plan();
    const applied = await run(['apply', '--org', 'TGT', '--yes', '--json']);

    expect(replanned.plan.actions[0]).toMatchObject({
      action: 'replace',
      why:
        'replaced: what it clones changed since it was applied: in the file, or in the org its ' +
        'uat role reaches',
    });
    expect(applied.code, applied.said).toBe(0);
    expect(marked('Contact')).toEqual([]);
    expect(marked('Account')).toHaveLength(2);
    expect(marked('Account').some((row) => first.includes(row['Id']))).toBe(false);
  });

  it('replaces it when its role points at another source org, and keeps it when the alias alone is renamed', async () => {
    await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state']);

    const renamed = await plan('--alias', 'uat=SRC');
    expect(renamed.plan.actions.map((action) => action.action)).toEqual(['keep']);

    const other = new EnvWorld({
      organizationId: ORG_ID,
      sandbox: false,
      edition: 'Developer Edition',
      source: { alias: 'SRC', organizationId: '00D000000000007FAA' },
    });
    // The same target: its records and state stay; the source is another org now.
    for (const object of ['Account', 'Contact']) {
      for (const row of world.records(object))
        other.org.add(object, { ...row, Id: String(row['Id']) });
    }
    world = other;
    seedTheSource();
    const moved = await plan();
    expect(moved.plan.actions[0]).toMatchObject({ action: 'replace' });
    // The file is as it was applied: never said to have changed alone.
    expect(moved.plan.actions[0]?.why).toContain(', or in the org its uat role reaches');
  });

  it('says of a source not reached that whether what it clones changed is not known, never that the file did', async () => {
    await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state']);
    const load = vi.mocked(loadOrg).getMockImplementation();
    vi.mocked(loadOrg).mockImplementation(async (alias) => {
      if (alias === 'SRC') throw new Error('getaddrinfo ENOTFOUND src.example.com');
      if (load === undefined) throw new Error('no org');
      return load(alias);
    });

    const notKnown =
      'applied before; whether what it clones changed since is not known until its source can ' +
      'be read';
    expect((await plan()).plan.actions[0]).toMatchObject({
      action: 'blocked',
      why: notKnown,
      refusal: expect.stringContaining('the uat org (SRC) could not be reached') as unknown,
    });
    expect((await plan('--quick')).plan.actions[0]).toMatchObject({
      action: 'blocked',
      why: `${notKnown}; what the org holds of it was not read (--quick)`,
    });
  });

  it('reads its drift: a cloned record deleted since is said, and plan --fail-on-drift exits 3', async () => {
    await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state']);
    const [contact] = marked('Contact');
    world.org.trash('Contact', String(contact?.['Id']), '005000000000009AAA');

    const drifted = await plan('--fail-on-drift');

    expect(drifted.code).toBe(3);
    expect(drifted.plan.actions[0]).toMatchObject({ action: 'drifted' });
    expect(drifted.plan.actions[0]?.why).toContain('Contact 1 gone');
  });

  it('takes it back with destroy, from the summary its run wrote: the target holds none of it after', async () => {
    await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state']);

    const destroyed = await run(['destroy', '--org', 'TGT', '--yes', '--json']);

    expect(destroyed.code, destroyed.said).toBe(0);
    expect(world.records('Account')).toEqual([]);
    expect(world.records('Contact')).toEqual([]);
    expect((await stateOf())?.resources['cloned']?.status).toBe('destroyed');
    const removal = world.calls.find(
      (call) => call.args.includes('--remove') && !call.args.includes('--preview'),
    );
    expect(removal?.script).toBe('sandforge-clone');
    expect(removal?.args[1]).toMatch(/runs[\\/]cloned[\\/]1\.summary\.json$/);
    // The destroy reads no source: what it takes back is what the state names.
    expect(world.calls.filter((call) => call.args.includes('--dry-run'))).toHaveLength(1);
  });

  it('leaves with destroy the contact the user it writes as changed while a call of the clone waited for the connection to come back, from the summary alone', async () => {
    const add = world.org.add.bind(world.org);
    let theirs: unknown;
    vi.spyOn(world.org, 'add').mockImplementation((objectApiName, row, at) => {
      add(objectApiName, row, at);
      if (objectApiName !== 'Contact' || theirs !== undefined) return;
      theirs = row.Id;
      world.org.edit('Contact', String(theirs), { Title: 'By hand' });
      changedAsItWrote('Contact', [String(theirs)]);
    });
    await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state']);
    // Of a machine whose journal of the clone is gone.
    rmSync(join(journalDir, 'forge-runs'), { recursive: true, force: true });

    const destroyed = await run(['destroy', '--org', 'TGT', '--yes', '--json']);

    expect(destroyed.code, destroyed.said).toBe(3);
    expect(world.records('Contact')).toMatchObject([{ Id: theirs, Title: 'By hand' }]);
    const all = await run(['destroy', '--org', 'TGT', '--yes', '--include-changed']);
    expect(all.code, all.said).toBe(0);
    expect(world.records('Contact')).toEqual([]);
  });

  it('leaves a run partial when its verification finds what it created not all there', async () => {
    const losing: CommandRunner = async (script, args, signal) => {
      if (args.includes('--verify')) {
        const [contact] = marked('Contact');
        world.org.trash('Contact', String(contact?.['Id']), '005000000000009AAA');
      }
      return world.runner(script, args, signal);
    };

    const applied = await run(['apply', '--org', 'TGT', '--yes', '--json', '--accept-no-state'], {
      runner: losing,
    });

    expect(applied.code).toBe(3);
    const step = envRunResultSchema.parse(applied.answer).steps.at(-1);
    expect(step).toMatchObject({ status: 'partial', exitCode: 0 });
    expect(step?.reason).toBe('its verification found Contact 1 of 2 not there');
    expect((await stateOf())?.resources['cloned']?.status).toBe('partial');
  });

  it('says what else its verification found, records others made or lookups not checked, and leaves the run applied: the next apply keeps it', async () => {
    // A flow of the org that adds a record to each the clone writes adds it at
    // every apply: held partial, the clone would be deleted and made again each time.
    const besides: CommandRunner = async (script, args, signal) => {
      const ran = await world.runner(script, args, signal);
      if (!args.includes('--verify')) return ran;
      const answer = JSON.parse(ran.stdout) as {
        result: { verdict: string; objects: Array<Record<string, unknown>> };
      };
      answer.result.verdict = 'partial';
      for (const object of answer.result.objects) {
        if (object['objectApiName'] === 'Contact') object['moreInTheWindow'] = 2;
        else object['linksUnchecked'] = 'the source did not answer';
      }
      return { ...ran, code: 3, stdout: JSON.stringify(answer) };
    };

    const applied = await run(['apply', '--org', 'TGT', '--yes', '--json', '--accept-no-state'], {
      runner: besides,
    });

    expect(applied.code, applied.said).toBe(0);
    const step = envRunResultSchema.parse(applied.answer).steps.at(-1);
    expect(step?.status).toBe('applied');
    expect(step?.reason).toBe(
      'applied, and its verification found Contact 2 more record(s) created during the run by ' +
        "the run's user than the run wrote; Account lookups not checked (the source did not answer)",
    );
    expect(applied.said).toContain(`cloned: ${step?.reason}`);
    expect((await plan()).plan.actions.map((action) => action.action)).toEqual(['keep']);
  });

  it('stops the apply on a verification whose readings never agreed, exit 4', async () => {
    const unstable: CommandRunner = async (script, args, signal) => {
      const ran = await world.runner(script, args, signal);
      if (!args.includes('--verify')) return ran;
      const answer = JSON.parse(ran.stdout) as { result: { verdict: string } };
      answer.result.verdict = 'unstable';
      return { ...ran, code: 4, stdout: JSON.stringify(answer) };
    };

    const applied = await run(['apply', '--org', 'TGT', '--yes', '--json', '--accept-no-state'], {
      runner: unstable,
    });

    expect(applied.code).toBe(4);
    expect((await stateOf())?.resources['cloned']?.status).toBe('partial');
  });

  it('says what a clone the org ended part way left there and how to delete it, and the next apply takes it back', async () => {
    let over = false;
    const ending: CommandRunner = async (script, args, signal) => {
      // The session ends once the accounts are in: the org refuses every call from then on.
      if (args.includes('--summary')) {
        world.onCreate = (object) => {
          if (object !== 'Contact') return;
          over = true;
          throw Object.assign(new Error('INVALID_SESSION_ID: Session expired or invalid'), {
            errorCode: 'INVALID_SESSION_ID',
          });
        };
      }
      try {
        return await world.runner(script, args, signal);
      } finally {
        world.onCreate = undefined;
      }
    };

    const applied = await run(['apply', '--org', 'TGT', '--yes', '--json', '--accept-no-state'], {
      runner: ending,
    });

    expect(over).toBe(true);
    expect(applied.code).toBe(3);
    const lines = applied.said.trimEnd().split('\n');
    expect(lines).toContain(
      '  cloned run 1: exit 1, failed  Account 2 created; Contact 0 created, 2 refused',
    );
    expect(lines.at(-2)).toMatch(
      /^ {2}what cloned created stays in TGT: apply again deletes it, then runs that resource again; .*env.* destroy --org TGT deletes all this environment created there$/,
    );
    expect(lines.at(-1)).toMatch(/^apply: partial; state serial \d+$/);

    const again = await run(['apply', '--org', 'TGT', '--yes', '--json']);
    expect(again.code, again.said).toBe(0);
    expect(again.said).not.toContain('stays in TGT');
    expect(marked('Account')).toHaveLength(2);
    expect(marked('Contact')).toHaveLength(2);
  });

  it('takes up a run stopped part way from its summary: the next apply takes it back and runs it whole', async () => {
    let stopped = false;
    const stopping: CommandRunner = async (script, args, signal) => {
      if (!stopped && args.includes('--summary')) {
        stopped = true;
        // The clone stopped after its accounts, as a SIGTERM stops it: its
        // summary says what it had created.
        world.onCreate = (object) => {
          if (object === 'Contact') process.emit('SIGTERM');
        };
      }
      try {
        return await world.runner(script, args, signal);
      } finally {
        world.onCreate = undefined;
      }
    };

    const first = await run(['apply', '--org', 'TGT', '--yes', '--json', '--accept-no-state'], {
      runner: stopping,
    });
    const state = await stateOf();
    const again = await run(['apply', '--org', 'TGT', '--yes', '--json']);

    expect(first.code).toBe(143);
    expect(state?.resources['cloned']?.status).toBe('applying');
    expect(again.code, again.said).toBe(0);
    expect(marked('Account')).toHaveLength(2);
    expect(marked('Contact')).toHaveLength(2);
  });
});

describe('a forge resource of one record', () => {
  /** A file cloning the one account a query names, and what hangs from it. */
  const recordFile = (where: string): Record<string, unknown> =>
    file({
      resources: {
        one: {
          kind: 'forge',
          source: 'uat',
          record: { object: 'Account', where },
          depth: 'direct',
        },
      },
    });

  it('clones the one row its query answers on the source, read at the plan, and what hangs from it', async () => {
    world.seedSource('Account', [{ Name: 'SFENV one' }]);
    const [one] = (world.source?.all('Account') ?? []).filter((row) => row['Name'] === 'SFENV one');
    world.seedSource('Contact', [{ LastName: MARK, AccountId: one?.Id }]);
    writeFileSync(fileOf, JSON.stringify(recordFile("Name = 'SFENV one'")));

    const applied = await run(['apply', '--org', 'TGT', '--yes', '--json', '--accept-no-state']);

    expect(applied.code, applied.said).toBe(0);
    expect(world.records('Account').map((row) => row['Name'])).toEqual(['SFENV one']);
    expect(marked('Contact')).toHaveLength(1);
    const runLine = world.calls.find((call) => call.args.includes('--summary'))?.args ?? [];
    expect(runLine[runLine.indexOf('--record') + 1]).toBe(one?.Id);
  });

  it('blocks it when its query answers no row, or more than one, saying how many', async () => {
    writeFileSync(fileOf, JSON.stringify(recordFile("Name = 'Nobody'")));
    const none = await plan();
    writeFileSync(fileOf, JSON.stringify(recordFile(`Name = '${MARK}'`)));
    const two = await plan();

    expect(none.plan.actions[0]).toMatchObject({ action: 'blocked' });
    expect(none.plan.actions[0]?.refusal).toBe(
      "its record query finds no Account in the uat org (SRC) (WHERE Name = '…'): a record " +
        'named by a query is one its source answers with exactly one row',
    );
    expect(two.plan.actions[0]?.refusal).toBe(
      "its record query finds 2 Account records in the uat org (SRC) (WHERE Name = '…'), not " +
        'one: narrow the where to one row, or name the record by its id',
    );
    expect(world.calls.filter((call) => call.args.includes('--dry-run'))).toEqual([]);
  });

  it('refuses a source that is the org to fill: a clone reads one org and writes another', async () => {
    writeFileSync(fileOf, JSON.stringify(file()));

    const refused = await plan('--alias', 'uat=TGT');

    expect(refused.plan.actions[0]?.refusal).toBe(
      'its source, the uat org (TGT), is the org to fill: a clone reads one org and writes another',
    );
    const applied = await run([
      'apply',
      '--org',
      'TGT',
      '--yes',
      '--json',
      '--accept-no-state',
      '--alias',
      'uat=TGT',
    ]);
    expect(applied.code).toBe(1);
    expect(world.records('Account')).toEqual([]);
  });

  it('names the command that checks the machine once, however many resources one unknown source blocks', async () => {
    const one = file();
    const { cloned } = one['resources'] as Record<string, unknown>;
    writeFileSync(fileOf, JSON.stringify({ ...one, resources: { cloned, again: cloned } }));
    const known = vi.mocked(loadOrg).getMockImplementation();
    vi.mocked(loadOrg).mockImplementation(async (alias, ...rest) => {
      if (alias !== 'SRC' && known !== undefined) return known(alias, ...rest);
      throw new SfSessionError(
        alias,
        `sf does not know ${alias}. ${doctorSentence()}`,
        ORG_UNKNOWN,
      );
    });

    const { plan: planned } = await plan();

    expect(planned.actions.map((action) => action.refusal)).toEqual([
      `the uat org: sf does not know SRC. ${doctorSentence()}`,
      'the uat org: sf does not know SRC.',
    ]);
  });

  it('names the command that checks the machine under the first refusal that needs it, after one that does not', async () => {
    const one = file();
    const { cloned } = one['resources'] as Record<string, unknown>;
    writeFileSync(
      fileOf,
      JSON.stringify({
        ...one,
        orgs: { uat: { alias: 'SRC' }, other: { alias: 'OTHER' } },
        resources: { cloned, again: { ...(cloned as object), source: 'other' } },
      }),
    );
    const known = vi.mocked(loadOrg).getMockImplementation();
    vi.mocked(loadOrg).mockImplementation(async (alias, ...rest) => {
      if (alias === 'SRC') throw new SfSessionError(alias, 'SRC refused its session.');
      if (alias !== 'OTHER' && known !== undefined) return known(alias, ...rest);
      throw new SfSessionError(
        alias,
        `sf does not know ${alias}. ${doctorSentence()}`,
        ORG_UNKNOWN,
      );
    });

    const { plan: planned } = await plan();

    expect(planned.actions.map((action) => action.refusal)).toEqual([
      'the uat org: SRC refused its session.',
      `the other org: sf does not know OTHER. ${doctorSentence()}`,
    ]);
  });

  it('refuses the verbs that reach an org when its role’s variable is not set, naming it', async () => {
    writeFileSync(
      fileOf,
      JSON.stringify(file({ orgs: { uat: { alias: { env: 'SFENV_UNSET_UAT' } } } })),
    );

    const refused = await run(['plan', '--org', 'TGT', '--json']);

    expect(refused.code).toBe(2);
    expect(envRefusalAnswerSchema.parse(refused.answer).refusal.message).toContain(
      'the variable SFENV_UNSET_UAT is not set',
    );
    expect(world.calls).toEqual([]);
  });
});

describe('a forge resource with a template of the project', () => {
  it('runs the template’s choices with its own: an object the template leaves out is not cloned', async () => {
    const templates = join(project, '.sandforge', 'forge-templates.json');
    mkdirSync(join(project, '.sandforge'), { recursive: true });
    writeFileSync(
      templates,
      JSON.stringify([
        {
          id: 'accounts-alone',
          name: 'Accounts alone',
          description: '',
          config: {
            inputMode: 'soql',
            soqlQuery: 'SELECT Id FROM Account',
            depth: 'direct',
            anonymizePII: false,
            skipEmpty: true,
            batchSize: 'auto',
            fieldExclusions: { Contact: ['AccountId'] },
          },
          objectCount: 2,
          recordCount: 4,
          createdAt: '2026-10-01T09:00:00.000Z',
          lastUsedAt: '2026-10-01T09:00:00.000Z',
        },
      ]),
    );
    const resource = (file()['resources'] as Record<string, Record<string, unknown>>)['cloned'];
    writeFileSync(
      fileOf,
      JSON.stringify(
        file({
          resources: {
            cloned: {
              ...resource,
              template: { file: '.sandforge/forge-templates.json', id: 'accounts-alone' },
            },
          },
        }),
      ),
    );

    const applied = await run(['apply', '--org', 'TGT', '--yes', '--json', '--accept-no-state']);

    expect(applied.code, applied.said).toBe(0);
    // The template left the contacts' account out: cloned, they hang from none.
    expect(marked('Contact').map((row) => row['AccountId'])).toEqual([undefined, undefined]);
  });

  it('refuses a template the file names and its templates file does not hold, naming those it holds', async () => {
    mkdirSync(join(project, '.sandforge'), { recursive: true });
    writeFileSync(
      join(project, '.sandforge', 'forge-templates.json'),
      JSON.stringify([{ id: 'other' }]),
    );
    const resource = (file()['resources'] as Record<string, Record<string, unknown>>)['cloned'];
    writeFileSync(
      fileOf,
      JSON.stringify(
        file({
          resources: {
            cloned: {
              ...resource,
              template: { file: '.sandforge/forge-templates.json', id: 'none' },
            },
          },
        }),
      ),
    );

    const { code, answer } = await run(['validate', '--json']);

    expect(code).toBe(2);
    expect(envValidationSchema.parse(answer).issues).toEqual([
      {
        path: 'resources.cloned.template',
        resource: 'cloned',
        message: '.sandforge/forge-templates.json holds no template "none": it holds other',
      },
    ]);
  });
});

describe('a forge resource whose source is a production org', () => {
  /** The source answers as a production org, as its Organization record says one is. */
  function sourceIsProduction(): void {
    const made = vi.mocked(makeConn).getMockImplementation();
    vi.mocked(makeConn).mockImplementation((session) => {
      const conn = made?.(session) as unknown as {
        query: (soql: string) => Promise<unknown>;
      };
      if (session.alias !== 'SRC') return conn as never;
      return {
        ...conn,
        query: async (soql: string) =>
          /FROM Organization/.test(soql)
            ? {
                totalSize: 1,
                done: true,
                records: [
                  { Id: SOURCE_ID, IsSandbox: false, OrganizationType: 'Enterprise Edition' },
                ],
              }
            : conn.query(soql),
      } as never;
    });
  }
  const resource = (over: Record<string, unknown>) => ({
    resources: {
      cloned: {
        ...(file()['resources'] as Record<string, Record<string, unknown>>)['cloned'],
        ...over,
      },
    },
  });

  it('blocks it without anonymize or accept: { realData: true }, naming both, and the apply writes nothing', async () => {
    sourceIsProduction();

    const { code, plan: planned, said } = await plan();

    expect(code).toBe(0);
    expect(planned.actions[0]).toMatchObject({ resource: 'cloned', action: 'blocked' });
    expect(planned.actions[0]?.refusal).toContain(
      'is a production org (its Organization record says IsSandbox false, edition Enterprise Edition): what it clones is real people’s data',
    );
    expect(said).toContain('or, reviewed in the file, accept: { realData: true }');
    // Not dry-run: a clone the plan refuses reads nothing of production.
    expect(world.calls).toEqual([]);

    const applied = await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state']);
    expect(applied.code).toBe(1);
    expect(marked('Account')).toEqual([]);
  });

  it('clones it once the file accepts real data, the plan saying so and that contact points are neutralized', async () => {
    sourceIsProduction();
    writeFileSync(fileOf, JSON.stringify(file(resource({ accept: { realData: true } }))));

    const { plan: planned, said } = await plan();

    expect(planned.actions[0]).toMatchObject({ action: 'create' });
    expect(planned.actions[0]?.notes).toEqual([
      'real data: its source, the uat org (SRC), is a production org; what it clones is written as read, as the file accepts (accept: { realData: true })',
      'contact points: neutralized before writing (emails under .invalid, phone numbers in a fictional range), as the clone does unless keepContactPoints',
    ]);
    expect(said).toContain(
      '           real data: its source, the uat org (SRC), is a production org',
    );
    const applied = await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state']);
    expect(applied.code, applied.said).toBe(0);
    expect(marked('Account')).toHaveLength(2);
  });

  it('blocks real data the file accepts, or contact points it keeps, when the MCP server relays the plan and the apply, naming the terminal line', async () => {
    sourceIsProduction();
    vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge mcp');
    try {
      for (const over of [
        { accept: { realData: true } },
        { anonymize: { rules: {} }, keepContactPoints: true },
      ]) {
        writeFileSync(fileOf, JSON.stringify(file(resource(over))));
        world.calls.length = 0;

        const { plan: planned } = await plan();
        const applied = await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state']);

        expect(planned.actions[0]).toMatchObject({
          resource: 'cloned',
          action: 'blocked',
          refusalCodes: ['REAL_DATA_NOT_ALLOWED'],
        });
        expect(planned.actions[0]?.refusal).toContain(
          `the MCP server always anonymizes such a source, whatever a file says. A ` +
            `person applies it on a terminal, the file reviewed: ${commandOf('env')} apply ` +
            `--file ${typedWord(fileOf)} --org TGT.`,
        );
        // No clone ran, its dry run neither: nothing of production was read.
        expect(world.calls).toEqual([]);
        expect(applied.code).toBe(1);
        expect(marked('Account')).toEqual([]);
      }
    } finally {
      vi.unstubAllEnvs();
    }
    // On a terminal, the same file applies.
    const applied = await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state']);
    expect(applied.code, applied.said).toBe(0);
  });

  it('clones it anonymized when the resource anonymizes, and says nothing of real data from a source that is no production org', async () => {
    sourceIsProduction();
    writeFileSync(
      fileOf,
      JSON.stringify(file(resource({ anonymize: { rules: { name: 'fake' } } }))),
    );
    const anonymized = await plan();
    expect(anonymized.plan.actions[0]?.action).toBe('create');
    expect(anonymized.plan.actions[0]?.notes?.[0]).toContain(
      'what it clones is anonymized as its anonymize says (name fake)',
    );

    writeFileSync(fileOf, JSON.stringify(file()));
    vi.mocked(makeConn).mockReset();
    world = new EnvWorld({
      organizationId: ORG_ID,
      sandbox: false,
      edition: 'Developer Edition',
      source: { alias: 'SRC', organizationId: SOURCE_ID },
      tick: () => vi.setSystemTime(Date.now() + 30_000),
    });
    seedTheSource();
    const sandbox = await plan();
    expect(sandbox.plan.actions[0]).toMatchObject({ action: 'create' });
    expect(sandbox.plan.actions[0]?.notes).toBeUndefined();
  });
});

describe('what a forge resource’s clone says, relayed by the environment', () => {
  /** The runner of the scripts, keeping what each said on stderr: what the command relays as it comes. */
  function relaying(): { runner: CommandRunner; said: () => string } {
    const said: string[] = [];
    return {
      runner: async (script, args, signal) => {
        const ran = await world.runner(script, args, signal);
        said.push(ran.stderr);
        return ran;
      },
      said: () => said.join(''),
    };
  }

  /** The file, its resource given more settings. */
  const withSettings = (over: Record<string, unknown>) => ({
    resources: {
      cloned: {
        ...(file()['resources'] as Record<string, Record<string, unknown>>)['cloned'],
        ...over,
      },
    },
  });

  it('says where the clone takes its choices from in the words of the file, naming neither --template nor the folder the plan deletes', async () => {
    // Live, a plan relayed "choices from --template
    // /tmp/sandforge-env-plan-PNTYwW/gt6-contact.json, the flags over it:": a
    // flag its reader never gave, and a file deleted once the plan ended.
    const clone = relaying();

    const { code } = await run(['plan', '--org', 'TGT', '--json'], { runner: clone.runner });

    expect(code).toBe(0);
    expect(clone.said()).toContain('choices from the resource in the file:');
    expect(clone.said()).not.toContain('--template');
    expect(clone.said()).not.toContain('sandforge-env-plan-');
  });

  it('names keepContactPoints, the file’s setting, where the clone writes contact points as read', async () => {
    writeFileSync(fileOf, JSON.stringify(file(withSettings({ keepContactPoints: true }))));
    const clone = relaying();

    await run(['apply', '--org', 'TGT', '--yes', '--json', '--accept-no-state'], {
      runner: clone.runner,
    });

    expect(clone.said()).toContain('contact points: written as read (keepContactPoints)');
    expect(clone.said()).not.toContain('--keep-contact-points');
  });

  it('names no --resume beside the journal of a run the environment takes back and runs whole when it stops', async () => {
    // An apply stopped part way takes the run back and runs it whole: told
    // "--resume <journal> takes the run up if it stops", its reader had a
    // flag the environment never gives, of a run its state no longer follows.
    const clone = relaying();

    const { code } = await run(['apply', '--org', 'TGT', '--yes', '--json', '--accept-no-state'], {
      runner: clone.runner,
    });

    expect(code, stderr.join('')).toBe(0);
    expect(clone.said()).toMatch(/^journal: \S+$/m);
    expect(clone.said()).not.toContain('--resume');
  });

  it('names a table discovery does not reach in the words of the file: the resource’s depth and maxNodes', async () => {
    writeFileSync(
      fileOf,
      JSON.stringify(
        file(
          withSettings({
            tables: [
              { object: 'Account', where: `Name = '${MARK}'` },
              { object: 'Asset', where: `Name = '${MARK}'` },
            ],
          }),
        ),
      ),
    );
    const clone = relaying();

    const ran = await run(['plan', '--org', 'TGT', '--json'], { runner: clone.runner });

    expect(envPlanSchema.parse(ran.answer).actions[0]?.action).toBe('blocked');
    expect(clone.said()).toContain('the table Asset: discovery from Account did not reach it');
    // Discovery stopped short of its cap: more of it reaches nothing, and is not named.
    expect(clone.said()).toContain(
      "name first a table it hangs from or points at, or raise the resource's depth.",
    );
    expect(clone.said()).not.toMatch(/--object|--depth|--max-nodes/);
  });

  it('names a template that leaves out the object of the first table in the words of the file, not as a flag', async () => {
    // Relayed, the refusal said "--exclude-object Account: …" to a reader who
    // gave no flag: the template the file names had left the object out.
    mkdirSync(join(project, '.sandforge'), { recursive: true });
    writeFileSync(
      join(project, '.sandforge', 'forge-templates.json'),
      JSON.stringify([
        {
          id: 'no-accounts',
          name: 'No accounts',
          description: '',
          config: {
            inputMode: 'soql',
            soqlQuery: 'SELECT Id FROM Account',
            depth: 'direct',
            anonymizePII: false,
            skipEmpty: true,
            batchSize: 'auto',
            excludedObjects: ['Account'],
          },
          objectCount: 2,
          recordCount: 4,
          createdAt: '2026-10-01T09:00:00.000Z',
          lastUsedAt: '2026-10-01T09:00:00.000Z',
        },
      ]),
    );
    writeFileSync(
      fileOf,
      JSON.stringify(
        file(
          withSettings({
            template: { file: '.sandforge/forge-templates.json', id: 'no-accounts' },
          }),
        ),
      ),
    );
    const clone = relaying();

    const ran = await run(['plan', '--org', 'TGT', '--json'], { runner: clone.runner });

    expect(envPlanSchema.parse(ran.answer).actions[0]?.action).toBe('blocked');
    expect(clone.said()).toContain(
      "the resource's template leaves out Account: the first table to clone is of this " +
        'object, and nothing would be left to clone.',
    );
    expect(clone.said()).not.toContain('--exclude-object');
    expect(world.records('Account')).toEqual([]);
  });
});

describe('the codes of a refused plan', () => {
  it('reads the answer of a dry run its clone refused: the resource blocked in the clone’s words, under its code', async () => {
    const refused = {
      code: 'OWNER_MAP_INACTIVE',
      message:
        'Owners given to users the target holds inactive: 005000000000002AAA, given the records ' +
        'of 005000000000001AAA. Nothing was read or written.',
    };
    // The clone refuses its dry run before it reads anything, its summary
    // saying so under its code: read as no answer, the plan said "its dry
    // run did not answer" and gave no code.
    const runner: CommandRunner = async (script, args, signal) =>
      args.includes('--dry-run')
        ? {
            code: 1,
            stdout: refusedSummary(
              { tool: script, source: 'SRC', target: 'TGT', dryRun: true, elapsedMs: 1 },
              refused,
            ),
            stderr: `${refusedLine(refused)}\n`,
          }
        : world.runner(script, args, signal);

    const ran = await run(['plan', '--org', 'TGT', '--json', '--accept-no-state'], { runner });

    const planned = envPlanSchema.parse(ran.answer);
    expect(planned.actions[0]).toMatchObject({
      resource: 'cloned',
      action: 'blocked',
      // Each user's Id counted, as the line the clone said was relayed.
      refusal:
        'its own dry run says a real run would be refused: Owners given to users the target ' +
        'holds inactive: [1 record Id], given the records of [1 record Id]. Nothing was read or ' +
        'written.',
      refusalCodes: ['OWNER_MAP_INACTIVE'],
    });
    expect(planned.refusalCodes).toEqual(['OWNER_MAP_INACTIVE']);
    expect(marked('Account')).toEqual([]);
  });

  it('names no record Id of a refusal its clone answered its dry run with: the plan and the apply, in words, in --json and in --summary, count each one', async () => {
    const refused = {
      code: 'ROOT_NEVER_CREATED',
      message:
        '--record 100000000000001AAA (a UserLicense): no user can create UserLicense records in ' +
        'TGT, not even one with Modify All Data. No record was read or written.',
    };
    const runner: CommandRunner = async (script, args, signal) =>
      args.includes('--dry-run')
        ? {
            code: 1,
            stdout: refusedSummary(
              { tool: script, source: 'SRC', target: 'TGT', dryRun: true, elapsedMs: 1 },
              refused,
            ),
            stderr: `${refusedLine(refused)}\n`,
          }
        : world.runner(script, args, signal);
    const summary = join(dir, 'plan.md');
    const counted =
      'its own dry run says a real run would be refused: --record [1 record Id] (a UserLicense)';

    const planned = await run(['plan', '--org', 'TGT', '--json', '--accept-no-state'], { runner });
    const words = await run(['plan', '--org', 'TGT', '--accept-no-state', '--summary', summary], {
      runner,
    });
    // Without --json, the plan is printed on stdout.
    const printed = stdout.join('');
    const applied = await run(['apply', '--org', 'TGT', '--yes', '--json', '--accept-no-state'], {
      runner,
    });

    const plan = envPlanSchema.parse(planned.answer);
    expect(plan.actions[0]).toMatchObject({ action: 'blocked', refusalCodes: [refused.code] });
    expect(plan.actions[0]?.refusal).toContain(counted);
    expect(plan.refusal).toContain(counted);
    expect(printed).toContain(`refused: ${counted}`);
    expect(printed).toContain(`an apply now would be refused (${refused.code}): `);
    const result = envRunResultSchema.parse(applied.answer);
    expect(applied.code).toBe(1);
    expect(result.refusal).toContain(counted);
    expect(result.refusalCodes).toEqual([refused.code]);
    expect(applied.said).toContain(`refused (${refused.code}): `);
    for (const [where, text] of [
      ['the plan --json', JSON.stringify(planned.answer)],
      ['the plan in words', `${planned.said}${words.said}${printed}`],
      ['the summary', readFileSync(summary, 'utf8')],
      ['the apply --json', JSON.stringify(applied.answer)],
      ['the apply in words', applied.said],
    ] as const) {
      expect(text, where).not.toContain('100000000000001');
    }
    // The org stays named by its Organization Id, as the plan's head names it.
    expect(JSON.stringify(planned.answer)).toContain(ORG_ID);
    expect(marked('Account')).toEqual([]);
  });

  it('gives a plan the codes of what refuses it beside its words, per resource and in all, as a destroy and an apply give theirs', async () => {
    // Live, a plan whose clone its maxTotal refused said its refusal in words
    // alone, the code on the clone's line: a pipeline read the codes of a
    // refused destroy, never of a plan.
    const cloned = (file()['resources'] as Record<string, Record<string, unknown>>)['cloned'];
    writeFileSync(
      fileOf,
      JSON.stringify(file({ resources: { cloned: { ...cloned, maxTotal: 1 } } })),
    );

    const accepted = await plan('--accept-no-state');

    expect(accepted.plan.actions[0]).toMatchObject({
      action: 'blocked',
      refusalCodes: ['MAX_TOTAL_EXCEEDED'],
    });
    expect(accepted.plan.refusal).toContain('A resource is blocked');
    expect(accepted.plan.refusalCodes).toEqual(['MAX_TOTAL_EXCEEDED']);

    // The apply's own refusal first: no state of the environment on this machine.
    const noState = await plan();
    expect(noState.plan.refusal).toContain('This machine keeps no state of clone-flow on TGT');
    expect(noState.plan.refusalCodes).toEqual(['NO_STATE']);

    const applied = await run(['apply', '--org', 'TGT', '--yes', '--json', '--accept-no-state']);
    expect(applied.code).toBe(1);
    expect(envRunResultSchema.parse(applied.answer).refusalCodes).toEqual(['MAX_TOTAL_EXCEEDED']);
    expect(marked('Account')).toEqual([]);
  });
});

describe('a forge resource of records, the records a query chooses', () => {
  /** A file cloning the accounts a query chooses, at most `limit`, and what each reaches. */
  const recordsFile = (where: string, limit = 10): Record<string, unknown> =>
    file({
      resources: {
        chosen: {
          kind: 'forge',
          source: 'uat',
          records: { object: 'Account', where, limit },
          depth: 'direct',
        },
      },
    });
  const plansDir = (): string => join(journalDir, 'forge-roots');

  it('says on validate the records its query chooses, their object, condition, order and limit, never the one record of a record resource', async () => {
    // Validated on a scratch org, a resource of records read "people: cloned
    // from the c2 org: the one record of " — the phrase of one record, its
    // object empty.
    writeFileSync(
      fileOf,
      JSON.stringify(
        file({
          resources: {
            people: {
              kind: 'forge',
              source: 'uat',
              records: {
                object: 'Account',
                where: 'IsPersonAccount = true',
                orderBy: 'Id',
                limit: 5,
              },
            },
          },
        }),
      ),
    );

    const { code } = await run(['validate']);

    expect(code).toBe(0);
    const said = stdout.join('');
    expect(said).toContain(
      '  people: cloned from the uat org: the Account records ' +
        'SELECT Id FROM Account WHERE (IsPersonAccount = true) ORDER BY Id LIMIT 5 chooses, ' +
        'with what each reaches',
    );
    expect(said).not.toContain('the one record of');
    expect(world.calls).toEqual([]);
  });

  it('clones the records its query chooses with what each reaches, its run writing those its dry run chose', async () => {
    writeFileSync(fileOf, JSON.stringify(recordsFile(`Name = '${MARK}'`)));

    const applied = await run(['apply', '--org', 'TGT', '--yes', '--json', '--accept-no-state']);

    expect(applied.code, applied.said).toBe(0);
    expect(marked('Account')).toHaveLength(2);
    expect(marked('Contact')).toHaveLength(2);
    expect(world.records('Account').some((row) => row['Name'] === 'Not marked')).toBe(false);
    const dry = world.calls.find((call) => call.args.includes('--dry-run'))?.args ?? [];
    const ran = world.calls.find((call) => call.args.includes('--summary'))?.args ?? [];
    for (const line of [dry, ran]) {
      expect(line[line.indexOf('--query') + 1]).toBe(
        `SELECT Id FROM Account WHERE (Name = '${MARK}') ORDER BY Id LIMIT 10`,
      );
      expect(line[line.indexOf('--max-roots') + 1]).toBe('10');
    }
    // The plan its dry run kept, which its run took: the same file, gone once the run is over.
    const kept = dry[dry.indexOf('--roots-plan') + 1];
    expect(kept).toBe(join(plansDir(), `env-${ORG_ID.slice(0, 15)}-clone-flow-chosen.json`));
    expect(ran[ran.indexOf('--roots-plan') + 1]).toBe(kept);
    expect(existsSync(kept ?? '')).toBe(false);

    // Taken back with destroy, from the summary its run wrote.
    const destroyed = await run(['destroy', '--org', 'TGT', '--yes', '--json']);
    expect(destroyed.code, destroyed.said).toBe(0);
    expect(marked('Account')).toEqual([]);
    expect(marked('Contact')).toEqual([]);
    expect(
      world.calls.some(
        (call) => call.args.includes('--remove') && !call.args.includes('--preview'),
      ),
    ).toBe(true);
  });

  it('blocks it at the plan when its query chooses no record, saying how to count them', async () => {
    writeFileSync(fileOf, JSON.stringify(recordsFile("Name = 'Nobody'")));

    const planned = await plan();

    expect(planned.plan.actions[0]).toMatchObject({ action: 'blocked' });
    expect(planned.plan.actions[0]?.refusal).toBe(
      "its records query chooses no Account in the uat org (SRC) (WHERE Name = '…'): " +
        'there is nothing to clone. Count what it chooses there with sf data query -o SRC -q ' +
        `"SELECT COUNT() FROM Account WHERE Name = '…'", with its own values in the place of …, ` +
        'and check its where',
    );
    expect(world.calls.filter((call) => call.args.includes('--dry-run'))).toEqual([]);
  });

  it('plans it again when the records its query chooses are others', async () => {
    writeFileSync(fileOf, JSON.stringify(recordsFile(`Name = '${MARK}'`)));
    const applied = await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state']);
    expect(applied.code, applied.said).toBe(0);
    expect((await plan()).plan.actions.map((action) => action.action)).toEqual(['keep']);

    seedTheSource(1);

    // The file is as it was: the source holds one more record under its query.
    const why =
      'what it clones changed since it was applied: in the file, or in what its query chooses ' +
      'in the uat org';
    expect((await plan()).plan.actions).toMatchObject([
      { action: 'replace', why: `replaced: ${why}` },
    ]);
  });
});

describe('the mode everything of an environment', () => {
  /** The file with `over` at its top, and `cloned` given `own` keys. */
  const written = (over: Record<string, unknown>, own: Record<string, unknown> = {}): void => {
    const resource = (file()['resources'] as Record<string, Record<string, unknown>>)['cloned'];
    writeFileSync(
      fileOf,
      JSON.stringify(file({ ...over, resources: { cloned: { ...resource, ...own } } })),
    );
  };
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('replaces the names of accounts, which the mode standard copies, asked by the file or by the resource', async () => {
    for (const [over, own] of [
      [{ anonymize: { everything: true } }, {}],
      [{}, { anonymize: { everything: true } }],
    ] as const) {
      written(over, own);
      const planned = await plan();
      const applied = await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state']);

      expect(applied.code, applied.said).toBe(0);
      expect(planned.plan.actions[0]?.notes).toEqual([
        expect.stringContaining('personal data: in the mode everything, as '),
      ]);
      expect(world.records('Account')).toHaveLength(2);
      expect(marked('Account')).toEqual([]);
      await run(['destroy', '--org', 'TGT', '--yes']);
      expect(world.records('Account')).toEqual([]);
      rmSync(journalDir, { recursive: true, force: true });
    }
    // Negative control: in the mode standard they arrive as the source holds them.
    written({}, { anonymize: { rules: {} } });
    const applied = await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state']);
    expect(applied.code, applied.said).toBe(0);
    expect(marked('Account')).toHaveLength(2);
  });

  it('shows a mode asked since the last apply as a replace that says so, and nothing to do once it is asked the same way elsewhere', async () => {
    written({}, { anonymize: { rules: {} } });
    expect((await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state'])).code).toBe(0);

    written({ anonymize: { everything: true } }, { anonymize: { rules: {} } });
    const { plan: asked } = await plan();
    expect(asked.actions[0]).toMatchObject({
      action: 'replace',
      why: expect.stringContaining(
        'it was applied in the mode standard, and goes in the mode everything now, as the file’s ' +
          'anonymize: { everything: true } asks',
      ),
    });

    expect((await run(['apply', '--org', 'TGT', '--yes'])).code).toBe(0);
    expect(marked('Account')).toEqual([]);
    written({}, { anonymize: { everything: true } });
    expect((await plan()).plan.actions[0]?.action).toBe('keep');
  });

  it('refuses a value the variable does not take, exit 2, before any org is reached, of a plan and of an apply; a destroy, which copies nothing, goes', async () => {
    expect((await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state'])).code).toBe(0);
    const from = world.calls.length;
    for (const value of ['all', 'true', '1']) {
      vi.stubEnv('SANDFORGE_ANONYMIZATION', value);
      vi.mocked(makeConn).mockClear();
      for (const verb of [['plan'], ['apply', '--yes']]) {
        const { code, answer } = await run([...verb, '--org', 'TGT', '--json']);
        expect(code, verb.join(' ')).toBe(2);
        expect(envRefusalAnswerSchema.parse(answer).refusal).toMatchObject({
          code: 'BAD_LINE',
          message: expect.stringContaining(
            `SANDFORGE_ANONYMIZATION is "${value}": everything has every forge and replay ` +
              'resource go as with anonymize: { everything: true } in the file, standard or ' +
              'leaving it out has each go as the file says.',
          ),
        });
      }
      expect(makeConn).not.toHaveBeenCalled();
    }
    expect(world.calls.slice(from)).toEqual([]);
    expect((await run(['destroy', '--org', 'TGT', '--yes'])).code).toBe(0);
  });

  it('is not applied from a plan kept without the variable, nor from one kept with it once it is gone', async () => {
    written({}, { anonymize: { rules: {} } });
    const planFile = join(dir, 'clone-flow.plan.json');
    const keep = () => run(['plan', '--org', 'TGT', '--out', planFile, '--accept-no-state']);
    const apply = () => run(['apply', '--org', 'TGT', '--yes', '--json', '--plan', planFile]);

    expect((await keep()).code).toBe(0);
    vi.stubEnv('SANDFORGE_ANONYMIZATION', 'everything');
    const set = await apply();
    expect(set.code).toBe(1);
    expect(envRefusalAnswerSchema.parse(set.answer).refusal).toMatchObject({
      code: 'PLAN_STALE',
      message: expect.stringContaining('was made without SANDFORGE_ANONYMIZATION=everything'),
    });

    expect((await keep()).code).toBe(0);
    vi.stubEnv('SANDFORGE_ANONYMIZATION', '');
    const gone = await apply();
    expect(gone.code).toBe(1);
    expect(envRefusalAnswerSchema.parse(gone.answer).refusal).toMatchObject({
      code: 'PLAN_STALE',
      message: expect.stringContaining(
        'was made with SANDFORGE_ANONYMIZATION=everything, which is not set here',
      ),
    });
    expect(world.records('Account')).toEqual([]);

    // The way out it names: set as it was, the plan is applied, in the mode it was made in.
    vi.stubEnv('SANDFORGE_ANONYMIZATION', 'everything');
    const applied = await apply();
    expect(applied.code, applied.said).toBe(0);
    expect(world.records('Account')).toHaveLength(2);
    expect(marked('Account')).toEqual([]);
  });

  it('says that the mode moved after a destroy, and beside another change of the file, as of a resource in place', async () => {
    const DOWN = 'it was applied in the mode everything, which nothing asks of it now: set ';
    const UP =
      'it was applied with personal data written as read, and goes in the mode everything now, ' +
      'as SANDFORGE_ANONYMIZATION=everything asks';
    vi.stubEnv('SANDFORGE_ANONYMIZATION', 'everything');
    expect((await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state'])).code).toBe(0);
    vi.stubEnv('SANDFORGE_ANONYMIZATION', '');

    // In place, the file changed otherwise at the same time.
    written({}, { tables: [{ object: 'Account', where: `Name = '${MARK}'` }] });
    expect((await plan()).plan.actions[0]).toMatchObject({
      action: 'replace',
      why: expect.stringContaining(DOWN),
    });
    written({});

    expect((await run(['destroy', '--org', 'TGT', '--yes'])).code).toBe(0);
    expect((await plan()).plan.actions[0]).toMatchObject({
      action: 'create',
      why: expect.stringContaining(`deleted by an earlier destroy: applied again; ${DOWN}`),
    });

    // Applied so, taken back, and asked again: the other way.
    expect((await run(['apply', '--org', 'TGT', '--yes'])).code).toBe(0);
    expect((await run(['destroy', '--org', 'TGT', '--yes'])).code).toBe(0);
    const { plan: asBefore } = await plan();
    expect(asBefore.actions[0]?.why).toBe('deleted by an earlier destroy: applied again');
    vi.stubEnv('SANDFORGE_ANONYMIZATION', 'everything');
    expect((await plan()).plan.actions[0]?.why).toBe(
      `deleted by an earlier destroy: applied again; ${UP}`,
    );
  });

  it('keeps a resource an earlier version held to the fields its template lists, names those the org holds as the source does, and stops once it is replaced', async () => {
    const fields = [{ objectApiName: 'Account', fieldNames: ['Phone'] }];
    written({ anonymize: { everything: true } }, { anonymize: { rules: {}, fields } });
    const applied = await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state']);
    expect(applied.code, applied.said).toBe(0);
    // What 1.95.1 left of that apply: the names of the accounts as the source holds them.
    const opened = openEnvStore({ journalDir, fileFolder: project });
    if (!('store' in opened)) throw new Error(opened.refusal);
    const at = opened.store.fileOf(ORG_ID, 'clone-flow', 'runs/cloned/1.summary.json');
    // It did not say who left them, as a summary does since.
    const { leftAsChosen, ...said } = JSON.parse(readFileSync(at, 'utf8')) as Record<
      string,
      unknown
    >;
    expect(leftAsChosen).toBe(true);
    expect(said).toMatchObject({ anonymizationMode: 'everything', personalFieldsCopied: {} });
    writeFileSync(at, JSON.stringify({ ...said, personalFieldsCopied: { Account: ['Name'] } }));

    const { code, plan: kept, said: lines } = await plan('--fail-on-drift');

    expect(code).toBe(0);
    expect(kept.actions[0]).toMatchObject({
      action: 'keep',
      personalFieldsCopied: { Account: ['Name'] },
    });
    expect(lines).toContain('copied these as the source holds them: Account: Name.');
    expect(lines).toContain(`${commandOf('env')} apply --org TGT --replace cloned deletes`);

    // The way out it names, to its end.
    const again = await run(['apply', '--org', 'TGT', '--yes', '--replace', 'cloned']);
    expect(again.code, again.said).toBe(0);
    expect(world.records('Account')).toHaveLength(2);
    const { plan: after } = await plan();
    expect(after.actions[0]).toMatchObject({ action: 'keep' });
    expect(after.actions[0]).not.toHaveProperty('personalFieldsCopied');
    expect(after.actions[0]).not.toHaveProperty('notes');
  });

  describe('records of a lower mode someone changed, or added to, since', () => {
    const COLLEAGUE = '005000000000009AAA';
    const LINE = `${commandOf('env')} destroy --org TGT --include-changed`;

    /** Applied with nothing asked, an account then changed, or given a contact, by someone else. */
    const appliedThen = async (how: 'changed' | 'added to'): Promise<void> => {
      const applied = await run(['apply', '--org', 'TGT', '--yes', '--accept-no-state']);
      expect(applied.code, applied.said).toBe(0);
      const id = String(marked('Account')[0]?.['Id']);
      if (how === 'changed') {
        world.org.edit('Account', id, { Industry: 'Banking' }, COLLEAGUE);
        return;
      }
      world.org.add('Contact', {
        Id: '003000000000777AAA',
        LastName: 'By hand',
        AccountId: id,
        CreatedById: COLLEAGUE,
        LastModifiedById: COLLEAGUE,
      });
    };

    it.each(['changed', 'added to'] as const)(
      'says how many stay once one was %s, in the plan and in every apply, none of which ends 0 while they do, and the way it names leaves none',
      async (how) => {
        await appliedThen(how);
        vi.stubEnv('SANDFORGE_ANONYMIZATION', 'everything');

        const { plan: planned, said: plannedSaid } = await plan();
        expect(planned.actions[0]).toMatchObject({
          action: 'replace',
          personalDataLeft: [{ object: 'Account', records: 1 }],
        });
        expect(plannedSaid).toContain(
          '1 record(s) of its earlier runs would stay in TGT with the personal data they were ' +
            'written with (Account 1)',
        );
        expect(plannedSaid).toContain(LINE);

        const first = await run(['apply', '--org', 'TGT', '--yes', '--json']);
        expect(first.code).toBe(3);
        expect(envRunResultSchema.parse(first.answer).personalDataLeft).toEqual([
          {
            resource: 'cloned',
            objects: [{ object: 'Account', records: 1 }],
            message: expect.stringContaining(LINE),
          },
        ]);
        // Nothing deleted unasked: the record, and what was added under it, are there.
        expect(marked('Account')).toHaveLength(1);
        expect(world.records('Contact').some((row) => row['LastName'] === 'By hand')).toBe(
          how === 'added to',
        );

        const { code: drifts, plan: after, said: afterSaid } = await plan('--fail-on-drift');
        expect(drifts).toBe(3);
        expect(after.actions[0]).toMatchObject({
          action: 'drifted',
          personalDataLeft: [{ object: 'Account', records: 1 }],
          why: expect.stringContaining('1 record(s) of its earlier runs stay in TGT'),
        });
        // A replace leaves them again: it is no way out, and none is offered.
        expect(afterSaid).not.toContain('--replace');

        const held = world.records('Account');
        const second = await run(['apply', '--org', 'TGT', '--yes']);
        expect(second.code).toBe(3);
        const shown = stdout.join('') + second.said;
        expect(shown).toContain('stay in TGT with the personal data they were written with');
        expect(shown).toContain('apply: partial; state serial');
        expect(shown).not.toContain('nothing to do');
        expect(world.records('Account')).toEqual(held);

        // The way out it names, to its end.
        const gone = await run(['destroy', '--org', 'TGT', '--yes', '--include-changed']);
        expect(gone.code, gone.said).toBe(0);
        expect(world.records('Account')).toEqual([]);
        const again = await run(['apply', '--org', 'TGT', '--yes', '--json']);
        expect(again.code, again.said).toBe(0);
        expect(envRunResultSchema.parse(again.answer).personalDataLeft).toBeUndefined();
        expect(world.records('Account')).toHaveLength(2);
        expect(marked('Account')).toEqual([]);
        expect((await plan()).plan.actions[0]?.action).toBe('keep');
      },
    );

    it('says nothing of a mode that did not go up: a record changed is kept and drifts as before, and the next apply ends 0', async () => {
      await appliedThen('changed');
      const { plan: before } = await plan();
      expect(before.actions[0]?.why).toContain('its records changed since it was applied');
      expect(before.actions[0]?.personalDataLeft).toBeUndefined();

      const replaced = await run([
        'apply',
        '--org',
        'TGT',
        '--yes',
        '--replace',
        'cloned',
        '--json',
      ]);
      expect(replaced.code).toBe(3);
      expect(envRunResultSchema.parse(replaced.answer).personalDataLeft).toBeUndefined();
      expect((await run(['apply', '--org', 'TGT', '--yes'])).code).toBe(0);
    });
  });
});
