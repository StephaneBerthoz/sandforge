import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  PREBUILT_SEED_TEMPLATES,
  envInitResultSchema,
  envPlanSchema,
  envRefusalAnswerSchema,
  envRunResultSchema,
  envStateListSchema,
  envValidationSchema,
} from '@sandforge/shared';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({ loadOrg: vi.fn(), makeConn: vi.fn() }));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(),
}));
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));

import { loadOrg } from './sfSession.js';
import { commandOf, typedWord } from './invocation.js';
import { sfDisplayFailure } from './sfFailure.js';
import { acquireEnvLock } from './env/envLock.js';
import { noteStorageSaid, noteStorageWritten } from '../src/modules/forge/storageWritten.js';
import { MEMORY_ORG_USER, orgStamp } from '../src/test/memoryRemovalOrg.js';
import type { CommandRunner } from './scriptRunner.js';
import { EnvWorld, type EnvWorldOptions } from './testing/envWorld.js';
import {
  envRelayOf,
  envStepRunner,
  main,
  parseArgs,
  relayedRunner,
  type EnvCliDeps,
} from './sandforge-env.js';

/*
 * The command line, on the memory org: each verb run as a terminal or a CI
 * step runs it, its scripts `sandforge-seed`'s own `main` in this process.
 * Every `--json` answer is read with the contract's own schema.
 */

const ORG_ID = '00D000000000009EAA';
const OTHER_ORG = '00D000000000008AAA';
const T0 = Date.parse('2026-10-25T09:00:00.000Z');
/** The template a first file names. */
const CRM_STARTER = PREBUILT_SEED_TEMPLATES.find((t) => t.id === 'prebuilt-crm-starter');

