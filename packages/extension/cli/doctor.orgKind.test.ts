import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runDoctor, type DoctorAnswer } from './doctor.js';

/** The org `--org` loads, and what its Organization record says, as each test sets them. */
const world = vi.hoisted(() => ({
  scratch: false,
  record: undefined as undefined | { sandbox: boolean; edition?: string },
  refusal: undefined as undefined | Error,
  queries: 0,
}));

vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({
    alias,
    username: 'owner@example.com',
    instanceUrl: 'https://acme.my.salesforce.com',
    accessToken: 'token',
    ...(world.scratch ? { scratch: true } : {}),
  })),
  makeConn: vi.fn(() => ({})),
}));

vi.mock('../src/core/precheck/orgKindLive.js', async (importActual) => {
  const actual = await importActual<typeof import('../src/core/precheck/orgKindLive.js')>();
  return {
    ...actual,
    typeTarget: vi.fn(async () => {
      world.queries++;
      if (world.refusal !== undefined) throw world.refusal;
      return { id: '00D000000000001AAA', ...world.record };
    }),
  };
});

/** What the org of `--org` reads as, each read through the org's own record. */
describe('what sandforge doctor --org reads an org as', () => {
  let folder: string;
  let answered: string[];

  async function doctorOrg(): Promise<{ code: number; line?: DoctorAnswer['checks'][number] }> {
    const code = await runDoctor(
      { json: true, org: 'acme-qa' },
      {
        version: '1.92.0',
        env: { SANDFORGE_JOURNAL_DIR: join(folder, 'journal') },
        cwd: folder,
        terminal: false,
        locate: async () => ({ sf: [], node: [] }),
        ask: async () => ({ stdout: '@salesforce/cli/2.159.7\n', stderr: '', runs: 1 }),
        listOrgs: async () => ({
          stdout: JSON.stringify({
            status: 0,
            result: { nonScratchOrgs: [{ alias: 'acme-uat', isSandbox: true }] },
          }),
          stderr: '',
          ended: { exitCode: 0 },
        }),
        say: () => undefined,
        answer: (text) => answered.push(text),
      },
    );
    const answer = JSON.parse(answered.join('')) as DoctorAnswer;
    return { code, line: answer.checks.find((each) => each.check === 'org') };
  }

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'sandforge-doctor-org-'));
    answered = [];
    world.scratch = false;
    world.record = undefined;
    world.refusal = undefined;
    world.queries = 0;
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it('reads a Developer Edition org, a sandbox and a production org by their record, one query each', async () => {
    world.record = { sandbox: false, edition: 'Developer Edition' };
    expect((await doctorOrg()).line?.said).toBe(
      '<alias>: its session works; a Developer Edition org, which SandForge writes to.',
    );
    answered = [];
    world.record = { sandbox: true };
    expect((await doctorOrg()).line?.status).toBe('ok');
    answered = [];
    world.record = { sandbox: false, edition: 'Enterprise Edition' };
    const production = await doctorOrg();
    expect(production.line?.status).toBe('warn');
    expect(production.line?.said).toMatch(/a production org, which SandForge writes nothing to/);
    expect(world.queries).toBe(3);
  });

  it('reads a scratch org as one by its record, and as one SandForge writes nothing to where its user may not read it', async () => {
    world.scratch = true;
    world.record = { sandbox: true };
    expect((await doctorOrg()).line?.said).toBe(
      '<alias>: its session works; a scratch org, which SandForge writes to.',
    );
    // Every command that writes reads the record first, a scratch org's too, and
    // refuses under ORG_UNTYPED an org that will not show it.
    answered = [];
    world.refusal = Object.assign(new Error("sObject type 'Organization' is not supported."), {
      errorCode: 'INVALID_TYPE',
    });
    const { line } = await doctorOrg();
    expect(line?.said).toContain('SandForge writes nothing to it');
    expect(line?.fix).toBe(
      'Give the user View Setup and Configuration, or sign in as a user who has it.',
    );
  });

  it('says an org that will not say what it is as one SandForge writes nothing to', async () => {
    world.refusal = Object.assign(new Error('INSUFFICIENT_ACCESS: no access'), {
      errorCode: 'INSUFFICIENT_ACCESS',
    });
    const { code, line } = await doctorOrg();
    expect(code).toBe(0);
    expect(line?.status).toBe('warn');
    expect(line?.fix).toBe(
      'Give the user View Setup and Configuration, or sign in as a user who has it.',
    );
  });

  it('says a session the org refused as a line to fix, with the line that signs in again', async () => {
    world.refusal = Object.assign(new Error('INVALID_SESSION_ID: Session expired or invalid'), {
      errorCode: 'INVALID_SESSION_ID',
    });
    const { code, line } = await doctorOrg();
    expect(code).toBe(1);
    expect(line).toEqual({
      check: 'org',
      status: 'fix',
      said: 'INVALID_SESSION_ID: Session expired or invalid',
      fix: 'sf org login web --alias <alias>',
    });
  });
});
