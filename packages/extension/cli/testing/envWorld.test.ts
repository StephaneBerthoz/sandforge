import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../sfSession.js', async (original) => ({
  ...(await original<typeof import('../sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));
vi.mock('../sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('../sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(),
}));
vi.mock('../../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));
vi.mock('../../src/modules/forge/RunVerifier.js', async (original) => ({
  ...(await original<typeof import('../../src/modules/forge/RunVerifier.js')>()),
  verifiedOrg: vi.fn(),
}));
vi.mock('../../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

import type { Connection } from 'jsforce';
import { removalOrg } from '../../src/modules/forge/ForgeRunRemoval.js';
import { makeConn } from '../sfSession.js';
import { EnvWorld, runInProcess } from './envWorld.js';
import { freezeDataset } from './frozenDataset.js';

/*
 * The world the environment's tests run in: what the seed writes lands in the
 * memory org, and its own removal takes it back from there.
 */

let dir: string;
let journalBefore: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-env-world-'));
  journalBefore = process.env['SANDFORGE_JOURNAL_DIR'];
  process.env['SANDFORGE_JOURNAL_DIR'] = join(dir, 'journal');
});
afterEach(() => {
  process.env['SANDFORGE_JOURNAL_DIR'] = journalBefore;
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('the world of the environment’s tests', () => {
  it('runs the seed in this process: its records land in the memory org, and its removal takes them back', async () => {
    const world = new EnvWorld();
    const template = join(dir, 'assets.json');
    writeFileSync(
      template,
      JSON.stringify({
        name: 'SFENV assets',
        strategy: 'faker',
        objects: [
          {
            objectApiName: 'Asset',
            recordCount: 2,
            fieldRules: [
              { fieldApiName: 'Name', ruleType: 'static', config: { staticValue: 'SFENV asset' } },
            ],
            excludedFields: [],
            insertOrder: 0,
          },
        ],
      }),
    );
    const signal = new AbortController().signal;

    const run = await world.runner(
      'sandforge-seed',
      ['--target', 'TGT', '--template-file', template, '--seed', '1', '--json'],
      signal,
    );

    expect(run.code).toBe(0);
    expect(world.records('Asset').map((record) => record['Name'])).toEqual([
      'SFENV asset',
      'SFENV asset',
    ]);
    const summary = join(dir, 'run.json');
    writeFileSync(summary, run.stdout);
    const removed = await world.runner(
      'sandforge-seed',
      ['--remove', summary, '--target', 'TGT', '--json'],
      signal,
    );
    expect(removed.code).toBe(0);
    expect(world.records('Asset')).toEqual([]);
    expect(world.calls.map((call) => call.code)).toEqual([0, 0]);
    await expect(world.runner('sandforge-clone', [], signal)).rejects.toThrow(
      'The world runs sandforge-seed, sandforge-frozen, sandforge-dataops alone, not sandforge-clone',
    );
  });

  it('runs the clone in this process, from the source org to the target: its records land in the target, its preview and its verification read them, and its removal takes them back', async () => {
    const world = new EnvWorld({ source: { alias: 'SRC' } });
    world.seedSource('Account', [{ Name: 'SFENV clone' }, { Name: 'SFENV other' }]);
    const [account] = world.source?.all('Account') ?? [];
    world.seedSource('Contact', [{ LastName: 'SFENV clone', AccountId: account?.Id }]);
    const summary = join(dir, 'clone-summary.json');
    const signal = new AbortController().signal;
    const tables = [
      '--object',
      'Account',
      '--where',
      "Name = 'SFENV clone'",
      '--object',
      'Contact',
    ];

    const dry = await world.runner(
      'sandforge-clone',
      ['--source', 'SRC', '--target', 'TGT', ...tables, '--skip-preflight', '--dry-run', '--json'],
      signal,
    );
    const run = await world.runner(
      'sandforge-clone',
      [
        '--source',
        'SRC',
        '--target',
        'TGT',
        ...tables,
        '--skip-preflight',
        '--summary',
        summary,
        '--json',
      ],
      signal,
    );

    expect(dry.code).toBe(0);
    expect(JSON.parse(dry.stdout)).toMatchObject({ writePlan: { totalRows: 2 } });
    expect(run.code, run.stderr).toBe(0);
    expect(world.records('Account').map((record) => record['Name'])).toEqual(['SFENV clone']);
    const [cloned] = world.records('Account');
    expect(world.records('Contact')).toEqual([
      expect.objectContaining({ LastName: 'SFENV clone', AccountId: cloned?.['Id'] }),
    ]);
    const preview = await world.runner(
      'sandforge-clone',
      ['--remove', summary, '--target', 'TGT', '--preview', '--json'],
      signal,
    );
    expect(JSON.parse(preview.stdout)).toMatchObject({ preview: { planned: 2 } });
    const verified = await world.runner(
      'sandforge-clone',
      ['--verify', summary, '--target', 'TGT', '--source', 'SRC', '--json'],
      signal,
    );
    expect(JSON.parse(verified.stdout)).toMatchObject({ result: { verdict: 'verified' } });
    const removed = await world.runner(
      'sandforge-clone',
      ['--remove', summary, '--target', 'TGT', '--json'],
      signal,
    );
    expect(removed.code, removed.stderr).toBe(0);
    expect(world.records('Account')).toEqual([]);
    expect(world.records('Contact')).toEqual([]);
    expect(world.source?.all('Account')).toHaveLength(2);
  });

  it('runs a Frozen load in this process, through the panel’s handler: its records land in the memory org, verified, and its removal takes them back', async () => {
    const world = new EnvWorld();
    const datasetDir = await freezeDataset(join(dir, 'dataset'), {
      accounts: 2,
      perAccount: 1,
      mark: 'world',
    });
    const config = join(dir, 'frozen.json');
    writeFileSync(
      config,
      JSON.stringify({
        rootObject: 'Account',
        axes: [],
        edgeCases: [],
        sasDir: join(dir, 'sas'),
        datasetDir,
      }),
    );
    const signal = new AbortController().signal;
    const frozen = (args: string[]) =>
      world.runner(
        'sandforge-frozen',
        [...args, '--config', config, '--target', 'TGT', '--json'],
        signal,
      );

    const loaded = await frozen(['load', '--yes']);

    expect(loaded.code, loaded.stderr).toBe(0);
    expect(world.records('Account').map((row) => row['Name'])).toEqual([
      'SFENV world 1',
      'SFENV world 2',
    ]);
    const accounts = new Set(world.records('Account').map((row) => row['Id']));
    for (const contact of world.records('Contact')) {
      expect(accounts.has(contact['AccountId'])).toBe(true);
    }
    expect(JSON.parse(loaded.stdout)).toMatchObject({ verdict: { status: 'PASSED' } });
    const removed = await frozen(['remove', '--yes']);
    expect(removed.code, removed.stderr).toBe(0);
    expect(world.records('Account')).toEqual([]);
    expect(world.records('Contact')).toEqual([]);
  });

  it('runs a masking in this process, through the DataOps panel’s handler: a snapshot of the records copied in, then their values written over', async () => {
    const world = new EnvWorld({ organizationId: '00D000000000009AAA' });
    const copied = world.copyIn('Contact', [
      { LastName: 'Copied', Email: 'one@example.com', Phone: '+33 1 00 00 00 01' },
      { LastName: 'Copied', Email: 'two@example.com', Phone: '+33 1 00 00 00 02' },
      { LastName: 'Own', Email: 'own@example.com' },
    ]);
    const rules = join(dir, 'rules.json');
    writeFileSync(
      rules,
      JSON.stringify({
        name: 'contact-points',
        rules: [{ fieldPattern: 'Contact.Email', ruleType: 'fake' }],
      }),
    );
    const store = join(dir, 'store');
    const signal = new AbortController().signal;
    const line = (...more: string[]) => [
      'anonymize',
      '--org',
      'TGT',
      '--object',
      'Contact',
      '--where',
      "LastName = 'Copied'",
      '--rules',
      rules,
      '--store',
      store,
      ...more,
      '--json',
    ];

    const dry = await world.runner('sandforge-dataops', line('--dry-run'), signal);
    expect(dry.code, dry.stderr).toBe(0);
    expect(world.records('Contact').map((row) => row['Email'])).toEqual([
      'one@example.com',
      'two@example.com',
      'own@example.com',
    ]);
    const ran = await world.runner('sandforge-dataops', line('--yes'), signal);
    expect(ran.code, ran.stderr).toBe(0);

    const email = (id: string | undefined) =>
      world.records('Contact').find((row) => row.Id === id)?.['Email'];
    expect(email(copied[0])).not.toBe('one@example.com');
    expect(email(copied[1])).not.toBe('two@example.com');
    expect(email(copied[0])).toMatch(/@/);
    expect(email(copied[2])).toBe('own@example.com');
    const answer = JSON.parse(ran.stdout) as {
      posted: Array<{ type: string; payload?: { snapshot?: { operationId: string } } }>;
    };
    const snapshot = answer.posted.find((m) => m.type === 'dataops:anonymize:response')?.payload
      ?.snapshot?.operationId;
    expect(snapshot).toMatch(/-snapshot$/);
    expect(world.calls.map((call) => [call.script, call.code])).toEqual([
      ['sandforge-dataops', 0],
      ['sandforge-dataops', 0],
    ]);
  });

  it('writes a relation to its account with each contact when told to, one made by hand too', async () => {
    const world = new EnvWorld({ scratch: true, relatesContacts: true });
    const plain = new EnvWorld({ scratch: true });
    const [account] = world.copyIn('Account', [{ Name: 'Held' }]);

    const id = world.makeContact({ LastName: 'By hand', AccountId: account });
    world.makeContact({ LastName: 'Under none', IsActive__c: false });
    plain.makeContact({ LastName: 'By hand', AccountId: account });

    expect(world.records('Contact').map((contact) => contact['IsActive__c'])).toEqual([
      true,
      false,
    ]);
    expect(world.records('AccountContactRelation')).toEqual([
      expect.objectContaining({ AccountId: account, ContactId: id, IsDirect: true }),
    ]);
    expect(plain.records('AccountContactRelation')).toEqual([]);
  });

  it('reports contacts saved with one last name into a set of the org’s own when told to, the next into the same', async () => {
    const world = new EnvWorld({ scratch: true, reportsAlikeContacts: true });
    const plain = new EnvWorld({ scratch: true });

    const first = world.makeContact({ LastName: 'Alike' });
    world.makeContact({ LastName: 'Other' });
    expect(world.records('DuplicateRecordSet')).toEqual([]);
    const others = [1, 2].map(() => world.makeContact({ LastName: 'Alike' }));
    others.forEach(() => plain.makeContact({ LastName: 'Alike' }));

    const [set, ...more] = world.records('DuplicateRecordSet');
    expect(more).toEqual([]);
    expect(
      world
        .records('DuplicateRecordItem')
        .map((item) => [item['DuplicateRecordSetId'], item['RecordId']]),
    ).toEqual([first, ...others].map((contact) => [set['Id'], contact]));
    expect(set['CreatedById']).not.toBe(world.records('Contact')[0]['CreatedById']);
    expect(plain.records('DuplicateRecordSet')).toEqual([]);
  });

  it('dates an account as an opportunity of it is written or deleted when told that accounts count theirs', async () => {
    const world = new EnvWorld({ scratch: true, countsOpportunities: true });
    const old = '2026-01-05T08:00:00.000+0000';
    const [account] = world.copyIn('Account', [{ Name: 'Counted' }]);
    const dated = () => world.records('Account')[0]?.['LastModifiedDate'];
    world.org.touch('Account', account, old);
    const conn = makeConn({} as Parameters<typeof makeConn>[0]);

    const [{ id }] = (await conn
      .sobject('Opportunity')
      .create([{ Name: 'One', AccountId: account }])) as Array<{ id: string }>;
    const written = dated();
    world.org.touch('Account', account, old);
    await world.org.destroy('Opportunity', [id]);

    expect(written).not.toBe(old);
    expect(dated()).not.toBe(old);
    expect(world.records('Opportunity')).toEqual([]);
  });

  it('hands a removal its org with the methods on it, so that a sweep that spreads it still reads', async () => {
    const world = new EnvWorld({ scratch: true });
    const [account] = world.copyIn('Account', [{ Name: 'Held' }]);

    const spread = { ...removalOrg({} as Connection, 'a sweep') };

    expect(await spread.describe('Account')).toMatchObject({ name: 'Account', deletable: true });
    expect((await spread.query('SELECT Id FROM Account')).records).toEqual([
      expect.objectContaining({ Id: account }),
    ]);
  });

  it('gives back the exit code a script set or exited with, what it printed, and restores the process', async () => {
    const write = process.stdout.write;

    const exited = await runInProcess(async () => {
      process.stdout.write('out\n');
      process.stderr.write('err\n');
      process.exit(2);
    });
    const set = await runInProcess(async () => {
      process.exitCode = 3;
    });
    const thrown = await runInProcess(async () => {
      throw new Error('boom');
    });

    expect(exited).toEqual({ code: 2, stdout: 'out\n', stderr: 'err\n' });
    expect(set.code).toBe(3);
    expect(thrown).toEqual({ code: 1, stdout: '', stderr: 'boom\n' });
    expect(process.stdout.write).toBe(write);
    expect(process.exitCode).toBeUndefined();
  });
});