/** The file of two resources: accounts, then contacts drawn from them. */
function file(over: Record<string, unknown> = {}): Record<string, unknown> {
  const named = (field: string, value: string) => [
    { fieldApiName: field, ruleType: 'static', config: { staticValue: value } },
  ];
  return {
    version: 1,
    name: 'case-flow',
    resources: {
      accounts: {
        kind: 'seed',
        seed: 1,
        objects: [{ object: 'Account', count: 2, fields: named('Name', 'SFENV account') }],
      },
      contacts: {
        kind: 'seed',
        seed: 2,
        dependsOn: ['accounts'],
        objects: [{ object: 'Contact', count: 2, fields: named('LastName', 'SFENV contact') }],
        relations: [
          {
            lookup: 'Contact.AccountId',
            parents: { object: 'Account', existing: { where: "Name = 'SFENV account'", limit: 2 } },
            distribution: { mode: 'perParent', count: 1 },
          },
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

/** A Developer Edition org in memory, unless a test makes it another. */
function worldOf(options: EnvWorldOptions = {}): EnvWorld {
  world = new EnvWorld({
    organizationId: ORG_ID,
    sandbox: false,
    edition: 'Developer Edition',
    tick: () => vi.setSystemTime(Date.now() + 30_000),
    ...options,
  });
  return world;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  dir = mkdtempSync(join(tmpdir(), 'sandforge-env-cli-'));
  project = join(dir, 'project');
  mkdirSync(join(project, '.git'), { recursive: true });
  fileOf = join(project, 'sandforge.yaml');
  writeFileSync(fileOf, JSON.stringify(file(), null, 2));
  journalDir = join(dir, 'journal');
  locksDir = join(dir, 'locks');
  journalBefore = process.env['SANDFORGE_JOURNAL_DIR'];
  process.env['SANDFORGE_JOURNAL_DIR'] = journalDir;
  worldOf();
  vi.mocked(loadOrg).mockClear();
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
  vi.unstubAllEnvs();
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

describe('the command line', () => {
  it('prints its help, which runs it as every script is run', async () => {
    const { code } = await run(['--help']);

    expect(code).toBe(0);
    const help = stdout.join('');
    expect(help).toMatch(/^sandforge env — apply a sandforge\.yaml to an org/);
    expect(help).toContain(
      'pnpm exec tsx packages/extension/cli/sandforge-env.ts <command> [--file <sandforge.yaml>] --org <alias>',
    );
  });

  it.each([
    [['deploy', '--org', 'TGT'], '"deploy" is not a command of sandforge env'],
    [[], 'Name the command first'],
    [['plan', '--org', 'TGT', '--dry-run'], '"--dry-run" is not a flag this command reads'],
    [['apply', '--org', 'TGT', '--yes=true'], '"--yes=true" is not read'],
    [['apply', '--org', 'TGT', '--sweep'], '"--sweep" is not a flag this command reads'],
    [['plan'], 'plan needs --org'],
    [['init', '--org', 'TGT', '--yes'], '"--yes" is not a flag this command reads'],
    [['plan', '--org', 'TGT', '--alias', 'uat'], '--alias wants <role>=<alias>'],
    [['plan', '--org', 'A', '--org', 'B'], '--org is given twice'],
    [['apply', '--org', 'TGT', '--quick'], '"--quick" is not a flag this command reads'],
    [
      ['plan', '--org', 'TGT', '--quick', '--fail-on-drift'],
      '--fail-on-drift compares with the org, which a quick plan does not read: leave --quick out',
    ],
  ])('refuses %j, exit 2, before any org is reached', async (args, said) => {
    const { code, answer } = await run(args);

    expect(code).toBe(2);
    expect(answer).toBeUndefined();
    expect(stderr.join('')).toContain(said);
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('reads the file next to it by default, and the one --file names', () => {
    // Resolved as the platform resolves it: under a drive on Windows.
    expect(parseArgs(['node', 'x', 'validate'], '/work').file).toBe(
      resolve('/work', 'sandforge.yaml'),
    );
    expect(parseArgs(['node', 'x', 'validate', '--file', 'env/a.yaml'], '/work').file).toBe(
      resolve('/work', 'env/a.yaml'),
    );
  });
});

describe('init', () => {
  const COMMAND = commandOf('env');
  const FIRST = [
    'version: 1',
    'name: demo-data',
    'resources:',
    '  crm:',
    '    kind: seed',
    '    template: prebuilt-crm-starter',
    '',
  ].join('\n');

  it('writes the first file of a folder, which validate then accepts, reaching no org, and gives the line that plans it', async () => {
    rmSync(fileOf);

    const { code, said } = await run(['init', '--json']);

    expect(code).toBe(0);
    expect(readFileSync(fileOf, 'utf8')).toBe(FIRST);
    expect(envInitResultSchema.parse(JSON.parse(stdout.join('')))).toEqual({
      file: fileOf,
      env: 'demo-data',
      resource: 'crm',
      template: 'prebuilt-crm-starter',
      next: `${COMMAND} plan --org <alias>`,
    });
    expect(said).toContain(`next, writing nothing: ${COMMAND} plan --org <alias>\n`);
    expect((await run(['validate'])).code).toBe(0);
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('lists the sandbox --org names, whose plan then goes through, the template and the file as given', async () => {
    worldOf({ sandbox: true });
    const named = join(project, 'env', 'sales cloud.yaml');
    mkdirSync(join(project, 'env'));

    const made = await run([
      ...['init', '--org', 'SBX', '--template', 'prebuilt-sales-cloud-starter'],
      ...['--file', named, '--json'],
    ]);

    expect(made.code).toBe(0);
    expect(readFileSync(named, 'utf8')).toBe(
      'version: 1\nname: demo-data\ntargets:\n  kinds: [scratch, developer, sandbox]\n' +
        `  sandboxes:\n    - ${ORG_ID}\nresources:\n  sales-cloud:\n    kind: seed\n` +
        '    template: prebuilt-sales-cloud-starter\n',
    );
    const result = envInitResultSchema.parse(made.answer);
    expect(result.org).toEqual({ alias: 'SBX', kind: 'sandbox' });
    expect(result.next).toBe(`${COMMAND} plan --file ${typedWord(named)} --org SBX`);
    // The plan is refused for neither its kind nor its listing.
    const planned = await run(['plan', '--quick', '--org', 'SBX', '--file', named, '--json']);
    expect(planned.code).toBe(0);
    expect(envPlanSchema.parse(planned.answer).org.kind).toBe('sandbox');
    // What an apply would write, the file and the state are enough to say.
    const changes = ['plan', '--quick', '--fail-on-change', '--org', 'SBX', '--file', named];
    expect((await run([...changes, '--json'])).code).toBe(3);
  });

  it('refuses a production org with no file left behind, and an org sf does not know', async () => {
    rmSync(fileOf);
    worldOf({ sandbox: false, edition: 'Enterprise Edition' });
    const production = await run(['init', '--org', 'PROD', '--json']);
    expect(production.code).toBe(1);
    const { refusal } = envRefusalAnswerSchema.parse(production.answer);
    expect(refusal.code).toBe('PRODUCTION');
    expect(refusal.message).toContain('PROD is a production org');

    vi.mocked(loadOrg).mockRejectedValueOnce(new Error('No authorization found for GONE'));
    const gone = await run(['init', '--org', 'GONE', '--json']);
    expect(gone.code).toBe(1);
    expect(envRefusalAnswerSchema.parse(gone.answer).refusal.code).toBe('NOT_CONNECTED');
    expect(existsSync(fileOf)).toBe(false);
  });

  it('never writes over a file, and reaches no org to say so', async () => {
    const before = readFileSync(fileOf, 'utf8');

    const { code, answer } = await run(['init', '--org', 'DEV', '--json']);

    expect(code).toBe(2);
    expect(envRefusalAnswerSchema.parse(answer).refusal).toMatchObject({ code: 'FILE_EXISTS' });
    expect(readFileSync(fileOf, 'utf8')).toBe(before);
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('says to create the folder --file names when it is not there, before any org is reached, and writes the file once it is', async () => {
    worldOf({ sandbox: true });
    const folder = join(project, 'not made yet');
    const line = ['init', '--org', 'SBX', '--file', join(folder, 'sandforge.yaml'), '--json'];

    const { code, answer } = await run(line);

    expect(code).toBe(2);
    const { refusal } = envRefusalAnswerSchema.parse(answer);
    expect(refusal.code).toBe('FILE_UNWRITTEN');
    expect(refusal.message).toContain(`its folder ${folder} is not there. Create the folder`);
    expect(refusal.message).not.toContain('ENOENT');
    expect(loadOrg).not.toHaveBeenCalled();
    // The way out it names works.
    mkdirSync(folder);
    expect((await run(line)).code).toBe(0);
  });

  it('refuses a template Seed does not ship before anything is written, exit 2', async () => {
    rmSync(fileOf);

    const { code } = await run(['init', '--template', 'crm']);

    expect(code).toBe(2);
    expect(stderr.join('')).toContain('--template crm names no built-in Seed template');
    expect(existsSync(fileOf)).toBe(false);
  });

  it.each([
    ['validate', ''],
    ['plan', ' --org DEV'],
    ['apply', ' --org DEV'],
  ])(
    'is named by %s in a folder with no sandforge.yaml, in place of a file error of Node’s',
    async (command, org) => {
      rmSync(fileOf);

      const { code, answer } = await run([command, ...org.split(' ').slice(1), '--json']);

      expect(code).toBe(2);
      const { refusal } = envRefusalAnswerSchema.parse(answer);
      expect(refusal).toEqual({
        code: 'FILE_UNREAD',
        message:
          `There is no sandforge.yaml in ${project}. To read one from another folder, name it ` +
          `with --file. To write a first one there: ${COMMAND} init${org}`,
      });
      // The way out it names works.
      expect((await run(['init', ...org.split(' ').slice(1)])).code).toBe(0);
      expect((await run(['validate'])).code).toBe(0);
    },
  );

  it('is named with the org and the file of the line, so that a sandbox is listed in the file and the plan then goes through', async () => {
    worldOf({ sandbox: true, template: CRM_STARTER });
    const named = join(project, 'test data.yaml');
    const plan = ['plan', '--org', 'My SBX', '--file', named, '--json'];

    const { code, answer } = await run(plan);

    expect(code).toBe(2);
    expect(envRefusalAnswerSchema.parse(answer).refusal.message).toBe(
      `There is no file ${named}. To write a first one there: ` +
        `${COMMAND} init --file ${typedWord(named)} --org ${typedWord('My SBX')}`,
    );
    expect((await run(['init', '--file', named, '--org', 'My SBX'])).code).toBe(0);
    const planned = await run(plan);
    expect(planned.code).toBe(0);
    expect(envPlanSchema.parse(planned.answer).org).toMatchObject({
      alias: 'My SBX',
      kind: 'sandbox',
    });
  });

  it('is not offered by a destroy, which takes back what an applied file made', async () => {
    rmSync(fileOf);

    const { answer } = await run(['destroy', '--org', 'DEV', '--yes', '--json']);

    const { refusal } = envRefusalAnswerSchema.parse(answer);
    expect(refusal.message).toMatch(/^There is no sandforge\.yaml in .* name it with --file\.$/);
  });
});

describe('a command that stops', () => {
  it('names the code of what refuses it on its line, as every command does, in text as with --json', async () => {
    worldOf({ sandbox: false, edition: 'Enterprise Edition' });

    const { code } = await run(['plan', '--org', 'PROD']);

    expect(code).toBe(1);
    expect(stderr.join('')).toMatch(/^refused \(PRODUCTION\): PROD is a production org /m);

    rmSync(fileOf);
    await run(['validate']);
    expect(stderr.join('')).toContain('refused (FILE_UNREAD): There is no sandforge.yaml in ');
  });

  it('says a word not given, and a fault, as they are: neither refuses anything', async () => {
    worldOf({ template: CRM_STARTER });
    const declined = await run(['apply', '--org', 'TGT'], { ask: async () => 'no' });
    expect(declined.code).toBe(1);
    expect(declined.said).toMatch(/^Nothing was written\.$/m);
    expect(declined.said).not.toContain('refused (DECLINED)');

    const faulty = await run(['apply', '--org', 'TGT'], {
      ask: async () => {
        throw new Error('the terminal closed');
      },
    });
    expect(faulty.code).toBe(1);
    expect(faulty.said).toMatch(/^the terminal closed$/m);
  });

  it('says a plan stopped by a signal as a stop, which nothing refused, exit 130', async () => {
    worldOf({ template: CRM_STARTER });

    const stopped = await run(['plan', '--org', 'TGT', '--json'], {
      onStop: (hear) => {
        hear('SIGINT');
        return () => undefined;
      },
    });

    expect(stopped.code).toBe(130);
    expect(stopped.said).toMatch(/^stopped by SIGINT while planning: nothing was written$/m);
    expect(stopped.said).not.toContain('refused (');
    expect(stopped.answer).toMatchObject({ refused: { code: 'STOPPED' } });
  });
});

describe('validate', () => {
  it('checks the file offline and answers what it would apply, in order, its variables named', async () => {
    writeFileSync(
      fileOf,
      [
        '# the data the Case-flow tests need',
        'version: 1',
        'name: case-flow',
        'orgs:',
        '  uat: { alias: { env: SFENV_UNSET_ALIAS } }',
        'resources:',
        '  assets:',
        '    kind: seed',
        '    objects:',
        '      - object: Asset',
        '        count: 3',
        '        fields:',
        '          - { fieldApiName: Name, ruleType: static, config: { staticValue: SFENV } }',
        '',
      ].join('\n'),
    );

    const { code, answer } = await run(['validate', '--json']);

    expect(code).toBe(0);
    expect(envValidationSchema.parse(answer)).toEqual({
      file: fileOf,
      valid: true,
      env: 'case-flow',
      resources: [
        { name: 'assets', kind: 'seed', dependsOn: [], objects: [{ object: 'Asset', count: 3 }] },
      ],
      variables: [{ name: 'SFENV_UNSET_ALIAS', role: 'uat', set: false }],
      issues: [],
      warnings: [],
    });
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('refuses a file that does not validate, each issue where it stands, exit 2', async () => {
    const bad = file();
    (
      (bad.resources as Record<string, { objects: Array<{ count: number }> }>)['accounts']
        ?.objects[0] as { count: number }
    ).count = 0;
    writeFileSync(fileOf, JSON.stringify(bad));

    const { code, answer } = await run(['validate', '--json']);

    expect(code).toBe(2);
    const read = envValidationSchema.parse(answer);
    expect(read.valid).toBe(false);
    expect(read.issues[0]).toMatchObject({
      path: 'resources.accounts.objects[0].count',
      resource: 'accounts',
    });
  });

  it('validates the checkpoint settings, which apply takes, without a warning', async () => {
    writeFileSync(
      fileOf,
      JSON.stringify(file({ checkpoint: { before: true, after: 'baseline' } })),
    );

    const { code, answer } = await run(['validate', '--json']);

    expect(code).toBe(0);
    expect(envValidationSchema.parse(answer).warnings).toEqual([]);
    expect(world.calls).toEqual([]);
  });
});

describe('the data storage a plan says the org has left', () => {
  it('takes off what a run from this machine wrote to it minutes before, which its limits have not counted', async () => {
    worldOf();
    // 1,536 accounts, 3 MB: `/limits` still says the 5 MB it said before them.
    noteStorageSaid(ORG_ID, 5);
    vi.setSystemTime(Date.now() + 60_000);
    noteStorageWritten(ORG_ID, { Account: 1_536 });
    vi.setSystemTime(Date.now() + 60_000);

    const { answer, said } = await run(['plan', '--org', 'DEV', '--json']);

    expect(said).toMatch(
      /data storage: about [\d.]+ MB, 5 MB left \(about 3 MB of it taken by what a run from this machine wrote to DEV in the last \d minute\(s\), which Salesforce has not counted yet\)/,
    );
    const { storage } = envPlanSchema.parse(answer).gates;
    expect(storage.left).toBe(1.5 * 1_048_576);
    expect(storage.said).toMatchObject({ remainingMB: 5, maxMB: 5, uncountedWrites: { mb: 3 } });
  });
});

describe('plan, apply, plan again, destroy', () => {
  it('goes through an environment’s life on a scratch org, each answer read with its schema', async () => {
    worldOf({ sandbox: true, scratch: true });

    // A plan: two to create, and a word that no state is kept for this org.
    const planned = await run(['plan', '--org', 'TGT', '--json']);
    expect(planned.code).toBe(0);
    const plan = envPlanSchema.parse(planned.answer);
    expect(plan.org).toEqual({
      organizationId: ORG_ID,
      kind: 'scratch',
      alias: 'TGT',
      host: 'example.my.salesforce.com',
    });
    expect(plan.actions.map((a) => [a.resource, a.action])).toEqual([
      ['accounts', 'create'],
      ['contacts', 'create'],
    ]);
    expect(plan.warnings?.[0]).toContain('this machine keeps no state of case-flow on TGT');
    expect((await run(['plan', '--org', 'TGT', '--fail-on-change'])).code).toBe(3);

    // Applied, then nothing pending.
    const applied = await run(['apply', '--org', 'TGT', '--yes', '--json']);
    expect(applied.code).toBe(0);
    const result = envRunResultSchema.parse(applied.answer);
    expect(result.status).toBe('success');
    expect(result.steps.map((s) => [s.resource, s.status])).toEqual([
      ['accounts', 'applied'],
      ['contacts', 'applied'],
    ]);
    expect(world.records('Contact')).toHaveLength(2);
    expect((await run(['plan', '--org', 'TGT', '--fail-on-change'])).code).toBe(0);
    expect((await run(['plan', '--org', 'TGT', '--fail-on-drift'])).code).toBe(0);

    // The state, listed without the org.
    const listed = await run(['state', '--json']);
    const states = envStateListSchema.parse(listed.answer);
    expect(states.states).toEqual([
      expect.objectContaining({
        env: 'case-flow',
        organizationId: ORG_ID,
        alias: 'TGT',
        kind: 'scratch',
        resources: { accounts: 'applied', contacts: 'applied' },
        expiresAt: expect.any(String),
      }),
    ]);
    const other = await run(['state', '--org', 'OTHER', '--json']);
    expect(envStateListSchema.parse(other.answer).states).toEqual([]);
    // The store keeps the state of another org, which "no state kept in" hid.
    expect(other.said).toContain('no state of OTHER is kept in ');
    expect(other.said).toContain(
      `, which keeps 1 other state: "${commandOf('env')} state" lists it.`,
    );
    expect(other.said).not.toContain('no state kept in');

    // Drift: a record gone since.
    const [contact] = world.records('Contact');
    world.org.trash('Contact', String(contact?.['Id']));
    expect((await run(['plan', '--org', 'TGT', '--fail-on-drift'])).code).toBe(3);

    // Destroyed: everything taken back, the state kept with each resource destroyed.
    const destroyed = await run(['destroy', '--org', 'TGT', '--yes', '--json']);
    expect(destroyed.code).toBe(0);
    envRunResultSchema.parse(destroyed.answer);
    expect(world.records('Account')).toEqual([]);
    expect(
      envStateListSchema
        .parse((await run(['state', '--json'])).answer)
        .states.map((entry) => entry.resources),
    ).toEqual([{ accounts: 'destroyed', contacts: 'destroyed' }]);
  });

  it('relays how a removal would end to who asks for a destroy, and not to who asks for a plan', async () => {
    worldOf({ sandbox: true, scratch: true });
    expect((await run(['apply', '--org', 'TGT', '--yes'])).code).toBe(0);
    const [contact] = world.records('Contact');
    world.org.edit(
      'Contact',
      String(contact?.['Id']),
      { LastName: 'Theirs' },
      '005000000000003AAA',
    );
    let relayed: string[] = [];
    /** The world's runner, its scripts' lines relayed as the environment asks. */
    const runner: CommandRunner = async (script, args, signal, told) => {
      const ran = await world.runner(script, args, signal, told);
      const lines = ran.stderr.split('\n').flatMap((line) => told?.relayLine?.(line) ?? []);
      if (args.includes('--preview')) relayed.push(...lines);
      return ran;
    };
    const ENDS = expect.stringMatching(/^a removal now would end partial.*Contact: 1 kept/);

    const planned = await run(['plan', '--org', 'TGT'], { runner });

    expect(planned.code).toBe(0);
    // Its preview was read, its other lines relayed, and the plan says the change itself.
    expect(relayed.join('\n')).toContain('Contact');
    expect(relayed).not.toContainEqual(ENDS);
    expect(stdout.join('')).toContain('1 changed');

    relayed = [];
    await run(['destroy', '--org', 'TGT', '--yes'], { runner });
    expect(relayed).toContainEqual(ENDS);
  });

  it('offers no --replace of a drifted seed its org would refuse to take back, and names the way out, which works', async () => {
    worldOf({ sandbox: true, scratch: true });
    await run(['apply', '--org', 'TGT', '--yes']);
    const [contact] = world.records('Contact');
    world.org.trash('Contact', String(contact?.['Id']));
    world.automation = {
      objectsRead: ['Account', 'Contact'],
      objects: [
        {
          objectApiName: 'Contact',
          flows: [],
          triggers: [{ name: 'ContactGuard', events: ['beforeDelete'] }],
        },
      ],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 0,
      requests: 1,
    } as unknown as typeof world.automation;

    const planned = await run(['plan', '--org', 'TGT', '--fail-on-drift']);

    expect(planned.code).toBe(3);
    const said = stdout.join('');
    expect(said).toContain('Contact 1 gone. Left as they are, the other resources applied all');
    expect(said).toMatch(/replacing it would be refused now: .*ContactGuard.*--accept-automation/);
    expect(said).toContain(
      'env apply with --replace contacts would be refused now (AUTOMATION_NOT_ACCEPTED): do ' +
        'first what its line above names.',
    );
    expect(said).not.toContain('To apply it again');
    expect(said).not.toContain('--replace-drifted');

    const again = ['--org', 'TGT', '--replace', 'contacts', '--yes'];
    expect((await run(['apply', ...again])).code).toBe(1);
    expect((await run(['apply', ...again, '--accept-automation'])).code).toBe(0);
    expect(world.records('Contact')).toHaveLength(2);
  });

  it('reads no run a removal took back whole: plan, apply and destroy preview the current runs alone', async () => {
    // Each plan previewed every run a replace had taken back, a script
    // started and the org read for each: on a resource replaced at every
    // merge, one more each time, on every plan, apply and destroy.
    worldOf({ sandbox: true, scratch: true });
    await run(['apply', '--org', 'TGT', '--yes', '--json']);
    await run(['apply', '--org', 'TGT', '--yes', '--replace', 'accounts', '--json']);
    await run(['apply', '--org', 'TGT', '--yes', '--replace', 'accounts', '--json']);
    const previewed = (from: number) =>
      world.calls
        .slice(from)
        .filter((call) => call.args.includes('--preview'))
        .map((call) =>
          /runs[\\/](\w+)[\\/](\d+)\.summary\.json$/.exec(call.args[1] ?? '')?.slice(1),
        );
    let from = world.calls.length;

    const planned = await run(['plan', '--org', 'TGT', '--fail-on-change', '--json']);

    expect(planned.code).toBe(0);
    expect(envPlanSchema.parse(planned.answer).actions.map((a) => a.action)).toEqual([
      'keep',
      'keep',
    ]);
    expect(previewed(from)).toEqual([
      ['contacts', '3'],
      ['accounts', '3'],
    ]);
    from = world.calls.length;
    expect((await run(['apply', '--org', 'TGT', '--yes', '--json'])).code).toBe(0);
    expect(previewed(from)).toHaveLength(2);
    from = world.calls.length;
    expect((await run(['destroy', '--org', 'TGT', '--yes', '--json'])).code).toBe(0);
    expect(previewed(from)).toHaveLength(2);
    expect(world.records('Account')).toEqual([]);
  });

  it('leaves a record brought back by hand after a destroy: the next apply creates its own beside it, and no destroy takes it', async () => {
    worldOf({ sandbox: true, scratch: true });
    await run(['apply', '--org', 'TGT', '--yes', '--json']);
    const id = String(world.records('Account')[0]?.['Id']);
    expect((await run(['destroy', '--org', 'TGT', '--yes', '--json'])).code).toBe(0);
    expect(world.records('Account')).toEqual([]);

    await world.org.undelete([id]);
    const planned = envPlanSchema
      .parse((await run(['plan', '--org', 'TGT', '--json'])).answer)
      .actions.find((action) => action.resource === 'accounts');
    expect(planned).toMatchObject({ action: 'create', objects: [{ wouldCreate: 2 }] });
    expect((await run(['apply', '--org', 'TGT', '--yes', '--json'])).code).toBe(0);
    expect(world.records('Account')).toHaveLength(3);
    expect((await run(['destroy', '--org', 'TGT', '--yes', '--json'])).code).toBe(0);

    expect(world.records('Account').map((row) => row['Id'])).toEqual([id]);
  });

  it('prints the plan and each step without --json, nothing on stdout but what it says', async () => {
    worldOf({ sandbox: true, scratch: true });

    const { code } = await run(['apply', '--org', 'TGT', '--yes']);

    expect(code).toBe(0);
    const said = stdout.join('');
    expect(said).toContain(`plan of case-flow on TGT (scratch, ${ORG_ID})`);
    expect(said).toContain('  create   accounts  Account 2 to write');
    expect(said).toContain('  accounts run 1: exit 0, applied  Account 2 created');
    expect(said).toMatch(/apply: success; state serial \d+/);
  });
});

describe('an apply whose files are in a home folder kept in git', () => {
  it('says so once for every script it runs, on stderr and under notes, until the line it gives is added', async () => {
    worldOf({ sandbox: true, scratch: true });
    const home = realpathSync(dir);
    mkdirSync(join(home, '.git'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    const line = ['apply', '--org', 'TGT', '--yes', '--json'];

    const applied = await run(line);
    const { notes } = envRunResultSchema.parse(applied.answer);
    expect(notes).toEqual([
      expect.stringContaining(`Add /journal/ to ${join(home, '.gitignore')}`),
    ]);
    expect(applied.said.split('git may commit')).toHaveLength(2);

    // Nothing to do, nothing kept: nothing to say.
    expect(envRunResultSchema.parse((await run(line)).answer)).not.toHaveProperty('notes');
  });
});

describe('destroy --sweep', () => {
  /** What the target runs as the sweep deletes, as a removal's preview with its sweep says it. */
  const SWEEP_AUTOMATION =
    'TGT runs automation on the records this removal deletes: Task: Apex trigger TaskGuard ' +
    '(before delete). Nothing was deleted. Add --accept-automation to delete all the same.';

  it('previews each run with its sweep, and stops before its first delete on what fires on what the sweep would take', async () => {
    worldOf({ sandbox: true, scratch: true });
    expect((await run(['apply', '--org', 'TGT', '--yes'])).code).toBe(0);
    const previews: string[][] = [];
    // The seed's preview, asked with the sweep, reads what it would take and
    // what fires on it: here a trigger on the tasks it would delete.
    const sweeping: EnvCliDeps['runner'] = async (script, args, signal) => {
      const ran = await world.runner(
        script,
        args.filter((arg) => arg !== '--sweep'),
        signal,
      );
      if (!args.includes('--preview')) return ran;
      previews.push([...args]);
      if (!args.includes('--sweep')) return ran;
      const answer = JSON.parse(ran.stdout) as { refusals: string[] };
      return {
        ...ran,
        stdout: JSON.stringify({ ...answer, refusals: [...answer.refusals, SWEEP_AUTOMATION] }),
      };
    };

    const destroyed = await run(['destroy', '--org', 'TGT', '--sweep', '--yes', '--json'], {
      runner: sweeping,
    });

    expect(destroyed.code).toBe(1);
    expect(previews).toHaveLength(2);
    for (const line of previews) expect(line).toContain('--sweep');
    expect(destroyed.said).toContain('Task: Apex trigger TaskGuard (before delete)');
    // Nothing taken back: the destroy stopped at its plan, not part way.
    expect(world.records('Account')).toHaveLength(2);
    expect(world.records('Contact')).toHaveLength(2);
  });

  describe('of an org whose flow opens a follow-up on each contact written', () => {
    /** The follow-ups the org holds, by Id. */
    const followUps = () => world.records('Follow_Up__c').map((record) => record['Id']);
    /** What a destroy's step says its sweep did, of the resource named. */
    const sweptBy = (answer: unknown, resource: string): unknown =>
      envRunResultSchema.parse(answer).steps.find((step) => step.resource === resource)?.answer;
    let opened: unknown[];

    beforeEach(async () => {
      worldOf({ sandbox: true, scratch: true, opensFollowUps: true });
      expect((await run(['apply', '--org', 'TGT', '--yes'])).code).toBe(0);
      opened = followUps();
      expect(opened).toHaveLength(2);
      // In the same minutes, the same user opened one on a contact of its own.
      const [other] = world.copyIn('Contact', [{ LastName: 'Someone else' }]);
      world.org.add(
        'Follow_Up__c',
        { Id: 'a0FBYHAND000001AAA', Contact__c: other, CreatedById: MEMORY_ORG_USER },
        orgStamp(Date.now()),
      );
    });

    it('takes them with --sweep, and leaves the one the same user opened on another contact, said as left', async () => {
      const destroyed = await run(['destroy', '--org', 'TGT', '--sweep', '--yes', '--json']);

      expect(destroyed.code).toBe(0);
      expect(world.org.deletes.find((sent) => sent.objectApiName === 'Follow_Up__c')?.ids).toEqual(
        opened,
      );
      expect(followUps()).toEqual(['a0FBYHAND000001AAA']);
      expect(sweptBy(destroyed.answer, 'contacts')).toMatchObject({
        result: {
          sweep: {
            status: 'success',
            objects: [{ objectApiName: 'Follow_Up__c', found: 2, deleted: 2 }],
            unread: [],
            left: [{ class: 'untied', objects: [{ objectApiName: 'Follow_Up__c', count: 1 }] }],
          },
        },
      });
    });

    it('leaves them in the org without --sweep, the contacts gone', async () => {
      const destroyed = await run(['destroy', '--org', 'TGT', '--yes', '--json']);

      expect(destroyed.code).toBe(0);
      expect(world.records('Contact')).toHaveLength(1);
      expect(followUps()).toEqual([...opened, 'a0FBYHAND000001AAA']);
      expect(sweptBy(destroyed.answer, 'contacts')).not.toHaveProperty('result.sweep');
    });
  });

  it('gives a destroy its seed removal refused, with --json, the code of that refusal beside its words', async () => {
    worldOf({ sandbox: true, scratch: true });
    expect((await run(['apply', '--org', 'TGT', '--yes'])).code).toBe(0);
    world.automation = {
      objectsRead: ['Account', 'Contact'],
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

    const destroyed = await run(['destroy', '--org', 'TGT', '--yes', '--json']);

    expect(destroyed.code).toBe(1);
    const result = envRunResultSchema.parse(destroyed.answer);
    expect(result.refusal).toContain('AccountGuard');
    expect(result.refusalCodes).toEqual(['AUTOMATION_NOT_ACCEPTED']);
    expect(world.records('Account')).toHaveLength(2);
  });

  it('ends the plan of a refused destroy on what refuses the destroy, not an apply', async () => {
    // Live, a destroy refused for a flow before a delete printed its plan,
    // then "an apply now would be refused: acct: a removal of its runs would
    // be refused now: …", of an apply nobody asked for.
    worldOf({ sandbox: true, scratch: true });
    expect((await run(['apply', '--org', 'TGT', '--yes'])).code).toBe(0);
    world.automation = {
      objectsRead: ['Account', 'Contact'],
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

    const destroyed = await run(['destroy', '--org', 'TGT', '--yes']);

    expect(destroyed.code).toBe(1);
    const said = stdout.join('');
    expect(said).toMatch(
      /^a destroy now would be refused \(AUTOMATION_NOT_ACCEPTED\): accounts: a removal of its runs would be refused now: /m,
    );
    expect(`${said}${destroyed.said}`).not.toContain('an apply now would be refused');
  });

  it('tells each script it runs that its lines are relayed, so that what a removal says takes what it kept is what this reader can run', async () => {
    // A removal said "(--sweep-untied takes them)", relayed as it was: a
    // flag this command refuses, exit 2.
    const inherited = process.execArgv;
    process.execArgv = ['--import', 'tsx'];
    try {
      const run = envStepRunner({
        scriptPath: () => join(__dirname, 'testing', 'stopProbe.ts'),
      });
      const ran = await run('sandforge-seed', ['exit'], new AbortController().signal);

      expect(JSON.parse(ran.stdout)).toMatchObject({ relayedBy: 'sandforge env' });
    } finally {
      process.execArgv = inherited;
    }
  }, 180_000);

  it('relays the lines of each script it runs with a count in place of each record Id, as its note and its attestation hold none', async () => {
    // An apply relayed the dry run's preview of a masking, five contact Ids
    // in it, into a CI job's log.
    const inherited = process.execArgv;
    process.execArgv = ['--import', 'tsx'];
    let relayed = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
      relayed += String(chunk);
      return true;
    }) as typeof process.stderr.write);
    try {
      const run = envStepRunner({
        scriptPath: () => join(__dirname, 'testing', 'stopProbe.ts'),
      });
      const ran = await run(
        'sandforge-dataops',
        [
          'say',
          '      003xx0000000001AAA: FirstName "Nico", Email (empty)',
          'refused: 003xx0000000002, 003xx0000000003AAB; 003xx0000000004',
          'Contact.HasOptedOutOfEmail, Contact.OtherPostalCode, Contact.EmailBouncedReason kept',
        ],
        new AbortController().signal,
      );

      expect(ran.code).toBe(0);
      expect(relayed).toBe(
        '      [1 record Id]: FirstName "Nico", Email (empty)\n' +
          'refused: [3 record Ids]\n' +
          'Contact.HasOptedOutOfEmail, Contact.OtherPostalCode, Contact.EmailBouncedReason kept\n',
      );
    } finally {
      process.execArgv = inherited;
      vi.restoreAllMocks();
    }
  }, 180_000);

  it('tells each script it runs, when the MCP server relays this command, that the server’s reader reads its lines through this command', async () => {
    // Relayed by env_destroy, which takes no sweep, a removal told this
    // command relayed it said "--sweep takes them first": a flag of this
    // command's own line, which no tool of the server gives. Told the server
    // alone, it offered the mute, which env_destroy does not take.
    const inherited = process.execArgv;
    process.execArgv = ['--import', 'tsx'];
    vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge mcp');
    try {
      const run = envStepRunner({
        scriptPath: () => join(__dirname, 'testing', 'stopProbe.ts'),
      });
      const ran = await run('sandforge-clone', ['exit'], new AbortController().signal);

      expect(JSON.parse(ran.stdout)).toMatchObject({
        relayedBy: 'sandforge env, relayed by sandforge mcp',
      });
    } finally {
      process.execArgv = inherited;
      vi.unstubAllEnvs();
    }
  }, 180_000);

  it('tells a runner it is given in place of its own, as it tells a script it spawns, the command that relays the script’s lines, and puts the variable back after', async () => {
    // The tests' runner runs each script in this process: told nothing, the
    // scripts said what they say unrelayed, words this command's reader
    // never reads.
    vi.stubEnv('SANDFORGE_RELAYED_BY', 'before');
    const seen: Array<string | undefined> = [];
    try {
      const run = relayedRunner(async () => {
        seen.push(process.env['SANDFORGE_RELAYED_BY']);
        return { code: 0, stdout: '', stderr: '' };
      }, 'sandforge env apply');

      await run('sandforge-seed', [], new AbortController().signal);

      expect(seen).toEqual(['sandforge env apply']);
      expect(process.env['SANDFORGE_RELAYED_BY']).toBe('before');
    } finally {
      vi.unstubAllEnvs();
    }
    const runs: string[] = [];
    worldOf({ sandbox: true, scratch: true });
    const told: EnvCliDeps['runner'] = async (script, args, signal) => {
      runs.push(process.env['SANDFORGE_RELAYED_BY'] ?? '');
      return world.runner(script, args, signal);
    };
    expect((await run(['apply', '--org', 'TGT', '--yes'], { runner: told })).code).toBe(0);
    expect((await run(['destroy', '--org', 'TGT', '--yes'], { runner: told })).code).toBe(0);
    expect(new Set(runs)).toEqual(new Set(['sandforge env apply', 'sandforge env']));
  });

  it('names to the scripts it runs the command they run under: a destroy takes their sweep, an apply and a plan do not', () => {
    // An apply's replace told the same as a destroy, its removal said
    // "--sweep takes them first", a flag of the destroy alone.
    expect(envRelayOf('destroy', undefined)).toBe('sandforge env');
    expect(envRelayOf('apply', undefined)).toBe('sandforge env apply');
    expect(envRelayOf('plan', '')).toBe('sandforge env plan');
    expect(envRelayOf('destroy', 'sandforge mcp')).toBe('sandforge env, relayed by sandforge mcp');
  });

  it('keeps what came late and what is tied to nothing: --sweep-late and --sweep-untied are no flags of it', async () => {
    for (const flag of ['--sweep-late', '--sweep-untied']) {
      const { code } = await run(['destroy', '--org', 'TGT', '--sweep', flag]);

      expect(code).toBe(2);
      expect(stderr.join('')).toContain(`"${flag}" is not a flag this command reads`);
    }
    expect(loadOrg).not.toHaveBeenCalled();
  });
});

describe('asking before it writes', () => {
  beforeEach(() => {
    worldOf({ sandbox: true, scratch: true });
  });

  it('stops at the question with no terminal and no --yes, exit 2, having written nothing', async () => {
    const stdin = process.stdin as NodeJS.ReadStream & { isTTY?: boolean };
    const tty = stdin.isTTY;
    stdin.isTTY = false as never;
    try {
      const { code } = await run(['apply', '--org', 'TGT']);

      expect(code).toBe(2);
      expect(stderr.join('')).toContain('no terminal to answer: give --yes');
      expect(world.records('Account')).toEqual([]);
      expect(existsSync(join(journalDir, 'env', ORG_ID))).toBe(false);
    } finally {
      stdin.isTTY = tty as never;
    }
  });

  it('writes nothing when the alias typed is not the org’s, exit 1', async () => {
    const asked: string[] = [];

    const { code, answer } = await run(['apply', '--org', 'TGT', '--json'], {
      ask: async (question) => {
        asked.push(question);
        return 'tgt';
      },
    });

    expect(code).toBe(1);
    expect(asked).toEqual(['Type TGT to apply case-flow to it as planned:']);
    expect(envRefusalAnswerSchema.parse(answer).refusal).toEqual({
      code: 'DECLINED',
      message: 'Nothing was written.',
    });
    expect(world.records('Account')).toEqual([]);
  });

  it('refuses an org sf does not know in sf’s words, before any question, a username as an alias', async () => {
    // A username is what sf takes for an org with no alias, and what the MCP
    // server hands on: it reaches sf as --org gives it. An org sf does not
    // know said "admin@example.com could not be reached: Command failed: …".
    const unknown = Object.assign(new Error('Command failed: sf org display'), {
      status: 1,
      stdout: JSON.stringify({
        status: 1,
        name: 'NamedOrgNotFoundError',
        message: 'No authorization information found for admin@example.com.',
      }),
    });
    vi.mocked(loadOrg).mockImplementation(async (alias) => {
      throw sfDisplayFailure(alias, unknown);
    });
    const asked: string[] = [];

    const { code, answer } = await run(['apply', '--org', 'admin@example.com', '--json'], {
      ask: async (question) => {
        asked.push(question);
        return 'admin@example.com';
      },
    });

    expect(code).toBe(1);
    expect(asked).toEqual([]);
    expect(vi.mocked(loadOrg)).toHaveBeenCalledWith('admin@example.com');
    expect(envRefusalAnswerSchema.parse(answer).refusal).toEqual({
      code: 'NOT_CONNECTED',
      message:
        'sf does not know admin@example.com: "sf alias list" names the aliases it knows; "sf org ' +
        'login web --alias admin@example.com" adds it, with "--instance-url ' +
        'https://test.salesforce.com" added for a sandbox or a scratch org (in a CI job, "sf org ' +
        'login jwt" or "sf org login sfdx-url"). "pnpm exec tsx packages/extension/cli/sandforge.ts doctor" ' +
        'checks the Salesforce CLI and lists the orgs it holds. Nothing was read from ' +
        'admin@example.com.',
    });
    expect(world.records('Account')).toEqual([]);
  });

  it('applies once the alias is typed, and asks nothing when there is nothing to do', async () => {
    const asked: string[] = [];
    const ask = async (question: string) => {
      asked.push(question);
      return 'TGT';
    };

    expect((await run(['apply', '--org', 'TGT'], { ask })).code).toBe(0);
    expect((await run(['apply', '--org', 'TGT'], { ask })).code).toBe(0);

    expect(asked).toHaveLength(1);
    expect(world.records('Account')).toHaveLength(2);
  });

  it('asks before a destroy, naming what --include-changed takes', async () => {
    await run(['apply', '--org', 'TGT', '--yes']);
    const asked: string[] = [];

    const { code } = await run(['destroy', '--org', 'TGT', '--include-changed'], {
      ask: async (question) => {
        asked.push(question);
        return 'no';
      },
    });

    expect(code).toBe(1);
    expect(asked[0]).toBe(
      'Type TGT to delete case-flow from it, the records changed since included — on a ' +
        'shared org, others’ work:',
    );
    expect(world.records('Account')).toHaveLength(2);
  });
});

describe('the guards, as the command line meets them', () => {
  /** Run a plan, expecting a refusal by its code, and nothing read of the org by a script. */
  async function refused(args: string[], code: string, exit = 1): Promise<string> {
    const { code: got, answer } = await run([...args, '--json']);
    expect(got).toBe(exit);
    const read = envRefusalAnswerSchema.parse(answer);
    expect(read.refusal.code).toBe(code);
    expect(world.calls).toEqual([]);
    return read.refusal.message;
  }

  it('refuses a production org, read live, with no flag to lift it', async () => {
    worldOf({ sandbox: false, edition: 'Enterprise Edition', scratch: true });

    const message = await refused(
      ['apply', '--org', 'PROD', '--yes', '--accept-no-state'],
      'PRODUCTION',
    );

    expect(message).toContain('PROD is a production org');
  });

  it('refuses a sandbox the file neither allows nor lists once, with the targets to paste, which then let it through to a first apply asked on a terminal, and the line of a new file that holds them', async () => {
    worldOf({ sandbox: true });
    const message = await refused(['plan', '--org', 'SBX'], 'KIND');
    expect(message).toContain(
      'This machine keeps no state of case-flow on SBX: its first apply asks you to type SBX',
    );
    const block = message.split('\n\n')[1] ?? '';
    // The memory org answers on no sandbox's host: listed by its Organization Id.
    expect(block).toBe(
      `targets:\n  kinds: [scratch, developer, sandbox]\n  sandboxes:\n    - ${ORG_ID}`,
    );

    // The other way: the line it gives writes a new file that holds them.
    const words = / init (.+) <new file>\n/.exec(message)?.[1]?.split(' ') ?? [];
    const made = join(project, 'new.yaml');
    expect((await run(['init', ...words, made])).code).toBe(0);
    expect(readFileSync(made, 'utf8')).toContain(`\n${block}\n`);

    // Pasted as the refusal says, above the file's resources.
    writeFileSync(
      fileOf,
      [
        'version: 1',
        'name: case-flow',
        block,
        `resources: ${JSON.stringify(file()['resources'])}`,
      ].join('\n'),
    );
    const asked: string[] = [];
    const applied = await run(['apply', '--org', 'SBX'], {
      ask: async (question) => {
        asked.push(question);
        return 'SBX';
      },
    });
    expect(applied.code).toBe(0);
    expect(asked[0]).toMatch(/^No earlier apply of case-flow to SBX is known on this machine/);
    expect(world.records('Account')).toHaveLength(2);
  });

  it('refuses a sandbox the file does not allow, and one it allows but does not list', async () => {
    worldOf({ sandbox: true });
    expect(await refused(['plan', '--org', 'SBX'], 'KIND')).toContain('SBX is a sandbox');

    writeFileSync(
      fileOf,
      JSON.stringify(
        file({ targets: { kinds: ['sandbox'], sandboxes: [OTHER_ORG.slice(0, 15)] } }),
      ),
    );
    expect(await refused(['plan', '--org', 'SBX'], 'NOT_LISTED')).toMatch(
      /SBX is a sandbox, and its Organization Id \w{18} is not listed under targets\.sandboxes/,
    );

    writeFileSync(
      fileOf,
      JSON.stringify(file({ targets: { kinds: ['sandbox'], sandboxes: [ORG_ID] } })),
    );
    const allowed = await run(['plan', '--org', 'SBX', '--json', '--quick']);
    expect(allowed.code).toBe(0);
    expect(envPlanSchema.parse(allowed.answer).org.kind).toBe('sandbox');
  });

  it('refuses a protected org whatever else the file says', async () => {
    worldOf({ sandbox: true, scratch: true });
    writeFileSync(fileOf, JSON.stringify(file({ targets: { protect: [ORG_ID] } })));

    await refused(['plan', '--org', 'TGT'], 'PROTECTED');
  });

  it('refuses a state filed under another org, and one that does not read', async () => {
    worldOf({ sandbox: true, scratch: true });
    await run(['apply', '--org', 'TGT', '--yes']);
    const folder = join(journalDir, 'env', ORG_ID, 'case-flow');
    const state = JSON.parse(readFileSync(join(folder, 'state.json'), 'utf8')) as {
      org: { organizationId: string };
    };
    state.org.organizationId = OTHER_ORG;
    writeFileSync(join(folder, 'state.json'), JSON.stringify(state));
    world.calls.length = 0;

    await refused(['plan', '--org', 'TGT'], 'OTHER_ORG');

    writeFileSync(join(folder, 'state.json'), '{ "half": ');
    await refused(['plan', '--org', 'TGT'], 'STATE_DAMAGED');
  });

  it('refuses to apply to a Developer Edition org it keeps no state of without --accept-no-state, and plans it saying so', async () => {
    worldOf();

    const planned = await run(['plan', '--org', 'DEV', '--json', '--quick']);
    expect(planned.code).toBe(0);
    expect(envPlanSchema.parse(planned.answer).refusal).toContain(
      'This machine keeps no state of case-flow on DEV',
    );

    const applied = await run(['apply', '--org', 'DEV', '--yes', '--json']);
    expect(applied.code).toBe(1);
    expect(envRunResultSchema.parse(applied.answer).refusal).toContain('--accept-no-state');
    expect(world.records('Account')).toEqual([]);

    const accepted = await run(['apply', '--org', 'DEV', '--yes', '--accept-no-state']);
    expect(accepted.code).toBe(0);
    expect(world.records('Account')).toHaveLength(2);
  });

  describe('a first apply to a Developer Edition org on a terminal', () => {
    const FIRST =
      'No earlier apply of case-flow to DEV is known on this machine: if one ran elsewhere, its ' +
      'records would be created twice. Type DEV to apply case-flow to it as planned:';

    /** A terminal that answers `typed` to every question, and keeps them. */
    const terminal = (typed: string) => {
      const asked: string[] = [];
      return {
        asked,
        ask: async (question: string) => {
          asked.push(question);
          return typed;
        },
      };
    };

    it('applies once the alias is typed at a question that says no earlier apply is known, and asks it no more', async () => {
      worldOf();
      const { asked, ask } = terminal('DEV');

      const applied = await run(['apply', '--org', 'DEV'], { ask });

      expect(applied.code).toBe(0);
      expect(asked).toEqual([FIRST]);
      expect(world.records('Account')).toHaveLength(2);
      // The question carries it: no longer said on a line of its own above.
      expect(stdout.join('')).not.toContain('keeps no state of case-flow');
      // The state it kept is the next apply's: nothing to write, nothing asked.
      expect((await run(['apply', '--org', 'DEV'], { ask })).code).toBe(0);
      expect(asked).toEqual([FIRST]);
      expect(world.records('Account')).toHaveLength(2);
    });

    it('is what its plan on a terminal ends on: that it asks the alias, then the line to type, which goes', async () => {
      worldOf();
      const { ask } = terminal('DEV');

      expect((await run(['plan', '--org', 'DEV'], { ask })).code).toBe(0);

      const said = stdout.join('');
      expect(said).not.toMatch(/refused|keeps no state/);
      const end = said.slice(said.indexOf('Plan: nothing was written'));
      expect(end).toBe(
        'Plan: nothing was written to DEV.\n' +
          'No earlier apply of case-flow to DEV is known on this machine: the first one asks ' +
          'you to type DEV before it writes.\n' +
          `To run it:\n  ${commandOf('env')} apply --org DEV\n` +
          'In CI, the first time only, add --yes --accept-no-state.\n',
      );
      // What it gives to type goes, and what it adds for CI does, on another machine.
      expect((await run(['apply', '--org', 'DEV'], { ask })).code).toBe(0);
      rmSync(journalDir, { recursive: true });
      worldOf();
      expect((await run(['apply', '--org', 'DEV', '--yes', '--accept-no-state'])).code).toBe(0);
    });

    it('is refused by its plan where the apply would ask nothing: no terminal, --json, or a plan kept with --out', async () => {
      worldOf();
      const { ask } = terminal('DEV');
      const REFUSED = 'an apply now would be refused (NO_STATE): This machine keeps no state';

      // No `ask`, and no terminal under the tests: a job's log.
      await run(['plan', '--org', 'DEV']);
      expect(stdout.join('')).toContain(REFUSED);
      await run(['plan', '--org', 'DEV', '--out', join(dir, 'kept.json')], { ask });
      expect(stdout.join('')).toContain(REFUSED);
      const { answer, said } = await run(['plan', '--org', 'DEV', '--json'], { ask });
      expect(envPlanSchema.parse(answer).refusalCodes).toEqual(['NO_STATE']);
      expect(said).toContain(REFUSED);
    });

    it('has its plan name what else refuses it, which the missing state hid', async () => {
      worldOf({ limits: { DataStorageMB: { Max: 5, Remaining: 0 } } });
      const { ask } = terminal('DEV');

      await run(['plan', '--org', 'DEV'], { ask });

      expect(stdout.join('')).toContain('an apply now would be refused (ENV_STORAGE_EXCEEDED): ');
      expect(stdout.join('')).toMatch(
        /said above: SEED_STORAGE_EXCEEDED, ENV_STORAGE_EXCEEDED\.\n$/,
      );
      expect(stdout.join('')).not.toContain('To run it');
    });

    it('writes nothing when the alias typed is not the org’s, exit 1', async () => {
      worldOf();
      const { asked, ask } = terminal('dev');

      const applied = await run(['apply', '--org', 'DEV'], { ask });

      expect(applied.code).toBe(1);
      expect(asked).toEqual([FIRST]);
      expect(stdout.join('')).toContain('Nothing was written: the alias typed is not the org’s.');
      expect(world.records('Account')).toEqual([]);
      expect(existsSync(join(journalDir, 'env', ORG_ID))).toBe(false);
    });

    it('still refuses it where no question is asked: --yes, --json, or no terminal', async () => {
      worldOf();
      const { asked, ask } = terminal('DEV');

      const withYes = await run(['apply', '--org', 'DEV', '--yes', '--json'], { ask });
      expect(withYes.code).toBe(1);
      expect(envRunResultSchema.parse(withYes.answer).refusalCodes).toEqual(['NO_STATE']);

      const withJson = await run(['apply', '--org', 'DEV', '--json'], { ask });
      expect(withJson.code).toBe(1);
      expect(envRunResultSchema.parse(withJson.answer).refusalCodes).toEqual(['NO_STATE']);
      expect(asked).toEqual([]);

      const stdin = process.stdin as NodeJS.ReadStream & { isTTY?: boolean };
      const tty = stdin.isTTY;
      stdin.isTTY = false as never;
      try {
        const piped = await run(['apply', '--org', 'DEV']);
        expect(piped.code).toBe(1);
        expect(stdout.join('')).toContain('refused (NO_STATE)');
      } finally {
        stdin.isTTY = tty as never;
      }
      expect(world.records('Account')).toEqual([]);

      // The way out the refusal names, with --yes: the flag.
      const refused = envRunResultSchema.parse(withYes.answer).refusal ?? '';
      expect(refused).toContain('on a terminal, apply asks you to type the alias');
      expect(refused).toContain('with --yes, it takes --accept-no-state');
      expect((await run(['apply', '--org', 'DEV', '--yes', '--accept-no-state'])).code).toBe(0);
      expect(world.records('Account')).toHaveLength(2);
    });

    it('still refuses it under --yes alone on a terminal, as a runner with a pseudo-terminal has one: nothing asked, no record written', async () => {
      worldOf();
      const { asked, ask } = terminal('DEV');

      const applied = await run(['apply', '--org', 'DEV', '--yes'], { ask });

      expect(applied.code).toBe(1);
      expect(stdout.join('')).toContain('refused (NO_STATE): This machine keeps no state');
      expect(asked).toEqual([]);
      expect(world.records('Account')).toEqual([]);
      expect(existsSync(join(journalDir, 'env', ORG_ID))).toBe(false);
    });

    it('still refuses it, the alias asked for nothing, where the journal directory keeps runs of the environment: state recover rebuilds its state', async () => {
      worldOf();
      expect((await run(['apply', '--org', 'DEV', '--yes', '--accept-no-state'])).code).toBe(0);
      rmSync(join(journalDir, 'env', ORG_ID, 'case-flow', 'state.json'));
      const { asked, ask } = terminal('DEV');

      const again = await run(['apply', '--org', 'DEV'], { ask });

      expect(again.code).toBe(1);
      expect(asked).toEqual([]);
      expect(stdout.join('')).toContain('state recover rebuilds the state from them');
      expect(stdout.join('')).not.toContain('on a terminal, apply asks you');
      expect(world.records('Account')).toHaveLength(2);
    });

    // A folder's mode stops neither Windows nor root from listing it.
    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'still refuses it, the alias asked for nothing, where the folder of its runs cannot be listed, which it names: runs there are not known to be none',
      async () => {
        worldOf();
        expect((await run(['apply', '--org', 'DEV', '--yes', '--accept-no-state'])).code).toBe(0);
        const folder = join(journalDir, 'env', ORG_ID, 'case-flow');
        rmSync(join(folder, 'state.json'));
        const { asked, ask } = terminal('DEV');
        const unlisted = join(folder, 'runs');
        chmodSync(unlisted, 0o300);
        try {
          const planned = await run(['plan', '--org', 'DEV', '--json', '--quick']);
          expect(envPlanSchema.parse(planned.answer).refusalCodes).toEqual(['NO_STATE']);

          const again = await run(['apply', '--org', 'DEV'], { ask });
          expect(again.code).toBe(1);
          expect(asked).toEqual([]);
          expect(stdout.join('')).toContain(
            `whether it keeps runs of case-flow on DEV is not known: ${unlisted} cannot be read (EACCES)`,
          );
          expect(world.records('Account')).toHaveLength(2);

          // Nor does a destroy say that no run of it is kept.
          const destroyed = await run(['destroy', '--org', 'DEV', '--yes', '--json']);
          expect(destroyed.code).toBe(1);
          expect(envRunResultSchema.parse(destroyed.answer)).toMatchObject({
            status: 'failure',
            refusalCodes: ['NO_STATE'],
            refusal: expect.stringContaining(`${unlisted} cannot be read (EACCES)`),
          });
        } finally {
          chmodSync(unlisted, 0o700);
        }
        // Readable again, the runs are found, and the way on is theirs.
        expect((await run(['apply', '--org', 'DEV'], { ask })).code).toBe(1);
        expect(stdout.join('')).toContain('state recover rebuilds the state from them');
      },
    );
  });

  it('applies again to a Developer Edition org a destroy took everything back from, without --accept-no-state', async () => {
    // Deleted with its last record, the state left the next apply refused as
    // if a cache had been lost: a pipeline that destroys after each run gave
    // the flag every time, and the refusal kept nothing apart.
    worldOf();
    expect((await run(['apply', '--org', 'DEV', '--yes', '--accept-no-state'])).code).toBe(0);
    expect((await run(['destroy', '--org', 'DEV', '--yes'])).code).toBe(0);
    expect(world.records('Account')).toEqual([]);

    const again = await run(['apply', '--org', 'DEV', '--yes', '--json']);

    expect(again.code).toBe(0);
    expect(world.records('Account')).toHaveLength(2);
  });

  it('refuses every verb but validate with the journal directory inside the file’s repository, exit 2, before reaching the org', async () => {
    const inside = join(project, '.sandforge');

    const { code, answer } = await run(['plan', '--org', 'TGT', '--json'], { journalDir: inside });

    expect(code).toBe(2);
    expect(envRefusalAnswerSchema.parse(answer).refusal).toMatchObject({
      code: 'STORE_IN_REPOSITORY',
      message: expect.stringContaining('is inside the repository'),
    });
    expect(loadOrg).not.toHaveBeenCalled();
    expect((await run(['validate'], { journalDir: inside })).code).toBe(0);
  });

  it('refuses an apply while another holds the org on this machine, and warns a plan of it', async () => {
    worldOf({ sandbox: true, scratch: true });
    const held = acquireEnvLock(locksDir, ORG_ID, {
      operation: 'apply',
      env: 'case-flow',
      alias: 'TGT',
    });
    if (!('lock' in held)) throw new Error('not taken');
    try {
      const planned = await run(['plan', '--org', 'TGT', '--json']);
      expect(envPlanSchema.parse(planned.answer).warnings).toContainEqual(
        expect.stringContaining('an apply of case-flow to TGT is under way on this machine'),
      );

      const applied = await run(['apply', '--org', 'TGT', '--yes', '--json']);
      expect(applied.code).toBe(1);
      expect(envRunResultSchema.parse(applied.answer).refusal).toContain('is under way');
      expect(world.records('Account')).toEqual([]);
    } finally {
      held.lock.release();
    }
  });

  it('refuses a variable the file reads and the job does not set, naming it, exit 2', async () => {
    writeFileSync(
      fileOf,
      JSON.stringify(file({ orgs: { uat: { alias: { env: 'SFENV_UNSET_ALIAS' } } } })),
    );

    const { code, answer } = await run(['plan', '--org', 'TGT', '--json']);

    expect(code).toBe(2);
    const read = envRefusalAnswerSchema.parse(answer);
    expect(read.refusal.code).toBe('INVALID_FILE');
    expect(read.refusal.issues?.[0]?.message).toContain(
      'the variable SFENV_UNSET_ALIAS is not set',
    );
    expect(loadOrg).not.toHaveBeenCalled();

    const given = await run(['plan', '--org', 'TGT', '--alias', 'uat=UAT', '--quick', '--json']);
    expect(given.code).toBe(0);
  });

  it('refuses --replace naming no resource of the file, exit 2', async () => {
    const { code, answer } = await run(['apply', '--org', 'TGT', '--replace', 'cases', '--json']);

    expect(code).toBe(2);
    expect(envRefusalAnswerSchema.parse(answer).refusal.message).toBe(
      '--replace cases names no resource of the file: it has accounts, contacts.',
    );
  });
});
