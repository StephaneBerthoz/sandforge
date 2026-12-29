import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { CheckpointListEntry, OrgCheckpoint, SalesforceOrg } from '@sandforge/shared';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { ANOTHER_PID } from '../../test/otherProcesses.js';
import { fingerprintOf } from '../checkpoint/checkpointFingerprint.js';
import {
  defaultCheckpointLocksDir,
  openCheckpointStore,
  type OrgCheckpointStore,
} from '../checkpoint/OrgCheckpointStore.js';
import { BackupRecordStore, nodeBackupFiles } from './BackupRecordStore.js';
import { BackupSetStore, type BackupSet } from './slices/backupSet.js';
import {
  copiesBefore,
  copiesOf,
  copiesOfCheckpoints,
  copiesOfStore,
  journalRootOf,
  orgNamesOf,
  orgNamesOfLine,
  readLocalCopies,
  snapshotStoreOf,
  type HeldCopy,
} from './localCopies.js';

/** The org of the inventory, in its 18-character form, and another one. */
const ORG = '00Dxx0000001234EAA';
const OTHER_ORG = '00Dxx0000005678EAA';

/** A value a store holds of a record, which no inventory may give back. */
const VALUE = 'jane.doe@example.com';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-local-copies-test-'));
  made.push(dir);
  return dir;
}

function memoryStore(): ConfigStore {
  const store = new ConfigStore(new InMemoryConfigStoreBackend());
  store.initialize();
  return store;
}

/** A snapshot's metadata, with an object's records kept beside it as a store keeps them. */
function snapshotInto(
  store: ConfigStore,
  id: string,
  meta: Record<string, unknown>,
  object = 'Contact',
): void {
  store.set(`backup:${id}`, {
    operationId: id,
    totalRecords: 2,
    objects: [{ objectApiName: object, recordCount: 2 }],
    ...meta,
  });
  store.set(`backup:${id}:${object}`, [{ Id: '003xx0000000001AAA', Email: VALUE }]);
}

/** A masking set of slices, two slices taken. */
function setOf(overrides: Partial<BackupSet> = {}): BackupSet {
  const slice = (index: number) => ({
    index,
    rows: 100,
    snapshotId: `set-1-s000${index}`,
    state: 'masked' as const,
    masked: 100,
    refused: 0,
    deletedSince: 0,
    nothingToMask: 0,
    sizeUsed: 100,
  });
  return {
    setId: 'set-1',
    kind: 'masking',
    orgId: 'registry-1',
    organizationId: ORG,
    size: 100,
    state: 'done',
    startedAt: '2026-11-20T09:00:00.000Z',
    lastActivityAt: '2026-11-20T09:30:00.000Z',
    requestsSpent: 10,
    objects: [{ objectApiName: 'Contact', done: true, slices: [slice(1), slice(2)] }],
    ...overrides,
  };
}

const ACCOUNT_PRINT = fingerprintOf([
  { name: 'Id', type: 'id', createable: false, updateable: false, nillable: false },
  { name: 'Name', type: 'string', createable: true, updateable: true, nillable: false },
]);

/** A ready checkpoint of the org, taken under the alias DEV-SB. */
function checkpointOf(patch: Partial<OrgCheckpoint> = {}): OrgCheckpoint {
  return {
    version: 1,
    checkpointId: 'ck-20261120-080000-a1b2',
    name: 'Before UAT',
    org: {
      organizationId: ORG,
      alias: 'DEV-SB',
      username: 'admin@example.com',
      instanceUrl: 'https://example-dev-ed.my.salesforce.com',
      isSandbox: false,
      organizationType: 'Developer Edition',
      tier: 'developer',
    },
    takenBy: { userId: '005xx000001AbCdAAA', viewAllData: true, modifyAllData: true },
    readFrom: '2026-11-20T08:00:00.000Z',
    takenAt: '2026-11-20T08:01:00.000Z',
    scope: { mode: 'everything', leftOut: [] },
    objects: [
      {
        objectApiName: 'Account',
        records: 3,
        inBin: 0,
        readOrder: 0,
        readMode: 'query',
        undeletable: true,
        cascadeParents: [],
        fingerprint: ACCOUNT_PRINT.digest,
        fields: ['Id', 'Name'],
        leftOutFields: [],
      },
    ],
    ignoredFields: [],
    snapshotId: 'op-1',
    movedWhileTaken: { changed: 0, deleted: 0, created: 0 },
    bytes: 1024,
    expiresAt: null,
    status: 'ready',
    takenOn: { host: 'workstation', pid: ANOTHER_PID },
    ...patch,
  };
}

