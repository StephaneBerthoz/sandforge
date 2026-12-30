/**
 * A saved configuration run again under another alias of the same two orgs:
 * an org signed in again under a new alias, a pipeline's machine that names
 * it otherwise, a username in place of an alias. What its runs kept is found
 * by the Organization Id of each org, so nothing is copied a second time.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import type { ForgeTargetAutomation } from '@sandforge/shared';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));
const QUIET: ForgeTargetAutomation = {
  objectsRead: ['Account', 'Contact'],
  objects: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 0,
};
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({ read: async () => QUIET }),
}));

import { SYNC_LINKS_DIR } from '../src/modules/sync/SyncIdMap.js';
import { SYNC_RUNS_DIR } from '../src/modules/sync/SyncRunCreations.js';
import { ANOTHER_PID } from '../src/test/otherProcesses.js';
import { DONE_EXIT } from './exitCodes.js';
import { main } from './sandforge-sync.js';
import { loadOrg, makeConn } from './sfSession.js';
import { runInProcess } from './testing/envWorld.js';

type Row = Record<string, unknown> & { Id: string };

const SOURCE_ORG = '00D000000000001AAA';
const TARGET_ORG = '00D000000000002AAA';
/** The target once refreshed: another org. */
const REFRESHED_ORG = '00D000000000003AAA';
/** The source once refreshed: another org too, whose records keep their ids. */
const REFRESHED_SOURCE = '00D000000000004AAA';

/** Who every run of these tests writes as. */
const USER = '005000000000007AAA';

const field = (name: string, type: string, over: Record<string, unknown> = {}) => ({
  name,
  label: name,
  type,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  filterable: true,
  queryable: true,
  nillable: true,
  defaultedOnCreate: false,
  length: 80,
  referenceTo: [],
  picklistValues: [],
  ...over,
});
const describing = (name: string, fields: unknown[]) => ({
  name,
  label: name,
  createable: true,
  updateable: true,
  queryable: true,
  deletable: true,
  recordTypeInfos: [],
  childRelationships: [],
  fields: [field('Id', 'id'), ...fields],
});
const DESCRIBED: Readonly<Record<string, ReturnType<typeof describing>>> = {
  Account: describing('Account', [field('Name', 'string')]),
  Contact: describing('Contact', [
    field('LastName', 'string', { nillable: false }),
    field('AccountId', 'reference', { referenceTo: ['Account'], relationshipName: 'Account' }),
  ]),
};
const PREFIX: Readonly<Record<string, string>> = { Account: '001', Contact: '003' };

const idOf = (prefix: string, org: 'SR' | 'TG' | 'NW', n: number) =>
  `${prefix}${org}${String(n).padStart(10, '0')}AAA`;

/** An org over `held`, that finds its records by the lists of a statement and creates what it is sent. */
function orgOf(organization: string, letters: 'SR' | 'TG' | 'NW', held: Record<string, Row[]>) {
  let made = 100;
  const page = (records: unknown[]) => ({ records, totalSize: records.length, done: true });
  const describe = async (name: string) => DESCRIBED[name] ?? describing(name, []);
  const conn = {
    version: '66.0',
    request: async () => ({
      DataStorageMB: { Max: 200, Remaining: 150 },
      FileStorageMB: { Max: 200, Remaining: 150 },
      DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
      SingleEmail: { Max: 5_000, Remaining: 5_000 },
    }),
    query: async (soql: string) => {
      if (soql.includes('FROM Organization')) return page([{ Id: organization, IsSandbox: true }]);
      const lists = [...soql.matchAll(/(\w+) IN \(([^)]*)\)/g)].map(([, name, list]) => ({
        name,
        values: new Set([...list.matchAll(/'([^']*)'/g)].map(([, value]) => value)),
      }));
      const found = (held[/ FROM (\w+)/.exec(soql)?.[1] ?? ''] ?? []).filter((row) =>
        lists.every(({ name, values }) => values.has(String(row[name]))),
      );
      return /COUNT\(\)/.test(soql)
        ? { records: [], totalSize: found.length, done: true }
        : page(found.map((row) => ({ ...row })));
    },
    queryMore: async () => page([]),
    describe,
    describeGlobal: async () => ({ sobjects: [] }),
    sobject: (name: string) => ({
      describe: () => describe(name),
      create: async (records: Array<Record<string, unknown>>) =>
        records.map((record) => {
          const id = idOf(PREFIX[name] ?? 'a00', letters, made++);
          const at = new Date().toISOString();
          (held[name] ??= []).push({
            ...record,
            Id: id,
            ...{ CreatedDate: at, LastModifiedDate: at, SystemModstamp: at },
            ...{ CreatedById: USER, LastModifiedById: USER },
          });
          return { id, success: true, errors: [] };
        }),
      update: async (records: Array<{ Id: string }>) =>
        records.map(({ Id }) => ({ id: Id, success: true, errors: [] })),
      destroy: async (ids: string[]) =>
        ids.map((id) => {
          held[name] = (held[name] ?? []).filter((row) => row.Id !== id);
          return { id, success: true, errors: [] };
        }),
    }),
    identity: async () => ({ user_id: USER, organization_id: organization }),
    soap: { getServerTimestamp: async () => ({ timestamp: new Date().toISOString() }) },
    tooling: { query: async () => page([]), queryMore: async () => page([]) },
  };
  return { organization, conn, held };
}

