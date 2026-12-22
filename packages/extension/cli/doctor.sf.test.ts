import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetSfReading } from '../src/core/connection/sfRun.js';
import { stubSf } from '../src/test/stubSf.js';
import { runDoctor, type DoctorAnswer } from './doctor.js';
import { commandOf } from './invocation.js';

/** What the stub prints for `sf --version`. */
const VERSION = `if (line === '--version') writeSync(1, '@salesforce/cli/2.159.7 linux-x64 node-v22.11.0\\n');`;

/** The orgs of the fixtures, and what no output may hold of them. */
const DE = {
  alias: 'acme-dev',
  username: 'dev.owner@example.com',
  orgId: '00D000000000001AAA',
  instanceUrl: 'https://acme-dev.my.salesforce.com',
  isSandbox: false,
  orgEdition: 'Developer Edition',
};
const PROD = {
  alias: 'acme-prod',
  username: 'prod.owner@example.com',
  orgId: '00D000000000003AAA',
  instanceUrl: 'https://acme.my.salesforce.com',
  isSandbox: false,
  orgEdition: 'Enterprise Edition',
};
const PRIVATE = [DE, PROD].flatMap((org) => [
  org.alias,
  org.username,
  org.orgId,
  new URL(org.instanceUrl).host,
]);

/** An `sf org list` that answers with `orgs`, and exits on `code`. */
function listing(orgs: unknown, code = 0): string {
  return `if (line.startsWith('org list')) { print(${JSON.stringify(orgs)}); process.exitCode = ${code}; }`;
}

describe('sandforge doctor, against an sf that is a process of its own', () => {
  let folder: string;
  let said: string[];
  let answered: string[];

  /** Run the report with `sf` the stub of `body`, or none when `body` is undefined. */
  async function doctor(
    body: string | undefined,
    options: { json?: boolean; terminal?: boolean; sfTimeoutMs?: number; org?: string } = {},
  ): Promise<number> {
    const bin = join(folder, 'bin');
    if (body === undefined) {
      mkdirSync(bin, { recursive: true });
      vi.stubEnv('PATH', bin);
    } else {
      vi.stubEnv('PATH', stubSf(bin, body).path);
    }
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(folder, 'journal'));
    return runDoctor(
      { json: options.json ?? false, ...(options.org !== undefined ? { org: options.org } : {}) },
      {
        version: '1.92.0',
        env: process.env,
        cwd: folder,
        terminal: options.terminal ?? true,
        ...(options.sfTimeoutMs !== undefined ? { sfTimeoutMs: options.sfTimeoutMs } : {}),
        say: (line) => said.push(line),
        answer: (text) => answered.push(text),
      },
    );
  }

  function answer(): DoctorAnswer {
    return JSON.parse(answered.join('')) as DoctorAnswer;
  }

  beforeEach(() => {
    resetSfReading();
    folder = mkdtempSync(join(tmpdir(), 'sandforge-doctor-sf-'));
    said = [];
    answered = [];
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  });

  it('says how to install sf where the PATH holds none, and ends on 1', async () => {
    const code = await doctor(undefined, { json: true });

    expect(code).toBe(1);
    const sf = answer().checks.find((line) => line.check === 'sf');
    expect(sf?.status).toBe('fix');
    expect(sf?.fix).toBe('npm install -g @salesforce/cli');
  });

  it('says an sf that prints nothing, through its pipe or to a file, as one to install again', async () => {
    const code = await doctor('', { json: true });

    expect(code).toBe(1);
    const sf = answer().checks.find((line) => line.check === 'sf');
    expect(sf?.status).toBe('fix');
    expect(sf?.said).toMatch(
      /ended without an error and printed nothing, through a pipe or to a file\.$/,
    );
  });

  it('stops an sf that does not answer at its limit, and the list of orgs with it', async () => {
    const started = Date.now();
    const code = await doctor('setTimeout(() => undefined, 20_000);', {
      json: true,
      sfTimeoutMs: 1_500,
    });

    expect(code).toBe(1);
    expect(Date.now() - started).toBeLessThan(15_000);
    const sf = answer().checks.find((line) => line.check === 'sf');
    expect(sf?.said).toMatch(/did not say its version within 2 s\.$/);
    expect(answer().checks.find((line) => line.check === 'orgs')?.status).toBe('warn');
  }, 30_000);

  it('asks for a first sign-in where sf holds no org', async () => {
    const code = await doctor(
      `${VERSION} ${listing({ status: 1, name: 'noOrgsFound', message: 'No orgs found.' }, 1)}`,
      { json: true },
    );

    expect(code).toBe(1);
    expect(answer().next.line).toBe('sf org login web --alias DEV');
  });

  it('calls no machine ready whose only org is a production one, and says none of it', async () => {
    const code = await doctor(
      `${VERSION} ${listing({ status: 0, result: { nonScratchOrgs: [PROD] } })}`,
      { json: true },
    );

    expect(code).toBe(1);
    expect(answer().orgs?.production).toBe(1);
    const printed = `${answered.join('')}\n${said.join('\n')}`;
    for (const secret of PRIVATE) expect(printed).not.toContain(secret);
  });

  it('names a new scratch org for one Salesforce deleted, read as sf shows it, and no sign-in', async () => {
    const scratch = {
      alias: 'feature-1',
      username: 'test-abc@example.com',
      orgId: '00D000000000004AAA',
      instanceUrl: 'https://feature-1.scratch.my.salesforce.com',
      devHubUsername: 'hub@example.com',
    };
    const display = {
      status: 0,
      result: {
        id: scratch.orgId,
        username: scratch.username,
        instanceUrl: scratch.instanceUrl,
        devHubId: '00D000000000009AAA',
        expirationDate: '2020-01-31',
        status: 'Active',
      },
    };
    const code = await doctor(
      `${VERSION} ${listing({ status: 0, result: { scratchOrgs: [scratch] } })} ` +
        `if (line.startsWith('org display')) print(${JSON.stringify(display)});`,
      { json: true, org: scratch.alias },
    );

    expect(code).toBe(1);
    const org = answer().checks.find((line) => line.check === 'org');
    expect(org?.said).toMatch(/^The scratch org '<alias>' expired on 2020-01-31: /);
    expect(org?.fix).toBe('sf org create scratch --edition developer --alias <alias>');
    const printed = `${answered.join('')}\n${said.join('\n')}`;
    expect(printed).not.toContain('sf org login');
    for (const secret of Object.values(scratch)) expect(printed).not.toContain(secret);
  });

  it('ends on a seed dry run into the one Developer Edition org, by its alias on a terminal', async () => {
    const code = await doctor(
      `${VERSION} ${listing({ status: 0, result: { nonScratchOrgs: [DE, PROD] } })}`,
    );

    expect(code).toBe(0);
    expect(said.find((line) => line.startsWith('ok    sf answered in '))).toContain(
      '@salesforce/cli/2.159.7 linux-x64 node-v22.11.0',
    );
    expect(said.find((line) => line.startsWith('next  '))).toBe(
      `next  ${commandOf('seed')} --target acme-dev --template prebuilt-minimal-demo --dry-run`,
    );
    const printed = said.join('\n');
    for (const secret of [DE.username, DE.orgId, PROD.username, PROD.orgId]) {
      expect(printed).not.toContain(secret);
    }
    expect(printed).not.toContain('salesforce.com');
  });
});
