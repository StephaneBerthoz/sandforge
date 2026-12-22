import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countCliOrgs, listCliOrgs, presumedKindOf, registeredIn } from './sfCliOrgs';

let home: string;

/** Write one file of the CLI's `.sfdx` folder. */
async function cliFile(name: string, value: unknown): Promise<void> {
  await mkdir(join(home, '.sfdx'), { recursive: true });
  await writeFile(
    join(home, '.sfdx', name),
    typeof value === 'string' ? value : JSON.stringify(value),
  );
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'sf-cli-orgs-'));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('countCliOrgs', () => {
  it('counts each org the CLI holds an authorization for', async () => {
    await cliFile('admin@example.com.json', { orgId: 'org-a', username: 'admin@example.com' });
    await cliFile('dev@example.com.sandbox.json', {
      orgId: 'org-b',
      username: 'dev@example.com.sandbox',
    });

    await expect(countCliOrgs(home)).resolves.toBe(2);
  });

  it('counts an org once, however many of its users the CLI holds', async () => {
    await cliFile('admin@example.com.json', { orgId: 'org-a', username: 'admin@example.com' });
    await cliFile('second@example.com.json', { orgId: 'org-a', username: 'second@example.com' });

    await expect(countCliOrgs(home)).resolves.toBe(1);
  });

  it("leaves out the CLI's own files, which name no user", async () => {
    await cliFile('alias.json', { orgs: { dev: 'admin@example.com' } });
    await cliFile('sfdx-config.json', { defaultusername: 'admin@example.com' });
    await cliFile('key.json', { key: 'not-an-org' });

    await expect(countCliOrgs(home)).resolves.toBe(0);
  });

  it('leaves out a scratch org past its expiration date, and keeps one on its last day', async () => {
    const now = Date.parse('2026-10-20T15:00:00Z');
    await cliFile('gone@example.com.json', {
      orgId: 'org-gone',
      username: 'gone@example.com',
      expirationDate: '2026-10-18',
    });
    await cliFile('today@example.com.json', {
      orgId: 'org-today',
      username: 'today@example.com',
      expirationDate: '2026-10-20',
    });

    await expect(countCliOrgs(home, now)).resolves.toBe(1);
  });

  it('counts no org for an unreadable file, a file with no org id, or a partial one', async () => {
    await cliFile('broken@example.com.json', '{ not json');
    await cliFile('noid@example.com.json', { username: 'noid@example.com' });
    await cliFile('half@example.com.partial.json', {
      orgId: 'org-c',
      username: 'half@example.com',
    });

    await expect(countCliOrgs(home)).resolves.toBe(0);
  });

  it('counts no org when the CLI has never run', async () => {
    await expect(countCliOrgs(join(home, 'nobody'))).resolves.toBe(0);
  });
});

/** Write one authorization file of the CLI, last written at `writtenAt`. */
async function authFile(
  username: string,
  fields: Record<string, unknown>,
  writtenAt?: Date,
): Promise<void> {
  await cliFile(`${username}.json`, { username, ...fields });
  if (writtenAt) await utimes(join(home, '.sfdx', `${username}.json`), writtenAt, writtenAt);
}

