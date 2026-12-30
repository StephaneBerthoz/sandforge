import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ForgeTemplate } from '@sandforge/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DATA_CHANGES_FILE,
  dataChangesOf,
  markDataChange,
} from '../../modules/checkpoint/dataChangeMarks.js';
import { REPLAY_RECORD_FILE, ReplayStore } from '../../modules/checkpoint/replay/replayStore.js';
import { PipelineTriggerScheduler } from '../../modules/automation/PipelineTriggerScheduler.js';
import { RewindGrants } from '../../modules/automation/RewindGrants.js';
import { AnonymizationTemplateStore } from '../../modules/dataops/AnonymizationTemplateStore.js';
import { SubjectRequestLog } from '../../modules/dataops/SubjectRequestLog.js';
import { BackupSetStore } from '../../modules/dataops/slices/backupSet.js';
import { MaskingCheckpointStore } from '../../modules/dataops/MaskingCheckpointStore.js';
import { WithdrawnMaskings } from '../../modules/dataops/withdrawnMaskings.js';
import {
  ForgeRemovalPlanStore,
  REMOVAL_PLANS_FILE,
} from '../../modules/forge/ForgeRemovalPlanStore.js';
import { SasPathGuard } from '../../modules/frozendataset/SasPathGuard.js';
import { SasReferenceIdMappingStore } from '../../modules/frozendataset/SasReferenceIdMappingStore.js';
import { readAcks } from '../../modules/recovery/recoveryFacts.js';
import { readSavedTesters, saveTesters } from '../../modules/recovery/recoveryUsers.js';
import { SeedRunsDropped } from '../../modules/seed/seedRunsDropped.js';
import { SyncConfigStore } from '../../modules/sync/SyncConfigStore.js';
import { nodeSyncIdMap } from '../../modules/sync/SyncIdMap.js';
import { nodeSyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import { UsersRunStore } from '../../modules/users/usersRunStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { writtenBy1951, writtenEarlier } from '../../test/writtenBy.js';
import { importedTemplatesFor, recordImportedTemplates } from '../config/importedForgeTemplates.js';
import { ConfigStore } from './ConfigStore.js';
import type { ConfigEntry } from './ConfigStoreBackend.js';
import { sayUnreadThrough } from './unreadKept.js';

const ORG = '00D000000000004AAA';
const OTHER_ORG = '00D000000000099AAA';
const SEED_RUN = 'sandforge-seed-40b6a661-932c-4ae8-a39f-a25d6d3fae54';
const SYNC_RUN = 'sandforge-sync-44ecec1b-b6ab-48f8-bbcb-e5cd61e2ebb3';
const CHECKPOINT = 'ck-20261223-165702-f1yh';

const said = vi.fn<(line: string) => void>();
const lines = (): string[] => said.mock.calls.map(([line]) => line);
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sf-kept-'));
  said.mockClear();
  sayUnreadThrough(said);
});
afterEach(() => {
  sayUnreadThrough();
  rmSync(dir, { recursive: true, force: true });
});

/** A value as a later version could write it: an enum with one more word, a date said otherwise. */
type Edit = (value: never) => unknown;

/** The panel's store as 1.95.1 left it, `key` changed by `edit`. */
function panelStore(key?: string, edit?: Edit): ConfigStore {
  const data = JSON.parse(readFileSync(writtenBy1951('panelStore'), 'utf8')) as Record<
    string,
    ConfigEntry
  >;
  if (key !== undefined && edit) {
    const entry = data[key];
    if (!entry) throw new Error(`No ${key} in the store kept`);
    data[key] = { ...entry, value: JSON.stringify(edit(JSON.parse(entry.value) as never)) };
  }
  const backend = new InMemoryConfigStoreBackend();
  backend.setData(data);
  return new ConfigStore(backend);
}