function checkpointStoreIn(journalRoot: string): OrgCheckpointStore {
  const opened = openCheckpointStore({
    root: join(journalRoot, 'checkpoints'),
    locksDir: defaultCheckpointLocksDir(join(journalRoot, 'home')),
  });
  if (!('store' in opened)) throw new Error(`refused: ${opened.refusal.reason}`);
  return opened.store;
}

/** Keep a checkpoint as a take does, with the journal of a rewind to it. */
async function keptCheckpoint(
  journalRoot: string,
  checkpoint: OrgCheckpoint,
  rewindId?: string,
): Promise<string> {
  const store = checkpointStoreIn(journalRoot);
  const folder = await store.create(checkpoint.org.organizationId, checkpoint.checkpointId);
  await store.writeFingerprints(folder, { Account: ACCOUNT_PRINT });
  await store.write(checkpoint);
  if (rewindId !== undefined) {
    mkdirSync(join(folder.rewindsDir, rewindId), { recursive: true });
    writeFileSync(join(folder.rewindsDir, rewindId, 'journal.ndjson'), `${VALUE}\n`);
  }
  return folder.dir;
}

/** A DataOps store's file in `folder`, as a command line keeps one. */
function fileStoreIn(folder: string, fill: (store: ConfigStore) => void): void {
  const store = memoryStore();
  fill(store);
  const data: Record<string, unknown> = {};
  for (const key of store.getAllKeys()) {
    data[key] = { value: JSON.stringify(store.get(key)), category: 'general' };
  }
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'snapshots.json'), JSON.stringify(data));
}

describe('where the copies are read', () => {
  it('reads the command lines’ folder, the one SANDFORGE_JOURNAL_DIR names or ~/.sandforge', () => {
    expect(journalRootOf({})).toBe(join(homedir(), '.sandforge'));
    expect(journalRootOf({ SANDFORGE_JOURNAL_DIR: '/srv/runner/sandforge' })).toBe(
      resolve('/srv/runner/sandforge'),
    );
    expect(snapshotStoreOf('/srv/runner/sandforge')).toBe(join('/srv/runner/sandforge', 'backups'));
  });

  it('names an org of the registry by its id there, its alias, its username and its Organization Id', () => {
    const org = {
      id: 'registry-1',
      alias: 'DEV-SB',
      username: 'admin@example.com',
      orgId: ORG,
    } as SalesforceOrg;

    expect(orgNamesOf('registry-1', org)).toEqual({
      names: ['registry-1', 'DEV-SB', 'admin@example.com'],
      organizationIds: [ORG],
      sharedNames: ['DEV-SB', 'admin@example.com'],
    });
    // Refreshed: the Organization Ids it had before, each once.
    expect(orgNamesOf('registry-1', org, [OTHER_ORG, ORG.slice(0, 15), 'not an id'])).toEqual({
      names: ['registry-1', 'DEV-SB', 'admin@example.com'],
      organizationIds: [ORG, OTHER_ORG],
      sharedNames: ['DEV-SB', 'admin@example.com'],
    });
    expect(orgNamesOf('registry-1', undefined)).toEqual({
      names: ['registry-1'],
      organizationIds: [],
    });
    expect(orgNamesOfLine(ORG)).toEqual({ names: [ORG], organizationIds: [ORG] });
    expect(orgNamesOfLine('DEV-SB')).toEqual({ names: ['DEV-SB'], organizationIds: [] });
  });
});

