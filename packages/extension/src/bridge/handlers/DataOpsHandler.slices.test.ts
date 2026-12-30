import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  resumeRefusalWords,
  type BaseMessage,
  type ForgeTargetAutomation,
  type MaskingVerification,
  type SliceSetResult,
} from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import { DataOpsVerifyHandler } from './DataOpsVerifyHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { AnonymizationEngine } from '../../modules/dataops/AnonymizationEngine.js';
import { attestationMarkdown } from '../../modules/dataops/maskingAttestation.js';
import { AnonymizationTemplateStore } from '../../modules/dataops/AnonymizationTemplateStore.js';
import { BackupSetStore } from '../../modules/dataops/slices/backupSet.js';
import type { RunKeyStore } from '../../modules/dataops/slices/runKeyStore.js';
import { MaskingCheckpointStore } from '../../modules/dataops/MaskingCheckpointStore.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { memoryPermissionOrg } from '../../test/memoryPermissionOrg.js';
import { followInFeed } from '../../test/followedOrg.js';
import { SlicedOrg, type SlicedRow } from '../../test/slicedOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/** What the disk has room for of the next text added to a file whose name holds `of`; all of it when undefined. */
const disk = vi.hoisted(() => ({ room: undefined as number | undefined, of: '' }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...real,
    // A disk that fills takes what it has room for, and refuses the rest.
    appendFile: async (file: string, content: string, options: { encoding: 'utf8' }) => {
      if (disk.room === undefined || !file.includes(disk.of)) {
        return real.appendFile(file, content, options);
      }
      await real.appendFile(file, content.slice(0, disk.room), options);
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    },
  };
});

/*
 * A masking run in slices: an object cut into slices of as many rows as a
 * snapshot holds, each backed up just before it is masked, and masked from
 * that snapshot's file; resumed with the key it was masked with; stopped
 * between two slices on its bound; the rows created late, said and masked
 * with a snapshot of their own; refused before the guard for what it cannot
 * do. The org refuses what the org refuses (`SlicedOrg`).
 */

/** The fields of a contact the templates mask, and one they leave. */
const FIELDS = [
  'Id',
  'FirstName',
  'LastName',
  'Email',
  'Phone',
  'MailingStreet',
  'MailingCity',
  'MailingPostalCode',
  'Birthdate',
  'Department',
  'CreatedDate',
  'SystemModstamp',
];

/** What counting the records tied to contacts sends: tasks, events, cases, their emails and the relations of these. */
const TIED_COUNTS = 5;

/** The `n`-th contact id: ordered by the org as by its number. */
function idOf(n: number): string {
  return `003${String(n).padStart(12, '0')}AAA`;
}

/** `count` contacts, numbered `step` apart, created long before any run. */
function contactsOf(count: number, step = 1): SlicedRow[] {
  return Array.from({ length: count }, (_, i) => {
    const n = (i + 1) * step;
    return {
      Id: idOf(n),
      FirstName: `First${n}`,
      LastName: `Last${n}`,
      Email: `person${n}@example.com`,
      Phone: `+33 1 00 00 ${String(n % 100).padStart(2, '0')}`,
      MailingStreet: `${n} rue Example`,
      MailingCity: 'Example City',
      MailingPostalCode: '75000',
      Birthdate: null,
      Department: 'Unmasked',
      CreatedDate: '2020-01-01T00:00:00.000Z',
      SystemModstamp: '2020-01-01T00:00:00.000Z',
    } as SlicedRow;
  });
}

/** What the org runs on Contact: nothing, unless a test gives it duplicate rules. */
function automation(duplicateRules = false): ForgeTargetAutomation {
  return {
    objectsRead: ['Contact'],
    objects: duplicateRules
      ? [
          {
            objectApiName: 'Contact',
            flows: [],
            triggers: [],
            duplicateRules: [{ name: 'Standard', developerName: 'Standard' }],
          },
        ]
      : [],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 0,
    requests: 0,
  };
}

/** The backups' files in memory, every page appended told to `onAppend`. */
function memoryBackups(
  files: Map<string, string>,
  onAppend: (file: string, content: string) => void = () => undefined,
): BackupRecordStore {
  return new BackupRecordStore({
    storagePath: '/storage',
    readFile: async (p) => {
      const content = files.get(p);
      if (content === undefined) throw new Error('ENOENT');
      return content;
    },
    writeFile: async (p, content) => {
      files.set(p, content);
    },
    appendFile: async (p, content) => {
      onAppend(p, content);
      files.set(p, (files.get(p) ?? '') + content);
    },
    exists: async (p) => files.has(p),
    readLines: async function* (p) {
      yield* (files.get(p) ?? '').split('\n');
    },
    mkdir: async () => undefined,
    rm: async (p) => {
      files.delete(p);
    },
    listFiles: async (dir) =>
      [...files.keys()]
        .filter((p) => path.dirname(p) === dir)
        .map((p) => ({ name: path.basename(p), modifiedMs: Date.now() })),
  });
}

/** A file of the backups, by the path the store gives it on this platform. */
function backupFile(name: string): string {
  return path.join('/storage', 'backups', name);
}

/** The ids a snapshot's file holds of Contact. */
function idsIn(files: Map<string, string>, snapshotId: string): string[] {
  return (files.get(backupFile(`${snapshotId}__Contact.ndjson`)) ?? '')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => String((JSON.parse(line) as { Id: string }).Id));
}

/** A key store in memory, shared by the handlers of a test as the editor's secret storage is. */
function memoryKeys(): RunKeyStore & { held: Map<string, string> } {
  const held = new Map<string, string>();
  return {
    held,
    save: async (setId, key) => {
      held.set(setId, key);
    },
    load: async (setId) => held.get(setId),
    delete: async (setId) => {
      held.delete(setId);
    },
  };
}

type Posted = BaseMessage & { payload: Record<string, unknown> };

