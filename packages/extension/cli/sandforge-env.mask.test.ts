import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import {
  envOutputSchema,
  envPlanSchema,
  envRefusalAnswerSchema,
  envRunResultSchema,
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
vi.mock('../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

import { runResultLines } from './env/envApply.js';
import { OUTPUT_MASK_DESTROYED_WHY, OUTPUT_MASK_WHY } from './env/envOutput.js';
import { openEnvStore } from './env/envState.js';
import { typedWord } from './invocation.js';
import { verificationPastBoundLine } from './maskingRequests.js';
import type { CommandRunner } from './scriptRunner.js';
import { refusedLine } from './runRefused.js';
import { missingFieldLine } from './sandforge-dataops.js';
import { main, type EnvCliDeps } from './sandforge-env.js';
import { DEVELOPER_LIMITS, EnvWorld, type EnvWorldOptions } from './testing/envWorld.js';
import { MEMORY_ORG_USER } from '../src/test/memoryRemovalOrg.js';

/*
 * Mask resources on the command line, on the memory org: each verb run as a
 * terminal or a CI step runs it, its masking `sandforge-dataops`'s own `main`
 * in this process, through the DataOps panel's own handler, which counts,
 * takes its snapshot of and writes over the records a sandbox copied from
 * production holds. Every `--json` answer is read with the contract's own
 * schema; what is masked is read in the org, never taken from what a script
 * said.
 */

const ORG_ID = '00D000000000009MAA';
const T0 = Date.parse('2026-10-25T09:00:00.000Z');
const ENV = 'uat-masked';

let dir: string;
let project: string;
let journalDir: string;
let locksDir: string;
let journalBefore: string | undefined;
let world: EnvWorld;
let stdout: string[];
let stderr: string[];
let exitCode: number | undefined;
/** The contacts copied in from production, by id, and the one of the org's own. */
let copied: string[];
let own: string;

/** The rules a set holds by default: the email made up again, the phone masked. */
const RULES = [
  { fieldPattern: 'Contact.Email', ruleType: 'fake' },
  { fieldPattern: 'Contact.Phone', ruleType: 'mask', config: { maskKeepLast: 2 } },
];

/** The file: the copied contacts masked by a set of the file's. */
function file(
  resource: Record<string, unknown> = {},
  over: Record<string, unknown> = {},
  rules: unknown[] = RULES,
) {
  return {
    version: 1,
    name: ENV,
    masking: { 'contact-points': { rules } },
    resources: {
      customers: {
        kind: 'mask',
        rules: 'contact-points',
        object: 'Contact',
        where: "LastName = 'Copied'",
        ...resource,
      },
    },
    ...over,
  };
}

function writeFile(document: unknown): void {
  writeFileSync(join(project, 'sandforge.yaml'), JSON.stringify(document, null, 2));
}

/** A new world, the records a sandbox copied from production holds in it. */
function worldOf(options: EnvWorldOptions = { sandbox: true, scratch: true }): void {
  world = new EnvWorld({
    organizationId: ORG_ID,
    tick: () => vi.setSystemTime(Date.now() + 30_000),
    ...options,
  });
  copied = world.copyIn('Contact', [
    { LastName: 'Copied', Email: 'ada@example.com', Phone: '+33 1 00 00 00 01' },
    { LastName: 'Copied', Email: 'grace@example.com', Phone: '+33 1 00 00 00 02' },
  ]);
  [own] = world.copyIn('Contact', [{ LastName: 'Own', Email: 'own@example.com' }]) as [string];
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  dir = mkdtempSync(join(tmpdir(), 'sandforge-env-mask-'));
  project = join(dir, 'project');
  mkdirSync(join(project, '.git'), { recursive: true });
  writeFile(file());
  journalDir = join(dir, 'journal');
  locksDir = join(dir, 'locks');
  journalBefore = process.env['SANDFORGE_JOURNAL_DIR'];
  process.env['SANDFORGE_JOURNAL_DIR'] = journalDir;
  worldOf();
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

async function plan(...flags: string[]): Promise<{ code: number; plan: EnvPlan; said: string }> {
  const ran = await run(['plan', '--org', 'TGT', '--json', ...flags]);
  return { code: ran.code, plan: envPlanSchema.parse(ran.answer), said: ran.said };
}

/** What the masking's script says on stderr as the plan runs it dry, which the plan relays. */
async function saidOfThePlan(): Promise<string> {
  const said: string[] = [];
  const runner: CommandRunner = async (script, args, signal, told) => {
    const ran = await world.runner(script, args, signal, told);
    if (script === 'sandforge-dataops') said.push(ran.stderr);
    return ran;
  };
  await run(['plan', '--org', 'TGT', '--json'], { runner });
  return said.join('');
}

async function apply(...flags: string[]) {
  const ran = await run(['apply', '--org', 'TGT', '--yes', '--json', ...flags]);
  return { ...ran, result: envRunResultSchema.parse(ran.answer) };
}

async function destroy(...flags: string[]) {
  const ran = await run(['destroy', '--org', 'TGT', '--yes', '--json', ...flags]);
  return { ...ran, result: envRunResultSchema.parse(ran.answer) };
}

async function stateOf() {
  const opened = openEnvStore({ journalDir, fileFolder: project });
  if (!('store' in opened)) throw new Error(opened.refusal);
  return { store: opened.store, state: await opened.store.read(ORG_ID, ENV) };
}

/** Where a resource's DataOps store is kept, beside the state. */
async function storeDirOf(resource = 'customers'): Promise<string> {
  return (await stateOf()).store.sasOf(ORG_ID, ENV, `dataops/${resource}`);
}

/** The snapshots a store lists, by the keys its metadata is kept under. */
function snapshotsIn(store: string): string[] {
  const file = join(store, 'snapshots.json');
  if (!existsSync(file)) return [];
  return Object.keys(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>)
    .filter((key) => key.startsWith('backup:') && !key.slice('backup:'.length).includes(':'))
    .map((key) => key.slice('backup:'.length));
}

/** A contact's field, read in the org. */
const fieldOf = (id: string | undefined, field: string): unknown =>
  world.records('Contact').find((row) => row.Id === id)?.[field];

/** The lines `sandforge-dataops` was run with that write: neither a dry run nor anything else. */
const maskings = (): string[][] =>
  world.calls
    .filter((call) => call.script === 'sandforge-dataops' && !call.args.includes('--dry-run'))
    .map((call) => call.args);

/** What the org runs as the records are written over, as the script refuses a masking for it. */
const AUTOMATION_REFUSAL = {
  code: 'AUTOMATION_NOT_ACCEPTED',
  message:
    'TGT runs automation on the records this masking writes over: Contact: Apex trigger ' +
    'ContactGuard (before update). Nothing was written. Add --accept-automation to mask ' +
    'all the same.',
};

/**
 * The script refusing a masking asked to verify itself for what the org
 * runs, read again at the run — none were there for the plan's dry run to
 * read it on, or the org changed since —: it prints its answer, then its
 * refusal, and ends 1, before it takes a snapshot or writes.
 */
const refusingAutomation: CommandRunner = async (script, args, signal) => {
  if (script !== 'sandforge-dataops' || args.includes('--dry-run') || !args.includes('--verify'))
    return world.runner(script, args, signal);
  return {
    code: 1,
    stdout: JSON.stringify({
      tool: 'sandforge-dataops',
      command: 'run',
      org: 'TGT',
      anonymizationMode: 'standard',
      posted: [
        {
          type: 'dataops:automation:response',
          payload: {
            act: 'masking',
            objects: [],
            lines: [],
            emails: [],
            refusals: [AUTOMATION_REFUSAL],
          },
        },
      ],
      // Said by the script under its code too, beside its messages.
      refused: AUTOMATION_REFUSAL,
    }),
    stderr: `${refusedLine(AUTOMATION_REFUSAL)}\n`,
  };
};

/** Customers, asked to verify itself, then a masking of the org's own contact. */
function twoMaskings() {
  return {
    ...file({ verify: true }),
    resources: {
      customers: { ...file({ verify: true }).resources.customers },
      own: {
        kind: 'mask',
        rules: 'contact-points',
        object: 'Contact',
        where: "LastName = 'Own'",
      },
    },
  };
}

describe('a mask resource', () => {
  it('plans the records its condition selects through the script’s own dry run, and writes nothing', async () => {
    const before = JSON.stringify(world.records('Contact'));

    const { code, plan: planned } = await plan();

    expect(code).toBe(0);
    expect(planned.actions).toEqual([
      expect.objectContaining({
        resource: 'customers',
        kind: 'mask',
        action: 'create',
        objects: [{ object: 'Contact', wouldCreate: 2 }],
        notes: [
          expect.stringContaining('masking is one-way'),
          expect.stringContaining('its runs are not verified'),
        ],
      }),
    ]);
    expect(planned.actions[0]?.notes?.[0]).toContain(
      'pnpm exec tsx packages/extension/cli/sandforge-dataops.ts anonymize --org TGT --restore <the snapshot its run names> ' +
        `--store ${typedWord(await storeDirOf())}`,
    );
    // The masking's dry run counts the emails the org sends as the records
    // are written over, and the plan no longer warns that it does not.
    expect((planned.warnings ?? []).filter((warning) => warning.includes('are masked'))).toEqual(
      [],
    );
    expect(JSON.stringify(world.records('Contact'))).toBe(before);
    expect(maskings()).toEqual([]);
    // Its dry run kept nothing beside the state, which no plan writes.
    expect(existsSync(await storeDirOf())).toBe(false);
    expect((await stateOf()).state).toBeUndefined();
  });

  it('says, in the plan of a masking, its file and the store its runs keep, never the folder the plan deletes', async () => {
    writeFile(file({ slices: true, maxRecords: 100 }));

    const said = await saidOfThePlan();

    const here = typedWord(join(project, 'sandforge.yaml'));
    expect(said).toContain(
      `  to mask them too, add these rules to masking.contact-points.rules in ${here}\n`,
    );
    expect(said).toContain(`sandforge dataops  TGT (sandbox)  store: ${await storeDirOf()}\n`);
    expect(said).toMatch(/disk: about \d+ bytes in /);
    expect(said).not.toContain('sandforge-env-plan-');
  });

  it('gives its file and that store too to the masking of a template that ships, and neither to a run', async () => {
    writeFile(file({ rules: { template: 'tpl-sandbox-scrub' } }, { masking: undefined }));

    const said = await saidOfThePlan();

    const [line] = world.calls.filter((call) => call.script === 'sandforge-dataops');
    expect(line?.args.slice(-6)).toEqual([
      '--environment',
      join(project, 'sandforge.yaml'),
      '--run-store',
      await storeDirOf(),
      '--dry-run',
      '--json',
    ]);
    expect(said).not.toContain('sandforge-env-plan-');
    writeFile(file());
    await apply();
    expect(maskings().flat()).not.toContain('--environment');
    expect(maskings()).toHaveLength(1);
  });

  it('masks after a snapshot of what it writes over, the state keeping the snapshot’s id, and leaves the others as they were', async () => {
    const applied = await apply();

    expect(applied.code, applied.said).toBe(0);
    for (const id of copied) expect(fieldOf(id, 'Email')).toMatch(/@/);
    expect(fieldOf(copied[0], 'Email')).not.toBe('ada@example.com');
    expect(fieldOf(copied[1], 'Email')).not.toBe('grace@example.com');
    expect(fieldOf(copied[0], 'Phone')).toMatch(/01$/);
    expect(fieldOf(copied[0], 'Phone')).not.toBe('+33 1 00 00 00 01');
    expect(fieldOf(own, 'Email')).toBe('own@example.com');

    const run = (await stateOf()).state?.resources['customers']?.runs[0];
    expect(run).toMatchObject({
      script: 'sandforge-dataops',
      exitCode: 0,
      objects: [{ objectApiName: 'Contact', created: 0, refused: 0, masked: 2 }],
    });
    expect(run?.snapshotId).toMatch(/-snapshot$/);
    expect(snapshotsIn(await storeDirOf())).toEqual([run?.snapshotId]);
    // The snapshot is the resource's, never its first object's.
    expect(applied.result.steps).toEqual([
      expect.objectContaining({
        resource: 'customers',
        phase: 'run',
        script: 'sandforge-dataops',
        status: 'applied',
        snapshot: run?.snapshotId,
        objects: [{ object: 'Contact', created: 0, refused: 0, deleted: 0, kept: 0, masked: 2 }],
      }),
    ]);
    expect(applied.said).toContain(
      `\n      customers: snapshot ${run?.snapshotId} of the values it wrote over, taken first, ` +
        'kept on this machine until destroy deletes it\n',
    );
    expect(applied.said).not.toContain('Contact: snapshot');
    // The rules it was given, in the store of the resource, the line naming both.
    expect(maskings()).toEqual([
      expect.arrayContaining(['--rules', '--store', await storeDirOf(), '--yes', '--json']),
    ]);
  });

  it('verifies each masking once it ran when the resource asks it: the plan says so, the step answers its attestation, no record named', async () => {
    // Without verify, the plan says what it would read, and the line asks none.
    expect((await plan()).plan.actions[0]?.notes?.[1]).toMatch(/^its runs are not verified/);
    writeFile(file({ verify: true }));

    const planned = await plan();
    expect(planned.plan.actions[0]?.notes?.[1]).toMatch(/^each run is verified once it ended/);
    const applied = await apply();

    expect(applied.code, applied.said).toBe(0);
    expect(maskings()).toEqual([expect.arrayContaining(['--verify', '--yes', '--json'])]);
    const [step] = applied.result.steps;
    expect(step).toMatchObject({
      status: 'applied',
      verification: {
        verdict: 'clean',
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        attestation: {
          verdict: 'clean',
          totals: { kept: 2, verified: 2, valuesLeft: 0 },
        },
      },
    });
    // The answer an agent or a pipeline's log reads names no record.
    const shown = JSON.stringify(applied.answer);
    for (const id of [...copied, own]) expect(shown).not.toContain(id.slice(0, 15));
  });

  it('keeps the attestation of a masking it verified beside the handoff note, which says it masked and verified and cites its SHA-256', async () => {
    writeFile(file({ verify: true }, { audits: { handoff: true } }));

    const applied = await apply();

    expect(applied.code, applied.said).toBe(0);
    const handoff = applied.result.handoff;
    const [kept] = handoff?.attestations ?? [];
    expect(kept).toMatchObject({
      resource: 'customers',
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    const json = readFileSync(kept!.json, 'utf8');
    expect(createHash('sha256').update(json, 'utf8').digest('hex')).toBe(kept!.sha256);
    expect(applied.result.steps[0]?.verification).toMatchObject({ sha256: kept!.sha256 });
    expect(readFileSync(handoff!.path, 'utf8')).toContain(
      // This org describes none of the objects tied to contacts: said, beside a masking verified.
      'masked and verified: every record it masked read again, no value left; ' +
        'Task, Event, Case, EmailMessageRelation and EmailMessage tied to them not read to the ' +
        `end; attestation \`${basename(kept!.markdown)}\` beside this note, SHA-256 of its JSON \`${kept!.sha256}\`.`,
    );
    for (const text of [json, readFileSync(kept!.markdown, 'utf8')]) {
      for (const id of [...copied, own]) expect(text).not.toContain(id.slice(0, 15));
      expect(text).not.toContain('ada@example.com');
    }
  });

  /**
   * A runner whose masking answers as a verification that found `found`
   * would: the run itself through, its script ending 1 for its verification.
   */
  const verifiedAs =
    (found: 'left' | 'none'): CommandRunner =>
    async (script, args, signal) => {
      const ran = await world.runner(script, args, signal);
      if (script !== 'sandforge-dataops' || !args.includes('--verify')) return ran;
      const answer = JSON.parse(ran.stdout) as {
        verification?: {
          verdict: string;
          totals: Record<string, number>;
          objects: Array<{ fields: Array<Record<string, unknown>> }>;
        };
      };
      if (found === 'none') {
        delete answer.verification;
        return {
          code: 1,
          stdout: JSON.stringify(answer),
          stderr: `${ran.stderr}verify refused (BACKUP_NOT_FOUND): no snapshot of it here\n`,
        };
      }
      const verification = answer.verification!;
      verification.verdict = 'left';
      verification.totals = { ...verification.totals, valuesLeft: 1 };
      const field = verification.objects[0]!.fields[0]!;
      field['left'] = 1;
      field['leftIds'] = [copied[0]];
      return { code: 1, stdout: JSON.stringify(answer), stderr: ran.stderr };
    };

  it('leaves partial, exit 3, a masking its verification found values left on, saying what it found and naming no record', async () => {
    writeFile(file({ verify: true }));

    const ran = await run(['apply', '--org', 'TGT', '--yes', '--json'], {
      runner: verifiedAs('left'),
    });

    expect(ran.code, ran.said).toBe(3);
    const [step] = envRunResultSchema.parse(ran.answer).steps;
    expect(step).toMatchObject({
      status: 'partial',
      exitCode: 1,
      verification: { verdict: 'left', attestation: { totals: { valuesLeft: 1 } } },
    });
    expect(step?.reason).toBe(
      'its verification found 1 value(s) left in the fields it masked, 0 found elsewhere in ' +
        'its records: personal data is still in the org',
    );
    expect(JSON.stringify(ran.answer)).not.toContain(copied[0]!.slice(0, 15));
    expect((await stateOf()).state?.resources['customers']?.status).toBe('partial');
  });

  it('leaves partial a masking that left a contact its snapshot holds no copy of, counts it, and masks it at the next apply', async () => {
    // Copied in once the snapshot is read, as the first page to mask is asked.
    let late: string | undefined;
    const query = world.org.query.bind(world.org);
    vi.spyOn(world.org, 'query').mockImplementation(async (soql) => {
      if (late === undefined && soql.endsWith(' ORDER BY Id LIMIT 2000')) {
        [late] = world.copyIn('Contact', [{ LastName: 'Copied', Email: 'late@example.com' }]);
      }
      return query(soql);
    });

    const applied = await apply();

    expect(applied.code, applied.said).toBe(3);
    const [step] = applied.result.steps;
    expect(step).toMatchObject({ resource: 'customers', status: 'partial', exitCode: 3 });
    expect(step?.reason).toBe(
      '1 record(s) keep their original values, as its snapshot holds no copy of them: the next ' +
        'apply masks them',
    );
    expect(late).toBeDefined();
    expect(fieldOf(late, 'Email')).toBe('late@example.com');
    expect(fieldOf(copied[0], 'Email')).not.toBe('ada@example.com');
    // Counted, never named: this answer reaches a pipeline's logs.
    expect(`${JSON.stringify(applied.answer)}${applied.said}`).not.toContain(late!.slice(0, 15));

    expect((await apply()).code).toBe(0);
    expect(fieldOf(late, 'Email')).not.toBe('late@example.com');
  });

  it('leaves partial a masking behind which a contact was created, counts it, and masks it at the next apply', async () => {
    // Created as the contacts are written, once the one page of them was read.
    let late: string | undefined;
    world.onUpdate = () => {
      if (late !== undefined) return;
      late = '003000000000900AAA';
      world.org.add(
        'Contact',
        { Id: late, LastName: 'Copied', Email: 'late@example.com' },
        new Date().toISOString(),
      );
    };

    const applied = await apply();

    expect(applied.code, applied.said).toBe(3);
    expect(applied.result.steps[0]?.reason).toBe(
      '1 record(s) keep their original values, as its snapshot holds no copy of them: the next ' +
        'apply masks them',
    );
    expect(fieldOf(late, 'Email')).toBe('late@example.com');

    expect((await apply()).code).toBe(0);
    expect(fieldOf(late, 'Email')).not.toBe('late@example.com');
  });

  it('says that the contact left was created by the user it writes as, which another apply would do again', async () => {
    let done = false;
    world.onUpdate = () => {
      if (done) return;
      done = true;
      world.org.add(
        'Contact',
        {
          Id: '003000000000900AAA',
          LastName: 'Copied',
          Email: 'late@example.com',
          CreatedById: MEMORY_ORG_USER,
        },
        new Date().toISOString(),
      );
    };

    const applied = await apply();

    expect(applied.code, applied.said).toBe(3);
    expect(applied.result.steps[0]?.reason).toBe(
      '1 record(s) keep their original values, as its snapshot holds no copy of them, 1 of them ' +
        'created by the user it writes as, most likely by a flow or a trigger its updates start: ' +
        'the next apply masks them, and leaves new ones unless that automation is turned off ' +
        'meanwhile',
    );
  });

  it('leaves partial a masking that could not look for the contacts created during it, and the next apply is whole', async () => {
    let refuses = true;
    const query = world.org.query.bind(world.org);
    vi.spyOn(world.org, 'query').mockImplementation(async (soql) => {
      if (refuses && soql.includes('CreatedDate >= ')) throw new Error('QUERY_TIMEOUT');
      return query(soql);
    });

    const applied = await apply();

    expect(applied.code, applied.said).toBe(3);
    expect(applied.result.steps[0]).toMatchObject({ status: 'partial', exitCode: 3 });
    expect(applied.result.steps[0]?.reason).toBe(
      'it could not check whether records were created in Contact while it was under way, and ' +
        'any that were keep their values: the next apply masks again, with a snapshot of its own',
    );

    refuses = false;
    expect((await apply()).code).toBe(0);
  });

  it('leaves partial a masking in slices whose count of what came meanwhile the org refused, and names what ends its set', async () => {
    const runner: CommandRunner = async (script, args, signal) => {
      const ran = await world.runner(script, args, signal);
      if (script !== 'sandforge-dataops' || args.includes('--dry-run')) return ran;
      const answer = JSON.parse(ran.stdout) as {
        posted: Array<{ type: string; payload: Record<string, unknown> }>;
      };
      const masked = answer.posted.find((m) => m.type === 'dataops:anonymize:response')!;
      // A run in slices takes its set's backups in place of a snapshot.
      delete masked.payload['snapshot'];
      Object.assign(masked.payload, {
        status: 'partial',
        slices: { setId: 'set-1', state: 'open', lateNotCounted: ['Contact'] },
      });
      return { ...ran, code: 3, stdout: JSON.stringify(answer) };
    };

    const ran = await run(['apply', '--org', 'TGT', '--yes', '--json'], { runner });

    expect(ran.code, ran.said).toBe(3);
    const [step] = envRunResultSchema.parse(ran.answer).steps;
    expect(step).toMatchObject({ status: 'partial', exitCode: 3 });
    expect(step?.reason).toMatch(
      /^whether Contact records created during the run were left unmasked is not known, as they were not counted: its set of slices set-1 stays open, and the next apply is refused until it is resumed or given up, with \S.* anonymize and the resource's store, --resume or --abandon$/,
    );
  });

  it('leaves partial a masking of records no one may change, and promises no apply that would mask them', async () => {
    const runner: CommandRunner = async (script, args, signal) => {
      const ran = await world.runner(script, args, signal);
      if (script !== 'sandforge-dataops' || args.includes('--dry-run')) return ran;
      const answer = JSON.parse(ran.stdout) as {
        posted: Array<{ type: string; payload: { status: string; objects: unknown[] } }>;
      };
      const masked = answer.posted.find((m) => m.type === 'dataops:anonymize:response')!;
      masked.payload.status = 'partial';
      masked.payload.objects.push({
        objectApiName: 'EmailMessage',
        total: 0,
        processed: 0,
        failed: 0,
        notMasked: 2,
        neverChanged: 2,
      });
      return { ...ran, code: 3, stdout: JSON.stringify(answer) };
    };

    const ran = await run(['apply', '--org', 'TGT', '--yes', '--json'], { runner });

    expect(ran.code, ran.said).toBe(3);
    const [step] = envRunResultSchema.parse(ran.answer).steps;
    expect(step).toMatchObject({ status: 'partial', exitCode: 3 });
    expect(step?.reason).toMatch(
      /^2 EmailMessage keep what they hold, and no apply masks them\. Salesforce lets no one change an email sent or received: .*--target TGT --objects EmailMessage --dry-run/,
    );
    expect(step?.reason).not.toContain('the next apply');
  });

  it('says as a masking ends the tasks tied to its records, which keep the names, and ends it as it would', async () => {
    const tied = [{ objectApiName: 'Task', records: 3 }];
    const runner: CommandRunner = async (script, args, signal) => {
      const ran = await world.runner(script, args, signal);
      if (script !== 'sandforge-dataops') return ran;
      const answer = JSON.parse(ran.stdout) as {
        posted: Array<{ type: string; payload: Record<string, unknown> }>;
      };
      for (const message of answer.posted) {
        if (/^dataops:anonymize:(?:coverage:)?response$/.test(message.type)) {
          message.payload['tied'] = tied;
        }
      }
      return { ...ran, stdout: JSON.stringify(answer) };
    };

    const planned = await run(['plan', '--org', 'TGT', '--json'], { runner });
    const [action] = envPlanSchema.parse(planned.answer).actions;
    expect(action?.action).toBe('create');
    expect(action?.why).toContain('3 Task');
    expect(action?.why).toContain('which keep what they hold');

    const ran = await run(['apply', '--org', 'TGT', '--yes', '--json'], { runner });
    expect(ran.code, ran.said).toBe(0);
    const [step] = envRunResultSchema.parse(ran.answer).steps;
    expect(step).toMatchObject({ status: 'applied', exitCode: 0 });
    expect(step).not.toHaveProperty('reason');
    expect(step?.notes).toEqual([expect.stringContaining('3 Task')]);
    expect(step?.notes?.[0]).toContain('restore the values it kept first');
    expect(runResultLines(envRunResultSchema.parse(ran.answer), 'apply').join('\n')).toContain(
      `customers: ${step?.notes?.[0]}`,
    );
  });

  it('says of a record the org refused any change of the code it gave, and what is left to do of it alone', async () => {
    const runner: CommandRunner = async (script, args, signal) => {
      const ran = await world.runner(script, args, signal);
      if (script !== 'sandforge-dataops' || args.includes('--dry-run')) return ran;
      const answer = JSON.parse(ran.stdout) as {
        posted: Array<{ type: string; payload: { status: string; objects: unknown[] } }>;
      };
      const masked = answer.posted.find((m) => m.type === 'dataops:anonymize:response')!;
      masked.payload.status = 'partial';
      masked.payload.objects.push({
        objectApiName: 'Task',
        total: 3,
        processed: 2,
        failed: 1,
        notMasked: 1,
        notAllowed: { records: 1, codes: ['INVALID_OPERATION'], ids: ['00T000000000002AAA'] },
      });
      return { ...ran, code: 3, stdout: JSON.stringify(answer) };
    };

    const ran = await run(['apply', '--org', 'TGT', '--yes', '--json'], { runner });

    expect(ran.code, ran.said).toBe(3);
    const [step] = envRunResultSchema.parse(ran.answer).steps;
    expect(step).toMatchObject({ status: 'partial', exitCode: 3 });
    expect(step?.reason).toBe(
      'the org refused any change of 1 Task (INVALID_OPERATION), which keep what they hold: edit ' +
        'or delete those records, or make the copy again, anonymized',
    );
  });

  it('says of a record someone changed while its update waited that the next apply masks it, not that the org refused it', async () => {
    const runner: CommandRunner = async (script, args, signal) => {
      const ran = await world.runner(script, args, signal);
      if (script !== 'sandforge-dataops' || args.includes('--dry-run')) return ran;
      const answer = JSON.parse(ran.stdout) as {
        posted: Array<{ type: string; payload: { status: string; objects: unknown[] } }>;
      };
      const masked = answer.posted.find((m) => m.type === 'dataops:anonymize:response')!;
      masked.payload.status = 'partial';
      masked.payload.objects.push({
        objectApiName: 'Task',
        total: 3,
        processed: 2,
        failed: 1,
        notMasked: 1,
        changedMeanwhile: 1,
        changedMeanwhileIds: ['00T000000000002AAA'],
      });
      return { ...ran, code: 3, stdout: JSON.stringify(answer) };
    };

    const ran = await run(['apply', '--org', 'TGT', '--yes', '--json'], { runner });

    expect(ran.code, ran.said).toBe(3);
    const [step] = envRunResultSchema.parse(ran.answer).steps;
    expect(step?.reason).toBe(
      '1 record(s) left as someone changed them while their update waited to go again, the org ' +
        'refusing nothing of them: the next apply masks them',
    );
    expect(step?.objects).toContainEqual(expect.objectContaining({ object: 'Task', refused: 0 }));
  });

  it.each([
    [
      'the org kept some fields of, and names them, promising no apply that would mask them',
      {
        objects: [{ objectApiName: 'Lead', total: 8, processed: 0, failed: 0, notMasked: 8 }],
        maskedInPart: [
          {
            objectApiName: 'Lead',
            records: 8,
            fields: [
              { field: 'Email', records: 8 },
              { field: 'LastName', records: 3 },
            ],
          },
        ],
      },
      /^8 record\(s\) masked in part \(Lead: Email and LastName \(3\) kept\): the org takes no other value there until what refuses it is changed$/,
    ],
    [
      'could not tell whom the texts are about, and says what takes their names out',
      { namesNotRead: ['Case'] },
      /^the run could not tell, in Case, whom the texts it masked are about, and names may stay in those texts: restore its snapshot \S+, let the user it connects as read Case, and apply again; or mask those fields with a method that replaces them whole, nullify or constant$/,
    ],
    [
      'left some of the history it was asked to delete, and says what deletes it',
      { history: { purge: true, objects: [{ objectApiName: 'Contact', deleted: 0, notRead: 3 }] } },
      /^it left some of the field history or of the posts of the feed it was asked to delete, which may hold values it masked: the next apply masks again and deletes them, or .*dataops\S* anonymize, with the resource's store and --resume, deletes them alone$/,
    ],
  ])('leaves partial a masking %s', async (_, said, reason) => {
    const runner: CommandRunner = async (script, args, signal) => {
      const ran = await world.runner(script, args, signal);
      if (script !== 'sandforge-dataops' || args.includes('--dry-run')) return ran;
      const answer = JSON.parse(ran.stdout) as {
        posted: Array<{ type: string; payload: Record<string, unknown> }>;
      };
      const masked = answer.posted.find((m) => m.type === 'dataops:anonymize:response')!;
      Object.assign(masked.payload, { status: 'partial', ...said });
      return { ...ran, code: 3, stdout: JSON.stringify(answer) };
    };

    const ran = await run(['apply', '--org', 'TGT', '--yes', '--json'], { runner });

    expect(ran.code, ran.said).toBe(3);
    const [step] = envRunResultSchema.parse(ran.answer).steps;
    expect(step).toMatchObject({ status: 'partial', exitCode: 3 });
    expect(step?.reason).toMatch(reason);
  });

  it('leaves partial a masking whose verification said nothing, never taken for one verified', async () => {
    writeFile(file({ verify: true }));

    const ran = await run(['apply', '--org', 'TGT', '--yes', '--json'], {
      runner: verifiedAs('none'),
    });

    expect(ran.code, ran.said).toBe(3);
    const [step] = envRunResultSchema.parse(ran.answer).steps;
    expect(step).toMatchObject({
      status: 'partial',
      verification: { unread: 'verify refused (BACKUP_NOT_FOUND): no snapshot of it here' },
    });
    expect(step?.reason).toBe(
      'not verified: verify refused (BACKUP_NOT_FOUND): no snapshot of it here',
    );
  });

  it('counts the requests of a masking and of its verification in the day’s sum, and is refused before its first write when the org has fewer left', async () => {
    const alone = (await plan()).plan;
    writeFile(file({ verify: true }));
    const { plan: planned } = await plan();

    const [requests, verified] = [alone, planned].map((of) => of.actions[0]!.gates!.apiRequests!);
    expect(requests).toBeGreaterThan(2);
    expect(verified).toBeGreaterThan(requests!);
    expect(planned.gates.apiRequests).toEqual({
      estimate: verified,
      leftToday: expect.any(Number) as number,
      partial: false,
    });

    worldOf({
      sandbox: true,
      scratch: true,
      limits: { ...DEVELOPER_LIMITS, DailyApiRequests: { Max: 15_000, Remaining: verified! - 1 } },
    });
    const short = await apply('--accept-no-state');

    expect(short.code).toBe(1);
    expect(short.result.refusalCodes).toEqual(['ENV_API_REQUESTS_EXCEEDED']);
    expect(world.records('Contact').map((contact) => contact['Email'])).toContain(
      'ada@example.com',
    );
  });

  it('says that what it masks of the records written first in the same apply is not among the requests counted', async () => {
    const { customers, 'demo-contacts': seeded } = maskedThenSeeded();
    const resources = {
      'demo-contacts': { ...seeded, dependsOn: [] },
      customers: { ...customers, dependsOn: ['demo-contacts'] },
    };
    writeFile(file({}, { resources }));

    expect((await plan()).plan.gates.apiRequests.notCounted).toContain(
      'what customers masks of the records demo-contacts writes first',
    );
  });

  it('counts in its plan the verification its maxRequests holds too, and names the bound when the run had nothing left to make it', async () => {
    writeFile(file({ verify: true, slices: true, maxRequests: 10 }));

    const [planned] = (await plan()).plan.actions;

    expect(planned).toMatchObject({ resource: 'customers', action: 'create' });
    const [, takes, more, holds] =
      /the masking takes about (\d+) requests and its verification about (\d+) more, which maxRequests: 10 may not hold: maxRequests: (\d+) or more holds both/.exec(
        planned!.why,
      )!;
    expect(Number(takes) + Number(more)).toBe(Number(holds));
    writeFile(file({ verify: true, slices: true, maxRequests: Number(holds) }));
    expect((await plan()).plan.actions[0]?.why).not.toContain('may not hold');

    // The script's own words, as it ends a run that sent all it was given.
    const said = verificationPastBoundLine(10, { line: 'sandforge dataops verify', takes: 1 });
    const runner: CommandRunner = async (script, args, signal) => {
      const ran = await world.runner(script, args, signal);
      if (!args.includes('--verify')) return ran;
      const answer = JSON.parse(ran.stdout) as Record<string, unknown>;
      delete answer.verification;
      return { code: 1, stdout: JSON.stringify(answer), stderr: `${ran.stderr}\n${said}\n` };
    };
    const applied = await run(['apply', '--org', 'TGT', '--yes', '--json'], { runner });

    expect(applied.code, applied.said).toBe(3);
    const [step] = envRunResultSchema.parse(applied.answer).steps;
    expect(step).toMatchObject({ status: 'partial', reason: `not verified: ${said}` });
    expect(said).toContain('having sent the 10 requests of --max-requests');
  });

  it('names no record Id of what a masking or its verification said: its refusal, its verification unread, and the lines the apply says, each Id counted', async () => {
    writeFile(file({ verify: true }));
    const id = copied[0]!;
    // Its verification said nothing, its last words naming a record.
    const unread: CommandRunner = async (script, args, signal) => {
      const ran = await verifiedAs('none')(script, args, signal);
      if (script !== 'sandforge-dataops' || !args.includes('--verify')) return ran;
      return { ...ran, stderr: `${ran.stderr}verify could not read ${id} again\n` };
    };

    const verified = await run(['apply', '--org', 'TGT', '--yes', '--json'], { runner: unread });

    expect(verified.code, verified.said).toBe(3);
    const [step] = envRunResultSchema.parse(verified.answer).steps;
    expect(step?.verification).toEqual({ unread: 'verify could not read [1 record Id] again' });
    expect(`${JSON.stringify(verified.answer)}${verified.said}`).not.toContain(id.slice(0, 15));

    // Left partial, it is masked again: refused this time in the handler's
    // words, which name a record.
    const refused: CommandRunner = async (script, args, signal) => {
      if (script !== 'sandforge-dataops' || args.includes('--dry-run'))
        return world.runner(script, args, signal);
      return {
        code: 1,
        stdout: JSON.stringify({
          tool: 'sandforge-dataops',
          command: 'run',
          org: 'TGT',
          posted: [{ type: 'dataops:error', payload: { message: `${copied[1]} is locked` } }],
        }),
        stderr: `${copied[1]} is locked\n`,
      };
    };

    const failed = await run(['apply', '--org', 'TGT', '--yes', '--json'], { runner: refused });

    expect(failed.code, failed.said).toBe(1);
    const [refusedStep] = envRunResultSchema
      .parse(failed.answer)
      .steps.filter((one) => one.phase === 'run');
    expect(refusedStep?.refusal).toBe('[1 record Id] is locked');
    expect(failed.said).toContain('customers: [1 record Id] is locked');
    // The script's own answer, kept under the step, is its JSON as it printed it.
    expect(failed.said).not.toContain(copied[1]!.slice(0, 15));
  });

  it('ends applied a masking asked to verify itself whose condition selects no record: nothing masked, nothing to verify, and the next plan keeps it', async () => {
    // The script says "Nothing to mask", answers no result and exits 0. Read
    // as a verification that said nothing, it ended partial, exit 3, the note
    // said it masked, and every plan after it replaced it: a pipeline on an
    // org with nothing to mask failed on every run.
    writeFile(file({ verify: true, where: "LastName = 'Nobody'" }, { audits: { handoff: true } }));

    const applied = await apply();

    expect(applied.code, applied.said).toBe(0);
    expect(maskings()).toEqual([expect.arrayContaining(['--verify', '--yes', '--json'])]);
    const [step] = applied.result.steps;
    expect(step).toMatchObject({ resource: 'customers', status: 'applied', exitCode: 0 });
    expect(step?.objects).toEqual([]);
    expect(step?.verification).toBeUndefined();
    expect(step?.refusal).toBeUndefined();
    expect(applied.said).toContain('customers: no record to mask, so nothing to verify');
    expect((await stateOf()).state?.resources['customers']?.status).toBe('applied');
    const note = readFileSync(applied.result.handoff!.path, 'utf8');
    expect(note).toContain('no record to mask, so nothing to verify');
    expect(note).not.toMatch(/`customers` \(mask\):[^\n]*\bmasked, not verified/);

    const again = await run(['plan', '--org', 'TGT', '--json', '--fail-on-change']);

    expect(again.code, again.said).toBe(0);
    expect(envPlanSchema.parse(again.answer).actions).toMatchObject([
      { resource: 'customers', action: 'keep' },
    ]);
  });

  it('fails, exit 1, and stops the apply at a masking asked to verify itself that its script refused before its first write, the refusal kept', async () => {
    // Read as a run its verification failed, it ended partial, exit 3, no
    // refusal kept, and the apply went on to the next resource.
    writeFile(twoMaskings());

    const ran = await run(['apply', '--org', 'TGT', '--yes', '--json'], {
      runner: refusingAutomation,
    });

    expect(ran.code, ran.said).toBe(1);
    const result = envRunResultSchema.parse(ran.answer);
    expect(result.steps).toHaveLength(1);
    const [step] = result.steps;
    expect(step).toMatchObject({
      resource: 'customers',
      status: 'failed',
      exitCode: 1,
      refusal: refusedLine(AUTOMATION_REFUSAL),
    });
    expect(step?.verification).toBeUndefined();
    // Its answer kept, the messages of the masking with it.
    expect(step?.answer).toMatchObject({ tool: 'sandforge-dataops', command: 'run' });
    expect((await stateOf()).state?.resources['customers']?.status).toBe('failed');
    // The apply stopped there: the next masking was never run, and is named.
    expect(fieldOf(own, 'Email')).toBe('own@example.com');
    expect(fieldOf(copied[0], 'Email')).toBe('ada@example.com');
    expect(result.skipped).toEqual([{ resource: 'own', why: 'the apply stopped at customers' }]);
    expect(ran.said).toContain('\n  own: not run, the apply stopped at customers\n');
  });

  it('plans again a masking refused before its first write as one that took no snapshot, never naming one', async () => {
    writeFile(twoMaskings());
    await run(['apply', '--org', 'TGT', '--yes', '--json'], { runner: refusingAutomation });
    const run1 = (await stateOf()).state?.resources['customers']?.runs[0];
    expect(run1).toMatchObject({ n: 1, exitCode: 1, objects: [] });
    expect(run1?.snapshotId).toBeUndefined();
    expect(snapshotsIn(await storeDirOf())).toEqual([]);

    const { plan: planned } = await plan();

    const customers = planned.actions.find((action) => action.resource === 'customers');
    expect(customers).toMatchObject({ action: 'replace' });
    expect(customers?.why).toBe(
      'replaced: its last masking failed; it masks what its condition selects, which no run of ' +
        'it masked: run 1 was refused before its first write, and took no snapshot',
    );
    expect(customers?.why).not.toMatch(/snapshot run|stay only in/);
  });

  it('carries a masking the script refused before its first write into the step, in the words it said on stderr', async () => {
    // A store that cannot be opened: the script refuses before it reads a record.
    const blocked = join(dir, 'not-a-folder');
    writeFileSync(blocked, '');
    const storeless: CommandRunner = async (script, args, signal) => {
      if (script !== 'sandforge-dataops' || args.includes('--dry-run')) {
        return world.runner(script, args, signal);
      }
      const line = [...args];
      line[args.indexOf('--store') + 1] = blocked;
      return world.runner(script, line, signal);
    };

    const ran = await run(['apply', '--org', 'TGT', '--yes', '--json'], { runner: storeless });

    expect(ran.code).toBe(1);
    const [step] = envRunResultSchema.parse(ran.answer).steps;
    expect(step).toMatchObject({ resource: 'customers', exitCode: 1, status: 'failed' });
    expect(step?.answer).toBeUndefined();
    // Refused by mkdir on every platform, or by the folder check where one would let it by.
    expect(step?.refusal).toMatch(
      /^The store .+not-a-folder (?:could not be made: |is not a folder\.)/,
    );
    expect(fieldOf(copied[0], 'Email')).toBe('ada@example.com');
  });

  it('keeps a masking applied with the same rules over the same records: applied again, it masks nothing twice', async () => {
    await apply();
    const serial = (await stateOf()).state?.serial;
    const masked = JSON.stringify(world.records('Contact'));
    const from = world.calls.length;

    const { code, plan: planned } = await plan('--fail-on-change', '--fail-on-drift');
    const again = await apply();

    expect(code).toBe(0);
    expect(planned.actions[0]).toMatchObject({
      action: 'keep',
      objects: [{ object: 'Contact', present: 2 }],
      why: 'applied, and its condition selects the 2 record(s) it masked, with the same rules: masked again they would only be masked twice',
    });
    expect(again.code).toBe(0);
    expect(world.calls.slice(from).filter((call) => !call.args.includes('--dry-run'))).toEqual([]);
    expect((await stateOf()).state?.serial).toBe(serial);
    expect(JSON.stringify(world.records('Contact'))).toBe(masked);
  });

  it('counts apart from the records it masked those that held nothing to mask, which are no drift of it', async () => {
    const [bare] = world.copyIn('Contact', [{ LastName: 'Copied' }]);

    const ran = await run(['apply', '--org', 'TGT', '--yes']);

    expect(ran.code, ran.said).toBe(0);
    expect(stdout.join('') + ran.said).toContain('Contact 2 masked, 1 with nothing to mask');
    expect((await stateOf()).state?.resources['customers']?.runs[0]?.objects).toEqual([
      { objectApiName: 'Contact', created: 0, refused: 0, masked: 2, nothingToMask: 1 },
    ]);
    const output = await run(['output', '--org', 'TGT', '--json']);
    expect(envOutputSchema.parse(output.answer).resources['customers']?.masked).toEqual({
      Contact: 2,
    });

    const kept = await plan('--fail-on-drift');
    expect(kept.code, kept.said).toBe(0);
    expect(kept.plan.actions[0]).toMatchObject({
      action: 'keep',
      objects: [{ object: 'Contact', present: 2 }],
      why: 'applied, and its condition selects the 2 record(s) it masked and the 1 with nothing to mask, with the same rules: masked again they would only be masked twice',
    });

    world.copyIn('Contact', [{ LastName: 'Copied', Email: 'late@example.com' }]);
    expect((await plan()).plan.actions[0]?.why).toContain(
      'Contact 4 under its condition, 2 masked and 1 with nothing to mask: 1 more, which hold ' +
        'their original values',
    );
    expect(fieldOf(bare, 'Email')).toBeUndefined();
  });

  it('wrote nothing where no record held anything to mask: an apply that then fails ends failed, exit 1, not partial', async () => {
    world.copyIn('Contact', [{ LastName: 'Bare' }, { LastName: 'Bare' }]);
    writeFile({
      ...twoMaskings(),
      resources: {
        customers: file({ where: "LastName = 'Bare'" }).resources.customers,
        own: { ...twoMaskings().resources.own, verify: true },
      },
    });

    const ran = await run(['apply', '--org', 'TGT', '--yes', '--json'], {
      runner: refusingAutomation,
    });

    const { steps } = envRunResultSchema.parse(ran.answer);
    expect(steps).toMatchObject([
      { resource: 'customers', status: 'applied', objects: [{ masked: 0, nothingToMask: 2 }] },
      { resource: 'own', status: 'failed' },
    ]);
    expect(ran.code, ran.said).toBe(1);
  });

  it('says drift once its condition selects records copied in since, and --replace-drifted masks them, the first snapshot kept', async () => {
    await apply();
    const first = (await stateOf()).state?.resources['customers']?.runs[0]?.snapshotId;
    const [late] = world.copyIn('Contact', [{ LastName: 'Copied', Email: 'late@example.com' }]);

    const drifted = await plan('--fail-on-drift');
    expect(drifted.code).toBe(3);
    expect(drifted.plan.actions[0]).toMatchObject({
      action: 'drifted',
      objects: [{ object: 'Contact', present: 2 }],
      why:
        'its condition selects other records than it masked: Contact 3 under its condition, 2 ' +
        'masked: 1 more, which hold their original values. Left as they are: --replace ' +
        'customers or --replace-drifted masks them all again',
    });
    // Negative control: left drifted, an apply writes nothing.
    expect((await apply()).code).toBe(0);
    expect(fieldOf(late, 'Email')).toBe('late@example.com');

    const replaced = await apply('--replace-drifted');
    expect(replaced.code, replaced.said).toBe(0);
    expect(replaced.result.plan.actions[0]?.why).toContain(
      `the values they held before any masking stay only in snapshot ${first}, run 1's, which destroy deletes`,
    );
    expect(fieldOf(late, 'Email')).not.toBe('late@example.com');
    const runs = (await stateOf()).state?.resources['customers']?.runs ?? [];
    expect(runs.map((run) => run.objects[0]?.masked)).toEqual([2, 3]);
    // Nothing is taken back first: the first snapshot stays, the second beside it.
    expect(snapshotsIn(await storeDirOf()).sort()).toEqual(
      runs.map((run) => run.snapshotId).sort(),
    );
    expect(runs.every((run) => run.takenBack === undefined)).toBe(true);
  });

  it('is not said to hold what it masked for plan --fail-on-drift when its dry run failed', async () => {
    await apply();
    expect((await plan('--fail-on-drift')).code).toBe(0);
    const failing: CommandRunner = async (script, args, signal) =>
      script === 'sandforge-dataops'
        ? { code: 1, stdout: '', stderr: 'ECONNRESET\n' }
        : world.runner(script, args, signal);

    const planned = await run(['plan', '--org', 'TGT', '--json', '--fail-on-drift'], {
      runner: failing,
    });

    expect(envPlanSchema.parse(planned.answer).actions[0]).toMatchObject({
      action: 'blocked',
      heldUnread: true,
      refusal: expect.stringContaining('what the org holds of it could not be read') as unknown,
    });
    expect(planned.code).toBe(3);
  });

  /** The file: a masking of every contact, or of those `where` selects, then a seed writing contacts. */
  const maskedThenSeeded = (where?: string) => ({
    customers: {
      kind: 'mask',
      rules: 'contact-points',
      object: 'Contact',
      ...(where !== undefined ? { where } : {}),
    },
    'demo-contacts': {
      kind: 'seed',
      dependsOn: ['customers'],
      objects: [
        {
          object: 'Contact',
          count: 2,
          fields: [
            { fieldApiName: 'LastName', ruleType: 'static', config: { staticValue: 'Copied' } },
          ],
        },
      ],
    },
  });

  it('keeps a masking of every contact beside the contacts a resource applied after it created, and says drift for a contact come from elsewhere', async () => {
    // A seed after the masking writes contacts it selects: they are the
    // environment's own, read in the seed's run, and no drift.
    writeFile(file({}, { resources: maskedThenSeeded() }));
    const applied = await apply();
    expect(applied.code, applied.said).toBe(0);

    const kept = await plan('--fail-on-drift');
    expect(kept.code, kept.said).toBe(0);
    expect(kept.plan.actions.find((action) => action.resource === 'customers')).toMatchObject({
      action: 'keep',
      objects: [{ object: 'Contact', present: 3 }],
      why:
        'applied, and its condition selects the 3 record(s) it masked, with the same rules, ' +
        'beside 2 the resources applied after it created since: masked again they would only ' +
        'be masked twice',
    });

    // Negative control: one more, copied in from elsewhere, is drift.
    world.copyIn('Contact', [{ LastName: 'Copied', Email: 'late@example.com' }]);
    const drifted = await plan('--fail-on-drift');
    expect(drifted.code).toBe(3);
    expect(drifted.plan.actions.find((action) => action.resource === 'customers')?.why).toBe(
      'its condition selects other records than it masked: Contact 6 under its condition, 3 ' +
        'masked, 2 created since by the resources applied after it: 1 more, which hold their ' +
        'original values. Left as they are: --replace customers or --replace-drifted masks ' +
        'them all again',
    );
  });

  it('keeps a masking with a condition beside the records the resources applied after it created that its condition selects, counted in the org by their ids, and says drift for a contact come from elsewhere', async () => {
    writeFile(file({}, { resources: maskedThenSeeded("LastName = 'Copied'") }));
    expect((await apply()).code).toBe(0);
    const seeded = world
      .records('Contact')
      .filter((row) => row['LastName'] === 'Copied' && !copied.includes(String(row['Id'])))
      .map((row) => String(row['Id']));
    expect(seeded).toHaveLength(2);
    const asked: string[] = [];
    const query = world.org.query.bind(world.org);
    vi.spyOn(world.org, 'query').mockImplementation((soql, options) => {
      asked.push(soql);
      return query(soql, options);
    });

    const kept = await plan('--fail-on-drift');
    expect(kept.code, kept.said).toBe(0);
    expect(kept.plan.actions.find((action) => action.resource === 'customers')).toMatchObject({
      action: 'keep',
      objects: [{ object: 'Contact', present: 2 }],
      why:
        'applied, and its condition selects the 2 record(s) it masked, with the same rules, ' +
        'beside 2 the resources applied after it created since: masked again they would only ' +
        'be masked twice',
    });
    // Counted by the ids the seed's run names, under the masking's own condition.
    expect(asked).toContainEqual(
      `SELECT COUNT() FROM Contact WHERE (LastName = 'Copied') AND Id IN ` +
        `(${seeded.map((id) => `'${id}'`).join(', ')})`,
    );

    // Negative control: one more under its condition, copied in from
    // elsewhere, is drift: its id is no run's.
    world.copyIn('Contact', [{ LastName: 'Copied', Email: 'late@example.com' }]);
    const drifted = await plan('--fail-on-drift');
    expect(drifted.code).toBe(3);
    expect(drifted.plan.actions.find((action) => action.resource === 'customers')?.why).toBe(
      'its condition selects other records than it masked: Contact 5 under its condition, 2 ' +
        'masked, 2 created since by the resources applied after it: 1 more, which hold their ' +
        'original values. Left as they are: --replace customers or --replace-drifted masks ' +
        'them all again',
    );
  });

  it('says drift for a masking with a condition beside records whose run no longer names them, which a count under its condition does not tell apart', async () => {
    writeFile(file({}, { resources: maskedThenSeeded("LastName = 'Copied'") }));
    expect((await apply()).code).toBe(0);
    // The seed's run file and its summary gone: its ids are no longer known.
    const seedRun = (await stateOf()).state?.resources['demo-contacts']?.runs.at(-1);
    rmSync(join(journalDir, 'seed-runs'), { recursive: true, force: true });
    rmSync((await stateOf()).store.fileOf(ORG_ID, ENV, seedRun?.summary ?? ''), { force: true });

    const drifted = await plan('--fail-on-drift');
    expect(drifted.code).toBe(3);
    expect(drifted.plan.actions.find((action) => action.resource === 'customers')?.why).toBe(
      'its condition selects other records than it masked: Contact 4 under its condition, 2 ' +
        'masked: 2 more, which hold their original values, unless they are among the 2 the ' +
        'resources applied after it created since, whose ids could not be counted under its ' +
        'condition. Left as they are: --replace customers or --replace-drifted masks them all ' +
        'again',
    );
  });

  it('keeps, once applied, a resource the apply kept while the masking it depends on was replaced: applied twice, the second writes nothing', async () => {
    // A seed after the masking, of contacts its condition does not select.
    const resources = {
      ...maskedThenSeeded("LastName = 'Copied'"),
      'demo-contacts': {
        kind: 'seed',
        dependsOn: ['customers'],
        objects: [
          {
            object: 'Contact',
            count: 2,
            fields: [
              { fieldApiName: 'LastName', ruleType: 'static', config: { staticValue: 'Demo' } },
            ],
          },
        ],
      },
    };
    writeFile(file({}, { resources }));
    expect((await apply()).code).toBe(0);
    // The masking's rules change: it masks again, and the seed after it,
    // whose records a masking does not make again, is kept.
    writeFile(
      file({}, { resources }, [
        { fieldPattern: 'Contact.Email', ruleType: 'fake' },
        { fieldPattern: 'Contact.Phone', ruleType: 'mask', config: { maskKeepLast: 3 } },
      ]),
    );
    const replaced = await apply();
    expect(replaced.code, replaced.said).toBe(0);
    expect(replaced.result.plan.actions.map((action) => [action.resource, action.action])).toEqual([
      ['customers', 'replace'],
      ['demo-contacts', 'keep'],
    ]);
    const serial = (await stateOf()).state?.serial;

    const again = await plan('--fail-on-change');

    expect(again.code, again.said).toBe(0);
    expect(again.plan.actions.find((action) => action.resource === 'demo-contacts')).toMatchObject({
      action: 'keep',
      why: 'applied, and the org holds its 2 record(s) as written',
    });
    expect((await apply()).code).toBe(0);
    expect((await stateOf()).state?.serial).toBe(serial);
  });

  it('replaces a masking whose rules changed, saying what a replace keeps', async () => {
    await apply();
    writeFile(file({}, {}, [...RULES, { fieldPattern: 'Contact.LastName', ruleType: 'fake' }]));

    const { plan: planned } = await plan();

    expect(planned.actions[0]).toMatchObject({ action: 'replace', objects: [{ wouldCreate: 2 }] });
    expect(planned.actions[0]?.why).toMatch(
      /^replaced: what it writes changed in the file since it was applied; it masks again what its condition selects, the records it masked before a second time, and gives nothing back first: the values they held before any masking stay only in snapshot \S+-snapshot, run 1's, which destroy deletes$/,
    );
  });

  it('output names no record of a masking, which creates none: what it masked and its snapshot, then that a destroy left them masked', async () => {
    await apply();
    const snapshot = (await stateOf()).state?.resources['customers']?.runs[0]?.snapshotId;

    const applied = await run(['output', '--org', 'TGT', '--json']);

    expect(applied.code).toBe(0);
    expect(envOutputSchema.parse(applied.answer).resources['customers']).toEqual({
      kind: 'mask',
      status: 'applied',
      run: 1,
      records: {},
      masked: { Contact: 2 },
      snapshotId: snapshot,
      why: OUTPUT_MASK_WHY,
    });

    await destroy();
    const destroyed = await run(['output', '--org', 'TGT', '--json']);

    expect(destroyed.code).toBe(0);
    expect(envOutputSchema.parse(destroyed.answer).resources['customers']).toEqual({
      kind: 'mask',
      status: 'destroyed',
      run: 1,
      records: {},
      why: OUTPUT_MASK_DESTROYED_WHY,
    });
  });

  it('never unmasks: destroy deletes its store, the snapshot with it, and leaves every masked value masked', async () => {
    await apply();
    const masked = JSON.stringify(world.records('Contact'));
    const store = await storeDirOf();
    const snapshot = (await stateOf()).state?.resources['customers']?.runs[0]?.snapshotId;
    expect(existsSync(store)).toBe(true);

    const destroyed = await destroy();

    expect(destroyed.code, destroyed.said).toBe(0);
    expect(destroyed.result.plan.actions[0]).toMatchObject({
      action: 'delete',
      kind: 'mask',
      objects: [{ object: 'Contact', present: 2 }],
    });
    expect(destroyed.result.plan.actions[0]?.why).toContain('destroy, which never unmasks');
    expect(destroyed.said).toContain(
      `customers: its records stay masked — destroy never unmasks —, and its snapshot ${snapshot}, the only copy of the values they held, deleted from this machine with its store`,
    );
    expect(existsSync(store)).toBe(false);
    expect(JSON.stringify(world.records('Contact'))).toBe(masked);
    expect(world.calls.some((call) => call.args.includes('--restore'))).toBe(false);
    const kept = (await stateOf()).state?.resources['customers'];
    expect(kept?.status).toBe('destroyed');
    expect(kept?.runs.every((run) => run.takenBack === true)).toBe(true);
    expect(destroyed.result.steps).toEqual([
      expect.objectContaining({
        phase: 'remove',
        script: 'sandforge-dataops',
        status: 'destroyed',
        objects: [expect.objectContaining({ object: 'Contact', deleted: 0, kept: 0, masked: 2 })],
      }),
    ]);
  });

  it('says of a destroy whose masking found no record that none was masked, never that its records stay masked', async () => {
    writeFile(file({ where: "LastName = 'Nobody'" }));
    const applied = await apply();
    expect(applied.code, applied.said).toBe(0);

    const destroyed = await destroy();

    expect(destroyed.code, destroyed.said).toBe(0);
    expect(destroyed.said).toContain('customers: no run of it masked a record');
    expect(destroyed.said).not.toContain('stay masked');
    expect(JSON.stringify(destroyed.result.steps)).toContain('no run of it masked a record');
    expect(JSON.stringify(destroyed.result.steps)).not.toContain('left masked');
  });

  it('deletes with its store the snapshot of a masking stopped before it answered, which the state does not name', async () => {
    await apply();
    const store = await storeDirOf();
    // A second snapshot the state names not, as a masking killed after its snapshot leaves one.
    const meta = JSON.parse(readFileSync(join(store, 'snapshots.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    const [key] = Object.keys(meta).filter((k) => k.endsWith('-snapshot'));
    meta['backup:cli-killed-snapshot'] = meta[key ?? ''];
    writeFileSync(join(store, 'snapshots.json'), JSON.stringify(meta));

    const destroyed = await destroy();

    expect(destroyed.code).toBe(0);
    expect(destroyed.said).toContain('cli-killed-snapshot');
    expect(existsSync(store)).toBe(false);
  });

  it('takes a mask resource out of the file as a destroy does: its store deleted, its records left masked', async () => {
    await apply();
    const masked = JSON.stringify(world.records('Contact'));
    writeFile({ version: 1, name: ENV, resources: {} });

    const { plan: planned } = await plan();
    const applied = await apply();

    expect(planned.actions[0]).toMatchObject({ action: 'delete', kind: 'mask' });
    expect(planned.actions[0]?.why).toContain('in the state, gone from the file');
    expect(applied.code, applied.said).toBe(0);
    expect(existsSync(await storeDirOf())).toBe(false);
    expect(JSON.stringify(world.records('Contact'))).toBe(masked);
  });

  it('says, as its kind changes, that its store is deleted with its snapshots and its records stay masked', async () => {
    await apply();
    const masked = JSON.stringify(world.records('Contact'));
    writeFile({
      version: 1,
      name: ENV,
      resources: {
        customers: {
          kind: 'seed',
          seed: 1,
          objects: [
            {
              object: 'Account',
              count: 1,
              fields: [{ fieldApiName: 'Name', ruleType: 'static', config: { staticValue: 'A' } }],
            },
          ],
        },
      },
    });

    const { plan: planned } = await plan();
    const applied = await apply();

    expect(planned.actions[0]).toMatchObject({ action: 'replace', kind: 'seed' });
    expect(planned.actions[0]?.why).toContain(
      'its kind changed from mask to seed: its records stay masked, and its store, ',
    );
    expect(planned.actions[0]?.why).toContain(
      'is deleted from this machine with its snapshots, the only copy of the values they held',
    );
    expect(planned.actions[0]?.why).not.toContain('its runs are taken back first');
    expect(applied.code, applied.said).toBe(0);
    expect(existsSync(await storeDirOf())).toBe(false);
    expect(JSON.stringify(world.records('Contact'))).toBe(masked);
  });

  it('says nothing of a masking before of a resource that was a seed until now', async () => {
    const masking = JSON.parse(readFileSync(join(project, 'sandforge.yaml'), 'utf8')) as object;
    writeFile({
      version: 1,
      name: ENV,
      resources: {
        customers: {
          kind: 'seed',
          seed: 1,
          objects: [
            {
              object: 'Account',
              count: 2,
              fields: [{ fieldApiName: 'Name', ruleType: 'static', config: { staticValue: 'A' } }],
            },
          ],
        },
      },
    });
    expect((await apply()).code).toBe(0);
    writeFile(masking);

    const { plan: planned } = await plan();

    // It said "the records it masked before a second time, and takes nothing
    // back first" of a seed whose runs are taken back first.
    expect(planned.actions[0]).toMatchObject({ action: 'replace', kind: 'mask' });
    expect(planned.actions[0]?.why).toBe(
      'replaced: what it writes changed in the file since it was applied; its kind changed from ' +
        'seed to mask: what its runs created is deleted first, Account 2 in the org',
    );
  });

  it('applied again after a stopped masking masks what its condition selects, and destroy takes the stopped run’s snapshot too', async () => {
    let heard: ((signal: 'SIGTERM') => void) | undefined;
    world.onUpdate = () => {
      heard?.('SIGTERM');
      world.onUpdate = undefined;
    };
    const stopped = await run(['apply', '--org', 'TGT', '--yes', '--json'], {
      onStop: (hear) => {
        heard = hear;
        return () => {
          heard = undefined;
        };
      },
      // What the runner sends the script once the apply is stopped: SIGINT,
      // which the script, in this process, hears as its own.
      runner: async (script, args, signal) => {
        const interrupt = (): void => {
          process.emit('SIGINT');
        };
        signal.addEventListener('abort', interrupt, { once: true });
        try {
          return await world.runner(script, args, signal);
        } finally {
          signal.removeEventListener('abort', interrupt);
        }
      },
    });
    expect(stopped.code).toBe(143);
    expect((await stateOf()).state?.resources['customers']?.status).toBe('applying');

    const { plan: planned } = await plan();
    expect(planned.actions[0]?.why).toContain('its last masking was stopped part way');
    const again = await apply();
    expect(again.code, again.said).toBe(0);
    expect(fieldOf(copied[1], 'Email')).not.toBe('grace@example.com');

    const store = await storeDirOf();
    expect(snapshotsIn(store).length).toBeGreaterThanOrEqual(2);
    expect((await destroy()).code).toBe(0);
    expect(existsSync(store)).toBe(false);
  });
});

describe('what refuses a mask resource', () => {
  it('blocks a set naming a field the org lacks, dry-run first, in the script’s own words, and writes nothing', async () => {
    writeFile(file({}, {}, [...RULES, { fieldPattern: 'Contact.Nickname__c', ruleType: 'fake' }]));
    const before = JSON.stringify(world.records('Contact'));

    const { plan: planned } = await plan();
    const applied = await apply();

    expect(planned.actions[0]).toMatchObject({ action: 'blocked' });
    expect(planned.actions[0]?.refusal).toBe(
      `its own dry run says a real run would be refused: ${missingFieldLine('Contact', 'Nickname__c')}`,
    );
    // Under the code the masking itself is refused with, read by a job.
    expect(planned.actions[0]?.refusalCodes).toEqual(['MASKING_FIELDS_UNSEEN']);
    expect(planned.refusalCodes).toEqual(['MASKING_FIELDS_UNSEEN']);
    expect(applied.code).toBe(1);
    expect(maskings()).toEqual([]);
    expect(JSON.stringify(world.records('Contact'))).toBe(before);
    // Negative control: the same set without it masks.
    writeFile(file());
    expect((await apply()).code).toBe(0);
  });

  it('refuses a rule set with no rule for its object before any org is reached, exit 2', async () => {
    writeFile(file({ object: 'Lead', where: undefined }));

    const ran = await run(['validate', '--json']);

    expect(ran.code).toBe(2);
    expect(JSON.stringify(ran.answer)).toContain(
      'the rule set contact-points has no rule for Lead: a run would mask nothing',
    );
    expect(world.calls).toEqual([]);
  });

  it('is refused on an org whose kind the file does not allow, and on a sandbox it does not list, by the guards every resource meets', async () => {
    worldOf({ sandbox: true });
    const notAllowed = await run(['plan', '--org', 'TGT', '--json']);
    expect(envRefusalAnswerSchema.parse(notAllowed.answer).refusal.code).toBe('KIND');

    writeFile(file({}, { targets: { kinds: ['sandbox'], sandboxes: ['00D000000000001AAA'] } }));
    const notListed = await run(['plan', '--org', 'TGT', '--json']);
    expect(envRefusalAnswerSchema.parse(notListed.answer).refusal.code).toBe('NOT_LISTED');

    worldOf({ sandbox: false, edition: 'Enterprise Edition' });
    const production = await run(['plan', '--org', 'TGT', '--json']);
    expect(envRefusalAnswerSchema.parse(production.answer).refusal.code).toBe('PRODUCTION');
    expect(world.calls).toEqual([]);

    // Negative control: the sandbox listed by its Organization Id, applied once its state is accepted missing.
    worldOf({ sandbox: true });
    writeFile(file({}, { targets: { kinds: ['sandbox'], sandboxes: [ORG_ID] } }));
    expect((await apply('--accept-no-state')).code).toBe(0);
    expect(fieldOf(copied[0], 'Email')).not.toBe('ada@example.com');
  });

  it('refuses a file asking a checkpoint before the first write beside a mask resource, exit 2', async () => {
    writeFile(file({}, { checkpoint: { before: true } }));

    const ran = await run(['plan', '--org', 'TGT', '--json']);

    expect(ran.code).toBe(2);
    expect(ran.said).toContain('destroy --rewind would put them back into the org');
    expect(world.calls).toEqual([]);
  });
});
