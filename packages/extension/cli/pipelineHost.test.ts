import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PipelineFileOrg, SalesforceOrg, SandforgePipelineFile } from '@sandforge/shared';
import {
  createPipelineHost,
  hostedPipeline,
  listSnapshotsAsTaken,
  liveKindOf,
  markStaging,
  matchOrg,
  saveCarried,
  shareSnapshots,
  snapshotKeys,
} from './pipelineHost.js';
import { fileConfigStore } from './fileConfigStore.js';
import { ConfigStore } from '../src/core/storage/ConfigStore.js';
import { BackupRecordStore, nodeBackupFiles } from '../src/modules/dataops/BackupRecordStore.js';
import { UnlistedBackups } from '../src/modules/dataops/unlistedBackups.js';
import { InMemoryConfigStoreBackend } from '../src/test/InMemoryConfigStoreBackend.js';
import { ExtensionHandlers } from '../src/bridge/ExtensionHandlers.js';
import type { WindowWriters } from '../src/bridge/handlers/CheckpointHandler.js';
import type { MaskingsTold } from '../src/modules/dataops/maskingsTold.js';
import { openMasking } from '../src/test/openMasking.js';

/*
 * The host a pipeline file runs in, and what the file is put into it as: its
 * orgs matched to the ones the aliases reach, the Staging mark on a sandbox
 * alone, the editor's ids rewritten, what it carries saved in the store.
 */