describe('DataOpsHandler — masking in slices', () => {
  let config: ConfigStore;
  let files: Map<string, string>;
  let keys: ReturnType<typeof memoryKeys>;
  let registry: BackgroundOperationRegistry;
  /** Snapshot pages and updates, in the order they happened. */
  let timeline: Array<{ kind: 'snapshot' | 'update'; ids: string[]; file?: string }>;
  let settings: Record<string, unknown>;
  let deps: HandlerDeps;
  let handler: DataOpsHandler;

  /** A handler of a window of its own, over the same storage: a new key, as a reopened window has. */
  function newHandler(onCommandLine = true): DataOpsHandler {
    let ids = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn(() => ({ alias: 'ORG', orgType: 'Sandbox' })) },
      orgRegistry: {},
      configStore: config,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      services: {
        getSandforgeSetting: (key: string, fallback: unknown) => settings[key] ?? fallback,
      },
      infraServices: {
        productionGuard: new ProductionGuard({ requestConfirmation: vi.fn(async () => false) }),
        backgroundRegistry: registry,
      },
      nextId: () => String(++ids),
    } as unknown as HandlerDeps;
    const made = new DataOpsHandler(deps);
    made.setBackupRecordStore(
      memoryBackups(files, (file, content) => {
        if (!file.endsWith('__Contact.ndjson')) return;
        timeline.push({
          kind: 'snapshot',
          file: path.basename(file),
          ids: content
            .split('\n')
            .filter((line) => line !== '')
            .map((line) => String((JSON.parse(line) as { Id: string }).Id)),
        });
      }),
    );
    made.setRunKeyStore(keys);
    made.setDuplicatesSettle(0);
    made.setTargetAutomation({ read: async () => automation() });
    made.setOnCommandLine(onCommandLine);
    return made;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    files = new Map();
    keys = memoryKeys();
    registry = new BackgroundOperationRegistry();
    timeline = [];
    settings = { 'backup.maxRecordsPerObject': 1000 };
    handler = newHandler();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** An org of these rows, its updates added to the timeline. */
  function orgOf(rows: SlicedRow[], options: ConstructorParameters<typeof SlicedOrg>[1] = {}) {
    const org = new SlicedOrg(rows, {
      fields: FIELDS,
      ...options,
      afterUpdate: (ids) => {
        timeline.push({ kind: 'update', ids: [...ids] });
        options.afterUpdate?.(ids);
      },
    });
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    return org;
  }

  async function send(
    type: string,
    payload: Record<string, unknown>,
    id = 'run-1',
    by: DataOpsHandler = handler,
  ): Promise<void> {
    await by.handle(inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage));
  }

  function last(type: string): Posted | undefined {
    return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0] as Posted)
      .filter((m) => m.type === type)
      .at(-1);
  }

  const MASK = {
    orgId: 'org-1',
    templateId: 'tpl-gdpr-standard',
    objects: ['Contact'],
    snapshot: true,
    slices: true,
  };

  /** The ids every update sent, in order. */
  function updated(): string[] {
    return timeline.filter((t) => t.kind === 'update').flatMap((t) => t.ids);
  }

  /** The checkpoint a resume names, as the coverage gives it. */
  async function checkpointId(
    by: DataOpsHandler = handler,
    templateId = MASK.templateId,
  ): Promise<string> {
    await send(
      'dataops:anonymize:coverage',
      { orgId: 'org-1', templateId, objects: ['Contact'] },
      'coverage',
      by,
    );
    return String(
      (last('dataops:anonymize:coverage:response')?.payload.checkpoint as { id: string }).id,
    );
  }

  /** The verification of a set, its records read again in the org against what its slices kept. */
  async function verification(backupId = 'run-1'): Promise<MaskingVerification> {
    const verifier = new DataOpsVerifyHandler(deps, {} as never, {} as never);
    verifier.setBackupRecordStore(memoryBackups(files));
    await verifier.handle(
      inboundRequest({
        id: 'v1',
        type: 'dataops:anonymize:verify',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', backupId },
      } as BaseMessage),
    );
    return last('dataops:anonymize:verify:response')?.payload as unknown as MaskingVerification;
  }

  it('cuts 2,500 rows into slices of 1,000, 1,000 and 500, disjoint and contiguous, each backed up before any of its rows is written (T1)', async () => {
    const rows = contactsOf(2500);
    const org = orgOf(rows);

    await send('dataops:anonymize', MASK);

    const result = last('dataops:anonymize:response')?.payload as {
      status: string;
      slices: {
        setId: string;
        state: string;
        objects: Array<{ slices: Array<Record<string, unknown>> }>;
      };
    };
    expect(result.status).toBe('success');
    expect(result.slices.state).toBe('done');
    const slices = result.slices.objects[0].slices;
    expect(slices.map((s) => s.rows)).toEqual([1000, 1000, 500]);
    const set = new BackupSetStore(config).get('run-1');
    const [s1, s2, s3] = set?.objects[0].slices ?? [];
    expect(s1.afterId).toBeUndefined();
    expect(s2.afterId).toBe(s1.lastId);
    expect(s3.afterId).toBe(s2.lastId);
    expect(s1.lastId).toBe(idOf(1000));
    expect(s2.lastId).toBe(idOf(2000));
    // The union of the snapshots holds every row once.
    const held = [1, 2, 3].map((n) => idsIn(files, `run-1-s000${n}`));
    expect(held.flat()).toEqual(rows.map((r) => r.Id));
    // Every update's rows sit in one snapshot, written before the update.
    const seen = new Map<string, number>();
    timeline.forEach((event, at) => {
      if (event.kind === 'snapshot') for (const id of event.ids) seen.set(id, at);
    });
    timeline.forEach((event, at) => {
      if (event.kind !== 'update') return;
      for (const id of event.ids) expect(seen.get(id)).toBeLessThan(at);
    });
    expect(new Set(updated()).size).toBe(2500);
    expect(org.row(idOf(1))?.Email).not.toBe('person1@example.com');
    expect(config.get('backup:run-1-s0001')).toMatchObject({ origin: 'slice', setId: 'run-1' });
    // One audit entry for the invocation, with the slices it covered.
    expect(new AuditTrailStore(config).list().entries).toEqual([
      expect.objectContaining({
        action: 'anonymize_execute',
        outcome: 'success',
        details: {
          startedAt: expect.any(String),
          setId: 'run-1',
          sliceSize: 1000,
          slices: '1,2,3',
        },
      }),
    ]);
    // Its progress names the slice and its phase.
    const steps = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0] as Posted)
      .filter((m) => m.type === 'operation:progress')
      .map((m) => String(m.payload.currentStep ?? m.payload.step ?? ''));
    // The read past the last one, which finds no row, is no slice: it was
    // announced as "slice 4 of about 4".
    expect(steps.filter((step) => step.startsWith('Backing up'))).toEqual([
      'Backing up Contact slice 1 of about 3',
      'Backing up Contact slice 2 of about 3',
      'Backing up Contact slice 3 of about 3',
    ]);
    expect(steps.filter((step) => step.includes('slice 4'))).toEqual([]);
    expect(steps.some((step) => step.startsWith('Anonymized Contact slice 2 of about 3 ('))).toBe(
      true,
    );
    // Done: its key goes, and nothing is left to resume.
    expect(keys.held.size).toBe(0);
    expect(new BackupSetStore(config).openFor('org-1', MASK.templateId)).toBeUndefined();
  });

  it('masks a contact whose phone a rule of the org refuses as the template writes it, under a number kept for fiction, and says so', async () => {
    const rows = contactsOf(250);
    for (const [i, row] of rows.entries()) {
      row.Phone = `+33 1 00 00 ${String(i)
        .padStart(4, '0')
        .replace(/(..)(..)/, '$1 $2')}`;
    }
    // Its phone in no layout the rule takes: emptied.
    rows[1].Phone = 'extension 12';
    const org = orgOf(rows, {
      types: { Phone: 'phone', Email: 'email' },
      rule: ({ Phone }) =>
        Phone === undefined || Phone === null || /^\+33 \d( \d\d){4}$/.test(String(Phone))
          ? undefined
          : 'Phone must be written +33 X XX XX XX XX',
    });
    const held = rows.map((row) => ({ ...row }));
    settings = { 'backup.maxRecordsPerObject': 100 };

    await send('dataops:anonymize', MASK);

    const result = last('dataops:anonymize:response')?.payload as Record<string, unknown>;
    expect(result).toMatchObject({
      status: 'success',
      recordsProcessed: 250,
      recordsFailed: 0,
      objects: [
        {
          failed: 0,
          contactPoints: expect.arrayContaining([
            { field: 'Phone', kind: 'phone', otherForm: 249, emptied: 1 },
          ]) as unknown,
          contactPointIds: { emptied: [idOf(2)] },
        },
      ],
      errors: [],
      slices: { state: 'done' },
    });
    expect(String(result.message)).toContain(
      'Contact.Phone, 249 record(s) hold a number kept for fiction, 1 record(s) hold nothing there',
    );
    for (const [at, { Id, LastName, Email }] of held.entries()) {
      const now = org.row(Id);
      if (at === 1) expect(now?.Phone).toBeNull();
      else expect(now?.Phone).toMatch(/^\+33 6 39 98 \d\d \d\d$/);
      expect(now?.LastName).not.toBe(LastName);
      expect(now?.Email).not.toBe(Email);
    }
    // Every record of the slices is masked: the verification finds none left.
    expect((await verification()).verdict).toBe('clean');
  });

  it('refuses before the guard an object past the snapshot without slices, naming them in the words of who asks (T2)', async () => {
    const org = orgOf(contactsOf(2500));

    await send('dataops:anonymize', { ...MASK, slices: undefined });

    const error = last('dataops:error')?.payload;
    expect(error?.code).toBe('SNAPSHOT_NOT_TAKEN');
    expect(String(error?.message)).toContain('Give --slices to mask Contact in 3 slices');
    expect(org.journal.some((c) => c.soql?.startsWith('SELECT Id, '))).toBe(false);
    expect(updated()).toEqual([]);

    handler = newHandler(false);
    orgOf(contactsOf(2500));
    await send('dataops:anonymize', { ...MASK, slices: undefined, fromPage: true }, 'run-2');
    expect(String(last('dataops:error')?.payload.message)).toContain(
      'Tick "Mask in slices" in the confirmation: Contact is then masked in 3 slices',
    );
  });

  it('keeps every slice whatever the count of backups the retention keeps, and still prunes an eleventh ordinary backup (T3)', async () => {
    settings = { 'backup.maxRecordsPerObject': 100, 'backup.maxCount': 10 };
    orgOf(contactsOf(1500));

    await send('dataops:anonymize', MASK);

    const slices = config.getKeysByPrefix('backup:run-1-s');
    expect(slices).toHaveLength(15);
    // Eleven ordinary backups: the oldest goes, no slice does.
    for (let n = 1; n <= 11; n++) {
      orgOf(contactsOf(3));
      await send('backup:execute', { orgId: 'org-1', objects: ['Contact'] }, `bk-${n}`);
      await handler.swept();
    }
    expect(config.getKeysByPrefix('backup:run-1-s')).toHaveLength(15);
    const ordinary = config
      .getKeysByPrefix('backup:bk-')
      .filter((key) => !key.slice('backup:'.length).includes(':'));
    expect(ordinary).toHaveLength(10);
  });

  it('resumes in another window with the key its slices were masked with: one address, one digest, no row written twice (T4)', async () => {
    const rows = contactsOf(2500);
    rows[4].Email = 'same@example.com';
    rows[2404].Email = 'same@example.com';
    let inSlice2 = 0;
    const org = orgOf(rows, {
      afterUpdate: (ids) => {
        if (ids.some((id) => id > idOf(1000) && id <= idOf(2000)) && ++inSlice2 === 3) {
          registry.abort('run-1');
        }
      },
    });

    await send('dataops:anonymize', { ...MASK, templateId: 'tpl-ccpa-california' });

    expect(last('dataops:anonymize:response')?.payload).toMatchObject({ cancelled: true });
    expect(new BackupSetStore(config).get('run-1')?.state).toBe('open');
    const second = newHandler();
    const resumeFrom = await checkpointId(second, 'tpl-ccpa-california');
    await send(
      'dataops:anonymize',
      {
        orgId: 'org-1',
        templateId: 'tpl-ccpa-california',
        objects: ['Contact'],
        resumeFrom,
        slices: true,
      },
      'run-2',
      second,
    );

    expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
    const a = org.row(idOf(5))?.Email;
    const z = org.row(idOf(2405))?.Email;
    expect(a).not.toBe('same@example.com');
    expect(a).toBe(z);
    const sent = updated();
    expect(sent).toHaveLength(2500);
    expect(new Set(sent).size).toBe(2500);
    expect(keys.held.size).toBe(0);
  });

  it('throws away the snapshot of a slice stopped while it was read, writes none of its rows, and takes it again on resume (T5)', async () => {
    settings = { 'backup.maxRecordsPerObject': 3000 };
    const org = orgOf(contactsOf(7000), {
      beforeQuery: (soql) => {
        if (soql.includes(`Id > '${idOf(3000)}'`) && soql.includes('LIMIT 3000')) {
          registry.abort('run-1');
        }
      },
    });

    await send('dataops:anonymize', MASK);

    expect(config.get('backup:run-1-s0002')).toBeUndefined();
    expect([...files.keys()].some((file) => file.includes('run-1-s0002'))).toBe(false);
    expect(updated().some((id) => id > idOf(3000))).toBe(false);
    expect(updated()).toHaveLength(3000);

    const resumeFrom = await checkpointId();
    org.journal.length = 0;
    await send('dataops:anonymize', { ...MASK, snapshot: undefined, resumeFrom }, 'run-2');

    expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
    expect(updated()).toHaveLength(7000);
    expect(idsIn(files, 'run-1-s0002')).toHaveLength(3000);
  });

  it('stops between two slices on its bound of requests, leaves its set open, and a resume ends it (T6)', async () => {
    orgOf(contactsOf(2500));

    await send('dataops:anonymize', { ...MASK, maxRequests: 12 });

    const result = last('dataops:anonymize:response')?.payload as {
      status: string;
      message: string;
      slices: { stoppedOnBudget?: boolean; state: string; objects: Array<{ slices: unknown[] }> };
    };
    expect(result.status).toBe('partial');
    expect(result.slices).toMatchObject({ stoppedOnBudget: true, state: 'open' });
    expect(result.slices.objects[0].slices).toHaveLength(1);
    expect(result.message).toContain('Stopped between slices');
    expect(result.message).toContain('past the 12 of --max-requests');
    expect(result.message).toContain('The same line with --resume masks the rest');
    expect(updated()).toHaveLength(1000);

    const resumeFrom = await checkpointId();
    await send(
      'dataops:anonymize',
      { ...MASK, snapshot: undefined, resumeFrom, maxRequests: 1000 },
      'run-2',
    );

    expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
    expect(new Set(updated()).size).toBe(2500);
    expect(new BackupSetStore(config).get('run-1')?.state).toBe('done');
  });

  describe('a run that mutes, held to a number of requests', () => {
    const MUTED = { ...MASK, acceptAutomation: true, muteAutomation: true };
    let dir: string;

    beforeEach(async () => {
      dir = await mkdtemp(path.join(tmpdir(), 'sandforge-slices-mute-'));
      handler.setMuteLeases({ dir, renewEveryMs: 0 });
      const flow = {
        apiName: 'Notify_Owner',
        label: 'Notify Owner',
        timing: 'afterSave' as const,
        startsOn: 'update' as const,
        condition: 'read' as const,
        permissions: [{ name: 'Skip_Flows', bypass: true }],
      };
      const permissionSets = [{ name: 'Flow_Bypass', label: 'Flow Bypass', grants: 1 }];
      handler.setTargetAutomation({
        read: async () => ({
          ...automation(),
          objects: [{ objectApiName: 'Contact', triggers: [], flows: [flow] }],
          bypassGrants: [{ permission: 'Skip_Flows', permissionSets }],
        }),
      });
    });

    afterEach(() => rm(dir, { recursive: true, force: true }));

    /** An org of 900 contacts, one of them refused, whose flow a permission set of it turns off. */
    function orgThatMutes(): SlicedOrg {
      const org = new SlicedOrg(contactsOf(900), { fields: FIELDS });
      org.refuse.set(idOf(7), 'Ask the owner.');
      const { connection } = memoryPermissionOrg({
        sets: [{ id: '0PSxx0000000001AAA', name: 'Flow_Bypass' }],
      });
      type Calls = Record<string, (...args: unknown[]) => Promise<unknown>>;
      const conn = org.connection as Calls;
      const lease = connection as unknown as Calls;
      const { query } = conn;
      const sobjectOf = conn.sobject as unknown as (name: string) => Calls;
      const assignments = (lease.sobject as unknown as typeof sobjectOf)('PermissionSetAssignment');
      // Each call of the lease is one the org counts, as any other of the run.
      const counted =
        (answer: (...args: unknown[]) => unknown) =>
        async (...args: unknown[]) => {
          await conn.request('/services/data/v62.0/limits');
          return answer(...args);
        };
      Object.assign(conn, {
        identity: counted(() => lease.identity()),
        query: (soql: string, options?: unknown) =>
          / FROM (Organization|UserPermissionAccess|PermissionSet\w*)\b/.test(soql)
            ? counted(() => lease.query(soql))()
            : query(soql, options),
        sobject: (name: string) =>
          name === 'PermissionSetAssignment'
            ? { create: counted(assignments.create), destroy: counted(assignments.destroy) }
            : sobjectOf(name),
      });
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      return org;
    }

    /** What the org counts of a run held to `maxRequests`, or to nothing, and what it answers. */
    async function mask(org: SlicedOrg, asked: Record<string, unknown>, id: string) {
      const from = org.received.length;
      vi.mocked(deps.broker.postToWebview).mockClear();
      await send('dataops:anonymize', { ...MUTED, ...asked }, id);
      return {
        sent: org.received.length - from,
        answer: last('dataops:anonymize:response')?.payload,
        needed: Number(last('dataops:error')?.payload.requestsNeeded),
      };
    }

    it('masks its first slice on the number its refusal names, the mute it takes and gives back among it', async () => {
      const org = orgThatMutes();
      const { needed } = await mask(org, { maxRequests: 10 }, 'refused');
      expect(needed).toBeGreaterThan(10);

      const { sent, answer } = await mask(org, { maxRequests: needed }, 'run-1');

      expect(answer?.recordsProcessed).toBe(899);
      expect(sent).toBeLessThanOrEqual(needed);
    });

    it('makes its last check on the number it says that takes, the mute it takes for the refused among it', async () => {
      const whole = await mask(orgThatMutes(), {}, 'whole');
      expect(whole.answer?.slices).toMatchObject({ slicesLeft: false });
      config.delete('backupSet:whole');
      const org = orgThatMutes();
      // Short of the check by one: what is tied to the records is counted past it, when it fits.
      const short = await mask(org, { maxRequests: whole.sent - TIED_COUNTS - 1 }, 'run-1');
      const { requests } = (short.answer!.slices as SliceSetResult).lastCheckLeft!;

      const asked = { snapshot: undefined, resumeFrom: await checkpointId() };
      // Its first check found no record created lately, and did without the page kept for them.
      const low = await mask(org, { ...asked, maxRequests: requests - 2 }, 'low');
      expect(low.needed).toBe(requests - 1);
      const { sent, answer } = await mask(org, { ...asked, maxRequests: requests }, 'run-2');

      const set = answer!.slices as SliceSetResult;
      expect(set.lastCheckLeft).toBeUndefined();
      expect(set.lateNotCounted).toBeUndefined();
      expect(sent).toBeLessThanOrEqual(requests);
    });
  });

  describe('the verification of a set stopped between two slices', () => {
    /** The set as a version before 1.95.0 kept it: nothing in it says what it had counted. */
    function asKeptBefore(): void {
      const store = new BackupSetStore(config);
      const set = store.get('run-1')!;
      for (const entry of set.objects) {
        delete entry.counted;
        delete entry.lateCounted;
      }
      store.save(set);
    }

    it('says incomplete with the records no slice reached, given up all the same, and clean only once a resume reached them', async () => {
      orgOf(contactsOf(2500));
      await send('dataops:anonymize', { ...MASK, maxRequests: 12 });

      const stopped = await verification();
      expect(stopped.verdict).toBe('incomplete');
      expect(stopped.totals).toMatchObject({ kept: 1000, verified: 1000, valuesLeft: 0 });
      expect(stopped.slices).toMatchObject({
        read: 1,
        notReached: [{ objectApiName: 'Contact', records: 1500 }],
      });
      expect(attestationMarkdown(stopped)).not.toContain('No value left');

      const resumeFrom = await checkpointId();
      const resume = { ...MASK, snapshot: undefined, resumeFrom };
      await send('dataops:anonymize', { ...resume, maxRequests: 12 }, 'run-2');
      expect((await verification()).slices?.notReached).toEqual([
        { objectApiName: 'Contact', records: 500 },
      ]);

      await send(
        'dataops:anonymize',
        { ...resume, resumeFrom: await checkpointId(), maxRequests: 1000 },
        'run-3',
      );
      const whole = await verification();
      expect(whole).toMatchObject({ verdict: 'clean', totals: { verified: 2500 } });
      expect(whole.slices).toEqual({ read: 3, restored: 0, notTaken: 0 });
    });

    it('says incomplete of one given up, whose other records keep their values', async () => {
      orgOf(contactsOf(2500));
      await send('dataops:anonymize', { ...MASK, maxRequests: 12 });
      await send(
        'dataops:anonymize',
        { orgId: 'org-1', templateId: MASK.templateId, objects: ['Contact'], abandon: true },
        'abandon',
      );

      expect(new BackupSetStore(config).get('run-1')?.state).toBe('abandoned');
      expect(await verification()).toMatchObject({
        verdict: 'incomplete',
        slices: { notReached: [{ objectApiName: 'Contact', records: 1500 }] },
      });
    });

    it('says incomplete of one an earlier version stopped, how many records it left not known', async () => {
      orgOf(contactsOf(2500));
      await send('dataops:anonymize', { ...MASK, maxRequests: 12 });
      asKeptBefore();

      const said = await verification();
      expect(said.verdict).toBe('incomplete');
      expect(said.slices?.notReached).toEqual([{ objectApiName: 'Contact' }]);
    });

    it('says incomplete of one killed once its last slice was masked, before it counted what came meanwhile', async () => {
      orgOf(contactsOf(1500));
      await send('dataops:anonymize', MASK);
      expect((await verification()).verdict).toBe('clean');
      const store = new BackupSetStore(config);
      const set = store.get('run-1')!;
      delete set.objects[0].lateCounted;
      store.save({ ...set, state: 'open' });

      const said = await verification();
      expect(said.verdict).toBe('incomplete');
      expect(said.slices).toMatchObject({ lateNotCounted: ['Contact'] });
      expect(said.slices).not.toHaveProperty('notReached');
    });
  });

  describe('a run whose count of what came meanwhile the org refuses', () => {
    /**
     * An org of 1,500 contacts one more of which comes in a range masked as the
     * second slice is; from the last update on, `refusing.counts` refuses counts.
     */
    function orgRefusing(refusing: { counts: boolean }): SlicedOrg {
      let updates = 0;
      let clock = Date.parse('2026-11-14T10:00:00.000Z');
      const org = orgOf(contactsOf(1500, 2), {
        now: () => (clock += 1000),
        afterUpdate: () => {
          if (++updates !== 8) return;
          org.insert({
            ...contactsOf(1)[0]!,
            Id: idOf(101),
            Email: 'late@example.com',
            CreatedDate: undefined,
          } as unknown as SlicedRow);
        },
        beforeQuery: (soql) => {
          if (refusing.counts && updates >= 8 && soql.startsWith('SELECT COUNT()')) {
            throw new Error('QUERY_TIMEOUT: running for too long');
          }
        },
      });
      return org;
    }

    it('ends partial, its set open and its verification incomplete, and its resume counts what came, masks it, and ends', async () => {
      const refusing = { counts: true };
      const org = orgRefusing(refusing);
      await send('dataops:anonymize', MASK);

      const ended = last('dataops:anonymize:response')?.payload as {
        status: string;
        message: string;
        slices: Record<string, unknown>;
      };
      expect(ended).toMatchObject({ status: 'partial', recordsNotMasked: 0 });
      expect(ended.slices).toMatchObject({
        state: 'open',
        lateNotCounted: ['Contact'],
        slicesLeft: false,
      });
      expect(ended.message).toContain(
        'Whether records were created during the run in a range a slice had masked could not be ' +
          'read for Contact (QUERY_TIMEOUT: running for too long): any such record was not masked.',
      );
      expect(ended.message).toContain(
        'The same line with --resume counts them again, and masks those it finds.',
      );
      expect(await verification()).toMatchObject({
        verdict: 'incomplete',
        slices: { lateNotCounted: ['Contact'] },
      });

      // The way out it names, once the org answers: one resume, and no row masked twice.
      refusing.counts = false;
      timeline.length = 0;
      const resumeFrom = await checkpointId();
      await send('dataops:anonymize', { ...MASK, snapshot: undefined, resumeFrom }, 'run-2');

      expect(last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'success',
        recordsProcessed: 1,
        slices: { state: 'done' },
      });
      expect(updated()).toEqual([idOf(101)]);
      expect(org.row(idOf(101))?.Email).not.toBe('late@example.com');
      expect(await verification()).toMatchObject({
        verdict: 'clean',
        totals: { verified: 1501 },
      });
    });

    it('stays partial and open for a resume whose count the org refuses again, masking nothing twice', async () => {
      const refusing = { counts: true };
      orgRefusing(refusing);
      await send('dataops:anonymize', MASK);
      timeline.length = 0;
      const resumeFrom = await checkpointId();

      await send('dataops:anonymize', { ...MASK, snapshot: undefined, resumeFrom }, 'run-2');

      expect(last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'partial',
        slices: { state: 'open', lateNotCounted: ['Contact'] },
      });
      expect(updated()).toEqual([]);
      expect((await verification()).verdict).toBe('incomplete');
    });
  });

  describe('a slice whose backup is lost, or cut short, before a resume', () => {
    /** Slice 1 masked and slice 2 backed up, its first update never sent: the process that ran it was killed. */
    async function killedAtSlice2(): Promise<SlicedOrg> {
      const org = orgOf(contactsOf(2500));
      const conn = org.connection;
      const writer = conn.sobject as () => {
        update: (batch: Array<Record<string, unknown>>) => Promise<unknown>;
      };
      let killed: () => void = () => undefined;
      const hung = new Promise<void>((resolve) => {
        killed = resolve;
      });
      let sent = 0;
      conn.sobject = () => ({
        update: async (batch: Array<Record<string, unknown>>) => {
          if (++sent <= 5) return writer().update(batch);
          killed();
          return new Promise<never>(() => undefined);
        },
      });
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      void send('dataops:anonymize', MASK);
      await hung;
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      handler = newHandler();
      return org;
    }

    /** What is left in the file of a snapshot of contacts: its first `rows`, or no file. */
    function cutTo(snapshotId: string, rows: number | undefined): void {
      const file = backupFile(`${snapshotId}__Contact.ndjson`);
      if (rows === undefined) files.delete(file);
      else {
        const lines = (files.get(file) ?? '').split('\n').slice(0, rows);
        files.set(file, `${lines.join('\n')}\n`);
      }
    }

    /** What a verification of the set says: its verdict, and the records it could not read. */
    async function verified(): Promise<{ verdict: string; notRead: number }> {
      const { verdict, totals } = await verification();
      return { verdict, notRead: totals.notRead };
    }

    for (const [what, rows, why, found] of [
      [
        'is gone',
        undefined,
        'its file holds none of the 1000 Contact record(s) it kept',
        { verdict: 'incomplete', notRead: 1000 },
      ],
      [
        'holds its first 300 rows',
        300,
        'its file holds 300 of the 1000 Contact record(s) it kept',
        // The 300 that come back hold their values still.
        { verdict: 'left', notRead: 700 },
      ],
    ] as const) {
      it(`stops before it writes any of a slice whose file ${what}, and the set given up, a new run masks every row`, async () => {
        const org = await killedAtSlice2();
        const resumeFrom = await checkpointId();
        cutTo('run-1-s0002', rows);
        timeline.length = 0;

        await send(
          'dataops:anonymize',
          { ...MASK, snapshot: undefined, resumeFrom, slices: true },
          'run-2',
        );

        expect(last('dataops:anonymize:response')).toBeUndefined();
        const error = last('dataops:error')?.payload;
        expect(error?.code).toBe('SNAPSHOT_DAMAGED');
        expect(String(error?.message)).toContain('slice 2 of Contact');
        expect(String(error?.message)).toContain(why);
        expect(updated()).toEqual([]);
        expect(org.row(idOf(1500))?.Email).toBe('person1500@example.com');
        const set = new BackupSetStore(config).get('run-1');
        expect(set?.state).toBe('open');
        expect(set?.objects[0].slices[1].state).toBe('masking');
        expect(await verified()).toEqual(found);

        // The way out it names: the set given up, then a run of its own.
        expect(String(error?.message)).toContain('--abandon');
        await send(
          'dataops:anonymize',
          { orgId: 'org-1', templateId: MASK.templateId, objects: ['Contact'], abandon: true },
          'abandon',
        );
        await send('dataops:anonymize', MASK, 'run-3');
        expect(last('dataops:anonymize:response')?.payload).toMatchObject({
          status: 'success',
          recordsProcessed: 2500,
          recordsNotMasked: 0,
        });
        expect(org.rows.every((row) => !String(row.Email).startsWith('person'))).toBe(true);
      });
    }

    it.each([
      ['on the page', false, 'Abandon'],
      ['on the command line', true, '--abandon'],
    ])(
      'is not offered to resume %s, which says why and that the set is given up; one whole is',
      async (_where, commandLine, giveUp) => {
        await killedAtSlice2();
        handler = newHandler(commandLine);
        const coverage = async (): Promise<Record<string, unknown> | undefined> => {
          await send(
            'dataops:anonymize:coverage',
            { orgId: 'org-1', templateId: MASK.templateId, objects: ['Contact'] },
            'coverage',
          );
          return last('dataops:anonymize:coverage:response')?.payload;
        };
        const whole = await coverage();
        expect(whole).toMatchObject({ checkpoint: { id: 'run-1' }, sliceSet: { state: 'open' } });
        expect(whole).not.toHaveProperty('resumeRefused');

        cutTo('run-1-s0002', undefined);

        const said = await coverage();
        expect(said).not.toHaveProperty('checkpoint');
        expect(said).toMatchObject({ sliceSet: { setId: 'run-1', state: 'open' } });
        expect(said?.resumeRefusedCode).toBe('SNAPSHOT_DAMAGED');
        expect(String(said?.resumeRefused)).toContain('slice 2 of Contact');
        expect(String(said?.resumeRefused)).toContain(
          `Give the set up (${giveUp}), which masks nothing more and keeps its slices to restore, ` +
            'then run it again',
        );
      },
    );

    it('writes none of the rows the org refused in a slice whose file is gone since', async () => {
      const org = orgOf(contactsOf(2500));
      org.refuse.set(idOf(7), 'Blocked by a validation rule');
      await send('dataops:anonymize', MASK);
      org.refuse.clear();
      const resumeFrom = await checkpointId();
      cutTo('run-1-s0001', undefined);
      timeline.length = 0;

      await send('dataops:anonymize', { ...MASK, snapshot: undefined, resumeFrom }, 'run-2');

      const error = last('dataops:error')?.payload;
      expect(error?.code).toBe('SNAPSHOT_DAMAGED');
      expect(String(error?.message)).toContain('slice 1 of Contact');
      expect(updated()).toEqual([]);
      expect(org.row(idOf(7))?.Email).toBe('person7@example.com');
      expect(await verified()).toEqual({ verdict: 'incomplete', notRead: 1000 });
    });
  });

  it('keeps its set open where the org would not read the posts it was asked to delete, and its resume deletes them and masks nothing again', async () => {
    const rows = contactsOf(1500);
    const { connection } = orgOf(rows);
    vi.mocked(getJsforceConnection).mockResolvedValue(connection as never);
    let answers = false;
    const feed = followInFeed(connection as never, {
      ...{ objectApiName: 'Contact', fields: ['LastName'] },
      recordOf: (id) => rows.find((row) => row.Id === id),
      readRefused: () => (answers ? undefined : 'QUERY_TIMEOUT'),
    });
    const changes = [{ FieldName: 'Contact.LastName', OldValue: 'Real', NewValue: 'Real Lee' }];
    for (const n of [1, 1400]) feed.post({ ParentId: idOf(n), changes });

    await send('dataops:anonymize', { ...MASK, purgeHistory: true });

    const said = last('dataops:anonymize:response')?.payload;
    expect(said).toMatchObject({
      ...{ status: 'partial', recordsNotMasked: 0, slices: { state: 'open' } },
      history: { objects: [{ feed: true, deleted: 0, notRead: 1500 }] },
    });
    expect(said?.message).toContain(
      'The same line with --resume deletes what it left of the history and the feed, and masks ' +
        'nothing again.',
    );
    expect(updated()).toHaveLength(1500);

    answers = true;
    await send(
      'dataops:anonymize',
      { ...MASK, snapshot: undefined, resumeFrom: await checkpointId() },
      'run-2',
    );

    expect(last('dataops:anonymize:response')?.payload).toMatchObject({
      ...{ status: 'success', slices: { state: 'done' } },
      history: { objects: [{ feed: true, deleted: 2, left: 0 }] },
    });
    expect(feed.posts).toEqual([]);
    expect(updated()).toHaveLength(1500);
  });

  it('says a row created in a range already masked, leaves it, and a resume masks it with a snapshot of its own (T7)', async () => {
    let clock = Date.parse('2026-11-14T10:00:00.000Z');
    const late: SlicedRow = { ...contactsOf(1)[0], Id: idOf(3), Email: 'late@example.com' };
    let inserted = false;
    const org = orgOf(contactsOf(2500, 2), {
      now: () => (clock += 1000),
      beforeQuery: (soql) => {
        if (!inserted && soql.includes(`Id > '${idOf(2000)}'`) && soql.includes('LIMIT 1000')) {
          inserted = true;
          org.insert({ ...late, CreatedDate: undefined } as unknown as SlicedRow);
        }
      },
    });

    await send('dataops:anonymize', MASK);

    const result = last('dataops:anonymize:response')?.payload as {
      status: string;
      message: string;
      slices: { lateRecords: number; state: string };
    };
    expect(result.status).toBe('partial');
    expect(result.slices).toMatchObject({ lateRecords: 1, state: 'open' });
    expect(result.message).toContain(
      '1 record(s) were created during the run in a range a slice had masked',
    );
    expect(org.row(idOf(3))?.Email).toBe('late@example.com');

    const resumeFrom = await checkpointId();
    await send('dataops:anonymize', { ...MASK, snapshot: undefined, resumeFrom }, 'run-2');

    expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
    expect(org.row(idOf(3))?.Email).not.toBe('late@example.com');
    const set = new BackupSetStore(config).get('run-1');
    const lateSlice = set?.objects[0].slices.find((s) => s.late);
    expect(lateSlice).toMatchObject({ late: true, lateOf: 1, rows: 1, state: 'masked' });
    expect(idsIn(files, String(lateSlice?.snapshotId))).toEqual([idOf(3)]);
    expect(set?.state).toBe('done');
  });

  it('counts, of the rows created in a range already masked, those its own user made and none that holds nothing to mask', async () => {
    const [RUN_USER, COLLEAGUE] = ['005000000000001AAA', '005000000000002AAA'];
    const made = (n: number, CreatedById: string, Email: string | null): SlicedRow => ({
      Id: idOf(n),
      CreatedById,
      Email,
    });
    let clock = Date.parse('2026-11-14T10:00:00.000Z');
    let inserted = false;
    const org = orgOf(
      contactsOf(2500, 2).map((row) => ({ ...row, CreatedById: COLLEAGUE })),
      {
        fields: [...FIELDS, 'CreatedById'],
        runUser: RUN_USER,
        now: () => (clock += 1000),
        beforeQuery: (soql) => {
          if (inserted || !soql.includes(`Id > '${idOf(2000)}'`) || !soql.includes('LIMIT 1000')) {
            return;
          }
          inserted = true;
          org.insert(made(3, RUN_USER, 'flow@example.com'));
          org.insert(made(5, COLLEAGUE, 'late@example.com'));
          org.insert(made(7, RUN_USER, null));
        },
      },
    );

    await send('dataops:anonymize', MASK);

    const answer = last('dataops:anonymize:response')?.payload;
    expect(answer).toMatchObject({
      status: 'partial',
      recordsNotMasked: 2,
      objects: [{ notMasked: 2, createdByRunUser: 1 }],
      slices: { lateRecords: 2, state: 'open' },
    });
    expect(answer?.message).toContain(
      'Of the records left, 1 were created by the user this run writes as (Contact 1)',
    );

    const resumeFrom = await checkpointId();
    timeline.length = 0;
    await send('dataops:anonymize', { ...MASK, snapshot: undefined, resumeFrom }, 'run-2');

    // The one with nothing to mask is in no slice, and counted by neither run.
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({
      status: 'success',
      recordsProcessed: 2,
      slices: { lateRecords: 0, state: 'done' },
    });
    expect(updated()).toEqual([idOf(3), idOf(5)]);
  });

  it('asks who it writes as within its bound of requests, and past it leaves that unsaid of the rows it counts as left', async () => {
    const RUN_USER = '005000000000001AAA';
    /** What a run answers, of an org that makes a row in the last range once it is masked. */
    const masked = async (id: string, maxRequests?: number) => {
      let clock = Date.parse('2026-11-14T10:00:00.000Z');
      let updates = 0;
      const org = orgOf(contactsOf(1500, 2), {
        fields: [...FIELDS, 'CreatedById'],
        runUser: RUN_USER,
        now: () => (clock += 1000),
        afterUpdate: () => {
          if (++updates !== 8) return;
          org.insert({ Id: idOf(2101), CreatedById: RUN_USER, Email: 'flow@example.com' });
        },
      });
      await send('dataops:anonymize', { ...MASK, ...(maxRequests ? { maxRequests } : {}) }, id);
      return {
        asked: org.journal.filter(({ kind }) => kind === 'identity').length,
        answer: last('dataops:anonymize:response')?.payload as {
          objects: Array<Record<string, unknown>>;
          slices: { requestsSpent: number; lateRecords: number };
        },
      };
    };

    const whole = await masked('run-1');
    expect(whole).toMatchObject({
      asked: 1,
      answer: { objects: [{ notMasked: 1, createdByRunUser: 1 }] },
    });

    // Its set is open by the row it left: given up, for another run to begin.
    const { orgId, templateId, objects } = MASK;
    await send('dataops:anonymize', { orgId, templateId, objects, abandon: true }, 'abandon');
    const bound = whole.answer.slices.requestsSpent - TIED_COUNTS - 1;
    const bounded = await masked('run-2', bound);
    expect(bounded).toMatchObject({
      asked: 0,
      answer: { objects: [{ notMasked: 1 }], slices: { requestsSpent: bound, lateRecords: 1 } },
    });
    expect(bounded.answer.objects[0]).not.toHaveProperty('createdByRunUser');
  });

  describe('beside rows a load inserted minutes before the run began', () => {
    const BEGAN = Date.parse('2026-11-14T10:00:00.000Z');
    /** Created five minutes before the run began, on the org's clock. */
    const RECENT = new Date(BEGAN - 5 * 60_000).toISOString();

    /** 2,500 contacts, three of them the load's; `shown`, a fourth the org shows once the run read past it. */
    function orgLoaded(shown: boolean): SlicedOrg {
      let clock = BEGAN;
      const contacts = contactsOf(2500, 2);
      for (const row of contacts.slice(4, 7)) row.CreatedDate = RECENT;
      let inserted = !shown;
      const org = orgOf(contacts, {
        now: () => (clock += 1000),
        beforeQuery: (soql) => {
          // The load ends once the first slice was read: the org shows its row from then on.
          if (!inserted && soql.includes(`Id > '${idOf(2000)}'`) && soql.includes('LIMIT 1000')) {
            inserted = true;
            org.insert({
              ...contactsOf(1)[0]!,
              Id: idOf(3),
              Email: 'late@example.com',
              CreatedDate: RECENT,
            });
          }
        },
      });
      return org;
    }

    it('counts the one the org showed once the run had read past it, and a resume masks that one alone', async () => {
      const org = orgLoaded(true);

      await send('dataops:anonymize', MASK);

      expect(last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'partial',
        slices: { lateRecords: 1, state: 'open' },
      });
      expect(org.row(idOf(3))?.Email).toBe('late@example.com');

      const resumeFrom = await checkpointId();
      timeline.length = 0;
      await send('dataops:anonymize', { ...MASK, snapshot: undefined, resumeFrom }, 'run-2');

      expect(last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'success',
        slices: { state: 'done' },
      });
      expect(updated()).toEqual([idOf(3)]);
      expect(org.row(idOf(3))?.Email).not.toBe('late@example.com');
      expect(await verification()).toMatchObject({ verdict: 'clean', totals: { verified: 2501 } });
    });

    it('leaves out those its slices hold: with no other, the run ends its set in success', async () => {
      orgLoaded(false);

      await send('dataops:anonymize', MASK);

      expect(last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'success',
        slices: { lateRecords: 0, state: 'done' },
      });
    });
  });

  it('masks a slice from its snapshot, never from the org: a row created in its range as it is masked keeps its values (I1)', async () => {
    // Created just after the first slice was backed up: before the next
    // statement the org answers, whatever the run sends then.
    let snapshotted = false;
    let inserted = false;
    const org = orgOf(contactsOf(2500, 2), {
      now: () => Date.parse('2026-11-14T10:00:00.000Z') + org.journal.length * 1000,
      beforeQuery: (soql) => {
        if (snapshotted && !inserted) {
          inserted = true;
          org.insert({
            ...contactsOf(1)[0],
            Id: idOf(1999),
            Email: 'late@example.com',
            CreatedDate: undefined,
          } as unknown as SlicedRow);
        }
        if (soql.endsWith('FROM Contact ORDER BY Id LIMIT 1000')) snapshotted = true;
      },
    });

    await send('dataops:anonymize', MASK);

    expect(org.row(idOf(1999))?.Email).toBe('late@example.com');
    expect(updated()).not.toContain(idOf(1999));
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({
      status: 'partial',
      slices: { lateRecords: 1 },
    });
  });

  it('keeps the rows the org refused beside their slice, with no bound on them, and a resume tries them first', async () => {
    const org = orgOf(contactsOf(2500));
    for (const n of [7, 1500, 2400]) org.refuse.set(idOf(n), 'Blocked by a validation rule');

    await send('dataops:anonymize', MASK);

    const result = last('dataops:anonymize:response')?.payload as {
      status: string;
      recordsFailed: number;
      slices: { state: string; objects: Array<{ slices: Array<{ refused: number }> }> };
    };
    expect(result.status).toBe('partial');
    expect(result.recordsFailed).toBe(3);
    expect(result.slices.state).toBe('open');
    expect(result.slices.objects[0].slices.map((s) => s.refused)).toEqual([1, 1, 1]);
    expect(files.get(backupFile('run-1-s0002___refused_Contact.ndjson'))).toContain(idOf(1500));

    org.refuse.clear();
    const resumeFrom = await checkpointId();
    timeline.length = 0;
    await send('dataops:anonymize', { ...MASK, snapshot: undefined, resumeFrom }, 'run-2');

    expect(last('dataops:anonymize:response')?.payload).toMatchObject({
      status: 'success',
      slices: { state: 'done' },
    });
    expect(updated().sort()).toEqual([idOf(7), idOf(1500), idOf(2400)].sort());
    expect(org.row(idOf(1500))?.Email).not.toBe('person1500@example.com');
  });

  it('ends its set, once a resume masked the rest, over a record the first part left with a value, and says it', async () => {
    const locked = idOf(2);
    let resumed = false;
    const org = orgOf(contactsOf(2000), {
      refuses: ({ Id, LastName }) =>
        Id === locked && LastName !== undefined
          ? { message: 'The name of this contact is locked.', fields: ['LastName'] }
          : undefined,
      afterUpdate: () => {
        // Once the record was taken without its name, the org's day passes its line.
        if (!resumed && org.row(locked)?.Email !== 'person2@example.com') {
          org.limitInfo = { apiUsage: { used: 96, limit: 100 } };
        }
      },
    });

    await send('dataops:anonymize', MASK);
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({
      status: 'partial',
      objects: [{ keepAValue: 1, keepAValueIds: [locked] }],
      slices: { state: 'open', objects: [{ slices: [{ state: 'masking', keepAValue: 1 }] }] },
    });
    const stood = { ...org.row(locked) };

    org.limitInfo = undefined;
    resumed = true;
    handler = newHandler();
    const sent = updated().length;
    await send('dataops:anonymize', { ...MASK, resumeFrom: await checkpointId() }, 'run-2');

    const ended = last('dataops:anonymize:response')?.payload;
    expect(ended).toMatchObject({
      status: 'partial',
      recordsFailed: 0,
      recordsNotMasked: 1,
      objects: [{ notMasked: 1, keepAValue: 1, keepAValueIds: [locked] }],
      slices: {
        state: 'done',
        objects: [
          {
            slices: [
              { rows: 1000, masked: 1000, keepAValue: 1, refused: 0 },
              { rows: 1000, masked: 1000, refused: 0 },
            ],
          },
        ],
      },
    });
    expect(String(ended?.message)).toContain(
      '2 of 2 slice(s) gone through: 2000 record(s) masked, 1 of them but for a field.',
    );
    // Done with: the resume a set left open would offer finds nothing to write.
    expect(String(ended?.message)).not.toMatch(/masks the rest|counts them again/);
    expect(updated().slice(sent)).not.toContain(locked);
    expect(org.row(locked)).toEqual(stood);
    expect(keys.held.size).toBe(0);
    await send(
      'dataops:anonymize:coverage',
      { orgId: 'org-1', templateId: MASK.templateId, objects: ['Contact'] },
      'coverage-after',
    );
    expect(last('dataops:anonymize:coverage:response')?.payload).not.toHaveProperty('checkpoint');
  });

  it('counts a row deleted since its slice was backed up as deleted, neither refused nor left (T8)', async () => {
    let deleted = false;
    const org = orgOf(contactsOf(2500), {
      afterUpdate: (ids) => {
        if (!deleted && ids.includes(idOf(1001))) {
          deleted = true;
          org.delete(idOf(1900));
        }
      },
    });

    await send('dataops:anonymize', MASK);

    const result = last('dataops:anonymize:response')?.payload as {
      status: string;
      recordsNotMasked: number;
      slices: { objects: Array<{ slices: Array<{ deletedSince: number; refused: number }> }> };
    };
    expect(result.status).toBe('success');
    expect(result.recordsNotMasked).toBe(0);
    expect(result.slices.objects[0].slices[1]).toMatchObject({ deletedSince: 1, refused: 0 });
  });

  it('halves a slice the org will not read in time, and says the size it read with (T10)', async () => {
    orgOf(contactsOf(1500), { timeoutAbove: 600 });

    await send('dataops:anonymize', MASK);

    const result = last('dataops:anonymize:response')?.payload as {
      status: string;
      slices: { objects: Array<{ slices: Array<{ rows: number; sizeUsed?: number }> }> };
    };
    expect(result.status).toBe('success');
    expect(result.slices.objects[0].slices.map((s) => [s.rows, s.sizeUsed])).toEqual([
      [500, 500],
      [500, 500],
      [500, 500],
    ]);
    expect(deps.log).toHaveBeenCalledWith(
      '[INFO] dataops: the org would not read slice 1 of Contact in time; read again in 500 records.',
    );
  });

  it('stops after the third halving, names --where, and masks nothing of that slice (T10)', async () => {
    orgOf(contactsOf(1500), { timeoutAbove: 100 });

    await send('dataops:anonymize', MASK);

    const result = last('dataops:anonymize:response')?.payload as {
      status: string;
      message: string;
    };
    expect(result.status).toBe('failure');
    expect(result.message).toContain('even halved 3 times');
    // No set is left to give up: the line goes again, lighter.
    expect(result.message).toContain(
      'To go on, mask again with a lower --max-records, or a --where narrowed to an indexed field',
    );
    expect(result.message).not.toContain('--abandon');
    expect(updated()).toEqual([]);
    // No slice was taken: nothing is left open, and a run with a lower size may go.
    expect(new BackupSetStore(config).openFor('org-1', MASK.templateId)).toBeUndefined();
  });

  // Measured with --expose-gc: 200,000 people drawn by four Fake rules hold
  // 84 MB of heap, 0.1 MB once forgotten; the ids a duplicate watch holds
  // for a slice of 1,000,000 rows, 111 MB. A slice of the most a snapshot
  // holds, masked with Fake rules on an object with a duplicate rule, peaks
  // near 530 MB, whatever the object's size.
  it('holds one slice of people at a time, and reads what the duplicate rules wrote slice by slice (T11)', async () => {
    const org = orgOf(contactsOf(2500));
    handler.setTargetAutomation({ read: async () => automation(true) });
    const held = new Map<string, number>();
    const anonymize = AnonymizationEngine.prototype.anonymize;
    vi.spyOn(AnonymizationEngine.prototype, 'anonymize').mockImplementation(function (
      this: AnonymizationEngine,
      records,
      rules,
    ) {
      held.set(String(records[0]?.Id), this.peopleHeld());
      return anonymize.call(this, records, rules);
    });

    await send('dataops:anonymize', MASK);

    expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
    // Grown through a slice, forgotten as it ended.
    expect(held.get(idOf(1000))).toBe(999);
    expect(held.get(idOf(1001))).toBe(0);
    expect(held.get(idOf(2001))).toBe(0);
    expect(Math.max(...held.values())).toBeLessThan(1000);
    // One read of what the rules wrote per slice, each for its own records.
    const reads = org.journal.filter((c) => c.soql?.includes('FROM DuplicateRecordItem'));
    expect(reads).toHaveLength(3);
  });

  it('plans on the org own figure when it gives up counting, masks by Id all the same, and says what it could not count after', async () => {
    const org = orgOf(contactsOf(1500), { countTimesOut: true });

    await send(
      'dataops:anonymize:coverage',
      { orgId: 'org-1', templateId: MASK.templateId, objects: ['Contact'], slices: true },
      'cov',
    );
    expect(last('dataops:anonymize:coverage:response')?.payload.objects).toEqual([
      expect.objectContaining({
        count: null,
        slicePlan: { objectApiName: 'Contact', size: 1000, slices: 2, approximate: true },
      }),
    ]);

    await send('dataops:anonymize', MASK);

    const result = last('dataops:anonymize:response')?.payload as {
      status: string;
      message: string;
    };
    expect(result.status).toBe('partial');
    expect(new Set(updated()).size).toBe(1500);
    expect(result.message).toContain(
      'Whether records were created during the run in a range a slice had masked could not be read for Contact',
    );
    expect(org.journal.some((c) => c.soql?.includes('/limits/recordCount'))).toBe(true);
    // Without slices, a count the org gives up on refuses the run, as it did,
    // once the set left open is given up.
    await send(
      'dataops:anonymize',
      { orgId: 'org-1', templateId: MASK.templateId, objects: ['Contact'], abandon: true },
      'abandon',
    );
    await send('dataops:anonymize', { ...MASK, slices: undefined }, 'run-2');
    expect(String(last('dataops:error')?.payload.message)).toContain('give --slices');
  });

  it('keeps its set open when the list of the refused records cannot be written, and its resume masks them', async () => {
    settings['backup.maxRecordsPerObject'] = 100;
    const org = orgOf(contactsOf(150));
    org.refuse.set(idOf(5), 'You may not edit it.');
    const set = files.set.bind(files);
    const full = vi.spyOn(files, 'set').mockImplementation((file, content) => {
      if (file.includes('_refused_')) throw new Error('ENOSPC: no space left on device');
      return set(file, content);
    });

    await send('dataops:anonymize', MASK);

    expect(last('dataops:anonymize:response')?.payload.status).not.toBe('success');
    expect(new BackupSetStore(config).get('run-1')?.state).toBe('open');
    expect(org.row(idOf(5))?.Email).toBe('person5@example.com');

    // The disk has room again, and the org takes the record.
    full.mockRestore();
    org.refuse.clear();
    const resumeFrom = await checkpointId();
    await send('dataops:anonymize', { ...MASK, resumeFrom }, 'run-2');

    expect(org.row(idOf(5))?.Email).not.toBe('person5@example.com');
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({
      status: 'success',
      recordsNotMasked: 0,
    });
    expect(new BackupSetStore(config).get('run-1')?.state).toBe('done');
  });

  /** Mask 400 contacts in one slice, 300 of them refused by the org, and let it take them again. */
  async function withRefused300(): Promise<SlicedOrg> {
    settings['backup.maxRecordsPerObject'] = 400;
    const org = orgOf(contactsOf(400));
    for (let n = 1; n <= 300; n++) org.refuse.set(idOf(n), 'Blocked by a validation rule');
    await send('dataops:anonymize', MASK);
    expect(new BackupSetStore(config).get('run-1')?.objects[0]?.slices[0]?.refused).toBe(300);
    org.refuse.clear();
    return org;
  }

  /** The contacts that still hold the address they had. */
  function inClear(org: SlicedOrg): number {
    return org.rows.filter((row) => String(row.Email).endsWith('@example.com')).length;
  }

  it.each([
    { fills: 'as it lists those left, a first call answered', of: '_refused_', left: 100 },
    // What it sends is noted before it goes, for a copy of it to be told from what someone types.
    { fills: 'as it notes what it is about to send', of: '', left: 300 },
  ])(
    'leaves no refused record behind when the disk fills as a resume tries them again, $fills',
    async ({ of, left }) => {
      const dir = await mkdtemp(path.join(tmpdir(), 'sandforge-full-disk-'));
      try {
        handler.setBackupRecordStore(new BackupRecordStore(nodeBackupFiles(dir)));
        const org = await withRefused300();
        Object.assign(disk, { room: 4096, of });
        await send('dataops:anonymize', { ...MASK, resumeFrom: await checkpointId() }, 'run-2');
        disk.room = undefined;
        expect(String(last('dataops:error')?.payload.message)).toContain('ENOSPC');
        expect(inClear(org)).toBe(left);

        await send('dataops:anonymize', { ...MASK, resumeFrom: await checkpointId() }, 'run-3');

        expect(inClear(org)).toBe(0);
        expect(last('dataops:anonymize:response')?.payload).toMatchObject({
          status: 'success',
          recordsNotMasked: 0,
        });
        expect(new BackupSetStore(config).get('run-1')?.state).toBe('done');
      } finally {
        disk.room = undefined;
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  it('keeps for the next resume the refused records of a call the org refuses whole', async () => {
    const org = await withRefused300();
    const over = org.connection;
    const sobject = over.sobject as () => Record<string, unknown>;
    over.sobject = () => ({
      ...sobject(),
      update: async () => {
        throw Object.assign(new Error('TotalRequests Limit exceeded.'), {
          errorCode: 'REQUEST_LIMIT_EXCEEDED',
        });
      },
    });
    vi.mocked(getJsforceConnection).mockResolvedValue(over as never);
    await send('dataops:anonymize', { ...MASK, resumeFrom: await checkpointId() }, 'run-2');
    expect(inClear(org)).toBe(300);

    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    await send('dataops:anonymize', { ...MASK, resumeFrom: await checkpointId() }, 'run-3');

    expect(inClear(org)).toBe(0);
    expect(new BackupSetStore(config).get('run-1')?.state).toBe('done');
  });

  describe('of a template the user saved', () => {
    const RULES = [
      { fieldPattern: 'Contact.LastName', ruleType: 'fake' },
      { fieldPattern: 'Contact.Email', ruleType: 'fake' },
    ];

    /** Save the rules as a template, and mask with it until its first slice is masked. */
    async function leftOpen(): Promise<{ org: SlicedOrg; templateId: string }> {
      settings['backup.maxRecordsPerObject'] = 100;
      await send('dataops:anonymization-template:save', { name: 'mine', rules: RULES }, 'save-1');
      const saved = last('dataops:anonymization-template:save:response')?.payload.template;
      const templateId = (saved as { id: string }).id;
      let updates = 0;
      const org = orgOf(contactsOf(250), {
        afterUpdate: () => {
          updates += 1;
          if (updates === 1) registry.abort('run-1');
        },
      });
      await send('dataops:anonymize', { ...MASK, templateId, snapshot: true, slices: true });
      expect(new BackupSetStore(config).get('run-1')?.state).toBe('open');
      return { org, templateId };
    }

    it('refuses to delete it while its set is open, on whatever org, naming the set, the org and the way out', async () => {
      const { templateId } = await leftOpen();

      await send('dataops:anonymization-template:delete', { templateId }, 'delete-1');

      const error = last('dataops:error')?.payload;
      expect(error).toMatchObject({ code: 'SLICE_RUN_OPEN' });
      expect(String(error?.message)).toMatch(/"mine" was not deleted: set run-1 .* on ORG/);
      expect(String(error?.message)).toContain('--abandon');
      await send('dataops:anonymization-templates', {}, 'list-1');
      expect(JSON.stringify(last('dataops:anonymization-templates:response')?.payload)).toContain(
        templateId,
      );

      // The way out it names, then the delete.
      await send('dataops:anonymize', { orgId: 'org-1', templateId, abandon: true }, 'abandon-1');
      expect(new BackupSetStore(config).get('run-1')?.state).toBe('abandoned');
      await send('dataops:anonymization-template:delete', { templateId }, 'delete-2');
      expect(last('dataops:anonymization-template:delete:response')?.payload).toEqual({
        templateId,
        deleted: true,
      });
    });

    it('gives its set up once the template is gone, and the values it kept can be put back', async () => {
      const { org, templateId } = await leftOpen();
      // Deleted by a version that did not look for an open set.
      new AnonymizationTemplateStore(config).delete(templateId);

      await send('dataops:anonymize', { orgId: 'org-1', templateId, abandon: true }, 'abandon-1');
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({ abandoned: true });

      await send('dataops:rollback', { orgId: 'org-1', operationId: 'run-1' }, 'restore-1');
      expect(last('dataops:rollback:response')?.payload).toMatchObject({ status: 'success' });
      expect(org.row(idOf(1))?.Email).toBe(contactsOf(1)[0].Email);
    });
  });

  it('refuses a new run while its set is open, naming the resume and the abandon; abandoned, keeps its snapshots and forgets its key (T12)', async () => {
    orgOf(contactsOf(2500));
    await send('dataops:anonymize', { ...MASK, maxRequests: 12 });
    expect(keys.held.has('run-1')).toBe(true);

    for (const asked of [MASK, { ...MASK, slices: undefined, snapshot: undefined }]) {
      const before = updated().length;
      await send('dataops:anonymize', asked, `run-again-${String(asked.slices)}`);
      const error = last('dataops:error')?.payload;
      expect(error?.code).toBe('SLICE_RUN_OPEN');
      expect(String(error?.message)).toContain(
        'set run-1, 1 of 1 slice(s) gone through: 1000 record(s) masked, last moved',
      );
      expect(String(error?.message)).toContain('the same line with --resume');
      expect(String(error?.message)).toContain('--abandon');
      expect(updated()).toHaveLength(before);
    }

    await send(
      'dataops:anonymize',
      { orgId: 'org-1', templateId: MASK.templateId, objects: ['Contact'], abandon: true },
      'abandon',
    );

    expect(last('dataops:anonymize:response')?.payload).toMatchObject({
      abandoned: true,
      slices: { setId: 'run-1', state: 'abandoned' },
    });
    expect(new BackupSetStore(config).get('run-1')?.state).toBe('abandoned');
    expect(keys.held.has('run-1')).toBe(false);
    expect(config.get('backup:run-1-s0001')).toBeDefined();
    expect(config.getKeysByPrefix('anonymization:checkpoint:')).toEqual([]);
    // Nothing open now: a new run goes.
    await send('dataops:anonymize', MASK, 'run-3');
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
  });

  it('refuses a resume elsewhere when the key its slices were masked with is not kept there', async () => {
    orgOf(contactsOf(2500));
    await send('dataops:anonymize', { ...MASK, maxRequests: 12 });
    const second = newHandler();
    const resumeFrom = await checkpointId(second);
    keys.held.clear();

    // Said before the resume is asked for, by the panel and by a dry run.
    const asked = { orgId: 'org-1', templateId: MASK.templateId, objects: ['Contact'] };
    await send('dataops:anonymize:coverage', asked, 'coverage-lost', second);
    const coverage = last('dataops:anonymize:coverage:response')?.payload;
    expect(coverage?.checkpoint).toBeUndefined();
    expect(coverage?.resumeRefusedCode).toBe('SLICE_KEY_LOST');
    // Asked by the page, it is a reason the page knows, and says in the language of the interface.
    second.setOnCommandLine(false);
    await send('dataops:anonymize:coverage', asked, 'coverage-page', second);
    second.setOnCommandLine(true);
    const onPage = last('dataops:anonymize:coverage:response')?.payload.resumeRefused;
    expect(resumeRefusalWords(String(onPage))).toEqual([
      { key: 'dataops.noResume.sliceKeyLost', params: {} },
    ]);

    await send('dataops:anonymize', { ...MASK, snapshot: undefined, resumeFrom }, 'run-2', second);

    expect(last('dataops:error')?.payload.code).toBe('SLICE_KEY_LOST');
    expect(updated()).toHaveLength(1000);
  });

  it('reads the snapshot a checkpoint holds with the very statements it was read with before slices were (T13)', async () => {
    const org = orgOf(contactsOf(3));

    await handler.backupForPipeline({
      operationId: 'ck-1',
      orgId: 'org-1',
      objects: ['Contact'],
      fields: new Map([['Contact', ['Id', 'SystemModstamp', 'Email']]]),
      origin: 'checkpoint',
      failWhenTruncated: true,
    });
    await handler.backupForPipeline({
      operationId: 'ck-2',
      orgId: 'org-1',
      objects: ['Contact'],
      fields: new Map([['Contact', ['Id', 'SystemModstamp', 'Email']]]),
      scanAll: ['Contact'],
      origin: 'checkpoint',
      failWhenTruncated: true,
    });

    expect(org.journal.map((c) => `${c.kind} ${c.soql ?? ''}`)).toEqual([
      'query SELECT Id, SystemModstamp, Email FROM Contact',
      'query SELECT Id FROM Organization',
      'query SELECT Id, SystemModstamp, Email FROM Contact WHERE (IsDeleted = false)',
      'query SELECT Id FROM Organization',
    ]);
  });

  it('refuses before the guard a disk short of what the slices take, naming another store (T15)', async () => {
    handler.setFreeBytes(async () => 1000);
    const org = orgOf(contactsOf(2500));

    await send('dataops:anonymize', MASK);

    const error = last('dataops:error')?.payload;
    expect(error?.code).toBe('SLICE_DISK_SHORT');
    expect(String(error?.message)).toContain('Nothing was masked');
    expect(String(error?.message)).toContain('give --store a folder on another disk');
    expect(org.journal.some((c) => c.soql?.includes('ORDER BY Id LIMIT'))).toBe(false);
    expect(new BackupSetStore(config).list()).toEqual([]);
  });

  it('says what stopped a run between two slices with a code, when its disk filled up', async () => {
    let free = 1e12;
    handler.setFreeBytes(async () => free);
    orgOf(contactsOf(2500), {
      afterUpdate: () => {
        free = 1000;
      },
    });

    await send('dataops:anonymize', MASK);

    const { slices } = last('dataops:anonymize:response')?.payload as {
      slices: { stoppedFor?: { code: string; message: string; params: Record<string, number> } };
    };
    expect(slices).toMatchObject({
      state: 'open',
      slicesLeft: true,
      stoppedFor: { code: 'SLICE_DISK_SHORT', params: { free: 1000 } },
    });
    expect(slices.stoppedFor?.params.needed).toBeGreaterThan(1000);
    expect(slices.stoppedFor?.message).toContain('The run stopped between two slices');
  });

  it('holds the org backups and restores for the whole run, naming the run and how to go on', async () => {
    let asked: Promise<void> | undefined;
    orgOf(contactsOf(2500), {
      afterUpdate: (ids) => {
        if (!asked && ids.includes(idOf(1001))) {
          asked = send('backup:execute', { orgId: 'org-1', objects: ['Contact'] }, 'bk-during');
        }
      },
    });

    await send('dataops:anonymize', MASK);
    await asked;

    const refusal = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0] as Posted)
      .find((m) => m.type === 'dataops:error');
    expect(String(refusal?.payload.message)).toContain(
      'A masking run in slices (set run-1) writes to org org-1 now',
    );
    expect(config.get('backup:bk-during')).toBeUndefined();
  });

  it('plans a run in slices in its coverage: the slices, the requests against the day, no Bulk batch, the disk and the open set', async () => {
    handler.setFreeBytes(async () => 10 ** 12);
    orgOf(contactsOf(2500), { limits: { Max: 15_000, Remaining: 14_990 } });

    await send(
      'dataops:anonymize:coverage',
      { orgId: 'org-1', templateId: MASK.templateId, objects: ['Contact'], slices: true },
      'cov',
    );

    const coverage = last('dataops:anonymize:coverage:response')?.payload as {
      objects: Array<{ slicePlan?: unknown }>;
      plan: {
        requests: number;
        bulkBatches: number;
        diskBytes: number;
        diskFree: number;
        apiBudget: { verdict: string };
      };
    };
    expect(coverage.objects[0].slicePlan).toEqual({
      objectApiName: 'Contact',
      size: 1000,
      slices: 3,
    });
    expect(coverage.plan.bulkBatches).toBe(0);
    expect(coverage.plan.requests).toBeGreaterThan(0);
    expect(coverage.plan.diskFree).toBe(10 ** 12);
    expect(coverage.plan.apiBudget).toEqual({ verdict: 'fits', remaining: 14_990, max: 15_000 });
  });

  it('keeps where a resume stops the set it carries on, and finds it by the checkpoint the coverage names', async () => {
    orgOf(contactsOf(2500));
    await send('dataops:anonymize', { ...MASK, maxRequests: 12 });

    const id = await checkpointId();
    expect(id).toBe('run-1');
    expect(last('dataops:anonymize:coverage:response')?.payload.sliceSet).toMatchObject({
      setId: 'run-1',
      done: 1,
      total: 1,
      state: 'open',
    });
    expect(
      new MaskingCheckpointStore(config).load(
        'org-1',
        MASK.templateId,
        String(new BackupSetStore(config).get('run-1')?.fingerprint),
      )?.setId,
    ).toBe('run-1');
  });

  it('resumes in a new process a run killed while an update of a slice waited for its answer, from the last batch it sent', async () => {
    const rows = contactsOf(1500);
    const org = orgOf(rows);
    // One connection, its update the org's until the third, which the org
    // takes whole and never answers: the process that sent it is killed.
    const conn = org.connection;
    const writer = conn.sobject as () => {
      update: (batch: Array<Record<string, unknown>>) => Promise<unknown>;
    };
    let sent = 0;
    let killed: () => void = () => undefined;
    const hung = new Promise<void>((resolve) => {
      killed = resolve;
    });
    conn.sobject = () => ({
      update: async (batch: Array<Record<string, unknown>>) => {
        const answers = await writer().update(batch);
        if (++sent !== 3) return answers;
        killed();
        return new Promise<never>(() => undefined);
      },
    });
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    void send('dataops:anonymize', MASK);
    await hung;
    const sentBefore = updated().length;
    const heldBefore = new Map(rows.slice(0, 600).map((row) => [row.Id, org.row(row.Id)?.Email]));

    const second = newHandler();
    const resumeFrom = await checkpointId(second);
    await send(
      'dataops:anonymize',
      {
        orgId: 'org-1',
        templateId: MASK.templateId,
        objects: ['Contact'],
        resumeFrom,
        slices: true,
      },
      'run-2',
      second,
    );

    expect(resumeFrom).toBe('run-1');
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({
      status: 'success',
      recordsNotMasked: 0,
    });
    expect(rows.every((row) => org.row(row.Id)?.Email !== row.Email)).toBe(true);
    // Where the run was in the slice was kept after each update answered:
    // the resume sends again the 200 rows of the update no answer came for,
    // masked from the slice's snapshot with the set's key, so each holds
    // what it held, and none of the 400 before them.
    const resent = updated().slice(sentBefore);
    expect(resent.slice(0, 200)).toEqual(rows.slice(400, 600).map((row) => row.Id));
    expect(resent).toEqual(rows.slice(400).map((row) => row.Id));
    expect(
      rows.slice(0, 600).every((row) => org.row(row.Id)?.Email === heldBefore.get(row.Id)),
    ).toBe(true);
    // The set counts each row of the first slice once: 400 masked before the
    // kill, 600 by the resume.
    expect(new BackupSetStore(config).get('run-1')?.objects[0].slices[0]).toMatchObject({
      masked: 1000,
      refused: 0,
    });
    const result = last('dataops:anonymize:response')?.payload as {
      slices: { objects: Array<{ slices: Array<{ rows: number; masked: number }> }> };
    };
    expect(result.slices.objects[0].slices.map((s) => [s.rows, s.masked])).toEqual([
      [1000, 1000],
      [500, 500],
    ]);
  });
});