/** When the plan of the trigger the store keeps is next due, as the scheduler reads it. */
async function nextStart(store: ConfigStore): Promise<number | undefined> {
  const config = { cron: '0 2 * * *', timezone: 'UTC' };
  const pipeline = {
    id: 'pipe-1',
    name: 'Nightly',
    steps: [],
    triggers: [{ id: 'trig-1', type: 'schedule', enabled: true, config }],
  };
  // A day before the start it planned: one worked out again would be sooner.
  const now = Date.parse('2026-12-29T01:00:00.000Z');
  const scheduler = new PipelineTriggerScheduler({
    pipelines: () => [pipeline as never],
    problems: () => Promise.resolve([]),
    org: () => undefined,
    start: () => ({ started: true }) as never,
    record: () => undefined,
    store,
    claims: { claim: () => true, prune: () => undefined } as never,
    report: () => undefined,
    log: () => undefined,
    now: () => now,
  });
  scheduler.start();
  const [status] = await scheduler.statuses();
  scheduler.stop();
  return status?.nextRunAt === undefined ? undefined : new Date(status.nextRunAt).getTime();
}

/** What the store keeps, how each is read, and how many it gives. */
const IN_THE_STORE: ReadonlyArray<{
  what: string;
  key: string;
  read: (store: ConfigStore) => number;
  edit: Edit;
  says: string;
}> = [
  {
    what: 'a masking template',
    key: 'anonymization:template:tpl-saved-b94e44cc-9a86-46dd-99b7-49c64de4d188',
    read: (store) => new AnonymizationTemplateStore(store).list().length,
    edit: (template: object) => ({ ...template, complianceFramework: 'house' }),
    says: 'The saved masking template anonymization:template:tpl-saved-',
  },
  {
    what: 'a set of slices',
    key: 'backupSet:cli-backup-1798551139286',
    read: (store) => (new BackupSetStore(store).get('cli-backup-1798551139286') ? 1 : 0),
    edit: (set: object) => ({ ...set, state: 'paused' }),
    says: 'The set of slices cli-backup-1798551139286',
  },
  {
    what: 'the confirmation of a rewind step',
    key: 'pipeline:rewind-grant:pipe-1:step-1',
    read: (store) => new RewindGrants(store).all().length,
    edit: (grant: object) => ({ ...grant, grantedAt: 'then' }),
    says: 'The confirmation pipeline:rewind-grant:pipe-1:step-1',
  },
  {
    what: 'what the runs of a sync wrote',
    key: 'sync:writes:sync-1',
    read: (store) =>
      new SyncConfigStore(store).ownWritesStore().load('sync-1')?.length ?? Number.NaN,
    edit: (kept: object) => ({ ...kept, version: 2 }),
    says: 'What the runs of a sync wrote, sync:writes:sync-1,',
  },
  {
    what: 'the testers of a sandbox',
    key: 'recoveryTesters:host:target.sandbox.my.salesforce.com',
    read: (store) =>
      readSavedTesters(store, 'recoveryTesters:host:target.sandbox.my.salesforce.com')?.config.users
        .length ?? 0,
    edit: (testers: object) => ({ ...testers, savedAt: 'then' }),
    says: 'The list of testers recoveryTesters:host:',
  },
  {
    what: 'the steps done of a refresh',
    key: 'recovery:refresh-1:none',
    read: (store) => Object.keys(readAcks(store, 'recovery:refresh-1:none').steps).length,
    edit: (acks: object) => ({ ...acks, steps: { users: 7 } }),
    says: 'The note of the steps done recovery:refresh-1:none',
  },
];