describe('copiesOfStore', () => {
  it('lists each snapshot once with its records and objects, never the records it keeps', () => {
    const store = memoryStore();
    snapshotInto(store, 'op-1', {
      orgId: 'registry-1',
      organizationId: ORG,
      timestamp: '2026-11-20T10:00:00.000Z',
      masking: { runId: 'run-1', templateId: 'tpl-gdpr-standard', templateName: 'GDPR', rules: [] },
    });
    snapshotInto(store, 'op-2', {
      orgId: 'registry-1',
      timestamp: '2026-11-21T10:00:00.000Z',
      origin: 'sync',
      runId: 'sync-1',
    });

    const held = copiesOfStore(store, 'backup');

    expect(held).toEqual([
      {
        names: ['registry-1'],
        records: expect.any(Function),
        copy: {
          kind: 'backup',
          id: 'op-1',
          takenAt: '2026-11-20T10:00:00.000Z',
          records: 2,
          objects: ['Contact'],
          origin: 'masking',
          organizationId: ORG,
        },
      },
      {
        names: ['registry-1'],
        records: expect.any(Function),
        copy: {
          kind: 'backup',
          id: 'op-2',
          takenAt: '2026-11-21T10:00:00.000Z',
          records: 2,
          objects: ['Contact'],
          origin: 'sync',
        },
      },
    ]);
    expect(JSON.stringify(held)).not.toContain(VALUE);
    expect(JSON.stringify(held)).not.toContain('003xx0000000001AAA');
  });

  it('counts a set of slices once, its slices with it, and the snapshot a checkpoint holds as its checkpoint', () => {
    const store = memoryStore();
    new BackupSetStore(store).save(setOf());
    snapshotInto(store, 'set-1-s0001', { orgId: 'registry-1', origin: 'slice', setId: 'set-1' });
    snapshotInto(store, 'op-ck', { orgId: 'registry-1', origin: 'checkpoint' });

    const held = copiesOfStore(store, 'snapshot', { folder: '/home/me/.sandforge/backups' });

    expect(held.map((h) => h.copy)).toEqual([
      {
        kind: 'snapshot',
        id: 'set-1',
        takenAt: '2026-11-20T09:00:00.000Z',
        records: 200,
        objects: ['Contact'],
        origin: 'masking',
        organizationId: ORG,
        folder: '/home/me/.sandforge/backups',
      },
    ]);
  });

  it('files an environment’s snapshot under the Organization Id of its folder when it names none', () => {
    const store = memoryStore();
    snapshotInto(store, 'cli-op-1', { orgId: 'CI-SB', timestamp: '2026-11-20T10:00:00.000Z' });

    const [held] = copiesOfStore(store, 'environment', {
      folder: '/j/env/x/dev/dataops/contacts',
      environment: { name: 'dev', resource: 'contacts' },
      organizationId: ORG,
    });

    expect(held?.copy).toMatchObject({
      kind: 'environment',
      organizationId: ORG,
      environment: { name: 'dev', resource: 'contacts' },
      folder: '/j/env/x/dev/dataops/contacts',
    });
  });
});