describe('DataOpsHandler — a run in slices killed, its refusals kept before where it got', () => {
  it('tries again a row the org refused in a batch before the kill: where the run got is kept once its refusal is', async () => {
    const config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    const files = new Map<string, string>();
    const keys = memoryKeys();
    const sent: string[][] = [];
    /** A handler of a process of its own over the same storage, and what it posted. */
    const processOver = () => {
      const posted: Posted[] = [];
      let ids = 0;
      const deps = {
        log: vi.fn(),
        broker: { postToWebview: (message: Posted) => posted.push(message) },
        stateSync: {},
        orgManager: { getOrg: vi.fn(() => ({ alias: 'ORG', orgType: 'Sandbox' })) },
        orgRegistry: {},
        configStore: config,
        secretVault: {},
        authProvider: {},
        sfdxBridge: {},
        services: {
          getSandforgeSetting: (key: string, fallback: unknown) =>
            key === 'backup.maxRecordsPerObject' ? 1000 : fallback,
        },
        infraServices: {
          productionGuard: new ProductionGuard({ requestConfirmation: vi.fn(async () => false) }),
          backgroundRegistry: new BackgroundOperationRegistry(),
        },
        nextId: () => String(++ids),
      } as unknown as HandlerDeps;
      const made = new DataOpsHandler(deps);
      made.setBackupRecordStore(memoryBackups(files));
      made.setRunKeyStore(keys);
      made.setDuplicatesSettle(0);
      made.setTargetAutomation({ read: async () => automation() });
      made.setOnCommandLine(true);
      const send = (type: string, payload: Record<string, unknown>, id: string) =>
        made.handle(inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage));
      const last = (type: string) => posted.filter((m) => m.type === type).at(-1);
      return { send, last };
    };
    const rows = contactsOf(1500);
    const org = new SlicedOrg(rows, { fields: FIELDS });
    // A validation rule refuses the 250th contact; the third update is taken
    // whole and never answered.
    org.refuse.set(idOf(250), 'This contact is locked.');
    // One connection, its updates the org's until the third.
    const conn = org.connection;
    const writer = conn.sobject as () => {
      update: (batch: Array<Record<string, unknown>>) => Promise<unknown>;
    };
    let killed: () => void = () => undefined;
    const hung = new Promise<void>((resolve) => {
      killed = resolve;
    });
    conn.sobject = () => ({
      update: async (batch: Array<Record<string, unknown>>) => {
        sent.push(batch.map((row) => String(row.Id)));
        const answers = await writer().update(batch);
        if (sent.length !== 3) return answers;
        killed();
        return new Promise<never>(() => undefined);
      },
    });
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    const MASK = {
      orgId: 'org-1',
      templateId: 'tpl-gdpr-standard',
      objects: ['Contact'],
      snapshot: true,
      slices: true,
    };
    void processOver().send('dataops:anonymize', MASK, 'run-1');
    await hung;
    org.refuse.clear();
    const sentBefore = sent.length;

    const next = processOver();
    await next.send(
      'dataops:anonymize:coverage',
      { orgId: 'org-1', templateId: MASK.templateId, objects: ['Contact'] },
      'coverage',
    );
    const offered = next.last('dataops:anonymize:coverage:response')?.payload.checkpoint as {
      id: string;
    };
    await next.send(
      'dataops:anonymize',
      { ...MASK, snapshot: undefined, resumeFrom: offered.id },
      'run-2',
    );

    expect(next.last('dataops:anonymize:response')?.payload).toMatchObject({
      status: 'success',
      recordsNotMasked: 0,
    });
    // The refused row first, from the slice's side file; then the update no
    // answer came for, and on.
    const resent = sent.slice(sentBefore).flat();
    expect(resent).toEqual([idOf(250), ...rows.slice(400).map((row) => row.Id)]);
    expect(rows.every((row) => org.row(row.Id)?.Email !== row.Email)).toBe(true);
  });
});