describe('what an earlier version kept in the store', () => {
  it.each(IN_THE_STORE)('reads $what, and says nothing', ({ read }) => {
    expect(read(panelStore())).toBe(1);
    expect(lines()).toEqual([]);
  });

  it.each(IN_THE_STORE)(
    'says $what by its name once it does not read, and leaves it kept',
    ({ key, read, edit, says }) => {
      const store = panelStore(key, edit);
      const kept = store.get(key);

      expect(read(store)).toBe(0);
      expect(read(store)).toBe(0);
      expect(lines()).toEqual([expect.stringContaining(`${says}`)]);
      expect(lines()[0]).toMatch(/ is kept, and does not read: .+\. It is left out\.$/);
      expect(store.get(key)).toEqual(kept);
    },
  );

  it('reads the log of requests whole, and writes back the one it cannot read beside the next', () => {
    const key = 'dataops:subject-requests';
    const whole = new SubjectRequestLog(panelStore()).list();
    expect(whole.length).toBeGreaterThan(1);
    expect(lines()).toEqual([]);

    const store = panelStore(key, (log: object[]) => [{ ...log[0], openedAt: 7 }, ...log.slice(1)]);
    const [unread] = store.get<object[]>(key) ?? [];
    const requests = new SubjectRequestLog(store);
    requests.record('req-new', ORG, {
      kind: 'searched',
      at: '2026-12-30T08:00:00.000Z',
      searchedBy: ['email'],
      objects: [],
    });

    expect(requests.list()).toHaveLength(whole.length);
    expect(store.get<object[]>(key)).toContainEqual(unread);
    expect(lines()).toEqual([
      expect.stringMatching(
        /^An entry of the log of the requests of data subjects is kept, .*openedAt/,
      ),
    ]);
  });

  it('reads the templates an import left, and writes back those of a folder it cannot read', () => {
    const key = 'forge:imported-templates';
    expect(importedTemplatesFor(panelStore(), '/work/project')?.templates).toHaveLength(1);
    expect(lines()).toEqual([]);

    const store = panelStore(key, (sets: object[]) => sets.map((set) => ({ ...set, folder: 7 })));
    const [unread] = store.get<object[]>(key) ?? [];
    const template = { id: 'forge-2', name: 'Accounts', objects: [] } as unknown as ForgeTemplate;
    recordImportedTemplates(store, '/work/other', [template], []);

    expect(store.get<object[]>(key)).toHaveLength(2);
    expect(store.get<object[]>(key)).toContainEqual(unread);
    expect(lines()).toEqual([expect.stringContaining('templates an import left for a folder')]);
  });

  it('reads the plan of a trigger, and says one it cannot read', async () => {
    expect(await nextStart(panelStore())).toBe(1_798_596_000_000);
    expect(lines()).toEqual([]);

    const edit = (state: object) => ({ ...state, nextRunAt: 'tomorrow' });
    await nextStart(panelStore('pipeline-trigger:pipe-1:trig-1', edit));
    expect(lines()).toEqual([
      expect.stringContaining(
        'The state pipeline-trigger:pipe-1:trig-1 is kept, and does not read',
      ),
    ]);
  });
});

const MASKED = { orgId: 'org-1', templateId: 'tpl-1' };

