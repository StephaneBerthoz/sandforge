import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { commandOf, typedWord } from './invocation.js';
import { loadOrg, makeConn } from './sfSession.js';
import { main, type LeftDeps } from './sandforge-audit.js';
import { fakeId, runFile } from '../src/modules/audit/orgInventory.fixtures.js';

vi.mock('./sfSession.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));

/*
 * `audit --left` of a production org. Every removal of the command line is
 * refused there (`PRODUCTION_TARGET`), and the audit gave the line of one for
 * what an earlier run left: the org is asked what it is before a line is given.
 */

const ORG = '00D000000000002AAA';

describe('audit --left of a production org', () => {
  let dir: string;
  let out: string;
  /** What the org answers of itself, and what it was asked. */
  let answers: { sandbox: boolean; edition: string };
  let asked: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-audit-production-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
    vi.stubEnv('HOME', dir);
    vi.stubEnv('USERPROFILE', dir);
    out = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
      out += String(text);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    answers = { sandbox: false, edition: 'Enterprise Edition' };
    asked = [];
    orgAt('https://example.my.salesforce.com');
    vi.mocked(makeConn).mockReset();
    vi.mocked(makeConn).mockReturnValue({
      query: async (soql: string) => {
        asked.push(soql);
        const record = soql.includes('IsSandbox')
          ? { Id: ORG, IsSandbox: answers.sandbox }
          : { OrganizationType: answers.edition };
        return { records: [record], totalSize: 1 };
      },
    } as unknown as ReturnType<typeof makeConn>);
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  /** The org as sf shows it, at `instanceUrl`. */
  function orgAt(instanceUrl: string): void {
    vi.mocked(loadOrg).mockReset();
    vi.mocked(loadOrg).mockResolvedValue({
      alias: 'TGT',
      username: 'someone@example.com.test',
      instanceUrl,
      accessToken: 'not-a-token',
      orgId: ORG,
    });
  }

  const target = { targetOrgId: ORG, targetOrganizationId: ORG };
  /** A copy of Autopilot left in the org, and what `--left` says, in text or as JSON. */
  const copyLeft = (): string =>
    runFile(dir, 'autopilot-runs', 'copy', target, [['Account', [fakeId('001', 1)]]]);
  const left = async (...more: string[]): Promise<string> => {
    out = '';
    await main(['node', 'audit', '--org', 'TGT', '--left', ...more]);
    return out;
  };

  it('gives no line of a removal the command refuses there, and says who deletes what is left', async () => {
    copyLeft();

    const said = await left();

    expect(said).toContain('left: Account 1');
    expect(said).toContain(
      'SandForge deletes nothing in a production org: what it left stays there until someone ' +
        'deletes it in the org itself',
    );
    expect(said).not.toContain('--remove');
    // Something is left all the same.
    expect(process.exitCode).toBe(1);
    // Asked of the org once, over the session its Organization Id was read by.
    expect(asked).toHaveLength(2);
    expect(vi.mocked(loadOrg)).toHaveBeenCalledTimes(1);

    const answer = JSON.parse(await left('--json')) as { rows: Array<{ takeBack: unknown }> };
    expect(answer.rows[0]?.takeBack).toEqual({ none: 'production' });
  });

  it('keeps of a run cut short during a call the listing of what its user created then, and names no sweep that deletes', async () => {
    const file = runFile(dir, 'sync-runs', 'cut', target, [], {
      ended: false,
      lines: [
        { sending: { object: 'Task', rows: 20, at: '2026-12-01T10:02:00.000Z' } },
        {
          sending: { object: 'Case', rows: 300, at: '2026-12-01T10:03:00.000Z', job: '750A' },
        },
      ],
    });

    const said = await left();

    const line = `${commandOf('sync')} --remove ${typedWord(file)} --target TGT --sweep-list`;
    expect(said).toContain(`list what the run's user created then, deleting nothing: ${line}`);
    expect(said).toContain('look for it among what the run');
    expect(said).not.toMatch(/--sweep deletes|deletes what it (ties|created)|give back:/);

    const answer = JSON.parse(await left('--json')) as { rows: Array<{ takeBack: unknown }> };
    expect(answer.rows[0]?.takeBack).toEqual({ line, none: 'production' });
  });

  it.each([
    ['a Developer Edition', 'https://example.develop.my.salesforce.com', 2],
    [
      'a sandbox by its address, which it does not ask',
      'https://example--uat.sandbox.my.salesforce.com',
      0,
    ],
    [
      'a scratch org by its address, which it does not ask',
      'https://example.scratch.my.salesforce.com',
      0,
    ],
  ])('gives the line in %s', async (_name, instanceUrl, requests) => {
    answers = { sandbox: false, edition: 'Developer Edition' };
    orgAt(instanceUrl);
    const file = copyLeft();

    expect(await left()).toContain(`--remove ${typedWord(file)} --target TGT --preview`);
    expect(asked).toHaveLength(requests);
  });

  it('asks the org nothing when no run left something there', async () => {
    expect(await left()).toContain('Nothing left in TGT');
    expect(asked).toEqual([]);
  });

  it('keeps the line of an org that does not say what it is', async () => {
    const file = copyLeft();
    const deps: LeftDeps = {
      organizationIdOf: async () => ORG,
      productionOf: async () => {
        throw new Error('INSUFFICIENT_ACCESS');
      },
      sessionOf: async () => {
        throw new Error('no session');
      },
      sasDirs: () => [],
      muteLeasesDir: () => join(dir, 'mute-leases'),
    };

    await main(['node', 'audit', '--org', 'TGT', '--left'], deps);

    expect(out).toContain(`--remove ${typedWord(file)} --target TGT --preview`);
  });
});
