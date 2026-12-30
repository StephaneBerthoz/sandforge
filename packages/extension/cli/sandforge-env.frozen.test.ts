import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  envOutputSchema,
  envPlanSchema,
  envRunResultSchema,
  envValidationSchema,
  type EnvPlan,
  type ForgeTargetAutomation,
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
vi.mock('../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

import { keepStagingMark } from '../src/modules/checkpoint/stagingMarks.js';
import { frozenDatasetDigest } from '../src/modules/frozendataset/datasetDigest.js';
import type { CommandRunner } from './scriptRunner.js';
import { openEnvStore } from './env/envState.js';
import { main, type EnvCliDeps } from './sandforge-env.js';
import { commandOf } from './invocation.js';
import { EnvWorld } from './testing/envWorld.js';
import { runnerWithCheckpoints } from './testing/envCheckpointWorld.js';
import { freezeDataset } from './testing/frozenDataset.js';

/*
 * Frozen resources, and references between resources, on the command line,
 * on the memory org: each verb run as a terminal or a CI step runs it, its
 * scripts `sandforge-frozen`'s and `sandforge-seed`'s own `main` in this
 * process, a load going record by record through the Load tab's own handler
 * into the memory org. Every `--json` answer is read with the contract's own
 * schema; the records are counted in the org, never by what a script said.
 */

const ORG_ID = '00D000000000009ZAA';
const T0 = Date.parse('2026-10-25T09:00:00.000Z');
const ENV = 'claims-flow';

let dir: string;
let project: string;
let datasetDir: string;
let journalDir: string;
let locksDir: string;
let journalBefore: string | undefined;
let datasetBefore: string | undefined;
let world: EnvWorld;
let stdout: string[];
let stderr: string[];
let exitCode: number | undefined;
let digest: string;

/** The file: the claims dataset loaded, then contacts drawn from the accounts it created. */
function file(
  over: Record<string, unknown> = {},
  pin: Partial<{ version: string; digest: string }> = {},
) {
  return {
    version: 1,
    name: ENV,
    resources: {
      claims: {
        kind: 'frozen',
        config: 'frozen/claims.frozen.json',
        dataset: {
          path: { env: 'SANDFORGE_CLAIMS_DATASET' },
          version: pin.version ?? '1.0.0',
          digest: pin.digest ?? digest,
        },
      },
      followers: {
        kind: 'seed',
        seed: 7,
        objects: [
          {
            object: 'Contact',
            count: 3,
            fields: [
              {
                fieldApiName: 'LastName',
                ruleType: 'static',
                config: { staticValue: 'SFENV follower' },
              },
            ],
          },
        ],
        relations: [
          {
            lookup: 'Contact.AccountId',
            parents: { from: 'claims.Account' },
            distribution: { mode: 'perParent', count: 1 },
          },
        ],
      },
    },
    ...over,
  };
}

function writeFile(document: unknown): void {
  writeFileSync(join(project, 'sandforge.yaml'), JSON.stringify(document, null, 2));
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  dir = mkdtempSync(join(tmpdir(), 'sandforge-env-frozen-'));
  project = join(dir, 'project');
  mkdirSync(join(project, '.git'), { recursive: true });
  mkdirSync(join(project, 'frozen'));
  writeFileSync(
    join(project, 'frozen', 'claims.frozen.json'),
    JSON.stringify({ rootObject: 'Account', axes: [], edgeCases: [] }),
  );
  datasetDir = await freezeDataset(join(dir, 'datasets', 'claims'), {
    accounts: 2,
    perAccount: 1,
    mark: 'claim',
  });
  digest = await frozenDatasetDigest(datasetDir);
  writeFile(file());
  journalDir = join(dir, 'journal');
  locksDir = join(dir, 'locks');
  journalBefore = process.env['SANDFORGE_JOURNAL_DIR'];
  datasetBefore = process.env['SANDFORGE_CLAIMS_DATASET'];
  process.env['SANDFORGE_JOURNAL_DIR'] = journalDir;
  process.env['SANDFORGE_CLAIMS_DATASET'] = datasetDir;
  world = new EnvWorld({
    organizationId: ORG_ID,
    sandbox: true,
    scratch: true,
    tick: () => vi.setSystemTime(Date.now() + 30_000),
  });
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
  if (datasetBefore === undefined) delete process.env['SANDFORGE_CLAIMS_DATASET'];
  else process.env['SANDFORGE_CLAIMS_DATASET'] = datasetBefore;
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

async function plan(...flags: string[]): Promise<{ code: number; plan: EnvPlan; said: string }> {
  const ran = await run(['plan', '--org', 'TGT', '--json', ...flags]);
  return { code: ran.code, plan: envPlanSchema.parse(ran.answer), said: ran.said };
}

async function apply(...flags: string[]) {
  const ran = await run(['apply', '--org', 'TGT', '--yes', '--json', ...flags]);
  return { ...ran, result: envRunResultSchema.parse(ran.answer) };
}

async function stateOf() {
  const opened = openEnvStore({ journalDir, fileFolder: project });
  if (!('store' in opened)) throw new Error(opened.refusal);
  return { store: opened.store, state: await opened.store.read(ORG_ID, ENV) };
}

/** The records of an object the org holds named with `mark`. */
const named = (object: string, mark: string): Array<Record<string, unknown>> =>
  world
    .records(object)
    .filter((row) => String(row['Name'] ?? row['LastName'] ?? '').startsWith(`SFENV ${mark}`));

/** The lines the scripts were run with, of `script`. */
const linesOf = (script: string): string[][] =>
  world.calls.filter((call) => call.script === script).map((call) => call.args);

describe('validate a frozen resource', () => {
  it('checks it offline, its configuration held to Frozen’s schema, its dataset’s variable named', async () => {
    const { code, answer } = await run(['validate', '--json']);

    expect(code).toBe(0);
    const read = envValidationSchema.parse(answer);
    expect(read.resources).toEqual([
      { name: 'claims', kind: 'frozen', dependsOn: [], objects: [] },
      {
        name: 'followers',
        kind: 'seed',
        dependsOn: ['claims'],
        objects: [{ object: 'Contact', count: 3 }],
      },
    ]);
    expect(read.variables).toEqual([
      { name: 'SANDFORGE_CLAIMS_DATASET', resource: 'claims', set: true },
    ]);
    expect(world.calls).toEqual([]);
  });

  it('says on the terminal what it loads, from where, and what a relation draws from', async () => {
    await run(['validate']);

    const said = stdout.join('');
    expect(said).toContain(
      `  claims: the Frozen dataset 1.0.0 at $SANDFORGE_CLAIMS_DATASET (${digest.slice(0, 19)}…), as frozen/claims.frozen.json configures its load`,
    );
    expect(said).toContain(
      '  followers: Contact 3; Contact.AccountId under the Account records claims created, after claims',
    );
    expect(said).toContain('  variable SANDFORGE_CLAIMS_DATASET (the dataset of claims): set');
  });
});

describe('a frozen resource under the mode everything', () => {
  const noteWhich = (who: string): string =>
    'personal data: its records go in as its dataset was frozen, under the dataset’s own rules: ' +
    `the mode everything, which ${who}, does not change them`;
  const notesOfClaims = (planned: EnvPlan): string[] =>
    planned.actions.find((each) => each.resource === 'claims')?.notes ?? [];

  it('is said to go in as it was frozen, by the file’s key, and its load is given the same line', async () => {
    await plan();
    const before = linesOf('sandforge-frozen');
    world.calls.length = 0;
    writeFile(file({ anonymize: { everything: true } }));

    const { code, plan: planned } = await plan();

    expect(code).toBe(0);
    expect(notesOfClaims(planned)).toContain(
      noteWhich('the file’s anonymize: { everything: true } asks'),
    );
    expect(linesOf('sandforge-frozen').map((line) => line.slice(0, 2))).toEqual(
      before.map((line) => line.slice(0, 2)),
    );
  });

  it('is said it by the variable too, on the terminal, and nothing of it when nobody asks', async () => {
    vi.stubEnv('SANDFORGE_ANONYMIZATION', 'everything');
    try {
      const { said } = await run(['plan', '--org', 'TGT']);
      expect(stdout.join('') + said).toContain(
        noteWhich('SANDFORGE_ANONYMIZATION=everything asks'),
      );
    } finally {
      vi.unstubAllEnvs();
    }

    const { plan: planned } = await plan();
    expect(notesOfClaims(planned).join(' ')).not.toContain('the mode everything');
  });
});

describe('plan and apply a frozen resource', () => {
  it('plans what its dry run counts, the drawing resource at most as the file gives it until the dataset is loaded, and writes nothing', async () => {
    const { code, plan: planned } = await plan();

    expect(code).toBe(0);
    expect(planned.actions).toEqual([
      expect.objectContaining({
        resource: 'claims',
        kind: 'frozen',
        action: 'create',
        objects: [
          { object: 'Account', wouldCreate: 2 },
          { object: 'Contact', wouldCreate: 2 },
        ],
      }),
      expect.objectContaining({
        resource: 'followers',
        action: 'create',
        objects: [{ object: 'Contact', wouldCreate: 3, atMost: true }],
        draws: [{ lookup: 'Contact.AccountId', from: 'claims', object: 'Account' }],
      }),
    ]);
    expect(planned.actions[1]?.why).toContain(
      'it draws its parents from the records claims creates in this apply, which nobody knows before it runs: counted at most as the file gives it',
    );
    // A load's dry run counts its emails now, and the day's gate adds them.
    expect((planned.warnings ?? []).join('\n')).not.toContain('are loaded are not counted');
    expect(world.records('Account')).toEqual([]);
    expect(linesOf('sandforge-frozen')).toEqual([
      expect.arrayContaining(['load', '--target', 'TGT', '--dry-run', '--json']),
    ]);
    // A plan makes no folder of the state: its dry run loads into a sas of its own.
    const { store } = await stateOf();
    expect(existsSync(store.folderOf(ORG_ID, ENV))).toBe(false);
  });

  it('blocks a dataset whose digest is not the one the file pins, naming both, and writes nothing', async () => {
    const pinned = `sha256:${'0'.repeat(64)}`;
    writeFile(file({}, { digest: pinned }));

    const { code, plan: planned } = await plan();

    expect(code).toBe(0);
    expect(planned.actions[0]).toMatchObject({ resource: 'claims', action: 'blocked' });
    expect(planned.actions[0]?.refusal).toBe(
      `its dataset at ${datasetDir} has the digest ${digest}, and the file pins ${pinned}: it is ` +
        'not the dataset the file was reviewed with. Point the path at that one, or pin this ' +
        'digest once this dataset is reviewed',
    );
    // Not dry-run: a dataset that is not the one pinned is not read by a load.
    expect(linesOf('sandforge-frozen')).toEqual([]);
    const applied = await apply();
    expect(applied.code).toBe(1);
    expect(world.records('Account')).toEqual([]);
  });

  it('applies it: the load held to its dry run’s count in the sas the state keeps, the contacts drawn from what it created', async () => {
    const applied = await apply();

    expect(applied.code, applied.said).toBe(0);
    expect(applied.result.status).toBe('success');
    expect(named('Account', 'claim')).toHaveLength(2);
    expect(named('Contact', 'claim')).toHaveLength(2);
    const followers = named('Contact', 'follower');
    // One under each account the load created, and no other: the file's
    // three, two parents given one child each.
    const loaded = new Set(named('Account', 'claim').map((row) => row['Id']));
    expect(followers).toHaveLength(2);
    for (const contact of followers) expect(loaded.has(contact['AccountId'])).toBe(true);

    const load = linesOf('sandforge-frozen').find((args) => !args.includes('--dry-run'));
    expect(load?.[load.indexOf('--max-total') + 1]).toBe('4');
    const { store, state } = await stateOf();
    expect(state?.resources['claims']).toMatchObject({
      kind: 'frozen',
      status: 'applied',
      runs: [
        {
          n: 1,
          script: 'sandforge-frozen',
          sas: 'frozen/claims',
          summary: 'runs/claims/1.summary.json',
          exitCode: 0,
          objects: [
            { objectApiName: 'Account', created: 2, refused: 0 },
            { objectApiName: 'Contact', created: 2, refused: 0 },
          ],
        },
      ],
    });
    // The sas keeps what the load needs: its store and the mapping of what it created.
    const sas = store.sasOf(ORG_ID, ENV, 'frozen/claims');
    expect(existsSync(join(sas, 'cli-store.json'))).toBe(true);
    expect(existsSync(join(sas, `referenceid-mapping.${ORG_ID}.json`))).toBe(true);
    // The configuration the load was given, the sas and the dataset set.
    const config = JSON.parse(
      readFileSync(store.fileOf(ORG_ID, ENV, 'templates/claims.1.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(config).toMatchObject({ rootObject: 'Account', sasDir: sas, datasetDir });
    // The seed handed the accounts by their ids.
    const template = JSON.parse(
      readFileSync(store.fileOf(ORG_ID, ENV, 'templates/followers.1.json'), 'utf8'),
    ) as { relations: Array<{ parents: { kind: string; ids: string[] } }> };
    expect(template.relations[0]?.parents.kind).toBe('records');
    expect(new Set(template.relations[0]?.parents.ids)).toEqual(loaded);
  });

  it('output names what the load created, from its mapping in the sas, and the contacts drawn from it', async () => {
    expect((await apply()).code).toBe(0);
    const from = world.calls.length;

    const ran = await run(['output', '--org', 'TGT', '--json']);

    expect(ran.code, ran.said).toBe(0);
    const output = envOutputSchema.parse(ran.answer);
    expect(Object.keys(output.resources)).toEqual(['claims', 'followers']);
    const claims = output.resources['claims']?.records ?? {};
    expect(new Set(claims['Account'])).toEqual(
      new Set(named('Account', 'claim').map((r) => r['Id'])),
    );
    expect(new Set(claims['Contact'])).toEqual(
      new Set(named('Contact', 'claim').map((r) => r['Id'])),
    );
    expect(new Set(output.resources['followers']?.records['Contact'])).toEqual(
      new Set(named('Contact', 'follower').map((r) => r['Id'])),
    );
    expect(world.calls.slice(from)).toEqual([]);
  });

  it('carries a load its count gate refused into the step, in the words its answer gives, and writes nothing', async () => {
    // As if the target changed since the dry run counted the load: held to
    // fewer records than it reads now, the load refuses before its first write.
    const lower: CommandRunner = async (script, args, signal) => {
      if (script !== 'sandforge-frozen' || args.includes('--dry-run')) {
        return world.runner(script, args, signal);
      }
      const held = [...args];
      held[args.indexOf('--max-total') + 1] = '1';
      return world.runner(script, held, signal);
    };

    const ran = await run(['apply', '--org', 'TGT', '--yes', '--json'], { runner: lower });

    expect(ran.code).toBe(1);
    const result = envRunResultSchema.parse(ran.answer);
    const [claims] = result.steps;
    expect(claims).toMatchObject({ resource: 'claims', exitCode: 1, status: 'failed' });
    // The load's own refusal, as its line says it, its code named, as a clone's.
    expect(claims?.refusal).toBe(
      'refused (MAX_RECORDS): This load would insert 4 record(s), more than the 1 its plan ' +
        'counted: nothing was written. The dataset or the target changed since. Plan again.',
    );
    expect(named('Account', 'claim')).toEqual([]);
  });

  it('names no record Id of a load refused in the words its answer gives: the step and the line the apply says count it', async () => {
    const naming: CommandRunner = async (script, args, signal) => {
      if (script !== 'sandforge-frozen' || args.includes('--dry-run')) {
        return world.runner(script, args, signal);
      }
      const held = [...args];
      held[args.indexOf('--max-total') + 1] = '1';
      const ran = await world.runner(script, held, signal);
      const named = (said: string): string =>
        said.replaceAll('nothing was written.', 'nothing was written, 001000000000042AAA first.');
      return { ...ran, stdout: named(ran.stdout), stderr: named(ran.stderr) };
    };

    const ran = await run(['apply', '--org', 'TGT', '--yes', '--json'], { runner: naming });

    expect(ran.code).toBe(1);
    const [claims] = envRunResultSchema.parse(ran.answer).steps;
    const refusal =
      'refused (MAX_RECORDS): This load would insert 4 record(s), more than the 1 its plan ' +
      'counted: nothing was written, [1 record Id] first.';
    expect(claims?.refusal).toContain(refusal);
    expect(ran.said).toContain(`      ${refusal}`);
    expect(ran.said).not.toContain('001000000000042');
  });

  it('applied twice writes nothing the second time: the dataset verified, both kept, the drawing resource counted exactly', async () => {
    await apply();
    const serial = (await stateOf()).state?.serial;
    const from = world.calls.length;

    const again = await plan('--fail-on-change');
    const applied = await apply();

    expect(again.code).toBe(0);
    expect(again.plan.actions.map((action) => [action.resource, action.action])).toEqual([
      ['claims', 'keep'],
      ['followers', 'keep'],
    ]);
    expect(applied.code).toBe(0);
    const calls = world.calls.slice(from);
    expect(calls.filter((call) => call.args.includes('verify'))).toHaveLength(2);
    const writing = calls.filter(
      (call) =>
        !call.args.includes('--preview') &&
        !call.args.includes('--dry-run') &&
        !call.args.includes('verify'),
    );
    expect(writing).toEqual([]);
    expect((await stateOf()).state?.serial).toBe(serial);
  });

  it('blocks a drawing resource whose parents were deleted since, in the seed’s own words, and writes nothing', async () => {
    await apply();
    const [account] = named('Account', 'claim');
    world.org.trash('Account', String(account?.['Id']));
    const document = file();
    const followers = (document.resources as Record<string, Record<string, unknown>>)['followers'];
    (followers?.['objects'] as Array<Record<string, unknown>>)[0]!['count'] = 4;
    writeFile(document);
    const contacts = world.records('Contact').length;

    const { plan: planned } = await plan();
    const applied = await apply();

    const action = planned.actions.find((each) => each.resource === 'followers');
    expect(action?.action).toBe('blocked');
    expect(action?.refusal).toContain(
      'of the 2 Account record(s) the relation on Contact.AccountId names are no longer in the org',
    );
    expect(applied.code).toBe(1);
    expect(world.records('Contact')).toHaveLength(contacts);
  });

  it('counts a drawing resource exactly once what it draws from has run: the plan says how many parents', async () => {
    await apply();
    const document = file();
    const followers = (document.resources as Record<string, Record<string, unknown>>)['followers'];
    (followers?.['objects'] as Array<Record<string, unknown>>)[0]!['count'] = 4;
    writeFile(document);

    const { plan: planned, said } = await plan();

    const action = planned.actions.find((each) => each.resource === 'followers');
    expect(action).toMatchObject({
      action: 'replace',
      draws: [{ lookup: 'Contact.AccountId', from: 'claims', object: 'Account', parents: 2 }],
    });
    // One child under each of the two accounts the load created: exactly two.
    expect(action?.objects).toEqual([
      expect.objectContaining({ object: 'Contact', wouldCreate: 2 }),
    ]);
    expect(action?.objects[0]?.atMost).toBeUndefined();
    expect(said).toContain(
      'Contact.AccountId draws its parents from the 2 Account record(s) claims created',
    );
  });

  it('leaves the load partial, exit 3, when the verification it chains finds a record it wrote gone, and says what it found', async () => {
    // Run for real, the platform deleted two products a load had just
    // written: the load exited 0, and only the verdict it chained said FAILED.
    let contacts = 0;
    world.onCreate = (object) => {
      if (object !== 'Contact' || ++contacts !== 2) return;
      const [first] = named('Contact', 'claim');
      world.org.trash('Contact', String(first?.['Id']));
    };

    const applied = await apply();
    world.onCreate = undefined;

    expect(applied.code, applied.said).toBe(3);
    const step = applied.result.steps.find((each) => each.resource === 'claims');
    expect(step).toMatchObject({ status: 'partial', exitCode: 3 });
    expect(step?.reason).toBe('its verification found Contact FAILED (1 of 2 found)');
    expect((await stateOf()).state?.resources['claims']?.status).toBe('partial');
  });

  it('reads its drift by its verification: a contact of the load deleted since FAILS its object, named, and plan --fail-on-drift exits 3', async () => {
    await apply();
    const [contact] = named('Contact', 'claim');
    world.org.trash('Contact', String(contact?.['Id']));

    const { code, plan: planned } = await plan('--fail-on-drift');

    expect(code).toBe(3);
    const claims = planned.actions.find((each) => each.resource === 'claims');
    expect(claims?.action).toBe('drifted');
    expect(claims?.why).toContain('Contact 1 gone');
    expect(claims?.why).toContain('its verification: Contact FAILED (1 of 2 found)');
  });

  it('keeps a load whose dataset has moved since, and says what its verification could not check, neither a drift nor a failure', async () => {
    writeFileSync(
      join(project, 'frozen', 'claims.frozen.json'),
      JSON.stringify({
        rootObject: 'Account',
        axes: [],
        edgeCases: [],
        presenceKeys: { Account: 'Name' },
      }),
    );
    const applied = await apply();
    expect(applied.code, applied.said).toBe(0);
    const whole = await plan();
    expect(whole.plan.actions[0]).toMatchObject({ action: 'keep' });
    expect(whole.plan.actions[0]?.why).not.toContain('not fully checked');
    const moved = join(dir, 'moved', 'claims');
    cpSync(datasetDir, moved, { recursive: true });
    rmSync(datasetDir, { recursive: true, force: true });
    process.env['SANDFORGE_CLAIMS_DATASET'] = moved;

    const planned = await plan('--fail-on-drift');

    expect(planned.code, planned.said).toBe(0);
    expect(planned.plan.actions[0]).toMatchObject({
      action: 'keep',
      why: expect.stringContaining(
        'as written; not fully checked: its presence keys, as the dataset that load read is no ' +
          'longer in its folder, or was extracted again since',
      ),
    });
    // An apply that writes nothing prints the same plan.
    const idle = await run(['apply', '--org', 'TGT', '--yes']);
    expect(idle.code, idle.said).toBe(0);
    expect(stdout.join('') + idle.said).toContain('not fully checked: its presence keys');
    // Loaded again from where it is now, everything is checked again.
    const again = await apply('--replace', 'claims');
    expect(again.code, again.said).toBe(0);
    const after = await plan();
    expect(after.plan.actions[0]).toMatchObject({ action: 'keep' });
    expect(after.plan.actions[0]?.why).not.toContain('not fully checked');
  });

  describe('whose objects all have identity keys', () => {
    beforeEach(() => {
      writeFileSync(
        join(project, 'frozen', 'claims.frozen.json'),
        JSON.stringify({
          rootObject: 'Account',
          axes: [],
          edgeCases: [],
          presenceKeys: { Account: 'Name' },
          identityKeys: { Account: ['Name'], Contact: ['LastName'] },
        }),
      );
    });

    const ids = (object: string): unknown[] => named(object, 'claim').map((row) => row['Id']);

    it('replaces it by a reload that only links, the state noting it, and destroy still takes its records back', async () => {
      const applied = await apply();
      expect(applied.code, applied.said).toBe(0);
      const loaded = [...ids('Account'), ...ids('Contact')];
      expect(loaded).toHaveLength(4);
      const moved = join(dir, 'moved', 'claims');
      cpSync(datasetDir, moved, { recursive: true });
      rmSync(datasetDir, { recursive: true, force: true });
      process.env['SANDFORGE_CLAIMS_DATASET'] = moved;
      expect((await plan()).plan.actions[0]?.why).toContain('not fully checked');
      const from = world.calls.length;

      const again = await apply('--replace', 'claims');

      expect(again.code, again.said).toBe(0);
      expect(again.result.steps.find((step) => step.resource === 'claims')).toMatchObject({
        phase: 'run',
        status: 'applied',
        exitCode: 0,
      });
      // Held to the count its dry run gave, none, and the records are the ones it loaded.
      const reload = world.calls
        .slice(from)
        .find((call) => call.script === 'sandforge-frozen' && call.args.includes('--max-total'));
      expect(reload?.args.join(' ')).toContain('--reload');
      expect(reload?.args.join(' ')).toContain('--max-total 0');
      expect([...ids('Account'), ...ids('Contact')]).toEqual(loaded);
      const after = await plan('--fail-on-drift');
      expect(after.code, after.said).toBe(0);
      expect(after.plan.actions[0]).toMatchObject({ action: 'keep' });
      expect(after.plan.actions[0]?.why).not.toContain('not fully checked');

      const gone = await run(['destroy', '--org', 'TGT', '--yes', '--json']);
      expect(gone.code, gone.said).toBe(0);
      expect([...ids('Account'), ...ids('Contact')]).toEqual([]);
    });

    it('applies the same records frozen again under another version, once the file pins it', async () => {
      await apply();
      const refrozen = await freezeDataset(join(dir, 'datasets', 'claims-2'), {
        accounts: 2,
        perAccount: 1,
        mark: 'claim',
        version: '1.0.1',
      });
      process.env['SANDFORGE_CLAIMS_DATASET'] = refrozen;
      writeFile(file({}, { version: '1.0.1', digest: await frozenDatasetDigest(refrozen) }));

      const applied = await apply();

      expect(applied.code, applied.said).toBe(0);
      expect((await plan()).plan.actions[0]).toMatchObject({ action: 'keep' });
    });
  });

  it('replaces it when its dataset changed, in one run, a reload: the records of the load before purged, its run taken back', async () => {
    await apply();
    const before = new Set(named('Account', 'claim').map((row) => row['Id']));
    const refrozen = await freezeDataset(join(dir, 'datasets', 'claims-2'), {
      accounts: 3,
      perAccount: 1,
      mark: 'claim',
      version: '1.1.0',
    });
    process.env['SANDFORGE_CLAIMS_DATASET'] = refrozen;
    writeFile(file({}, { version: '1.1.0', digest: await frozenDatasetDigest(refrozen) }));
    const from = world.calls.length;

    const applied = await apply();

    expect(applied.code, applied.said).toBe(0);
    expect(applied.result.plan.actions.map((action) => [action.resource, action.action])).toEqual([
      ['claims', 'replace'],
      ['followers', 'replace'],
    ]);
    // The reload's own estimate counts its purge: nothing of claims is left uncounted.
    const { notCounted } = applied.result.plan.gates.apiRequests;
    expect(notCounted).toContain('the removal of the runs of followers');
    expect(notCounted?.filter((said) => said.includes('of claims'))).toEqual([]);
    const frozenCalls = world.calls
      .slice(from)
      .filter((call) => call.script === 'sandforge-frozen');
    // A dry run of the reload, then the reload: no removal of its own.
    expect(frozenCalls.filter((call) => call.args.includes('--reload'))).toHaveLength(2);
    expect(
      frozenCalls.some((call) => call.args[0] === 'remove' && !call.args.includes('--preview')),
    ).toBe(false);
    expect(named('Account', 'claim')).toHaveLength(3);
    expect(named('Account', 'claim').some((row) => before.has(row['Id']))).toBe(false);
    expect(named('Contact', 'follower')).toHaveLength(3);
    const runs = (await stateOf()).state?.resources['claims']?.runs;
    expect(runs?.map((run) => [run.n, run.takenBack === true])).toEqual([
      [1, true],
      [2, false],
    ]);
  });

  it('blocks a replace whose reload would leave records changed since, in the load’s own words, and writes nothing', async () => {
    await apply();
    const [account] = named('Account', 'claim');
    world.org.touch(
      'Account',
      String(account?.['Id']),
      new Date(Date.now() + 60_000).toISOString(),
    );
    vi.setSystemTime(Date.now() + 120_000);
    const refrozen = await freezeDataset(join(dir, 'datasets', 'claims-2'), {
      accounts: 3,
      perAccount: 1,
      mark: 'claim',
      version: '1.1.0',
    });
    process.env['SANDFORGE_CLAIMS_DATASET'] = refrozen;
    writeFile(file({}, { version: '1.1.0', digest: await frozenDatasetDigest(refrozen) }));

    const { plan: planned } = await plan();

    const claims = planned.actions.find((each) => each.resource === 'claims');
    expect(claims?.action).toBe('blocked');
    expect(claims?.refusal).toContain(
      'A removal of the loads this reload replaces would leave 1 of their records in the org',
    );
    const applied = await apply();
    expect(applied.code).toBe(1);
    expect(named('Account', 'claim')).toHaveLength(2);
  });

  describe('once a reset gave back an account of the load someone had renamed', () => {
    const over = () => ({
      runner: runnerWithCheckpoints(world, {
        locksDir,
        tick: () => vi.setSystemTime(Date.now() + 30_000),
      }),
    });

    beforeEach(async () => {
      writeFile(file({ checkpoint: { after: 'baseline' } }));
      const applied = await run(['apply', '--org', 'TGT', '--yes'], over());
      expect(applied.code, applied.said).toBe(0);
      const [account] = named('Account', 'claim');
      world.org.edit(
        'Account',
        String(account?.['Id']),
        { Name: 'Renamed by a test' },
        '005000000000003AAA',
      );
      vi.setSystemTime(Date.now() + 60_000);
      const reset = await run(['reset', '--org', 'TGT', '--yes'], over());
      expect(reset.code, reset.said).toBe(0);
      expect(named('Account', 'claim')).toHaveLength(2);
    });

    it('takes the load back whole with destroy: the account is the load’s', async () => {
      const destroyed = await run(['destroy', '--org', 'TGT', '--yes', '--json'], over());

      expect(destroyed.code, destroyed.said).toBe(0);
      expect(world.records('Account')).toEqual([]);
      expect(world.records('Contact')).toEqual([]);
    });

    it('replaces the load when its dataset changed, in one run, its dry run and its reload reading the account as the load’s', async () => {
      const refrozen = await freezeDataset(join(dir, 'datasets', 'claims-2'), {
        accounts: 3,
        perAccount: 1,
        mark: 'claim',
        version: '1.1.0',
      });
      process.env['SANDFORGE_CLAIMS_DATASET'] = refrozen;
      const pin = { version: '1.1.0', digest: await frozenDatasetDigest(refrozen) };
      writeFile(file({ checkpoint: { after: 'baseline' } }, pin));

      const applied = await run(['apply', '--org', 'TGT', '--yes', '--json'], over());

      expect(applied.code, applied.said).toBe(0);
      expect(named('Account', 'claim')).toHaveLength(3);
      expect(world.records('Account')).toHaveLength(3);
    });
  });

  it('blocks a replace whose reload would take along a contact made by hand under its accounts, what the apply takes back first apart', async () => {
    await apply();
    const [account] = named('Account', 'claim');
    // A colleague's contact under a loaded account, made once the apply was through.
    world.org.add(
      'Contact',
      {
        Id: '003000000000990AAA',
        LastName: 'By hand',
        AccountId: String(account?.['Id']),
        CreatedById: '005000000000099AAA',
        LastModifiedById: '005000000000099AAA',
      },
      new Date(Date.now() + 60_000).toISOString(),
    );
    vi.setSystemTime(Date.now() + 120_000);
    const refrozen = await freezeDataset(join(dir, 'datasets', 'claims-2'), {
      accounts: 3,
      perAccount: 1,
      mark: 'claim',
      version: '1.1.0',
    });
    process.env['SANDFORGE_CLAIMS_DATASET'] = refrozen;
    writeFile(file({}, { version: '1.1.0', digest: await frozenDatasetDigest(refrozen) }));

    const { plan: planned } = await plan();

    // The followers drawn under the accounts are taken back first, and hold
    // nothing; the colleague's contact holds its account.
    const claims = planned.actions.find((each) => each.resource === 'claims');
    expect(claims?.action).toBe('blocked');
    expect(claims?.refusal).toContain(
      'A removal of the loads this reload replaces would leave 1 of their records in the org — ' +
        'Account (1: 1 kept for records that stay under them (Contact))',
    );
    const applied = await apply();
    expect(applied.code).toBe(1);
    expect(world.org.all('Contact').map((row) => row['Id'])).toContain('003000000000990AAA');
    // Its first way out, played below: under another name, beside what stays.
    expect(claims?.refusal).toContain(
      "To delete nothing of anyone's, give the resource another name in the file",
    );
  });

  it('creates a resource under another name beside what the one it was leaves, a contact made by hand under its account', async () => {
    // Left as it was by the removal of the resource gone from the file, the
    // account stopped the apply there: nothing was created, at every apply.
    await apply();
    const [account] = named('Account', 'claim');
    const byHand = '003000000000990AAA';
    const colleague = '005000000000099AAA';
    world.org.add(
      'Contact',
      {
        Id: byHand,
        LastName: 'By hand',
        AccountId: String(account?.['Id']),
        CreatedById: colleague,
        LastModifiedById: colleague,
      },
      new Date(Date.now() + 60_000).toISOString(),
    );
    vi.setSystemTime(Date.now() + 120_000);
    const { claims, followers } = file().resources;
    const relations = followers.relations.map((relation) => ({
      ...relation,
      parents: { from: 'claims-beside.Account' },
    }));
    writeFile({
      ...file(),
      resources: { 'claims-beside': claims, followers: { ...followers, relations } },
    });

    const beside = await apply();

    // Partial, for what the resource gone from the file leaves, and all of
    // the file's own created.
    expect(beside.code, beside.said).toBe(3);
    expect(beside.result.skipped ?? []).toEqual([]);
    expect(world.org.all('Contact').map((row) => row['Id'])).toContain(byHand);
    expect(named('Account', 'claim').map((row) => row['Id'])).toContain(account?.['Id']);
    expect(named('Account', 'claim')).toHaveLength(3);
    const { state } = await stateOf();
    expect(state?.resources['claims-beside']?.status).toBe('applied');
    expect(state?.resources['followers']?.status).toBe('applied');

    // Applied again, it leaves the same, and writes nothing more.
    const again = await apply();
    expect(again.code, again.said).toBe(3);
    expect(named('Account', 'claim')).toHaveLength(3);
    expect(world.org.all('Contact').map((row) => row['Id'])).toContain(byHand);
  });

  it('takes back the seed a file gave its name before it loads the frozen resource that took it, which destroy then takes back', async () => {
    writeFile({
      version: 1,
      name: ENV,
      resources: {
        claims: {
          kind: 'seed',
          seed: 1,
          objects: [
            {
              object: 'Account',
              count: 3,
              fields: [
                {
                  fieldApiName: 'Name',
                  ruleType: 'static',
                  config: { staticValue: 'SFENV seeded' },
                },
              ],
            },
          ],
        },
      },
    });
    expect((await apply()).code).toBe(0);
    expect(named('Account', 'seeded')).toHaveLength(3);
    writeFile(file());

    const applied = await apply();

    expect(applied.code, applied.said).toBe(0);
    // A reload purges the loads before it alone: the seed's accounts were
    // left beside the dataset's, and destroy said all of it was taken back.
    expect(named('Account', 'seeded')).toEqual([]);
    expect(named('Account', 'claim')).toHaveLength(2);
    expect(applied.result.plan.actions.find((a) => a.resource === 'claims')?.why).toContain(
      'its kind changed from seed to frozen',
    );
    const destroyed = await run(['destroy', '--org', 'TGT', '--yes', '--json']);
    expect(destroyed.code, destroyed.said).toBe(0);
    expect(world.records('Account')).toEqual([]);
  });

  it('stops at the removal of a seed whose records were changed since, saying why and the way that loads the frozen resource', async () => {
    writeFile({
      version: 1,
      name: ENV,
      resources: {
        claims: {
          kind: 'seed',
          seed: 1,
          objects: [
            {
              object: 'Account',
              count: 3,
              fields: [
                {
                  fieldApiName: 'Name',
                  ruleType: 'static',
                  config: { staticValue: 'SFENV seeded' },
                },
              ],
            },
          ],
        },
      },
    });
    expect((await apply()).code).toBe(0);
    const [account] = named('Account', 'seeded');
    const colleague = '005000000000009AAA';
    world.org.edit(
      'Account',
      String(account?.['Id']),
      { Name: 'SFENV seeded, renamed' },
      colleague,
    );
    writeFile(file());

    const applied = await apply();

    expect(applied.code).toBe(3);
    const why = applied.result.skipped?.find((skip) => skip.resource === 'claims')?.why;
    expect(why).toContain(
      'its removal left records of its former kind, seed, in the org (Account: 1 changed since ' +
        'the run, kept): its new kind runs once none is left',
    );
    expect(why).toContain('destroy --include-changed');
    expect(named('Account', 'claim')).toEqual([]);

    const destroyed = await run([
      'destroy',
      '--org',
      'TGT',
      '--yes',
      '--include-changed',
      '--json',
    ]);
    expect(destroyed.code, destroyed.said).toBe(0);
    const again = await apply();
    expect(again.code, again.said).toBe(0);
    expect(named('Account', 'seeded')).toEqual([]);
    expect(named('Account', 'claim')).toHaveLength(2);
  });

  it('stops at the removal of a seed the org refused a record of, sending to that refusal and never to the option that deletes none of it, and loads the frozen resource once it is settled', async () => {
    writeFile({
      version: 1,
      name: ENV,
      resources: {
        claims: {
          kind: 'seed',
          seed: 1,
          objects: [
            {
              object: 'Account',
              count: 3,
              fields: [
                {
                  fieldApiName: 'Name',
                  ruleType: 'static',
                  config: { staticValue: 'SFENV seeded' },
                },
              ],
            },
          ],
        },
      },
    });
    expect((await apply()).code).toBe(0);
    const refused = String(named('Account', 'seeded')[0]?.['Id']);
    world.org.refuse.set(refused, 'FIELD_CUSTOM_VALIDATION_EXCEPTION: locked by finance');
    writeFile(file());

    const applied = await apply();

    expect(applied.code).toBe(3);
    const why = applied.result.skipped?.find((skip) => skip.resource === 'claims')?.why;
    expect(why).toContain(
      'its removal left records of its former kind, seed, in the org (Account:',
    );
    expect(why).toContain('locked by finance');
    expect(why).toContain(
      ': its new kind runs once none is left. The org refused to delete them, or what they go ' +
        `with, or could not say what hangs from them, and ${commandOf('env')} destroy ` +
        '--include-changed deletes none of those: settle what it said of them, then apply again, ' +
        'which deletes them first',
    );
    expect(named('Account', 'claim')).toEqual([]);

    // The option deletes none of it, and the way it is sent to works.
    const destroyed = await run([
      'destroy',
      '--org',
      'TGT',
      '--yes',
      '--include-changed',
      '--json',
    ]);
    expect(destroyed.code).toBe(3);
    expect(named('Account', 'seeded')).toHaveLength(1);
    world.org.refuse.clear();
    const again = await apply();
    expect(again.code, again.said).toBe(0);
    expect(named('Account', 'seeded')).toEqual([]);
    expect(named('Account', 'claim')).toHaveLength(2);
  });

  it('takes it back with destroy, the drawing resource first: the org holds none of it after, the state every resource destroyed', async () => {
    await apply();

    const destroyed = await run(['destroy', '--org', 'TGT', '--yes', '--json']);

    expect(destroyed.code, destroyed.said).toBe(0);
    const result = envRunResultSchema.parse(destroyed.answer);
    expect(result.steps.map((step) => [step.resource, step.phase, step.exitCode])).toEqual([
      ['followers', 'remove', 0],
      ['claims', 'remove', 0],
    ]);
    expect(world.records('Account')).toEqual([]);
    expect(world.records('Contact')).toEqual([]);
    const removal = linesOf('sandforge-frozen').find(
      (args) => args[0] === 'remove' && !args.includes('--preview'),
    );
    const { store, state } = await stateOf();
    expect(removal?.[removal.indexOf('--config') + 1]).toBe(
      store.fileOf(ORG_ID, ENV, 'templates/claims.1.json'),
    );
    expect(Object.values(state?.resources ?? {}).map((resource) => resource.status)).toEqual([
      'destroyed',
      'destroyed',
    ]);
  });

  it('takes up a sweep that left records: destroy --sweep runs it alone, and the run stays partial until it took all it was to', async () => {
    await apply();
    /** What `remove --sweep` answered, each time. */
    const answers: Array<{ posted: Array<{ type: string; payload?: { code?: string } }> }> = [];
    let refused = true;
    /** The org refuses what the sweep was to take: the script ends 3, as its answer says. */
    const sweepRefused: CommandRunner = async (script, args, signal) => {
      const ran = await world.runner(script, args, signal);
      if (script !== 'sandforge-frozen' || !args.includes('--sweep')) return ran;
      answers.push(JSON.parse(ran.stdout) as (typeof answers)[number]);
      return refused ? { ...ran, code: 3 } : ran;
    };
    const destroy = () =>
      run(['destroy', '--org', 'TGT', '--sweep', '--yes', '--json'], { runner: sweepRefused });
    const claims = async () => (await stateOf()).state?.resources['claims'];

    expect((await destroy()).code).toBe(3);
    expect(world.records('Account')).toEqual([]);
    expect((await claims())?.status).toBe('partial');

    expect((await destroy()).code).toBe(3);
    expect((await claims())?.status).toBe('partial');
    expect((await claims())?.runs.map((each) => each.takenBack)).toEqual([undefined]);
    // The script swept: it did not answer that the load's records were gone.
    expect(answers.at(-1)?.posted.flatMap((message) => message.payload?.code ?? [])).toEqual([]);
    expect(answers.at(-1)?.posted.map((message) => message.type)).toContain(
      'frozen:remove:response',
    );

    refused = false;
    expect((await destroy()).code).toBe(0);
    expect((await claims())?.status).toBe('destroyed');
    expect((await claims())?.runs.map((each) => each.takenBack)).toEqual([true]);
  });

  describe('while the org runs automation as the records of the load go', () => {
    /** A trigger on the accounts the load created, as the org's automation reads. */
    const FIRING = {
      objectsRead: ['Account', 'Contact'],
      objects: [
        {
          objectApiName: 'Account',
          flows: [],
          triggers: [{ name: 'AccountCleanup', events: ['beforeDelete'] }],
        },
      ],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 1,
    } as unknown as ForgeTargetAutomation;

    it('blocks a destroy, what fires named, and the load’s records stay', async () => {
      await apply();
      world.automation = FIRING;

      const destroyed = await run(['destroy', '--org', 'TGT', '--yes', '--json']);

      expect(destroyed.code).toBe(1);
      const result = envRunResultSchema.parse(destroyed.answer);
      expect(result.refusal).toContain('claims: a removal of its runs would be refused now:');
      expect(result.refusal).toContain('AccountCleanup');
      expect(result.refusal).toContain('--accept-automation');
      expect(named('Account', 'claim')).toHaveLength(2);
    });

    it('gives its refusal, with --json, the code the removal is refused with, beside its words', async () => {
      // Live, the refusal of a destroy was a sentence alone: its code,
      // AUTOMATION_NOT_ACCEPTED, was only in the removal's line on stderr.
      await apply();
      world.automation = FIRING;

      const destroyed = await run(['destroy', '--org', 'TGT', '--yes', '--json']);

      expect(destroyed.code).toBe(1);
      const result = envRunResultSchema.parse(destroyed.answer);
      expect(result.refusalCodes).toEqual(['AUTOMATION_NOT_ACCEPTED']);
      expect(result.plan.refusalCodes).toEqual(['AUTOMATION_NOT_ACCEPTED']);
      expect(result.plan.actions.find((each) => each.resource === 'claims')).toMatchObject({
        action: 'blocked',
        refusalCodes: ['AUTOMATION_NOT_ACCEPTED'],
      });
      expect(typeof result.refusal).toBe('string');
    });

    it('takes it back once the line accepts it, handing the acceptance to the load’s removal', async () => {
      await apply();
      world.automation = FIRING;

      const destroyed = await run([
        'destroy',
        '--org',
        'TGT',
        '--accept-automation',
        '--yes',
        '--json',
      ]);

      expect(destroyed.code, destroyed.said).toBe(0);
      expect(world.records('Account')).toEqual([]);
      const removal = linesOf('sandforge-frozen').find(
        (args) => args[0] === 'remove' && !args.includes('--preview'),
      );
      expect(removal).toContain('--accept-automation');
    });

    it('takes it back once the file accepts it on the resource, and warns of nothing', async () => {
      const accepted = file();
      writeFile({
        ...accepted,
        resources: {
          ...accepted.resources,
          claims: { ...accepted.resources.claims, accept: { automation: true } },
        },
      });
      await apply();
      world.automation = FIRING;

      const destroyed = await run(['destroy', '--org', 'TGT', '--yes', '--json']);

      expect(destroyed.code, destroyed.said).toBe(0);
      expect(destroyed.said).not.toContain('takes no acceptance');
      expect(world.records('Account')).toEqual([]);
    });

    /** The file with `claims` accepting what the org runs as its records go. */
    const accepting = (document: ReturnType<typeof file>): ReturnType<typeof file> => ({
      ...document,
      resources: {
        ...document.resources,
        claims: {
          ...document.resources.claims,
          accept: { automation: true },
        } as ReturnType<typeof file>['resources']['claims'],
      },
    });

    /** The dataset frozen again: the next apply reloads it, its purge deleting the load before. */
    const refreeze = async (
      keep: (document: ReturnType<typeof file>) => ReturnType<typeof file> = (same) => same,
    ): Promise<void> => {
      vi.setSystemTime(Date.now() + 120_000);
      const refrozen = await freezeDataset(join(dir, 'datasets', 'claims-2'), {
        accounts: 3,
        perAccount: 1,
        mark: 'claim',
        version: '1.1.0',
      });
      process.env['SANDFORGE_CLAIMS_DATASET'] = refrozen;
      writeFile(keep(file({}, { version: '1.1.0', digest: await frozenDatasetDigest(refrozen) })));
    };

    it('blocks a replace, what its purge fires named: a reload deletes as a removal does', async () => {
      await apply();
      world.automation = FIRING;
      await refreeze();

      const { plan: planned } = await plan();

      const claims = planned.actions.find((each) => each.resource === 'claims');
      expect(claims?.action).toBe('blocked');
      expect(claims?.refusal).toContain('AccountCleanup');
      expect(claims?.refusal).toContain('--accept-automation');
      const applied = await apply();
      expect(applied.code).toBe(1);
      expect(named('Account', 'claim')).toHaveLength(2);
    });

    it('replaces it once the line accepts it, handing the acceptance to its dry run and its reload', async () => {
      await apply();
      world.automation = FIRING;
      await refreeze();
      const from = world.calls.length;

      const applied = await apply('--accept-automation');

      expect(applied.code, applied.said).toBe(0);
      expect(named('Account', 'claim')).toHaveLength(3);
      const reloads = world.calls
        .slice(from)
        .filter((call) => call.script === 'sandforge-frozen' && call.args.includes('--reload'));
      expect(reloads).toHaveLength(2);
      for (const call of reloads) expect(call.args).toContain('--accept-automation');
    });

    it('replaces it once the file accepts it on the resource', async () => {
      await apply();
      world.automation = FIRING;
      await refreeze(accepting);

      const applied = await apply();

      expect(applied.code, applied.said).toBe(0);
      expect(named('Account', 'claim')).toHaveLength(3);
    });

    it('lets a first load by what fires only as records go, and hands it the acceptance it was given', async () => {
      world.automation = FIRING;

      const applied = await apply('--accept-automation');

      expect(applied.code, applied.said).toBe(0);
      const loads = linesOf('sandforge-frozen').filter((args) => args[0] === 'load');
      expect(loads.length).toBeGreaterThan(0);
      for (const load of loads) expect(load).toContain('--accept-automation');
    });

    it('blocks a first load while a trigger runs as its accounts go in, unless accepted', async () => {
      // A load ran what fires on its inserts unasked: only its verification
      // saw a flow that deleted each record the second it went in.
      world.automation = {
        ...FIRING,
        objects: [
          {
            objectApiName: 'Account',
            flows: [],
            triggers: [{ name: 'AccountStamp', events: ['beforeInsert'] }],
          },
        ],
      } as unknown as ForgeTargetAutomation;

      const { plan: planned } = await plan();
      const claims = planned.actions.find((each) => each.resource === 'claims');
      expect(claims?.action).toBe('blocked');
      expect(claims?.refusal).toContain('AccountStamp');
      expect(claims?.refusal).toContain('--accept-automation');
      expect((await apply()).code).toBe(1);
      expect(named('Account', 'claim')).toEqual([]);

      const applied = await apply('--accept-automation');
      expect(applied.code, applied.said).toBe(0);
      expect(named('Account', 'claim')).toHaveLength(2);
    });
  });
});

describe('a frozen resource in a sandbox the editor marks Staging', () => {
  it('is blocked, as its page refuses a load there, whatever the line accepts; one loaded before the mark is taken back once it is accepted', async () => {
    world = new EnvWorld({
      organizationId: ORG_ID,
      sandbox: true,
      tick: () => vi.setSystemTime(Date.now() + 30_000),
    });
    writeFile(file({ targets: { kinds: ['sandbox'], sandboxes: [ORG_ID] } }));
    expect((await apply('--accept-no-state')).code).toBe(0);
    await keepStagingMark(ORG_ID, true);

    const refused = await run(['destroy', '--org', 'TGT', '--yes', '--json']);
    expect(refused.code).toBe(1);
    expect(refused.answer).toMatchObject({ refusalCodes: ['STAGING_UNCONFIRMED'] });
    expect(named('Account', 'claim')).toHaveLength(2);

    const gone = await run(['destroy', '--org', 'TGT', '--yes', '--json', '--accept-staging']);
    expect(gone.code, gone.said).toBe(0);
    expect(named('Account', 'claim')).toEqual([]);
    expect(linesOf('sandforge-frozen').at(-1)).toEqual(
      expect.arrayContaining(['remove', '--yes', '--accept-staging']),
    );

    const again = await apply('--accept-staging');
    expect(again.code).toBe(1);
    expect(again.result.refusalCodes).toEqual(['STAGING_ORG']);
    expect(named('Account', 'claim')).toEqual([]);
  });
});