describe('copiesOfCheckpoints', () => {
  it('lists a checkpoint and each journal of its rewinds, a damaged one by its folder', () => {
    const entries: CheckpointListEntry[] = [
      {
        checkpointId: 'ck-20261120-080000-a1b2',
        organizationId: ORG,
        checkpoint: checkpointOf({
          lastRewind: { rewindId: 'rw-20261121-090000-c3d4', endedAt: '2026-11-21T09:05:00.000Z' },
        }),
        valid: true,
      },
      { checkpointId: 'ck-20261119-080000-e5f6', organizationId: ORG, valid: false },
    ];
    const folders = new Map([
      [
        'ck-20261120-080000-a1b2',
        {
          dir: '/j/checkpoints/x/ck-20261120-080000-a1b2',
          journals: ['rw-20261121-090000-c3d4', 'rw-20261120-120000-g7h8'],
        },
      ],
    ]);

    const held = copiesOfCheckpoints(entries, folders);

    expect(held.map((h) => h.copy)).toEqual([
      {
        kind: 'checkpoint',
        id: 'ck-20261120-080000-a1b2',
        takenAt: '2026-11-20T08:01:00.000Z',
        records: 3,
        objects: ['Account'],
        organizationId: ORG,
        folder: '/j/checkpoints/x/ck-20261120-080000-a1b2',
      },
      {
        kind: 'rewind',
        id: 'rw-20261121-090000-c3d4',
        takenAt: '2026-11-21T09:05:00.000Z',
        objects: ['Account'],
        organizationId: ORG,
        checkpointId: 'ck-20261120-080000-a1b2',
        folder: join(
          '/j/checkpoints/x/ck-20261120-080000-a1b2',
          'rewinds',
          'rw-20261121-090000-c3d4',
        ),
      },
      {
        kind: 'rewind',
        id: 'rw-20261120-120000-g7h8',
        // Not its last rewind: dated by its folder's id.
        takenAt: '2026-11-20T12:00:00.000Z',
        objects: ['Account'],
        organizationId: ORG,
        checkpointId: 'ck-20261120-080000-a1b2',
        folder: join(
          '/j/checkpoints/x/ck-20261120-080000-a1b2',
          'rewinds',
          'rw-20261120-120000-g7h8',
        ),
      },
      {
        kind: 'checkpoint',
        id: 'ck-20261119-080000-e5f6',
        objects: [],
        organizationId: ORG,
      },
    ]);
    expect(held[0]?.names).toEqual(['DEV-SB', 'admin@example.com']);
    expect(held[3]?.names).toEqual([]);
  });
});

describe('copiesOf', () => {
  const copy = (id: string, organizationId?: string): HeldCopy['copy'] => ({
    kind: 'snapshot',
    id,
    objects: [],
    ...(organizationId !== undefined ? { organizationId } : {}),
  });

  it('takes the copies kept under a name of the org, and every other one of an Organization Id one of them was taken of', () => {
    const held: HeldCopy[] = [
      { names: ['DEV-SB'], copy: copy('under-alias', ORG) },
      // The same org under another alias: found by the Organization Id the first gives.
      { names: ['OLD-ALIAS'], copy: copy('other-alias', '00Dxx0000001234') },
      // Kept before Organization Ids were recorded: found by its name alone.
      { names: ['DEV-SB'], copy: copy('undated-org') },
      { names: ['ADMIN@EXAMPLE.COM'], copy: copy('by-username') },
      { names: ['OTHER'], copy: copy('another-org', OTHER_ORG) },
    ];

    expect(
      copiesOf(held, { names: ['DEV-SB', 'admin@example.com'], organizationIds: [] }).map(
        (c) => c.id,
      ),
    ).toEqual(['under-alias', 'other-alias', 'undated-org', 'by-username']);
    expect(copiesOf(held, orgNamesOfLine(OTHER_ORG)).map((c) => c.id)).toEqual(['another-org']);
    expect(copiesOf(held, orgNamesOfLine('NOBODY'))).toEqual([]);
  });

  it('leaves out, of an org of the panel, what another org took under the alias it has now, as its Checkpoints page does', () => {
    // A scratch org created under the alias of one since deleted: the
    // checkpoints of that one are not this org's, and an offer to delete
    // this org's copies deleted them.
    const before = '00Dxx0000009999EAA';
    const held: HeldCopy[] = [
      { names: ['DEV'], copy: copy('mine', ORG) },
      // Of this org before a refresh the panel saw.
      { names: ['DEV'], copy: copy('before-refresh', before) },
      { names: ['DEV'], copy: copy('alias-reused', OTHER_ORG) },
      // That other org's copies under another of its names are not pulled in either.
      { names: ['OLD-DEV'], copy: copy('other-env', OTHER_ORG) },
      // Under the panel's own id of the org: its own, whatever it was taken
      // of — a refresh the panel did not see.
      { names: ['registry-1'], copy: copy('panel-backup', '00Dxx0000007777EAA') },
      // Kept before Organization Ids were: it may be this org's.
      { names: ['DEV'], copy: copy('undated') },
    ];
    const org = {
      id: 'registry-1',
      alias: 'DEV',
      username: 'admin@example.com',
      orgId: ORG,
    } as SalesforceOrg;

    expect(copiesOf(held, orgNamesOf('registry-1', org, [before])).map((c) => c.id)).toEqual([
      'mine',
      'before-refresh',
      'panel-backup',
      'undated',
    ]);
    // Named on a command line, the alias is all there is: every copy under it.
    expect(copiesOf(held, orgNamesOfLine('DEV')).map((c) => c.id)).toEqual([
      'mine',
      'before-refresh',
      'alias-reused',
      'other-env',
      'undated',
    ]);
  });
});