/** What a store writes under its one key, over a value there it does not read. */
const WRITTEN_OVER: ReadonlyArray<{
  what: string;
  key: string;
  unread: unknown;
  write: (store: ConfigStore) => unknown;
  reads: (store: ConfigStore) => number;
}> = [
  {
    what: 'what the runs of a sync wrote',
    key: 'sync:writes:sync-1',
    unread: { version: 2, entries: [{ object: 'Account' }] },
    write: (store) => {
      const [write] = new SyncConfigStore(panelStore()).ownWritesStore().load('sync-1') ?? [];
      new SyncConfigStore(store).ownWritesStore().record('sync-1', write!);
    },
    reads: (store) => new SyncConfigStore(store).ownWritesStore().load('sync-1')?.length ?? 0,
  },
  {
    what: 'up to when a sync read its source',
    key: 'sync:delta:sync-1',
    unread: { version: 2, entries: 'one' },
    write: (store) =>
      new SyncConfigStore(store).recordWatermark('sync-1', {
        sourceOrgId: 'source-org',
        targetOrgId: 'target-org',
        objectApiName: 'Account',
        watermark: '2026-12-30T08:00:00.000Z',
        fingerprint: 'f'.repeat(64),
        recordedAt: '2026-12-30T08:01:00.000Z',
      }),
    reads: (store) => {
      const delta = new SyncConfigStore(store).loadDelta('sync-1');
      return delta.kind === 'stored' ? delta.state.entries.length : 0;
    },
  },
  {
    what: 'where a masking stopped',
    key: 'anonymization:checkpoint:org-1:tpl-1',
    unread: { ...MASKED, objects: 'two' },
    write: (store) =>
      new MaskingCheckpointStore(store).save({
        ...MASKED,
        id: 'run-1',
        fingerprint: 'f'.repeat(64),
        savedAt: '2026-12-30T08:00:00.000Z',
        objects: [{ objectApiName: 'Contact', done: false, refused: [] }],
      }),
    reads: (store) =>
      new MaskingCheckpointStore(store).load('org-1', 'tpl-1', 'f'.repeat(64)) ? 1 : 0,
  },
  {
    what: 'the testers of a sandbox',
    key: 'recoveryTesters:host:target.sandbox.my.salesforce.com',
    unread: { config: { users: 'all' }, savedAt: '2026-12-30T08:00:00.000Z' },
    write: (store) => {
      const key = 'recoveryTesters:host:target.sandbox.my.salesforce.com';
      const { config } = readSavedTesters(panelStore(), key)!;
      saveTesters(store, key, config, new Date('2026-12-30T08:00:00.000Z'));
    },
    reads: (store) =>
      readSavedTesters(store, 'recoveryTesters:host:target.sandbox.my.salesforce.com')?.config.users
        .length ?? 0,
  },
];

/** What a store keeps as a list, a value there that is none being the one entry of the next. */
const LISTS_WRITTEN: ReadonlyArray<{
  what: string;
  key: string;
  write: (store: ConfigStore) => unknown;
  reads: (store: ConfigStore) => number;
}> = [
  {
    what: 'the log of the requests of data subjects',
    key: 'dataops:subject-requests',
    write: (store) =>
      new SubjectRequestLog(store).record('req-new', ORG, {
        kind: 'searched',
        at: '2026-12-30T08:00:00.000Z',
        searchedBy: ['email'],
        objects: [],
      }),
    reads: (store) => new SubjectRequestLog(store).list().length,
  },
  {
    what: 'the templates an import left',
    key: 'forge:imported-templates',
    write: (store) =>
      recordImportedTemplates(
        store,
        '/work/other',
        [{ id: 'forge-2', name: 'Accounts', objects: [] } as unknown as ForgeTemplate],
        [],
      ),
    reads: (store) => importedTemplatesFor(store, '/work/other')?.templates.length ?? 0,
  },
  {
    what: 'the maskings of an org given up',
    key: `anonymization:withdrawn:${ORG}`,
    write: (store) => new WithdrawnMaskings(store).note(ORG, 'run-1', 'givenUp'),
    reads: (store) => (new WithdrawnMaskings(store).of(ORG, 'run-1') ? 1 : 0),
  },
];

describe('what the store keeps and cannot read, once another is written over it', () => {
  it.each(WRITTEN_OVER)('sets $what aside, and says where', ({ key, unread, write, reads }) => {
    const store = panelStore();
    store.set(key, unread, 'of-its-own');
    write(store);
    write(store);

    expect(reads(store)).toBeGreaterThan(0);
    const aside = store.getKeysByPrefix(`unread:${key}:`);
    expect(aside.map((name) => store.get(name))).toEqual([unread]);
    expect(lines().at(-1)).toMatch(
      new RegExp(`${key}.* did not read: it is kept as ${aside[0]}, and a new one takes its place`),
    );
  });

  it.each(LISTS_WRITTEN)(
    'keeps $what beside the next entry, where it is no list',
    ({ key, write, reads }) => {
      const store = panelStore();
      const unread = { version: 2, entries: [{ id: 'one' }] };
      store.set(key, unread, 'of-its-own');
      write(store);
      write(store);

      expect(reads(store)).toBeGreaterThan(0);
      expect(store.get(key)).toContainEqual(unread);
      expect(lines()[0]).toMatch(/ is kept, and does not read: it is not a list\. /);
    },
  );

  it('deletes with a sync what was set aside of it, and nothing of another', () => {
    const store = panelStore();
    for (const id of ['sync-1', 'sync-10']) {
      store.set(`sync:delta:${id}`, { version: 2 }, 'syncDelta');
      new SyncConfigStore(store).clearDelta(id);
    }
    expect(store.getKeysByPrefix('unread:')).toHaveLength(2);
    new SyncConfigStore(store).delete('sync-1');
    expect(store.getKeysByPrefix('unread:')).toEqual([
      expect.stringMatching(/^unread:sync:delta:sync-10:/),
    ]);
  });
});

