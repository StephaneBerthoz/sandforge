import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
import { EnvWorld } from './testing/envWorld.js';
import { main, type EnvCliDeps } from './sandforge-env.js';

/*
 * `sandforge env plan --summary <file.md>`: the plan in Markdown, for a pull
 * request, and in the step summary of a GitHub Actions job.
 */

// Ids whose last three characters are the checksum of the first fifteen, as the org gives them.
const ORG_ID = '00D000000000009EAA';
const T0 = Date.parse('2026-12-03T09:00:00.000Z');

let dir: string;
let project: string;
let journalDir: string;
let world: EnvWorld;
let stdout: string[];
let stderr: string[];
let exitCode: number | undefined;
let stepSummary: string | undefined;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  dir = mkdtempSync(join(tmpdir(), 'sandforge-env-summary-'));
  project = join(dir, 'project');
  mkdirSync(join(project, '.git'), { recursive: true });
  writeFileSync(
    join(project, 'sandforge.yaml'),
    JSON.stringify({
      version: 1,
      name: 'case-flow',
      resources: {
        accounts: {
          kind: 'seed',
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
    }),
  );
  journalDir = join(dir, 'journal');
  world = new EnvWorld({
    organizationId: ORG_ID,
    sandbox: false,
    edition: 'Developer Edition',
    tick: () => vi.setSystemTime(Date.now() + 30_000),
  });
  stepSummary = process.env['GITHUB_STEP_SUMMARY'];
  delete process.env['GITHUB_STEP_SUMMARY'];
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
  if (stepSummary === undefined) delete process.env['GITHUB_STEP_SUMMARY'];
  else process.env['GITHUB_STEP_SUMMARY'] = stepSummary;
  process.exitCode = undefined;
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const deps = (): EnvCliDeps => ({
  runner: world.runner,
  journalDir,
  locksDir: join(dir, 'locks'),
  onStop: () => () => undefined,
  cwd: project,
});

async function run(args: string[]): Promise<{ code: number; said: string }> {
  stdout.length = 0;
  stderr.length = 0;
  process.exitCode = undefined;
  exitCode = undefined;
  try {
    await main(['node', 'sandforge-env.ts', ...args], deps());
  } catch (err: unknown) {
    if (!(err instanceof Error) || !err.message.startsWith('exit ')) throw err;
  }
  // Without --json, what it says goes to stdout; with it, to stderr.
  return {
    code: exitCode ?? Number(process.exitCode ?? 0),
    said: `${stderr.join('')}${args.includes('--json') ? '' : stdout.join('')}`,
  };
}

describe('sandforge env plan --summary', () => {
  it('writes the plan in Markdown, names and counts alone, and says where', async () => {
    const summary = join(dir, 'plan.md');
    const ran = await run([
      'plan',
      '--org',
      'TGT',
      '--accept-no-state',
      '--json',
      '--summary',
      summary,
    ]);
    expect(ran.code).toBe(0);
    const text = readFileSync(summary, 'utf8');
    expect(text).toMatch(/^### sandforge env plan: case-flow on TGT\n/);
    expect(text).toContain('| accounts | seed | create | Account 2 to write |');
    expect(text).not.toContain(ORG_ID);
    expect(ran.said).toContain(`summary of the plan written to ${summary}`);
    // The answer on stdout is the plan's JSON alone, as without it.
    expect(() => JSON.parse(stdout.join('')) as unknown).not.toThrow();
  });

  it('appends it to the step summary of a GitHub Actions job', async () => {
    const step = join(dir, 'step-summary.md');
    writeFileSync(step, '## Tests\n');
    process.env['GITHUB_STEP_SUMMARY'] = step;
    const summary = join(dir, 'plan.md');
    const ran = await run(['plan', '--org', 'TGT', '--accept-no-state', '--summary', summary]);
    expect(ran.code).toBe(0);
    expect(readFileSync(step, 'utf8')).toBe(`## Tests\n\n${readFileSync(summary, 'utf8')}`);
    expect(ran.said).toContain(`and to the job's step summary, ${step}`);
  });

  it('writes no step summary unless the line asks for the summary', async () => {
    const step = join(dir, 'step-summary.md');
    process.env['GITHUB_STEP_SUMMARY'] = step;
    expect((await run(['plan', '--org', 'TGT', '--accept-no-state'])).code).toBe(0);
    expect(existsSync(step)).toBe(false);
  });

  it('is refused, on 2 and before any org, without a file or on another command', async () => {
    vi.mocked(loadOrg).mockClear();
    const bare = await run(['plan', '--org', 'TGT', '--summary']);
    expect(bare.code).toBe(2);
    expect(bare.said).toContain('--summary');
    const apply = await run(['apply', '--org', 'TGT', '--summary', join(dir, 'plan.md')]);
    expect(apply.code).toBe(2);
    expect(apply.said).toContain('--summary');
    expect(vi.mocked(loadOrg)).not.toHaveBeenCalled();
    expect(world.calls).toEqual([]);
  });
});