describe('listCliOrgs', () => {
  it('lists each org the CLI holds with its alias, its user and its bare host, newest first', async () => {
    await authFile(
      'old@example.com',
      { orgId: 'org-old', instanceUrl: 'https://acme-dev-ed.develop.my.salesforce.com/' },
      new Date('2026-11-01T10:00:00Z'),
    );
    await authFile(
      'new@example.com',
      {
        orgId: 'org-new',
        instanceUrl: 'https://fresh-dev-ed.scratch.my.salesforce.com',
        expirationDate: '2099-01-01',
      },
      new Date('2026-12-01T10:00:00Z'),
    );
    await cliFile('alias.json', { orgs: { fresh: 'new@example.com' } });

    const orgs = await listCliOrgs(home);

    expect(orgs).toEqual([
      expect.objectContaining({
        orgId: 'org-new',
        username: 'new@example.com',
        alias: 'fresh',
        host: 'fresh-dev-ed.scratch.my.salesforce.com',
        presumed: 'scratch',
      }),
      expect.objectContaining({
        orgId: 'org-old',
        username: 'old@example.com',
        host: 'acme-dev-ed.develop.my.salesforce.com',
        presumed: 'developer',
      }),
    ]);
    expect(orgs[1]).not.toHaveProperty('alias');
  });

  it('lists an org once, by the user the CLI gives an alias to', async () => {
    await authFile('admin@example.com', {
      orgId: 'org-a',
      instanceUrl: 'https://a.my.salesforce.com',
    });
    await authFile('second@example.com', {
      orgId: 'org-a',
      instanceUrl: 'https://a.my.salesforce.com',
    });
    await cliFile('alias.json', { orgs: { uat: 'second@example.com' } });

    const orgs = await listCliOrgs(home);

    expect(orgs.map((org) => [org.username, org.alias])).toEqual([['second@example.com', 'uat']]);
  });

  it('leaves out what the count leaves out: a scratch org past its date, a partial or unreadable file', async () => {
    const now = Date.parse('2026-10-20T15:00:00Z');
    await authFile('gone@example.com', {
      orgId: 'org-gone',
      instanceUrl: 'https://gone.scratch.my.salesforce.com',
      expirationDate: '2026-10-18',
    });
    await cliFile('half@example.com.partial.json', {
      orgId: 'org-c',
      username: 'half@example.com',
    });
    await cliFile('broken@example.com.json', '{ not json');
    await authFile('kept@example.com', {
      orgId: 'org-kept',
      instanceUrl: 'https://k.my.salesforce.com',
    });

    const orgs = await listCliOrgs(home, now);

    expect(orgs.map((org) => org.orgId)).toEqual(['org-kept']);
    await expect(countCliOrgs(home, now)).resolves.toBe(1);
  });

  it('leaves out a scratch org past the trial date the CLI read of it, when no Dev Hub gave it a date', async () => {
    const now = Date.parse('2026-12-05T12:00:00Z');
    await authFile('gone@example.com', {
      orgId: 'org-gone',
      isScratch: true,
      isSandbox: false,
      trailExpirationDate: '2026-12-01T00:00:00.000+0000',
    });
    await authFile('live@example.com', {
      orgId: 'org-live',
      isScratch: true,
      isSandbox: false,
      trailExpirationDate: '2026-12-20T00:00:00.000+0000',
    });
    // A trial org is no scratch org: its trial date does not take it out.
    await authFile('trial@example.com', {
      orgId: 'org-trial',
      isScratch: false,
      isSandbox: false,
      trailExpirationDate: '2026-11-01T00:00:00.000+0000',
    });

    const orgs = await listCliOrgs(home, now);

    expect(orgs.map((org) => org.orgId).sort()).toEqual(['org-live', 'org-trial']);
    await expect(countCliOrgs(home, now)).resolves.toBe(2);
  });

  it('says which org is a Dev Hub, whichever of its users the CLI marked one', async () => {
    await authFile('hub@example.com', {
      orgId: 'org-hub',
      orgEdition: 'Developer Edition',
      isDevHub: true,
    });
    await authFile('second@example.com', { orgId: 'org-hub', orgEdition: 'Developer Edition' });
    await cliFile('alias.json', { orgs: { hub: 'second@example.com' } });
    await authFile('dev@example.com', {
      orgId: 'org-dev',
      orgEdition: 'Developer Edition',
      isDevHub: false,
    });

    const orgs = await listCliOrgs(home);

    expect(orgs.find((org) => org.orgId === 'org-hub')).toMatchObject({
      username: 'second@example.com',
      presumed: 'developer',
      devHub: true,
    });
    expect(orgs.find((org) => org.orgId === 'org-dev')).not.toHaveProperty('devHub');
  });

  it('never carries a token, or the path and query of the instance URL', async () => {
    await authFile('admin@example.com', {
      orgId: 'org-a',
      instanceUrl: 'https://acme.my.salesforce.com/some/path?x=1',
      accessToken: 'secret-access',
      refreshToken: 'secret-refresh',
    });

    const [org] = await listCliOrgs(home);

    expect(org.host).toBe('acme.my.salesforce.com');
    expect(JSON.stringify(org)).not.toMatch(/secret|path/);
  });

  it('lists nothing when the CLI has never run', async () => {
    await expect(listCliOrgs(join(home, 'nobody'))).resolves.toEqual([]);
  });
});