/** Put `text`, or the file `from`, at `path` under the folder of the test. */
function put(path: string, from: { file: string } | { text: string }): string {
  const at = join(dir, ...path.split('/'));
  mkdirSync(dirname(at), { recursive: true });
  if ('file' in from) copyFileSync(from.file, at);
  else writeFileSync(at, from.text);
  return at;
}

describe('what an earlier version kept in a file of its own', () => {
  it('reads the removal plans whole, and writes back the one it cannot read beside the next', async () => {
    const file = put(REMOVAL_PLANS_FILE, { file: writtenBy1951('removalPlans') });
    const store = () =>
      new ForgeRemovalPlanStore({
        storagePath: dir,
        readFile: (path) => readFile(path, 'utf8'),
        writeFile: (path, content) => writeFile(path, content),
        rename,
        mkdir: async (path) => void (await mkdir(path, { recursive: true })),
        listFiles: (path) => readdir(path),
      });
    const [plan] = await store().list();
    expect(plan?.objects.map(({ objectApiName, ids }) => [objectApiName, ids.length])).toEqual([
      ['Account', 1],
      ['Contact', 2],
    ]);
    expect(lines()).toEqual([]);

    expect(await store().readsWhole()).toBe(true);

    const later = readFileSync(file, 'utf8').replace('"status":"success"', '"status":"settled"');
    writeFileSync(file, later);
    expect(await store().readsWhole()).toBe(false);
    await store().put({ ...plan!, forgeId: 'forge-run-2' });

    expect((await store().list()).map(({ forgeId }) => forgeId)).toEqual(['forge-run-2']);
    const kept = JSON.parse(readFileSync(file, 'utf8')) as { plans: Array<{ forgeId: string }> };
    expect(kept.plans.map(({ forgeId }) => forgeId).sort()).toEqual(['forge-run-1', 'forge-run-2']);
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatch(/forge-run-1.* is kept, and does not read: .*status: /);
  });

  it.each([
    { what: 'a sync', run: SYNC_RUN, folder: 'sync-runs', files: ['syncRun', 'syncRemoval'] },
    { what: 'a seed', run: SEED_RUN, folder: 'seed-runs', files: ['seedRun', 'seedRemoval'] },
  ] as const)('reads the run of $what and what its removal did', async ({ run, folder, files }) => {
    put(`${folder}/${run}.ndjson`, { file: writtenEarlier(files[0]) });
    const removal = put(`${folder}/${run}.removal.json`, { file: writtenEarlier(files[1]) });
    const runs = () => nodeSyncRunCreations(dir, folder);

    expect((await runs().get(run))?.removal?.undo?.deleted).toBeGreaterThan(0);
    expect(lines()).toEqual([]);

    // Read as nothing, the next removal set out as though none had been made.
    const kept = readFileSync(removal, 'utf8').replace(/"deleted":\d+/, '"deleted":"all"');
    writeFileSync(removal, kept);
    await expect(runs().get(run)).rejects.toThrow(
      new RegExp(`${run}\\.removal\\.json, which does not read \\(undo\\.deleted: .*Put that file`),
    );
    await expect(runs().updateRemoval(run, (state) => state)).rejects.toThrow('does not read');
    expect(readFileSync(removal, 'utf8')).toBe(kept);
    const listed = await runs().list();
    expect(listed.map(({ runId, removal: did }) => [runId, did])).toEqual([[run, undefined]]);
    expect(lines()).toEqual([expect.stringContaining(`${run}.removal.json is kept, and does not`)]);
  });

  it('says a whole line of a run it does not know, and nothing of one cut short', async () => {
    const text = readFileSync(writtenEarlier('syncRun'), 'utf8');
    const file = `sync-runs/${SYNC_RUN}.ndjson`;
    put(file, { text: `${text}{"end":{"at":"2026-12-` });
    await nodeSyncRunCreations(dir).get(SYNC_RUN);
    expect(lines()).toEqual([]);

    put(file, { text: text.replace('{"copies":', '{"copied":') });
    await nodeSyncRunCreations(dir).get(SYNC_RUN);
    expect(lines()).toEqual([
      `A line of the file of the run ${SYNC_RUN} is kept, and does not read: ` +
        'this version reads no line of copied so written. It is left out.',
    ]);
  });

  it('reads the links of the runs of a sync, and says a line it does not know', async () => {
    const file = put('sync-links/sync-1.ndjson', { file: writtenEarlier('syncLinks') });
    const orgs = { sourceOrgId: 'source-org', targetOrgId: 'target-org' };
    const load = async () => (await nodeSyncIdMap(dir).load('sync-1', orgs)).size;
    // The runs' four lines say the same two accounts; the last line forgets them, removed.
    expect(await load()).toBe(0);
    const written = readFileSync(file, 'utf8');
    writeFileSync(file, written.replace(/\{[^\n]*"f":[^\n]*\n/, ''));
    expect(await load()).toBe(2);
    expect(lines()).toEqual([]);

    writeFileSync(file, written.replace('"f":[', '"forgotten":['));
    expect(await load()).toBe(2);
    expect(lines()).toEqual([expect.stringContaining('sync-1.ndjson is kept, and does not read')]);
  });

  it('reads a seed dropped to make room, and says a line it cannot read', async () => {
    const file = put('dropped.ndjson', { file: writtenBy1951('seedRunsDropped') });
    expect((await new SeedRunsDropped(file).find(SEED_RUN))?.left).toHaveLength(2);
    expect(lines()).toEqual([]);

    writeFileSync(file, readFileSync(file, 'utf8').replace('"count":3', '"count":"3"'));
    expect(await new SeedRunsDropped(file).find(SEED_RUN)).toBeUndefined();
    expect(lines()).toEqual([expect.stringMatching(/dropped\.ndjson is kept, .*left\.0\.count/)]);
  });

  it('counts the maskings of an org, and says those it cannot read', async () => {
    const file = put(`${ORG}/${DATA_CHANGES_FILE}`, { file: writtenEarlier('dataChanges') });
    const folder = { dir: join(dir, ORG, 'ck-1'), organizationId: ORG };
    expect(await dataChangesOf(folder, dir)).toHaveLength(2);
    expect(lines()).toEqual([]);

    writeFileSync(file, readFileSync(file, 'utf8').replace('"masked"', '"masked-in-part"'));
    expect(await dataChangesOf(folder, dir)).toHaveLength(1);
    expect(lines()).toEqual([expect.stringContaining(`1 line of ${file} could not be read`)]);
    await markDataChange(ORG, { kind: 'masked', fields: ['Lead.Email'] }, { root: dir });
    expect(readFileSync(file, 'utf8')).toContain('"masked-in-part"');
  });

  it('keeps aside a record of replays it cannot read as the next replay is recorded', async () => {
    const at = `${ORG}/${CHECKPOINT}/${REPLAY_RECORD_FILE}`;
    const source = '00D000000000005AAA';
    const replays = new ReplayStore({ root: dir });
    const folder = replays.folderOf(source, CHECKPOINT);
    mkdirSync(folder.dir, { recursive: true });
    const file = join(folder.dir, REPLAY_RECORD_FILE);
    expect(file.endsWith(join(CHECKPOINT, REPLAY_RECORD_FILE)), at).toBe(true);
    copyFileSync(writtenEarlier('replay'), file);
    const record = await replays.read(folder);
    expect(record?.targets.map(({ name }) => name)).toEqual(['target-org']);
    expect(lines()).toEqual([]);

    const later = readFileSync(file, 'utf8').replace('"owners": "same"', '"owners": "queue"');
    writeFileSync(file, later);
    await replays.record(
      {
        checkpointId: CHECKPOINT,
        name: record!.checkpoint.name,
        takenAt: record!.checkpoint.takenAt,
        org: { organizationId: source, alias: 'source-org', tier: 'sandbox' },
      } as never,
      { organizationId: OTHER_ORG, name: 'other-org' },
      record!.targets[0]!.choices,
    );

    expect((await replays.read(folder))?.targets.map(({ name }) => name)).toEqual(['other-org']);
    const [unread, aside] = lines();
    expect(unread).toMatch(/replay\.json is kept, and does not read: targets\.0\.choices\.owners/);
    const kept = /it is kept as (.+), and a new one takes its place\.$/.exec(aside ?? '')?.[1];
    expect(readFileSync(kept ?? '', 'utf8')).toBe(later);
  });

  it('refuses a mapping of a load it cannot read in what a removal needs, and says what it reads without', async () => {
    const file = put(`referenceid-mapping.${ORG}.json`, { file: writtenEarlier('frozenMapping') });
    const load = () =>
      new SasReferenceIdMappingStore(dir, {
        orgId: ORG,
        organizationId: ORG,
        guard: new SasPathGuard(),
      }).recorded();
    expect((await load())?.removal?.deleted).toBe(10);
    expect(lines()).toEqual([]);

    const written = readFileSync(file, 'utf8');
    writeFileSync(file, written.replace('"deleted": 10', '"deleted": "ten"'));
    await expect(load()).rejects.toThrow(/removal\.deleted: /);

    const later = written.replace(/"runUserId": "[^"]+"/, '"runUserId": "someone"');
    writeFileSync(file, later);
    expect((await load())?.removal?.deleted).toBe(10);
    expect(lines()).toEqual([expect.stringContaining('runUserId')]);

    // The next write of the file, which says nothing of that user, takes the place of this one.
    await new SasReferenceIdMappingStore(dir, {
      orgId: ORG,
      organizationId: ORG,
      guard: new SasPathGuard(),
    }).persist(new Map([['Account-000001', '001S00000000001AAA']]));
    expect(readFileSync(file, 'utf8')).toContain('Account-000001');
    const kept = /it is kept as (.+), and a new one takes its place\.$/.exec(lines().at(-1) ?? '');
    expect(readFileSync(kept?.[1] ?? '', 'utf8')).toBe(later);
  });

  it('reads a run of the users of an org, and says one it cannot read by its file', async () => {
    const store = new UsersRunStore({ root: dir });
    const { organizationId } = JSON.parse(readFileSync(writtenEarlier('usersRun'), 'utf8')) as {
      organizationId: string;
    };
    const own = store.fileOf(organizationId, 2);
    mkdirSync(dirname(own), { recursive: true });
    copyFileSync(writtenEarlier('usersRun'), own);
    expect((await store.read(organizationId, 2))?.replaces).toBe(1);
    expect(lines()).toEqual([]);

    writeFileSync(
      own,
      readFileSync(own, 'utf8').replace('"status": "success"', '"status": "done"'),
    );
    expect(await store.read(organizationId, 2)).toBeUndefined();
    expect(lines()).toEqual([expect.stringMatching(/run-2\.json is kept, .* status: /)]);
    expect(await store.notReadWords(organizationId, 2)).toMatch(
      /^this machine keeps that run in .*run-2\.json, which does not read: status: /,
    );
    expect(await store.notReadWords(organizationId, 3)).toMatch(/^this machine keeps no run of/);
  });
});