describe('copiesBefore', () => {
  it('keeps the copies taken up to the instant, the instant itself included, and those that do not say when', () => {
    const copies = [
      { kind: 'backup' as const, id: 'before', takenAt: '2026-11-20T09:59:59.000Z', objects: [] },
      { kind: 'backup' as const, id: 'at', takenAt: '2026-11-20T10:00:00.000Z', objects: [] },
      { kind: 'backup' as const, id: 'after', takenAt: '2026-11-20T10:00:01.000Z', objects: [] },
      { kind: 'backup' as const, id: 'undated', objects: [] },
    ];

    expect(copiesBefore(copies, '2026-11-20T10:00:00.000Z').map((c) => c.id)).toEqual([
      'before',
      'at',
      'undated',
    ]);
  });
});

describe('readLocalCopies', () => {
  it('says of a snapshot and of a set what of their records is no longer there, in each store', async () => {
    const root = scratch();
    const lost = (id: string): Record<string, unknown> => ({
      value: JSON.stringify({
        operationId: id,
        orgId: 'DEV-SB',
        timestamp: '2026-11-19T10:00:00.000Z',
        objects: [
          { objectApiName: 'Account', recordCount: 1 },
          { objectApiName: 'Contact', recordCount: 2 },
        ],
      }),
      category: 'backups',
    });
    for (const folder of [
      join(root, 'backups'),
      join(root, 'env', ORG, 'uat', 'dataops', 'mask'),
    ]) {
      mkdirSync(join(folder, 'backups'), { recursive: true });
      writeFileSync(
        join(folder, 'snapshots.json'),
        JSON.stringify({ 'backup:part': lost('part'), 'backup:all': lost('all') }),
      );
      writeFileSync(join(folder, 'backups', 'part__Contact.ndjson'), '');
    }
    const window = memoryStore();
    new BackupSetStore(window).save(setOf({ orgId: 'DEV-SB' }));
    for (const id of ['set-1-s0001', 'set-1-s0002']) {
      window.set(`backup:${id}`, {
        operationId: id,
        origin: 'slice',
        objects: [{ objectApiName: 'Contact', recordCount: 100 }],
      });
    }

    const found = await readLocalCopies(orgNamesOfLine('DEV-SB'), {
      journalRoot: root,
      window,
      windowFiles: {
        names: async () => new Set(['set-1-s0001__Contact.ndjson']),
        namesOf: (id, object) => [`${id}__${object}.ndjson`],
      },
    });

    const said = found.copies.map((copy) => ({
      at: `${copy.kind} ${copy.id}`,
      recordsGone: copy.recordsGone,
      slicesGone: copy.slicesGone,
      nothingLeft: copy.nothingLeft,
    }));
    expect(said).toHaveLength(5);
    for (const kind of ['snapshot', 'environment']) {
      expect(said).toContainEqual({ at: `${kind} part`, recordsGone: ['Account'] });
      expect(said).toContainEqual({
        at: `${kind} all`,
        recordsGone: ['Account', 'Contact'],
        nothingLeft: true,
      });
    }
    expect(said).toContainEqual({ at: 'backup set-1', slicesGone: [2] });
  });

  /** A journal folder holding a copy of the org in each store, and one of another org. */
  async function machine(): Promise<{ root: string; window: ConfigStore; checkpointDir: string }> {
    const root = scratch();
    fileStoreIn(join(root, 'backups'), (store) => {
      snapshotInto(store, 'cli-op-1', {
        orgId: 'DEV-SB',
        organizationId: ORG,
        timestamp: '2026-11-19T10:00:00.000Z',
      });
      snapshotInto(store, 'cli-op-other', {
        orgId: 'OTHER',
        organizationId: OTHER_ORG,
        timestamp: '2026-11-19T10:00:00.000Z',
      });
    });
    fileStoreIn(join(root, 'env', ORG, 'dev', 'dataops', 'contacts'), (store) =>
      snapshotInto(store, 'cli-env-1', { orgId: 'CI-SB', timestamp: '2026-11-18T10:00:00.000Z' }),
    );
    const checkpointDir = await keptCheckpoint(
      root,
      checkpointOf({
        lastRewind: { rewindId: 'rw-20261121-090000-c3d4', endedAt: '2026-11-21T09:05:00.000Z' },
      }),
      'rw-20261121-090000-c3d4',
    );
    const window = memoryStore();
    snapshotInto(window, 'op-window', {
      orgId: 'registry-1',
      organizationId: ORG,
      timestamp: '2026-11-22T10:00:00.000Z',
    });
    return { root, window, checkpointDir };
  }

  const org = {
    names: ['registry-1', 'DEV-SB', 'admin@example.com'],
    organizationIds: [ORG],
  };

  it('finds the org’s copies in every store, newest first, and none of another org’s', async () => {
    const { root, window, checkpointDir } = await machine();

    const found = await readLocalCopies(org, { journalRoot: root, window });

    expect(found.copies.map((c) => [c.kind, c.id])).toEqual([
      ['backup', 'op-window'],
      ['rewind', 'rw-20261121-090000-c3d4'],
      ['checkpoint', 'ck-20261120-080000-a1b2'],
      ['snapshot', 'cli-op-1'],
      ['environment', 'cli-env-1'],
    ]);
    expect(found.organizationIds).toEqual([ORG]);
    expect(found.unread).toEqual([]);
    expect(found.copies.find((c) => c.kind === 'checkpoint')?.folder).toBe(checkpointDir);
    expect(found.copies.find((c) => c.kind === 'snapshot')?.folder).toBe(join(root, 'backups'));
    expect(found.copies.find((c) => c.kind === 'environment')).toMatchObject({
      environment: { name: 'dev', resource: 'contacts' },
      folder: join(root, 'env', ORG, 'dev', 'dataops', 'contacts'),
    });
    expect(JSON.stringify(found)).not.toContain(VALUE);
  });

  it('keeps those taken up to the instant asked, and says the instant', async () => {
    const { root, window } = await machine();

    const found = await readLocalCopies(
      org,
      { journalRoot: root, window },
      '2026-11-20T08:01:00.000Z',
    );

    expect(found.before).toBe('2026-11-20T08:01:00.000Z');
    expect(found.copies.map((c) => c.id)).toEqual([
      'ck-20261120-080000-a1b2',
      'cli-op-1',
      'cli-env-1',
    ]);
  });

  it('reads no editor storage from a command line, the stores it names in place of the default', async () => {
    const { root } = await machine();
    const named = join(scratch(), 'my-store');
    fileStoreIn(named, (store) =>
      snapshotInto(store, 'cli-op-named', {
        orgId: 'DEV-SB',
        timestamp: '2026-11-17T10:00:00.000Z',
      }),
    );

    const found = await readLocalCopies(orgNamesOfLine('DEV-SB'), {
      journalRoot: root,
      snapshotStores: [named],
    });

    expect(found.copies.map((c) => c.id)).toEqual([
      'rw-20261121-090000-c3d4',
      'ck-20261120-080000-a1b2',
      'cli-env-1',
      'cli-op-named',
    ]);
  });

  it('names a store that does not read, without a word of what it holds, and reads the others', async () => {
    const { root, window } = await machine();
    const broken = join(root, 'env', ORG, 'dev', 'dataops', 'broken');
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, 'snapshots.json'), `{"backup:x": ${VALUE}`);

    const found = await readLocalCopies(org, { journalRoot: root, window });

    expect(found.unread).toEqual([{ folder: broken, reason: 'does not parse' }]);
    expect(found.copies).toHaveLength(5);
    expect(JSON.stringify(found)).not.toContain(VALUE);
  });

  it('names, after an erasure, the one copy that holds the person among those of other records, and counts these', async () => {
    const root = scratch();
    const window = memoryStore();
    // What Real-Time wrote over, a lead and a contact's relation to an account.
    snapshotInto(window, 'rt-1', { orgId: 'DEV-SB', origin: 'sync' }, 'Lead');
    snapshotInto(window, 'rt-2', { orgId: 'DEV-SB', origin: 'sync' }, 'AccountContactRelation');
    const dir = await keptCheckpoint(root, checkpointOf(), 'rw-20261121-090000-c3d4');
    const files = new BackupRecordStore(nodeBackupFiles(dir));
    await files.begin('op-1', 'Account');
    await files.append('op-1', 'Account', [{ Id: '001xx0000000001AAA', Name: 'Acme' }]);
    const inEnvironment = join(root, 'env', ORG, 'uat', 'dataops', 'people');
    fileStoreIn(inEnvironment, (store) => snapshotInto(store, 'cli-env-1', { orgId: 'DEV-SB' }));
    const places = { journalRoot: root, window };

    const all = await readLocalCopies(org, places);
    expect(all.copies).toHaveLength(5);
    expect(all).not.toHaveProperty('without');

    const found = await readLocalCopies(org, places, undefined, {
      objects: ['Contact'],
      ids: ['003xx0000000001AAA'],
      email: VALUE,
    });
    expect(found.copies.map(({ kind, id, doubt }) => ({ kind, id, doubt }))).toEqual([
      { kind: 'environment', id: 'cli-env-1' },
    ]);
    expect(found.without).toBe(4);
    expect(JSON.stringify(found)).not.toContain(VALUE);

    // Another contact erased: this one is hers under another Id, by the address alone.
    const other = await readLocalCopies(org, places, undefined, {
      objects: ['Contact'],
      ids: ['003xx0000000009AAA'],
      email: VALUE,
    });
    expect(other.copies.map(({ id, doubt }) => ({ id, doubt }))).toEqual([
      { id: 'cli-env-1', doubt: 'alike' },
    ]);
  });

  it('says of a backup whose records are on another host that it could not be read, and of a file deleted by hand that it holds nothing', async () => {
    const root = scratch();
    const window = memoryStore();
    window.set('backup:bk-far', {
      operationId: 'bk-far',
      orgId: 'DEV-SB',
      objects: [{ objectApiName: 'Contact', recordCount: 2 }],
    });
    fileStoreIn(join(root, 'backups'), (store) =>
      store.set('backup:cli-gone', {
        operationId: 'cli-gone',
        orgId: 'DEV-SB',
        objects: [{ objectApiName: 'Contact', recordCount: 2 }],
      }),
    );
    const found = await readLocalCopies(
      org,
      {
        journalRoot: root,
        window,
        windowFiles: new BackupRecordStore(nodeBackupFiles(join(root, 'window'))),
      },
      undefined,
      { objects: ['Contact'], ids: ['003xx0000000001AAA'] },
    );

    expect(found.copies).toEqual([
      expect.objectContaining({ id: 'bk-far', nothingLeft: true, doubt: 'unread' }),
    ]);
    expect(found.without).toBe(1);
  });

  it('finds nothing on a machine that keeps nothing', async () => {
    const found = await readLocalCopies(org, { journalRoot: scratch() });

    expect(found).toEqual({ organizationIds: [], copies: [], unread: [] });
  });
});
