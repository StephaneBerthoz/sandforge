import * as path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BaseMessage } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import { DataOpsVerifyHandler } from './DataOpsVerifyHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { BackupRecordStore } from '../../modules/dataops/BackupRecordStore.js';
import { SlicedOrg, type SlicedRow } from '../../test/slicedOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * What a masking reads before it writes: the tasks and events the org
 * archived, which a plain query leaves out, and the encrypted fields the user
 * reads masked, whose mask is no value to keep. The org answers as Salesforce
 * does (`SlicedOrg`).
 */

/** The `n`-th id of the object of `prefix`. */
function idOf(prefix: string, n: number): string {
  return `${prefix}${String(n).padStart(12, '0')}AAA`;
}

/** Tasks, the ones past `live` archived. */
function tasksOf(count: number, live: number): SlicedRow[] {
  return Array.from({ length: count }, (_, i) => ({
    Id: idOf('00T', i + 1),
    Description: `Call the client ${i + 1}`,
    IsArchived: i + 1 > live,
    CreatedDate: '2020-01-01T00:00:00.000Z',
    SystemModstamp: '2020-01-01T00:00:00.000Z',
  }));
}

/** The backups' files in memory. */
function memoryBackups(files: Map<string, string>): BackupRecordStore {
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

type Posted = BaseMessage & { payload: Record<string, unknown> };

describe('DataOpsHandler — what a masking reads', () => {
  let files: Map<string, string>;
  let registry: BackgroundOperationRegistry;
  let settings: Record<string, unknown>;
  let deps: HandlerDeps;
  let handler: DataOpsHandler;
  let verifier: DataOpsVerifyHandler;

  beforeEach(() => {
    vi.clearAllMocks();
    const config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    files = new Map();
    registry = new BackgroundOperationRegistry();
    settings = {};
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
    const records = memoryBackups(files);
    handler = new DataOpsHandler(deps);
    handler.setBackupRecordStore(records);
    const keys = new Map<string, string>();
    handler.setRunKeyStore({
      save: async (id, key) => void keys.set(id, key),
      load: async (id) => keys.get(id),
      delete: async (id) => void keys.delete(id),
    });
    handler.setDuplicatesSettle(0);
    handler.setTargetAutomation({
      read: async (_orgId: string, objects: readonly string[]) => ({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      }),
    } as never);
    verifier = new DataOpsVerifyHandler(deps, {} as never, {} as never);
    verifier.setBackupRecordStore(records);
  });

  /** The org the handlers reach, of these rows. */
  function orgOf(
    rows: SlicedRow[],
    options: ConstructorParameters<typeof SlicedOrg>[1] = {},
  ): SlicedOrg {
    const org = new SlicedOrg(rows, options);
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    return org;
  }

  async function send(
    type: string,
    payload: Record<string, unknown>,
    id: string,
    by: Pick<DataOpsHandler, 'handle'> = handler,
  ): Promise<void> {
    await by.handle(
      inboundRequest({
        id,
        type,
        timestamp: Date.now(),
        payload: type.includes('template') ? payload : { orgId: 'org-1', ...payload },
      } as BaseMessage),
    );
  }

  function last(type: string): Record<string, unknown> | undefined {
    return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0] as Posted)
      .filter((m) => m.type === type)
      .at(-1)?.payload;
  }

  /** Save these rules as a template, and give its id. */
  async function template(rules: Array<Record<string, unknown>>): Promise<string> {
    await send('dataops:anonymization-template:save', { name: 'mine', rules }, 'save');
    return (last('dataops:anonymization-template:save:response')?.template as { id: string }).id;
  }

  describe('of tasks the org archived', () => {
    const DESCRIPTION = [
      {
        fieldPattern: 'Task.Description',
        ruleType: 'constant',
        config: { constantValue: 'masked' },
      },
    ];
    /** Three tasks, the last archived, and a fourth in the recycle bin. */
    function tasksOrg(options: ConstructorParameters<typeof SlicedOrg>[1] = {}): SlicedOrg {
      const org = orgOf(tasksOf(4, 2), { objectApiName: 'Task', ...options });
      org.delete(idOf('00T', 4));
      return org;
    }
    const described = (org: SlicedOrg): unknown[] => org.rows.map((row) => row.Description);

    it('masks them with the others, leaves the deleted ones, and a verification reads them back', async () => {
      const org = tasksOrg();
      const templateId = await template(DESCRIPTION);

      await send('dataops:anonymize', { templateId, objects: ['Task'], snapshot: true }, 'm1');

      expect(last('dataops:anonymize:response')).toMatchObject({
        status: 'success',
        recordsProcessed: 3,
      });
      expect(described(org)).toEqual(['masked', 'masked', 'masked']);
      expect(org.bin.map((row) => row.Description)).toEqual(['Call the client 4']);

      await send('dataops:anonymize:verify', { backupId: 'm1-snapshot' }, 'v1', verifier);
      expect(last('dataops:anonymize:verify:response')).toMatchObject({
        verdict: 'clean',
        totals: { kept: 3, verified: 3, gone: 0 },
      });
    });

    it('is not verified clean over an archived task that holds its value again', async () => {
      const org = tasksOrg();
      const templateId = await template(DESCRIPTION);
      await send('dataops:anonymize', { templateId, objects: ['Task'], snapshot: true }, 'm1');
      Object.assign(org.row(idOf('00T', 3)) ?? {}, { Description: 'Call the client 3' });

      await send('dataops:anonymize:verify', { backupId: 'm1-snapshot' }, 'v1', verifier);

      expect(last('dataops:anonymize:verify:response')).toMatchObject({
        verdict: 'left',
        totals: { valuesLeft: 1 },
      });
    });

    it('puts them back with the others, and writes nothing over one that holds its value', async () => {
      const org = tasksOrg();
      const templateId = await template(DESCRIPTION);
      await send('dataops:anonymize', { templateId, objects: ['Task'], snapshot: true }, 'm1');

      await send('dataops:rollback', { operationId: 'm1-snapshot' }, 'r1');
      expect(last('dataops:rollback:response')).toMatchObject({ status: 'success' });
      expect(described(org)).toEqual([1, 2, 3].map((n) => `Call the client ${n}`));

      const upserts = (): number => org.journal.filter((call) => call.kind === 'upsert').length;
      const before = upserts();
      await send('dataops:rollback', { operationId: 'm1-snapshot' }, 'r2');
      expect(upserts()).toBe(before);
    });

    it('masks them in slices, each with its snapshot', async () => {
      settings['backup.maxRecordsPerObject'] = 100;
      const org = orgOf(tasksOf(250, 120), { objectApiName: 'Task' });
      const templateId = await template(DESCRIPTION);

      await send(
        'dataops:anonymize',
        { templateId, objects: ['Task'], snapshot: true, slices: true },
        'm1',
      );

      expect(last('dataops:anonymize:response')).toMatchObject({
        status: 'success',
        recordsProcessed: 250,
      });
      expect(described(org).every((value) => value === 'masked')).toBe(true);
    });

    it('says before the run how many of them it would mask, under the filter of the run', async () => {
      tasksOrg();
      const templateId = await template(DESCRIPTION);

      await send('dataops:anonymize:coverage', { templateId, objects: ['Task'] }, 'c1');

      expect(last('dataops:anonymize:coverage:response')?.objects).toEqual([
        expect.objectContaining({ objectApiName: 'Task', count: 3, archived: 1 }),
      ]);
    });

    it('tries again, by Id, an archived task the org had refused', async () => {
      const org = tasksOrg();
      const templateId = await template(DESCRIPTION);
      org.refuse.set(idOf('00T', 3), 'You may not edit it.');
      await send('dataops:anonymize', { templateId, objects: ['Task'], snapshot: true }, 'm1');
      expect(last('dataops:anonymize:response')).toMatchObject({ recordsNotMasked: 1 });
      org.refuse.clear();

      await send('dataops:anonymize:coverage', { templateId, objects: ['Task'] }, 'c1');
      const checkpoint = last('dataops:anonymize:coverage:response')?.checkpoint;
      await send(
        'dataops:anonymize',
        { templateId, objects: ['Task'], resumeFrom: (checkpoint as { id: string }).id },
        'm2',
      );

      expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
      expect(described(org)).toEqual(['masked', 'masked', 'masked']);
    });

    it('has a backup of the user hold the archived task too, and never the deleted one', async () => {
      const org = tasksOrg();
      await send('backup:execute', { objects: ['Task'] }, 'b1');
      expect(last('dataops:backup:response')).toMatchObject({
        totalRecords: 3,
        objects: [expect.objectContaining({ objectApiName: 'Task', recordCount: 3, archived: 1 })],
      });
      expect(org.rows).toHaveLength(3);
    });
  });

  describe('of an encrypted field the user reads masked', () => {
    const SSN = [
      {
        fieldPattern: 'Contact.SSN__c',
        ruleType: 'constant',
        config: { constantValue: '000000000' },
      },
    ];
    const contacts = (count = 1): SlicedRow[] =>
      Array.from({ length: count }, (_, i) => ({
        Id: idOf('003', i + 1),
        SSN__c: `12345${1000 + i}`,
        CreatedDate: '2020-01-01T00:00:00.000Z',
        SystemModstamp: '2020-01-01T00:00:00.000Z',
      }));

    it('refuses the run that keeps the values first, before its first write, naming the field and both ways on', async () => {
      const org = orgOf(contacts(), { encryptedUnseen: ['SSN__c'] });
      const templateId = await template(SSN);

      await send('dataops:anonymize', { templateId, objects: ['Contact'], snapshot: true }, 'm1');

      const error = last('dataops:error');
      // The fields, beside the code: the panel's line for that code offers
      // the slices, which this refusal refuses as well.
      expect(error).toMatchObject({
        code: 'SNAPSHOT_NOT_TAKEN',
        fieldsReadMasked: ['Contact.SSN__c'],
      });
      expect(String(error?.message)).toContain('Contact.SSN__c');
      expect(String(error?.message)).toContain('View Encrypted Data');
      expect(org.row(idOf('003', 1))?.SSN__c).toBe('123451000');
      expect([...files.keys()].filter((name) => name.includes('m1'))).toEqual([]);

      // The way it names that asks nobody for a permission.
      await send('dataops:anonymize', { templateId, objects: ['Contact'] }, 'm2');
      expect(org.row(idOf('003', 1))?.SSN__c).toBe('000000000');
    });

    it('says the permission was not read when the org would not say, and masks once it answers', async () => {
      let down = true;
      const org = orgOf(contacts(), {
        types: { SSN__c: 'encryptedstring' },
        beforeQuery: (soql) => {
          if (down && soql.includes(' FROM UserPermissionAccess')) throw new Error('ECONNRESET');
        },
      });
      const templateId = await template(SSN);
      const run = { templateId, objects: ['Contact'], snapshot: true };

      await send('dataops:anonymize', run, 'm1');
      const error = last('dataops:error');
      expect(error).toMatchObject({
        code: 'SNAPSHOT_NOT_TAKEN',
        fieldsReadMasked: ['Contact.SSN__c'],
        permissionUnread: 'ECONNRESET',
      });
      expect(String(error?.message)).toContain('could not read whether the user');
      expect(org.row(idOf('003', 1))?.SSN__c).toBe('123451000');

      // The way out it names: the same run, once the org answers.
      down = false;
      await send('dataops:anonymize', run, 'm2');
      expect(org.row(idOf('003', 1))?.SSN__c).toBe('000000000');
    });

    it('says before the run that it would be refused, and nothing of an object that holds no record', async () => {
      orgOf(contacts(), { encryptedUnseen: ['SSN__c'] });
      const templateId = await template(SSN);
      await send('dataops:anonymize:coverage', { templateId, objects: ['Contact'] }, 'c1');
      expect(last('dataops:anonymize:coverage:response')?.encryptedNotKept).toMatchObject({
        fields: ['Contact.SSN__c'],
        message: expect.stringContaining('View Encrypted Data'),
      });

      orgOf([], { encryptedUnseen: ['SSN__c'] });
      await send('dataops:anonymize:coverage', { templateId, objects: ['Contact'] }, 'c2');
      expect(last('dataops:anonymize:coverage:response')).not.toHaveProperty('encryptedNotKept');
    });

    it('refuses a run in slices before its first slice', async () => {
      settings['backup.maxRecordsPerObject'] = 100;
      const org = orgOf(contacts(250), { encryptedUnseen: ['SSN__c'] });
      const templateId = await template(SSN);

      await send(
        'dataops:anonymize',
        { templateId, objects: ['Contact'], snapshot: true, slices: true },
        'm1',
      );

      expect(last('dataops:error')).toMatchObject({
        code: 'SNAPSHOT_NOT_TAKEN',
        fieldsReadMasked: ['Contact.SSN__c'],
      });
      expect(org.journal.some((call) => call.kind === 'update')).toBe(false);
      await send('dataops:anonymize:coverage', { templateId, objects: ['Contact'] }, 'c1');
      expect(last('dataops:anonymize:coverage:response')?.sliceSet).toBeUndefined();
    });

    it('masks it with its values kept for a user who views encrypted data', async () => {
      const org = orgOf(contacts(), { types: { SSN__c: 'encryptedstring' } });
      const templateId = await template(SSN);
      await send('dataops:anonymize', { templateId, objects: ['Contact'], snapshot: true }, 'm1');
      expect(org.row(idOf('003', 1))?.SSN__c).toBe('000000000');

      await send('dataops:rollback', { operationId: 'm1-snapshot' }, 'r1');
      expect(org.row(idOf('003', 1))?.SSN__c).toBe('123451000');
    });
  });
});