describe('presumedKindOf', () => {
  it.each([
    ['a scratch org the CLI marked', { isScratch: true }, 'scratch'],
    ['a scratch org by its Dev Hub', { devHubUsername: 'hub@example.com' }, 'scratch'],
    ['a scratch org by its expiration date', { expirationDate: '2099-01-01' }, 'scratch'],
    [
      'a scratch org by its host',
      { instanceUrl: 'https://x-dev-ed.scratch.my.salesforce.com' },
      'scratch',
    ],
    ['a sandbox the CLI marked', { isSandbox: true }, 'sandbox'],
    [
      'a sandbox by its host',
      { instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com' },
      'sandbox',
    ],
    ['a sandbox by its login host', { loginUrl: 'https://test.salesforce.com' }, 'sandbox'],
    ['a Developer Edition by its edition', { orgEdition: 'Developer Edition' }, 'developer'],
    [
      'a Developer Edition by its host',
      { instanceUrl: 'https://acme-dev-ed.develop.my.salesforce.com' },
      'developer',
    ],
    [
      'a Trailhead Playground by its host',
      { instanceUrl: 'https://acme.trailblaze.my.salesforce.com' },
      'developer',
    ],
    [
      'a Developer Edition whose file holds the two flags and no edition',
      {
        isSandbox: false,
        isScratch: false,
        instanceUrl: 'https://acme-dev-ed.develop.my.salesforce.com',
      },
      'developer',
    ],
    [
      'a Trailhead Playground whose file holds the two flags and no edition',
      {
        isSandbox: false,
        isScratch: false,
        instanceUrl: 'https://acme.trailblaze.my.salesforce.com',
      },
      'developer',
    ],
  ] as const)('takes %s for one', (_what, fields, kind) => {
    expect(presumedKindOf(fields)).toBe(kind);
  });

  it.each([
    ['a My Domain of production', { instanceUrl: 'https://acme.my.salesforce.com' }],
    ['a login at login.salesforce.com', { loginUrl: 'https://login.salesforce.com' }],
    ['an instance many orgs share', { instanceUrl: 'https://na42.salesforce.com' }],
    [
      'a host that only starts like a Salesforce one',
      { instanceUrl: 'https://x.scratch.my.salesforce.com.example.com' },
    ],
    ['no host at all', {}],
    [
      'an org that answered it is neither a sandbox nor a scratch org, whatever its host',
      {
        isSandbox: false,
        isScratch: false,
        orgEdition: 'Enterprise Edition',
        instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com',
      },
    ],
    [
      'an org that answered another edition than Developer, on a Developer Edition host',
      { orgEdition: 'Enterprise Edition', instanceUrl: 'https://acme.develop.my.salesforce.com' },
    ],
  ] as const)('takes %s for production', (_what, fields) => {
    expect(presumedKindOf(fields)).toBe('production');
  });
});

describe('registeredIn', () => {
  const registry = [
    { orgId: '00Dxx0000001234EAA', username: 'Admin@Acme.test' },
    { username: 'old@acme.test' },
  ];

  it('finds an org SandForge holds by its Organization Id, either length of it', () => {
    expect(registeredIn(registry)({ orgId: '00Dxx0000001234', username: 'other@acme.test' })).toBe(
      true,
    );
  });

  it('finds an org SandForge holds by the username, whatever its case', () => {
    const held = registeredIn(registry);
    expect(held({ orgId: '00Dxx0000009999EAA', username: 'admin@acme.test' })).toBe(true);
    expect(held({ orgId: '00Dxx0000008888EAA', username: 'OLD@acme.test' })).toBe(true);
  });

  it('does not find an org SandForge holds under neither', () => {
    expect(registeredIn(registry)({ orgId: '00Dxx0000007777EAA', username: 'new@acme.test' })).toBe(
      false,
    );
  });
});