let dir: string;
let journalBefore: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-pipeline-host-'));
  journalBefore = process.env['SANDFORGE_JOURNAL_DIR'];
  process.env['SANDFORGE_JOURNAL_DIR'] = join(dir, 'journal');
});
afterEach(() => {
  if (journalBefore === undefined) delete process.env['SANDFORGE_JOURNAL_DIR'];
  else process.env['SANDFORGE_JOURNAL_DIR'] = journalBefore;
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const SANDBOX: PipelineFileOrg = {
  alias: 'UAT',
  organizationId: '00D000000000009AAA',
  kind: 'sandbox',
  staging: true,
};

function store(): ConfigStore {
  const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
  configStore.initialize();
  return configStore;
}

/** An org as the host registers it. */
function registered(orgType: string, edition = 'Developer Edition'): SalesforceOrg {
  return {
    id: '00D000000000009AAA',
    orgId: '00D000000000009AAA',
    alias: 'UAT',
    orgType,
    metadata: { apiVersion: '62.0', edition },
  } as unknown as SalesforceOrg;
}

describe('matchOrg', () => {
  it('takes the org the file names, its 15-character Id and its 18 alike', () => {
    expect(
      matchOrg('k', 'UAT', SANDBOX, { organizationId: '00D000000000009', kind: 'sandbox' }),
    ).toEqual({ ok: true });
  });

  it('refuses a sandbox that answers as another org, and names --accept-org with its alias and the Id it answers with', () => {
    const moved = matchOrg('reg-uat', 'UAT', SANDBOX, {
      organizationId: '00D000000000007AAA',
      kind: 'sandbox',
    });

    expect(moved).toEqual({
      ok: false,
      code: 'ORG_MOVED',
      message:
        'UAT answers as org 00D000000000007AAA, and the file names 00D000000000009AAA: a ' +
        'sandbox refreshed since is another org, holding production’s data again. Nothing was run.',
      wayOut:
        'check that UAT is the org the pipeline is for, then run again with --accept-org ' +
        'UAT=00D000000000007AAA; or export the pipeline again from the Automation page.',
    });
    expect(
      matchOrg(
        'reg-uat',
        'UAT',
        SANDBOX,
        { organizationId: '00D000000000007AAA', kind: 'sandbox' },
        '00D000000000007AAA',
      ),
    ).toMatchObject({ ok: true, note: expect.stringContaining('as --accept-org reg-uat=') });
    expect(
      matchOrg(
        'reg-uat',
        'UAT',
        SANDBOX,
        { organizationId: '00D000000000007AAA', kind: 'sandbox' },
        '00D000000000007AAA',
        'UAT',
      ),
    ).toMatchObject({
      ok: true,
      note: expect.stringContaining('taken, as --accept-org UAT=00D000000000007AAA says.'),
    });
  });

  it('says the kind changed too when the file names a sandbox and the alias reaches a Developer Edition org, and names the org once in its way out', () => {
    // The key the editor registers an org under is its Organization Id: the
    // way out read "--accept-org <Id>=<Id>".
    const moved = matchOrg('00D000000000009AAA', 'DEVED', SANDBOX, {
      organizationId: '00D000000000007AAA',
      kind: 'developer',
    });

    expect(moved).toMatchObject({
      ok: false,
      code: 'ORG_MOVED',
      message:
        'DEVED answers as org 00D000000000007AAA, and the file names 00D000000000009AAA: another ' +
        'org, of another kind: a Developer Edition org here, a sandbox in the file. Nothing was run.',
    });
    expect(moved.ok === false && moved.message).not.toContain('refreshed');
    expect(moved.ok === false && moved.wayOut).toContain('--accept-org DEVED=00D000000000007AAA;');
    expect(moved.ok === false && moved.wayOut).not.toContain('00D000000000009AAA');
  });

  it('does not pin a scratch org or a Developer Edition org, unless the alias now reaches another kind', () => {
    const scratch: PipelineFileOrg = { ...SANDBOX, kind: 'scratch', staging: false };

    expect(
      matchOrg('k', 'UAT', scratch, { organizationId: '00D000000000007AAA', kind: 'scratch' }),
    ).toMatchObject({ ok: true, note: expect.stringContaining('is not pinned to its Id') });
    expect(
      matchOrg('k', 'UAT', scratch, { organizationId: '00D000000000007AAA', kind: 'production' }),
    ).toMatchObject({ ok: false, code: 'ORG_MOVED' });
  });
});

describe('liveKindOf', () => {
  it('reads the kind of org from its registered type and edition', () => {
    expect(liveKindOf(registered('Sandbox'))).toBe('sandbox');
    expect(liveKindOf(registered('Scratch'))).toBe('scratch');
    expect(liveKindOf(registered('Developer'))).toBe('developer');
    expect(liveKindOf(registered('Production', 'Enterprise Edition'))).toBe('production');
  });
});

describe('markStaging', () => {
  it('sets the file’s Staging mark on a sandbox, and says it is not read of another kind', () => {
    const saved: SalesforceOrg[] = [];
    const registry = { updateOrgMetadata: (org: SalesforceOrg) => saved.push(org) };

    expect(markStaging(registry, registered('Sandbox'), SANDBOX, 'UAT').org.staging).toBe(true);
    expect(saved).toHaveLength(1);

    const scratch = markStaging(registry, registered('Scratch'), SANDBOX, 'UAT');
    expect(scratch.org.staging).toBeUndefined();
    expect(scratch.note).toContain('the mark is read of a sandbox alone, and not set');
    expect(saved).toHaveLength(1);
  });
});

/** A file with a Seed step and a Sync step, each naming orgs by the editor's keys. */
function fileOf(): Pick<SandforgePipelineFile, 'pipeline' | 'syncConfigs' | 'exportedAt'> {
  return {
    exportedAt: '2026-11-20T10:00:00.000Z',
    pipeline: {
      id: 'pipe-1',
      name: 'Nightly',
      description: '',
      steps: [
        { id: 's1', name: 'Fill', type: 'seed', config: { orgId: 'reg-uat', templateId: 't' } },
        { id: 's2', name: 'Push', type: 'sync', config: { configId: 'cfg' } },
      ],
      variables: [{ name: 'token', type: 'secret', required: true, description: '' }],
      tags: [],
    },
    syncConfigs: { cfg: { id: 'cfg', sourceOrgId: 'reg-src', targetOrgId: 'reg-uat' } },
  };
}

describe('hostedPipeline', () => {
  it('rewrites each org the steps and the Sync configurations name to the id it is registered under here', () => {
    const ids: Record<string, string> = {
      'reg-uat': '00D000000000009AAA',
      'reg-src': '00D000000000008AAA',
    };

    const hosted = hostedPipeline(fileOf(), (key) => ids[key]);

    expect((hosted.pipeline.steps[0] as { config: unknown }).config).toEqual({
      orgId: '00D000000000009AAA',
      templateId: 't',
    });
    expect(hosted.syncConfigs).toEqual([
      { id: 'cfg', sourceOrgId: '00D000000000008AAA', targetOrgId: '00D000000000009AAA' },
    ]);
    // The file itself is left as it is.
    expect(fileOf().syncConfigs['cfg']?.targetOrgId).toBe('reg-uat');
  });

  it('saves a variable the run requires and the file gives no value as not required: the command line holds it', () => {
    const hosted = hostedPipeline(fileOf(), () => undefined);

    expect(hosted.pipeline['variables']).toEqual([
      expect.objectContaining({ name: 'token', required: false }),
    ]);
    expect(hosted.pipeline).toMatchObject({ version: 1, triggers: [] });
  });
});

describe('saveCarried', () => {
  it('saves the Sync configurations and the templates the file carries, never one SandForge ships', () => {
    const configStore = store();

    saveCarried(
      configStore,
      {
        seedTemplates: {
          mine: { id: 'mine', name: 'Mine' },
          'prebuilt-minimal-demo': { id: 'prebuilt-minimal-demo' },
        },
        maskingTemplates: { 'tpl-gdpr-standard': { id: 'tpl-gdpr-standard' } },
      },
      { syncConfigs: [{ id: 'cfg', name: 'Accounts' }] },
    );

    expect(configStore.getKeysByPrefix('').sort()).toEqual(
      expect.arrayContaining(['seed:template:mine', 'sync:config:cfg']),
    );
    expect(configStore.get('seed:template:prebuilt-minimal-demo')).toBeUndefined();
    expect(configStore.getKeysByPrefix('anonymization:template:')).toEqual([]);
  });
});

describe('shareSnapshots', () => {
  it('lists in the backups folder the snapshots the run took, and leaves those listed before', () => {
    const hostStore = store();
    hostStore.set('backup:old', { operationId: 'old' }, 'backups');
    const before = snapshotKeys(hostStore);
    hostStore.set('backup:new', { operationId: 'new' }, 'backups');
    hostStore.set('backup:new:Contact', [{ Id: '003' }], 'backups');

    expect(shareSnapshots(hostStore, dir, before)).toBe(2);
    const listed = JSON.parse(readFileSync(join(dir, 'snapshots.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(
      Object.keys(listed)
        .filter((key) => key.startsWith('backup:'))
        .sort(),
    ).toEqual(['backup:new', 'backup:new:Contact']);
  });

  it('lists each under the alias the run reached its org by, its Organization Id kept beside it', () => {
    // Listed under the Id the host registers an org by, the restore the run
    // printed was refused "taken from org 00D… and cannot be restored into
    // org UAT": the same org.
    const hostStore = store();
    const before = snapshotKeys(hostStore);
    hostStore.set('backup:masked', { operationId: 'masked', orgId: SANDBOX.organizationId }, 'b');
    hostStore.set(
      'backup:kept',
      { operationId: 'kept', orgId: SANDBOX.organizationId, organizationId: '00D000000000009' },
      'b',
    );
    hostStore.set('backup:elsewhere', { operationId: 'elsewhere', orgId: 'unknown' }, 'b');
    hostStore.set('backup:masked:Contact', [{ Id: '003', orgId: 'x' }], 'b');

    shareSnapshots(hostStore, dir, before, (id) =>
      id === SANDBOX.organizationId ? 'UAT' : undefined,
    );

    const listed = fileConfigStore(join(dir, 'snapshots.json'));
    const valueOf = (key: string): unknown => listed.get(key);
    expect(valueOf('backup:masked')).toEqual({
      operationId: 'masked',
      orgId: 'UAT',
      organizationId: SANDBOX.organizationId,
    });
    expect(valueOf('backup:kept')).toEqual({
      operationId: 'kept',
      orgId: 'UAT',
      organizationId: '00D000000000009',
    });
    expect(valueOf('backup:elsewhere')).toEqual({ operationId: 'elsewhere', orgId: 'unknown' });
    expect(valueOf('backup:masked:Contact')).toEqual([{ Id: '003', orgId: 'x' }]);
  });
});

/** A snapshot `sandforge dataops` took, its file as old as said. */
function snapshotOfDataOps(backupDir: string, id: string, ageMs: number): string {
  const list = fileConfigStore(join(backupDir, 'snapshots.json'));
  const takenAt = new Date(Date.now() - ageMs);
  list.set(
    `backup:${id}`,
    { operationId: id, orgId: 'UAT', timestamp: takenAt.toISOString(), objects: [] },
    'backups',
  );
  const name = `${id}__Contact.ndjson`;
  const file = join(backupDir, 'backups', name);
  writeFileSync(file, '{"Id":"003000000000001AAA"}\n');
  utimesSync(file, takenAt, takenAt);
  return name;
}

describe('the backups folder a pipeline shares', () => {
  const DAY_MS = 24 * 60 * 60_000;
  let backupDir: string;
  beforeEach(() => {
    backupDir = join(dir, 'backups');
    mkdirSync(join(backupDir, 'backups'), { recursive: true });
  });

  it('leaves the files of the snapshots another command took, however old, when a pipeline opens', async () => {
    const old = snapshotOfDataOps(backupDir, 'two-days-old', 2 * DAY_MS);
    const recent = snapshotOfDataOps(backupDir, 'of-today', 60_000);
    const pipelineHost = createPipelineHost({
      storeDir: join(dir, 'store'),
      backupDir,
      log: () => undefined,
      setting: <T>(_key: string, fallback: T): T => fallback,
      notify: () => undefined,
      sandforgeVersion: '1.95.0',
    });
    try {
      // The housekeeping starts with the host and nothing waits for it: a
      // whole run goes by, then as long as it ever took to remove a file.
      await pipelineHost.host.request({
        id: 'cli-run-1',
        type: 'pipeline:execute',
        responseType: 'pipeline:run:response',
        payload: {
          pipeline: {
            id: 'p',
            name: 'P',
            steps: [{ id: 's', name: 'Tell', type: 'notification', config: { message: 'x' } }],
          },
        },
        timeoutMs: 10_000,
      });
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(readdirSync(join(backupDir, 'backups')).sort()).toEqual([recent, old].sort());
    } finally {
      pipelineHost.dispose();
    }
  });

  /**
   * A host over the store, opened and let go of once `done` holds: nothing
   * says when its housekeeping ends.
   */
  async function open(keepsBackups: boolean, done: () => void | Promise<void>): Promise<void> {
    const pipelineHost = createPipelineHost({
      storeDir: join(dir, 'store'),
      backupDir,
      keepsBackups,
      log: () => undefined,
      setting: <T>(_key: string, fallback: T): T => fallback,
      notify: () => undefined,
      sandforgeVersion: '1.95.0',
    });
    try {
      await done();
    } finally {
      pipelineHost.dispose();
    }
  }

  it('leaves a snapshot of its own past its age to the next run, which drops it from the two lists with its file', async () => {
    const old = snapshotOfDataOps(backupDir, 'its-own', 40 * DAY_MS);
    mkdirSync(join(dir, 'store'), { recursive: true });
    const own = (): ConfigStore => fileConfigStore(join(dir, 'store', 'configStore.json'));
    const shared = (): ConfigStore => fileConfigStore(join(backupDir, 'snapshots.json'));
    shared().set(
      'backup:its-own',
      { ...shared().get<object>('backup:its-own'), objects: [{ objectApiName: 'Contact' }] },
      'backups',
    );
    own().set('backup:its-own', shared().get('backup:its-own'), 'backups');
    own().set('backupRetention:since', new Date(Date.now() - 90 * DAY_MS).toISOString());

    const files = (): string[] => readdirSync(join(backupDir, 'backups'));
    const listed = (): boolean[] => [own(), shared()].map((list) => list.has('backup:its-own'));

    // A plan, a dry run, a confirmation: a removal it began ends in this time.
    await open(true, () => new Promise((resolve) => setTimeout(resolve, 250)));
    expect(files()).toEqual([old]);
    expect(listed()).toEqual([true, true]);

    // A run.
    await open(false, () =>
      vi.waitFor(() => {
        expect(files()).toEqual([]);
        expect(listed()).toEqual([false, false]);
      }),
    );
  });

  it('keeps nothing of a snapshot the shared list refuses, and names the file', () => {
    writeFileSync(join(backupDir, 'snapshots.json'), '{"backup:x": ');
    const hostStore = store();
    listSnapshotsAsTaken(hostStore, backupDir);
    const words = (act: () => void): string => {
      try {
        act();
        return '';
      } catch (err: unknown) {
        return (err as Error).message;
      }
    };
    const said = words(() => hostStore.set('backup:taken', { operationId: 'taken' }, 'backups'));
    expect(said).toContain(join(backupDir, 'snapshots.json'));
    expect(said).toContain('move it aside');
    // Not listed by the host either: the run's end copies nothing, and says its own.
    expect(hostStore.has('backup:taken')).toBe(false);
    expect(shareSnapshots(hostStore, backupDir, new Set())).toBe(0);
  });

  it('lists a snapshot as the run takes it, so a run killed right after can be put back', () => {
    const hostStore = store();
    listSnapshotsAsTaken(hostStore, backupDir, (id) =>
      id === SANDBOX.organizationId ? 'UAT' : undefined,
    );
    const listed = (): string[] =>
      fileConfigStore(join(backupDir, 'snapshots.json')).getKeysByPrefix('backup:');
    hostStore.set('backup:taken', { operationId: 'taken', orgId: SANDBOX.organizationId }, 'b');
    hostStore.set('pipeline:saved:p', { id: 'p' }, 'pipelines');

    expect(listed()).toEqual(['backup:taken']);
    expect(fileConfigStore(join(backupDir, 'snapshots.json')).get('backup:taken')).toMatchObject({
      orgId: 'UAT',
      organizationId: SANDBOX.organizationId,
    });
    // Taken back by the run itself, or past its retention: listed no longer.
    expect(hostStore.delete('backup:taken')).toBe(true);
    expect(listed()).toEqual([]);
    expect(hostStore.delete('pipeline:saved:p')).toBe(true);
  });

  it('lets any command sweep what a pipeline cut short left, not its own next run alone', async () => {
    const hostStore = store();
    listSnapshotsAsTaken(hostStore, backupDir);
    // The run is killed as it takes a snapshot, and its pipeline never runs again.
    new UnlistedBackups(() => hostStore).begin('cut-short');
    const files = new BackupRecordStore(nodeBackupFiles(backupDir));
    await files.begin('cut-short', 'Contact');
    const later = Date.now() + 2 * 24 * 60 * 60_000;

    const shared = fileConfigStore(join(backupDir, 'snapshots.json'));
    const removed = await new UnlistedBackups(() => shared).sweep(files, 86_400_000, later);

    expect(removed).toEqual(['cut-short__Contact.ndjson']);
    expect(shared.getKeysByPrefix('backupUnlisted:')).toEqual([]);
    // One that ends well is noted nowhere.
    const ended = new UnlistedBackups(() => hostStore);
    ended.begin('taken');
    hostStore.set('backup:taken', { operationId: 'taken' }, 'backups');
    ended.end('taken');
    const again = fileConfigStore(join(backupDir, 'snapshots.json'));
    expect(again.getKeysByPrefix('backupUnlisted:')).toEqual([]);
    expect(again.has('backup:taken')).toBe(true);
  });
});

describe('createPipelineHost', () => {
  it('runs a pipeline as the Automation page does, its Approval answered by the command line, its notification printed', async () => {
    const printed: string[] = [];
    const pipelineHost = createPipelineHost({
      storeDir: join(dir, 'store'),
      backupDir: join(dir, 'backups'),
      log: () => undefined,
      setting: <T>(_key: string, fallback: T): T => fallback,
      notify: (message) => printed.push(message),
      sandforgeVersion: '1.81.0',
      askApproval: async () => ({ decision: 'approve', via: 'commandLine' }),
    });
    try {
      const run = await pipelineHost.host.request({
        id: 'cli-run-1',
        type: 'pipeline:execute',
        responseType: 'pipeline:run:response',
        payload: {
          pipeline: {
            id: 'p-host',
            name: 'Headless',
            steps: [
              { id: 's1', name: 'Gate', type: 'approval', config: { timeoutMinutes: 1 } },
              { id: 's2', name: 'Tell', type: 'notification', config: { message: 'Done.' } },
            ],
          },
        },
        timeoutMs: 10_000,
      });

      expect(run.outcome).toBe('answered');
      expect(run.message?.payload).toMatchObject({
        status: 'completed',
        stepResults: [
          { stepName: 'Gate', approval: { decision: 'approved', via: 'commandLine' } },
          { stepName: 'Tell', status: 'completed' },
        ],
      });
      expect(printed).toEqual(['Headless: Done.']);
      // The run is the request's, by the id the command line gave it.
      expect(
        pipelineHost.host.posted.some(
          (message) =>
            message.type === 'pipeline:step' &&
            (message.payload as { operationId?: string }).operationId === 'cli-run-1',
        ),
      ).toBe(true);
    } finally {
      pipelineHost.dispose();
    }
  });

  it('has a Rewind step tell the maskings sandforge dataops left open in its backups folder, and says it in the log, where no window shows it', async () => {
    const logged: string[] = [];
    const backupDir = join(dir, 'backups');
    mkdirSync(backupDir, { recursive: true });
    const { listed } = openMasking(fileConfigStore(join(backupDir, 'snapshots.json')), backupDir, {
      orgId: 'UAT',
      objectApiName: 'Contact',
      field: 'Email',
      lastId: '003000000000009AAA',
      lastActivityAt: new Date().toISOString(),
    });
    const wired = vi.spyOn(ExtensionHandlers.prototype, 'setMaskingsElsewhere');
    const other = join(dir, 'other');
    mkdirSync(other, { recursive: true });
    const beside = openMasking(fileConfigStore(join(other, 'snapshots.json')), other, {
      orgId: 'UAT',
      setId: 'set-2',
      objectApiName: 'Contact',
      field: 'Email',
      lastId: '003000000000009AAA',
      lastActivityAt: new Date().toISOString(),
    });
    const pipelineHost = createPipelineHost({
      storeDir: join(dir, 'store'),
      backupDir,
      maskingStores: [other],
      log: (line) => logged.push(line),
      setting: <T>(_key: string, fallback: T): T => fallback,
      notify: () => undefined,
      sandforgeVersion: '1.81.0',
    });
    try {
      const org = registered('Sandbox');
      await pipelineHost.orgRegistry.saveOrg(org, {
        loginUrl: 'https://example.my.salesforce.com',
        instanceUrl: 'https://example.my.salesforce.com',
        accessToken: 'not-a-token',
        username: 'tester@example.com',
      });
      // What the step's rewind does with them, as its handler reaches them.
      const rewinds = (
        wired.mock.contexts[0] as unknown as {
          checkpointHandler: {
            writers: WindowWriters;
            sayMaskings: (maskings: MaskingsTold | undefined) => void;
          };
        }
      ).checkpointHandler;
      const maskings = rewinds.writers.maskingRuns?.(org.id);
      await maskings?.before('Contact', [{ id: '003000000000003AAA', fields: ['Email'] }]);
      rewinds.sayMaskings(maskings);

      expect(await listed()).toEqual(['003000000000003AAA']);
      // The folder --masking-store names is told too.
      expect(await beside.listed()).toEqual(['003000000000003AAA']);
      expect(logged).toEqual(
        ['set-1', 'set-2'].map((id) =>
          expect.stringMatching(
            new RegExp(
              `^\\[WARN\\] The masking in slices ${id} is still open, .+ run again as it was with --resume, masks them`,
            ),
          ),
        ),
      );
    } finally {
      pipelineHost.dispose();
    }
  });

  it('removes no file as a plan or a dry run opens it, not even what its own store left unlisted', async () => {
    const backupDir = join(dir, 'backups');
    const storeDir = join(dir, 'store');
    mkdirSync(storeDir, { recursive: true });
    const old = new Date(Date.now() - 2 * 24 * 60 * 60_000);
    const files = new BackupRecordStore(nodeBackupFiles(backupDir));
    await files.begin('cut-short', 'Contact');
    const file = join(files.directory, 'cut-short__Contact.ndjson');
    utimesSync(file, old, old);
    fileConfigStore(join(storeDir, 'configStore.json')).set(
      'backupUnlisted:cut-short',
      old.toISOString(),
      'backupUnlisted',
    );
    const opened = async (keepsBackups: boolean): Promise<void> => {
      const pipelineHost = createPipelineHost({
        storeDir,
        backupDir,
        log: () => undefined,
        setting: <T>(_key: string, fallback: T): T => fallback,
        notify: () => undefined,
        sandforgeVersion: '1.95.1',
        keepsBackups,
      });
      const removed = (): void => expect(existsSync(file)).toBe(false);
      try {
        // Half a second for the sweep that must not come.
        if (keepsBackups) await expect(vi.waitFor(removed, { timeout: 500 })).rejects.toThrow();
        else await vi.waitFor(removed);
      } finally {
        pipelineHost.dispose();
      }
    };

    await opened(true);
    expect(existsSync(file)).toBe(true);
    // A run does: the same store, the same file.
    await opened(false);
  });

  it('refuses a backups folder it cannot keep snapshots in, before anything is built', () => {
    // A folder under a file, which no one can make.
    writeFileSync(join(dir, 'a-file'), '');
    expect(() =>
      createPipelineHost({
        storeDir: join(dir, 'store'),
        backupDir: join(dir, 'a-file', 'backups'),
        log: () => undefined,
        setting: <T>(_key: string, fallback: T): T => fallback,
        notify: () => undefined,
        sandforgeVersion: '1.81.0',
      }),
    ).toThrow();
  });
});