const sourceOrg = () =>
  orgOf(SOURCE_ORG, 'SR', {
    Account: [
      { Id: idOf('001', 'SR', 1), Name: 'Acme' },
      { Id: idOf('001', 'SR', 2), Name: 'Globex' },
    ],
    Contact: [{ Id: idOf('003', 'SR', 1), LastName: 'Lee', AccountId: idOf('001', 'SR', 1) }],
  });

const insertOf = (objectApiName: string, insertOrder: number) => ({
  objectApiName,
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  insertOrder,
});

describe('sandforge sync of a saved configuration under another alias of the same orgs', () => {
  let dir: string;
  let file: string;
  let store: string;
  /** The org each alias of this machine names. */
  let aliases: Record<string, ReturnType<typeof orgOf>>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-alias-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
    // No sf on the PATH: a test that reached it would fail, never run it.
    vi.stubEnv('PATH', dir);
    store = join(dir, 'store');
    file = join(dir, 'nightly.sandforge-sync.json');
    writeFileSync(
      file,
      JSON.stringify({
        id: 'nightly',
        name: 'Nightly',
        description: '',
        direction: 'source_to_target',
        mode: 'full',
        objects: [insertOf('Account', 0), insertOf('Contact', 1)],
        conflictStrategy: 'source_wins',
        enableRollback: false,
      }),
    );
    const [source, target] = [sourceOrg(), orgOf(TARGET_ORG, 'TG', { Account: [], Contact: [] })];
    aliases = {
      prod: source,
      uat: target,
      'ci-prod': source,
      'ops@example.invalid.uat': target,
    };
    vi.mocked(loadOrg).mockImplementation(async (alias: string) => ({
      alias,
      username: `${alias}@example.invalid`,
      accessToken: 'token',
      instanceUrl: 'https://example.invalid',
      orgId: aliases[alias].organization,
    }));
    vi.mocked(makeConn).mockImplementation(
      (session) => aliases[session.alias].conn as unknown as Connection,
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  const syncOf = (source: string, target: string, ...more: string[]) =>
    runInProcess(() =>
      main([
        'node',
        'sandforge-sync.ts',
        ...['--config-file', file, '--store', store],
        ...['--source', source, '--target', target],
        '--json',
        ...more,
      ]),
    );
  const names = (target: ReturnType<typeof orgOf>) =>
    Object.fromEntries(
      Object.entries(target.held).map(([name, rows]) => [
        name,
        rows.map((row) => row.Name ?? row.LastName),
      ]),
    );

  it('copies nothing a second time, and points a new record at the copy an earlier run made', async () => {
    const { prod, uat } = aliases;
    const first = await syncOf('prod', 'uat');
    expect(first.code, first.stderr).toBe(DONE_EXIT);
    const acme = uat.held.Account.find((row) => row.Name === 'Acme')?.Id;
    prod.held.Contact.push({
      Id: idOf('003', 'SR', 2),
      LastName: 'Fay',
      AccountId: idOf('001', 'SR', 1),
    });

    const dry = await syncOf('ci-prod', 'ops@example.invalid.uat', '--dry-run');
    const { simulation } = JSON.parse(dry.stdout) as {
      simulation: { objects: Array<Record<string, unknown>> };
    };
    expect(simulation.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Account', insert: 0, alreadyCopied: 2 }),
      expect.objectContaining({ objectApiName: 'Contact', insert: 1, alreadyCopied: 1 }),
    ]);

    const again = await syncOf('ci-prod', 'ops@example.invalid.uat');
    expect(again.code, again.stderr).toBe(DONE_EXIT);

    expect(names(uat)).toEqual({ Account: ['Acme', 'Globex'], Contact: ['Lee', 'Fay'] });
    expect(uat.held.Contact.map((row) => row.AccountId)).toEqual([acme, acme]);

    // Nor under the first alias, once the second has added its own.
    await syncOf('prod', 'uat');
    expect(names(uat)).toEqual({ Account: ['Acme', 'Globex'], Contact: ['Lee', 'Fay'] });
  });

  /** What `run` printed of the objects of its simulation. */
  const simulated = (run: { stdout: string }) =>
    (
      JSON.parse(run.stdout) as { simulation: { objects: Array<Record<string, unknown>> } }
    ).simulation.objects.map(({ objectApiName, insert, alreadyCopied }) => ({
      objectApiName,
      insert,
      alreadyCopied: alreadyCopied ?? 0,
    }));
  const OTHER_ALIASES = ['ci-prod', 'ops@example.invalid.uat'] as const;
  const links = () => join(store, SYNC_LINKS_DIR, 'nightly.ndjson');

  it('copies everything into another org its alias names since, and finds the first again under a new alias', async () => {
    const { prod, uat } = aliases;
    await syncOf('prod', 'uat');
    // Refreshed: the same alias, another org, which holds none of it.
    const refreshed = orgOf(REFRESHED_ORG, 'NW', { Account: [], Contact: [] });
    aliases = { prod, uat: refreshed, 'uat-before': uat };

    const dry = await syncOf('prod', 'uat', '--dry-run');
    expect(simulated(dry)).toEqual([
      { objectApiName: 'Account', insert: 2, alreadyCopied: 0 },
      { objectApiName: 'Contact', insert: 1, alreadyCopied: 0 },
    ]);
    expect(dry.stderr).toContain(
      'configuration nightly: 3 record(s) of its earlier runs were copied into the org uat ' +
        'named before',
    );
    const run = await syncOf('prod', 'uat');
    expect(run.code, run.stderr).toBe(DONE_EXIT);
    expect(names(refreshed)).toEqual({ Account: ['Acme', 'Globex'], Contact: ['Lee'] });

    // The org the alias named before, which stands under another one.
    await syncOf('prod', 'uat-before');
    expect(names(uat)).toEqual({ Account: ['Acme', 'Globex'], Contact: ['Lee'] });
    const again = await syncOf('prod', 'uat');
    expect(names(refreshed)).toEqual({ Account: ['Acme', 'Globex'], Contact: ['Lee'] });
    expect(again.stderr).not.toContain('named before');
  });

  /** The one run kept, as one killed as its second call went: no line answers it, and no process writes it. */
  const stoppedInContacts = () => {
    const runs = join(dir, SYNC_RUNS_DIR);
    const [name] = readdirSync(runs).filter((file) => file.endsWith('.ndjson'));
    const lines = readFileSync(join(runs, name), 'utf8').split('\n');
    const sent = lines.findIndex((line) => line.startsWith('{"sending":{"object":"Contact"'));
    expect(sent).toBeGreaterThan(0);
    writeFileSync(
      join(runs, name),
      `${lines
        .slice(0, sent + 1)
        .join('\n')
        .replace(`"pid":${process.pid}`, `"pid":${ANOTHER_PID}`)}\n`,
    );
    const pairs = readFileSync(links(), 'utf8').split('\n');
    writeFileSync(links(), `${pairs.filter((line) => !line.includes('"Contact"')).join('\n')}\n`);
  };

  /** The source refreshed from the org it copies: its records under their ids, and two made since. */
  const refreshedFrom = (before: ReturnType<typeof orgOf>) =>
    orgOf(REFRESHED_SOURCE, 'SR', {
      Account: [...before.held.Account, { Id: idOf('001', 'SR', 3), Name: 'Initech' }],
      Contact: [
        ...before.held.Contact,
        { Id: idOf('003', 'SR', 2), LastName: 'Fay', AccountId: idOf('001', 'SR', 1) },
      ],
    });
  const COPIED = { Account: ['Acme', 'Globex'], Contact: ['Lee'] };
  const COPIED_SINCE = { Account: ['Acme', 'Globex', 'Initech'], Contact: ['Lee', 'Fay'] };

  it('copies from a source refreshed under its alias only what earlier runs did not', async () => {
    const { prod, uat } = aliases;
    await syncOf('prod', 'uat');
    expect(names(uat)).toEqual(COPIED);
    const acme = uat.held.Account.find((row) => row.Name === 'Acme')?.Id;
    const refreshed = refreshedFrom(prod);
    aliases = { ...aliases, prod: refreshed, 'ci-prod': refreshed, 'prod-before': prod };

    const dry = await syncOf('prod', 'uat', '--dry-run');
    expect(simulated(dry)).toEqual([
      { objectApiName: 'Account', insert: 1, alreadyCopied: 2 },
      { objectApiName: 'Contact', insert: 1, alreadyCopied: 1 },
    ]);
    const run = await syncOf('prod', 'uat');
    expect(run.code, run.stderr).toBe(DONE_EXIT);
    expect(names(uat)).toEqual(COPIED_SINCE);
    // The new contact hangs from the copy an earlier run made of its account.
    expect(uat.held.Contact.map((row) => row.AccountId)).toEqual([acme, acme]);

    // Nor under another alias of it, nor from the org the alias named before.
    for (const source of ['ci-prod', 'prod-before', 'prod']) {
      const again = await syncOf(source, 'uat');
      expect(again.code, again.stderr).toBe(DONE_EXIT);
      expect(names(uat)).toEqual(COPIED_SINCE);
    }
  });

  it('copies none twice from a source refreshed under the second of its aliases', async () => {
    const { prod, uat } = aliases;
    await syncOf('prod', 'uat');
    // Nothing left to copy: the run under the second alias writes no pair of its own.
    await syncOf('ci-prod', 'uat');
    aliases = { ...aliases, 'ci-prod': refreshedFrom(prod) };

    const run = await syncOf('ci-prod', 'uat');

    expect(run.code, run.stderr).toBe(DONE_EXIT);
    expect(names(uat)).toEqual(COPIED_SINCE);
  });

  it('names the alias a source had before it was refreshed and named otherwise at once, and finds the copies once run under it', async () => {
    const { prod, uat } = aliases;
    await syncOf('prod', 'uat');
    const refreshed = refreshedFrom(prod);
    aliases = { uat, 'prod-2027': refreshed };

    const dry = await syncOf('prod-2027', 'uat', '--dry-run');
    expect(simulated(dry)[0]).toEqual({ objectApiName: 'Account', insert: 3, alreadyCopied: 0 });
    expect(dry.stderr).toContain('3 record(s) of its earlier runs were copied into uat from prod');
    expect(dry.stderr).toContain('run it once with --source prod --target uat first');
    expect(dry.stderr).toContain('sf alias set prod=<username of prod-2027>');
    expect(JSON.parse(dry.stdout)).toMatchObject({
      leftAside: [{ source: 'prod', target: 'uat', records: 3, why: 'otherSource' }],
    });

    aliases = { ...aliases, prod: refreshed };
    for (const source of ['prod', 'prod-2027']) {
      const run = await syncOf(source, 'uat');
      expect(run.code, run.stderr).toBe(DONE_EXIT);
      expect(run.stderr).not.toContain('of its earlier runs');
      expect(names(uat)).toEqual(COPIED_SINCE);
    }
  });

  it('is refused by a run of the source its alias named before that stopped part way', async () => {
    const { prod, uat } = aliases;
    await syncOf('prod', 'uat');
    stoppedInContacts();
    aliases = { ...aliases, prod: refreshedFrom(prod) };

    const again = await syncOf('prod', 'uat');

    expect(JSON.parse(again.stdout)).toMatchObject({ refused: { code: 'SYNC_EARLIER_RUN_OPEN' } });
    expect(names(uat)).toEqual(COPIED);
  });

  it('names the aliases an earlier version kept the pairs under, and finds them once run under these', async () => {
    const { uat } = aliases;
    await syncOf('prod', 'uat');
    // As a version before 1.96.0 kept them: by the aliases alone.
    const kept = readFileSync(links(), 'utf8');
    expect(kept).toContain(SOURCE_ORG);
    writeFileSync(links(), kept.replace(/"[st]i":"00D\w+",/g, ''));

    const dry = await syncOf(...OTHER_ALIASES, '--dry-run');
    expect(simulated(dry)[0]).toEqual({ objectApiName: 'Account', insert: 2, alreadyCopied: 0 });
    expect(dry.stderr).toContain(
      'configuration nightly: 3 record(s) of its earlier runs are kept under prod -> uat, by a ' +
        'version of SandForge that did not keep which orgs these are.',
    );
    expect(dry.stderr).toContain('run it once with --source prod --target uat first');
    // The line's target is named by its username, which the alias is given back to as it is.
    expect(dry.stderr).toMatch(
      /sf alias set prod=<username of ci-prod> uat=['"]?ops@example\.invalid\.uat/,
    );
    expect(JSON.parse(dry.stdout)).toMatchObject({
      leftAside: [{ source: 'prod', target: 'uat', records: 3, why: 'orgsNotKept' }],
    });

    // A dry run under them changes nothing in the store.
    const own = await syncOf('prod', 'uat', '--dry-run');
    expect(simulated(own)[0]).toEqual({ objectApiName: 'Account', insert: 0, alreadyCopied: 2 });
    expect(own.stderr).not.toContain('are kept under');
    expect(JSON.parse(own.stdout)).not.toHaveProperty('leftAside');
    expect(readFileSync(links(), 'utf8')).not.toContain(SOURCE_ORG);

    await syncOf('prod', 'uat');
    const again = await syncOf(...OTHER_ALIASES);
    expect(again.code, again.stderr).toBe(DONE_EXIT);
    expect(again.stderr).not.toContain('are kept under');
    expect(names(uat)).toEqual({ Account: ['Acme', 'Globex'], Contact: ['Lee'] });
  });

  it('is refused by a run that stopped part way under the first aliases', async () => {
    const { uat } = aliases;
    await syncOf('prod', 'uat');
    stoppedInContacts();

    const again = await syncOf(...OTHER_ALIASES);

    expect(JSON.parse(again.stdout)).toMatchObject({ refused: { code: 'SYNC_EARLIER_RUN_OPEN' } });
    expect(names(uat)).toEqual({ Account: ['Acme', 'Globex'], Contact: ['Lee'] });
  });

  it.each(['its file', 'its summary'])(
    'copies again what a removal under other aliases took, read from %s',
    async (from) => {
      const { uat } = aliases;
      const first = await syncOf('prod', 'uat');
      const runs = join(dir, SYNC_RUNS_DIR);
      const [name] = readdirSync(runs).filter((run) => run.endsWith('.ndjson'));
      const summary = join(dir, 'summary.json');
      writeFileSync(summary, first.stdout);
      const run = from === 'its file' ? join(runs, name) : summary;

      const removed = await runInProcess(() =>
        main([
          'node',
          'sandforge-sync.ts',
          ...['--remove', run, '--target', OTHER_ALIASES[1], '--store', store, '--json'],
        ]),
      );
      expect(removed.code, removed.stdout).toBe(DONE_EXIT);
      expect(names(uat)).toEqual({ Account: [], Contact: [] });

      const again = await syncOf(...OTHER_ALIASES);
      expect(again.code, again.stderr).toBe(DONE_EXIT);
      expect(names(uat)).toEqual({ Account: ['Acme', 'Globex'], Contact: ['Lee'] });
    },
  );
});
