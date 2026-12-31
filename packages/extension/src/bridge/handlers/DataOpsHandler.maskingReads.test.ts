import * as path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BaseMessage, MaskingVerification } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import { DataOpsVerifyHandler } from './DataOpsVerifyHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { forgetRefusedSessions, noteRefusedSession } from '../../core/connection/refusedSession.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { BackupRecordStore } from '../../modules/dataops/BackupRecordStore.js';
import { attestationJson, attestationMarkdown } from '../../modules/dataops/maskingAttestation.js';
import { SlicedOrg, type SlicedRow } from '../../test/slicedOrg.js';
import { editStoppingPoint, keptByEarlierVersion } from '../../test/keptMaskings.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * What a masking reads before it writes: the tasks and events the org
 * archived, which a plain query leaves out, the encrypted fields the user
 * reads masked, whose mask is no value to keep, and the records its snapshot
 * holds no copy of. The org answers as Salesforce does (`SlicedOrg`).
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

  describe('of article versions, in an org that reads them by their ids or one status alone', () => {
    const SUMMARY = [
      {
        fieldPattern: 'Knowledge__kav.Summary',
        ruleType: 'constant',
        config: { constantValue: 'masked' },
      },
    ];
    /** Versions of each status in turn, so that no status holds a run of ids of its own. */
    const versions = (count: number): SlicedRow[] =>
      Array.from({ length: count }, (_, i) => ({
        Id: idOf('ka0', i + 1),
        Summary: `Ask Jane Doe ${i + 1}`,
        PublishStatus: ['Online', 'Draft', 'Archived'][i % 3],
        CreatedDate: '2020-01-01T00:00:00.000Z',
        SystemModstamp: '2020-01-01T00:00:00.000Z',
      }));
    const articlesOrg = (count: number): SlicedOrg =>
      orgOf(versions(count), { objectApiName: 'Knowledge__kav' });
    /** The ids a snapshot's file, or a backup's, holds. */
    const idsKept = (name: string): string[] =>
      (files.get(path.join('/storage', 'backups', `${name}__Knowledge__kav.ndjson`)) ?? '')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => String((JSON.parse(line) as { Id: string }).Id));

    it('has a backup hold every version, whatever its status, once each', async () => {
      const org = articlesOrg(5_000);

      await send('backup:execute', { objects: ['Knowledge__kav'] }, 'b1');

      expect(last('dataops:error')).toBeUndefined();
      expect(last('dataops:backup:response')).toMatchObject({
        status: 'completed',
        totalRecords: 5_000,
        objects: [{ objectApiName: 'Knowledge__kav', truncated: false, orgCount: 5_000 }],
      });
      expect(idsKept('b1').sort()).toEqual(org.rows.map((row) => row.Id));
    });

    it('masks the versions of every status with their values kept first, and a verification reads them back', async () => {
      const org = articlesOrg(9);
      const templateId = await template(SUMMARY);
      const run = { templateId, objects: ['Knowledge__kav'], snapshot: true };

      await send('dataops:anonymize:coverage', { templateId, objects: ['Knowledge__kav'] }, 'c1');
      expect(last('dataops:anonymize:coverage:response')?.objects).toEqual([
        expect.objectContaining({ objectApiName: 'Knowledge__kav', count: 9 }),
      ]);
      await send('dataops:anonymize', run, 'm1');

      expect(last('dataops:anonymize:response')).toMatchObject({
        status: 'success',
        recordsProcessed: 9,
      });
      expect(org.rows.every((row) => row.Summary === 'masked')).toBe(true);
      await send('dataops:anonymize:verify', { backupId: 'm1-snapshot' }, 'v1', verifier);
      expect(last('dataops:anonymize:verify:response')).toMatchObject({
        verdict: 'clean',
        totals: { kept: 9, verified: 9 },
      });
    });

    it('masks them in slices by Id across the statuses, none left out nor taken twice', async () => {
      settings['backup.maxRecordsPerObject'] = 100;
      const org = articlesOrg(250);
      const templateId = await template(SUMMARY);

      await send(
        'dataops:anonymize',
        { templateId, objects: ['Knowledge__kav'], snapshot: true, slices: true },
        'm1',
      );

      expect(last('dataops:anonymize:response')).toMatchObject({
        status: 'success',
        recordsProcessed: 250,
      });
      expect(org.rows.every((row) => row.Summary === 'masked')).toBe(true);
      const kept = [1, 2, 3].map((n) => idsKept(`m1-s000${n}`));
      expect(kept.map((ids) => ids.length)).toEqual([100, 100, 50]);
      expect(kept.flat()).toEqual(org.rows.map((row) => row.Id));
    });

    it.each([['Draft'], ['Online'], ['Archived']])(
      'counts and names the %s version created once the run had read past where it stands',
      async (status) => {
        const late = 'ka0000000000000AAA';
        let created = false;
        const org = orgOf(versions(9), {
          objectApiName: 'Knowledge__kav',
          afterUpdate: () => {
            if (created) return;
            created = true;
            const came = { Id: late, Summary: 'Ask Jane Doe', PublishStatus: status };
            org.insert({ ...came, SystemModstamp: '2020-01-01T00:00:00.000Z' } as SlicedRow);
          },
        });
        const templateId = await template(SUMMARY);

        await send(
          'dataops:anonymize',
          { templateId, objects: ['Knowledge__kav'], snapshot: true },
          'm1',
        );

        expect(org.row(late)?.Summary).toBe('Ask Jane Doe');
        expect(last('dataops:anonymize:response')).toMatchObject({
          status: 'partial',
          recordsProcessed: 9,
          recordsNotInSnapshot: 1,
          objects: [{ notInSnapshotIds: [late] }],
        });
      },
    );

    it('keeps to the versions of the filter it is given, whose status the org is then asked for as it is', async () => {
      const org = articlesOrg(9);

      await send(
        'backup:execute',
        { objects: ['Knowledge__kav'], wheres: { Knowledge__kav: "PublishStatus = 'Online'" } },
        'b1',
      );

      expect(last('dataops:backup:response')).toMatchObject({ totalRecords: 3 });
      expect(org.journal.filter(({ soql }) => soql?.includes('FROM Knowledge__kav'))).toHaveLength(
        1,
      );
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

  describe('of a record its snapshot holds no copy of', () => {
    const EMAIL = [
      {
        fieldPattern: 'Contact.Email',
        ruleType: 'constant',
        config: { constantValue: 'masked@example.invalid' },
      },
    ];
    const MASKED = 'masked@example.invalid';
    const person = (n: number, prefix = 'person'): SlicedRow => ({
      Id: idOf('003', n),
      Email: `${prefix}${n}@corp-sample.test`,
      CreatedDate: '2020-01-01T00:00:00.000Z',
      SystemModstamp: '2020-01-01T00:00:00.000Z',
    });
    /** The read of the rows to mask: a page by Id, or rows by Id a resume tries again. */
    const readsRowsToMask = (soql: string): boolean =>
      /^SELECT Id, Email(?:, CreatedDate)? FROM Contact/.test(soql) &&
      (soql.includes(' ORDER BY Id LIMIT ') || soql.includes('Id IN ('));
    /** An org of `count` contacts where `meanwhile` happens once, between the snapshot and that read. */
    function meanwhileOrg(count: number, meanwhile: (org: SlicedOrg) => void): SlicedOrg {
      let happened = false;
      const org: SlicedOrg = orgOf(
        Array.from({ length: count }, (_, i) => person(i + 1)),
        {
          beforeQuery: (soql) => {
            if (happened || !readsRowsToMask(soql)) return;
            happened = true;
            meanwhile(org);
          },
        },
      );
      return org;
    }
    const emails = (org: SlicedOrg): unknown[] => org.rows.map((row) => row.Email);
    const CONTACTS_THEN_LEADS = [...EMAIL, { ...EMAIL[0], fieldPattern: 'Lead.Email' }];
    const lead = (n: number): SlicedRow => ({ ...person(n, 'lead'), Id: idOf('00Q', n) });
    /** Have the handlers reach an org of these contacts and these leads, which refuses what `refuses` says. */
    function reach(
      contacts: SlicedOrg,
      leads: SlicedOrg,
      refuses: (soql: string) => boolean | string = () => false,
    ): void {
      const of = (name: string): Record<string, (...args: unknown[]) => unknown> =>
        (name === 'Lead' ? leads : contacts).connection as never;
      vi.mocked(getJsforceConnection).mockResolvedValue({
        ...contacts.connection,
        query: (soql: string, options?: unknown) => {
          const why = refuses(soql);
          if (why === false) return of(/ FROM (\w+)/.exec(soql)?.[1] ?? '').query(soql, options);
          const said =
            why === true ? 'QUERY_TIMEOUT: Your query request was running too long.' : why;
          return Promise.reject(new Error(said));
        },
        describe: (name: string) => of(name).describe(name),
        sobject: (name: string) => of(name).sobject(name),
      } as never);
    }
    const run = async (more: Record<string, unknown> = {}, id = 'm1'): Promise<void> => {
      const templateId = (more.templateId as string | undefined) ?? (await template(EMAIL));
      await send('dataops:anonymize', { objects: ['Contact'], ...more, templateId }, id);
    };

    it('leaves a contact created after its snapshot as it is, names it, and says to run again', async () => {
      const org = meanwhileOrg(2, (o) => o.insert(person(3)));

      await run({ snapshot: true });

      expect(emails(org)).toEqual([MASKED, MASKED, 'person3@corp-sample.test']);
      const answer = last('dataops:anonymize:response');
      expect(answer).toMatchObject({
        status: 'partial',
        recordsProcessed: 2,
        recordsFailed: 0,
        recordsNotMasked: 1,
        recordsNotInSnapshot: 1,
        objects: [
          {
            objectApiName: 'Contact',
            processed: 2,
            notMasked: 1,
            notInSnapshot: 1,
            notInSnapshotIds: [idOf('003', 3)],
          },
        ],
      });
      expect(answer?.message).toContain('Contact 1');
      expect(answer?.message).toContain('holds no copy');
      expect(answer?.message).toContain('Run it again');

      // The way it names masks it, a snapshot of its own taken first.
      await run({ snapshot: true }, 'm2');
      expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
      expect(emails(org)).toEqual([MASKED, MASKED, MASKED]);
    });

    describe('created once the run had read past where it stands', () => {
      /** The statements the org refuses from now on. */
      let refuses: (soql: string) => boolean;
      beforeEach(() => {
        refuses = () => false;
      });
      const REAL = 'late@corp-sample.test';
      /** A contact created now, whose Id sorts before those the org held: an org hands out no order. */
      const LATE = '003000000000000AAA';
      const late = (Id = LATE): SlicedRow =>
        ({ Id, Email: REAL, SystemModstamp: '2020-01-01T00:00:00.000Z' }) as SlicedRow;
      /** An org of `count` contacts where `then` happens once, as the first of them are written. */
      function writtenThen(count: number, then: (org: SlicedOrg) => void): SlicedOrg {
        let happened = false;
        const org: SlicedOrg = orgOf(
          Array.from({ length: count }, (_, i) => person(i + 1)),
          {
            beforeQuery: (soql) => {
              if (refuses(soql)) {
                throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
              }
            },
            afterUpdate: () => {
              if (happened) return;
              happened = true;
              then(org);
            },
          },
        );
        return org;
      }
      const verified = async (id = 'm1'): Promise<MaskingVerification> => {
        await send('dataops:anonymize:verify', { backupId: `${id}-snapshot` }, 'v1', verifier);
        return last('dataops:anonymize:verify:response') as unknown as MaskingVerification;
      };
      /** Take off where the run stopped when it began, as a version before it was kept left it. */
      const forgetWhenItBegan = (templateId: string): void => {
        keptByEarlierVersion(deps.configStore, 'org-1', templateId);
        editStoppingPoint(deps.configStore, 'org-1', templateId, (kept) => ({
          ...kept,
          objects: (kept.objects as Array<Record<string, unknown>>).map(
            ({ meanwhile, ...object }) => {
              expect(meanwhile).toBeDefined();
              return object;
            },
          ),
        }));
      };
      const readsOfCreated = (org: SlicedOrg): string[] =>
        org.journal.flatMap(({ soql }) =>
          soql?.startsWith('SELECT Id FROM Contact WHERE CreatedDate >= ') ? [soql] : [],
        );

      it('keeps its values, and the run counts it, names it and says to run again', async () => {
        const org = writtenThen(2, (o) => o.insert(late()));

        await run({ snapshot: true });

        expect(org.row(LATE)?.Email).toBe(REAL);
        const answer = last('dataops:anonymize:response');
        expect(answer).toMatchObject({
          status: 'partial',
          recordsProcessed: 2,
          recordsNotMasked: 1,
          recordsNotInSnapshot: 1,
          objects: [
            {
              objectApiName: 'Contact',
              processed: 2,
              notMasked: 1,
              notInSnapshot: 1,
              notInSnapshotIds: [LATE],
            },
          ],
        });
        expect(answer?.message).toContain('(Contact 1)');
        expect(answer?.message).toContain('Run it again');
        expect(answer?.message).not.toContain('Resume');
        expect(readsOfCreated(org)).toHaveLength(1);

        await run({ snapshot: true }, 'm2');
        expect(new Set(emails(org))).toEqual(new Set([MASKED]));
        expect(last('dataops:anonymize:response')).toMatchObject({
          status: 'success',
          recordsNotMasked: 0,
        });
      });

      describe('by a transaction that began before the run did', () => {
        /** The org dates a record as it is inserted, and shows it once its transaction ends. */
        const minutesAgo = (minutes: number): string =>
          new Date(Date.now() - minutes * 60_000).toISOString();
        const slow = (): SlicedRow => ({ ...late(), CreatedDate: minutesAgo(5) });

        it('is counted and named by a run that keeps the values first, and by its verification', async () => {
          const org = writtenThen(2, (o) => o.insert(slow()));

          await run({ snapshot: true });

          expect(org.row(LATE)?.Email).toBe(REAL);
          expect(last('dataops:anonymize:response')).toMatchObject({
            status: 'partial',
            recordsNotMasked: 1,
            recordsNotInSnapshot: 1,
            objects: [{ notInSnapshotIds: [LATE] }],
          });
          expect(await verified()).toMatchObject({ verdict: 'incomplete', totals: { notKept: 1 } });
          // Its entry says the record no copy was kept of apart, and still in the sum.
          const [entry] = new AuditTrailStore(deps.configStore).list().entries;
          expect(entry).toMatchObject({
            action: 'masking_verify',
            details: { recordsNotRead: 1, recordsNotKept: 1 },
          });
        });

        it('is masked by the resume of a run that keeps none, which counted it', async () => {
          const org = writtenThen(2, (o) => o.insert(slow()));
          const templateId = await template(EMAIL);

          await run({ templateId });

          expect(last('dataops:anonymize:response')).toMatchObject({
            status: 'partial',
            objects: [{ createdDuring: 1, createdDuringIds: [LATE] }],
          });

          await run({ templateId, resumeFrom: 'm1' }, 'm2');
          expect(org.row(LATE)?.Email).toBe(MASKED);
          expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
        });

        it.each([
          ['keeps the values first', { snapshot: true }],
          ['keeps none', {}],
        ])(
          'is not told of a record created then that the run read, of one that %s',
          async (_what, keep) => {
            const org = orgOf([person(1), { ...person(2), CreatedDate: minutesAgo(5) }]);

            await run(keep);

            expect(last('dataops:anonymize:response')).toMatchObject({
              status: 'success',
              recordsProcessed: 2,
              recordsNotMasked: 0,
            });
            expect(new Set(emails(org))).toEqual(new Set([MASKED]));
          },
        );
      });

      it.each([
        ['twenty minutes before the run', () => new Date(Date.now() - 20 * 60_000).toISOString()],
        ['years before, as a load that sets the date gives it', () => '2020-01-01T00:00:00.000Z'],
      ])(
        'is counted with more than the run names, that came before it read the object, dated %s',
        async (_when, dated) => {
          let loaded = false;
          let written = false;
          const org: SlicedOrg = orgOf([person(1_001), person(1_002)], {
            beforeQuery: (soql) => {
              if (loaded || !readsRowsToMask(soql)) return;
              loaded = true;
              const CreatedDate = dated();
              for (let n = 1; n <= 2_500; n++) {
                org.insert({ ...person(10_000 + n), CreatedDate });
              }
            },
            afterUpdate: () => {
              if (written) return;
              written = true;
              for (let n = 1; n <= 298; n++) org.insert(late(idOf('003', n)));
            },
          });

          await run({ snapshot: true });

          expect(org.rows.filter((row) => row.Email !== MASKED)).toHaveLength(2_798);
          const answer = last('dataops:anonymize:response');
          expect(answer).toMatchObject({ status: 'partial', recordsNotInSnapshot: 2_798 });
          expect(answer?.message).toContain('(Contact 2798)');
          expect((await verified()).totals.notKept).toBe(2_798);
        },
      );

      it('is counted by the verification of the run, whose verdict agrees with it', async () => {
        writtenThen(2, (o) => o.insert(late()));
        await run({ snapshot: true });

        const found = await verified();

        expect(found).toMatchObject({
          verdict: 'incomplete',
          totals: { kept: 2, verified: 2, valuesLeft: 0, notKept: 1 },
        });
        expect(attestationMarkdown(found)).not.toContain('No value left');
      });

      it('is told from one the run read, created during it too', async () => {
        // 2,500 contacts are two pages: one comes past the first as it is written, one behind it.
        const org = writtenThen(2_500, (o) => {
          o.insert(late());
          o.insert(late(idOf('003', 9_999)));
        });

        await run({ snapshot: true });

        // The snapshot holds neither: the one it read was named already, and is counted once.
        expect(last('dataops:anonymize:response')).toMatchObject({
          recordsNotInSnapshot: 2,
          objects: [{ notInSnapshotIds: [idOf('003', 9_999), LATE] }],
        });
        expect(org.row(LATE)?.Email).toBe(REAL);
        expect(org.row(idOf('003', 9_999))?.Email).toBe(REAL);
      });

      describe('by the user the run writes as, as a flow its updates start makes it', () => {
        const RUN_USER = '005000000000001AAA';
        const COLLEAGUE = '005000000000002AAA';
        const FIELDS = ['Id', 'Email', 'CreatedDate', 'CreatedById'];
        const madeBy = (creators: string[], prefix = '003'): SlicedRow[] =>
          creators.map((CreatedById, n) => ({ ...late(idOf(prefix, n + 1)), CreatedById }));
        /** Two contacts and no lead, where `then` happens once, as the contacts are written. */
        function writtenWith(
          then: (contacts: SlicedOrg, leads: SlicedOrg) => void,
          options: ConstructorParameters<typeof SlicedOrg>[1] = {},
        ): { contacts: SlicedOrg; leads: SlicedOrg } {
          let happened = false;
          const leads = new SlicedOrg([], { objectApiName: 'Lead', fields: FIELDS });
          const contacts: SlicedOrg = orgOf(
            [person(1_001), person(1_002)].map((row) => ({ ...row, CreatedById: COLLEAGUE })),
            {
              fields: FIELDS,
              // The org gives it in its short form: the same user all the same.
              runUser: RUN_USER.slice(0, 15),
              ...options,
              afterUpdate: () => {
                if (happened) return;
                happened = true;
                then(contacts, leads);
              },
            },
          );
          reach(contacts, leads);
          return { contacts, leads };
        }
        const identitiesOf = (org: SlicedOrg): number =>
          org.journal.filter(({ kind }) => kind === 'identity').length;

        describe.each([
          ['kept the values first', { snapshot: true }, 'notInSnapshot'],
          ['kept none', {}, 'createdDuring'],
        ])('of a run that %s', (_what, keep, field) => {
          it.each([
            ['a flow alone', [RUN_USER, RUN_USER], 2],
            ['a flow and a colleague', [RUN_USER, COLLEAGUE, RUN_USER], 2],
          ])(
            'is counted apart, of %s, and the way to a run without it is named',
            async (_who, creators, own) => {
              const { contacts } = writtenWith((org) =>
                madeBy(creators).forEach((row) => org.insert(row)),
              );

              await run(keep);

              const answer = last('dataops:anonymize:response');
              expect(answer).toMatchObject({
                status: 'partial',
                recordsNotMasked: creators.length,
                objects: [{ [field]: creators.length, createdByRunUser: own }],
              });
              expect(answer?.message).toContain(
                `Of the records left, ${own} were created by the user this run writes as (Contact ${own})`,
              );
              expect(answer?.message).toContain('--mute-automation');
              // They keep their values, counted with the others.
              expect(contacts.rows.filter((row) => row.Email === REAL)).toHaveLength(
                creators.length,
              );
              expect(identitiesOf(contacts)).toBe(1);
            },
          );

          it('is none of what a colleague created, and names no way to be rid of it', async () => {
            writtenWith((org) => madeBy([COLLEAGUE]).forEach((row) => org.insert(row)));

            await run(keep);

            const answer = last('dataops:anonymize:response');
            expect(answer).toMatchObject({
              status: 'partial',
              objects: [{ [field]: 1, createdByRunUser: 0 }],
            });
            expect(answer?.message).not.toContain('the user this run writes as');
            expect(answer?.message).not.toContain('--mute-automation');
          });

          it('is counted in an object that held none when the run counted it', async () => {
            writtenWith((_contacts, leads) =>
              madeBy([RUN_USER, COLLEAGUE], '00Q').forEach((row) => leads.insert(row)),
            );
            const templateId = await template(CONTACTS_THEN_LEADS);

            await run({ templateId, objects: ['Contact', 'Lead'], ...keep });

            const answer = last('dataops:anonymize:response');
            expect(answer).toMatchObject({
              status: 'partial',
              objects: [{ objectApiName: 'Contact' }, { notMasked: 2, createdByRunUser: 1 }],
            });
            expect((answer?.objects as object[])[0]).not.toHaveProperty('createdByRunUser');
            expect(answer?.message).toContain('(Lead 1)');
          });

          it.each([
            ['the org does not say who the session is', { runUser: undefined }],
            ['the object shows no creator', { fields: ['Id', 'Email', 'CreatedDate'] }],
          ])('is not told when %s, and the record is counted still', async (_why, options) => {
            writtenWith((org) => madeBy([RUN_USER]).forEach((row) => org.insert(row)), options);

            await run(keep);

            const answer = last('dataops:anonymize:response');
            expect(answer).toMatchObject({ status: 'partial', objects: [{ [field]: 1 }] });
            expect((answer?.objects as object[])[0]).not.toHaveProperty('createdByRunUser');
            expect(answer?.message).not.toContain('the user this run writes as');
          });
        });

        it.each([
          ['kept the values first', { snapshot: true }, 'notInSnapshot'],
          ['kept none', {}, 'createdDuring'],
        ])(
          'is not counted when it holds nothing to mask, by a run that %s, behind it and on a page of its own',
          async (_what, keep, field) => {
            const empty = (n: number): SlicedRow => ({
              ...late(idOf('003', n)),
              Email: null,
              CreatedById: RUN_USER,
            });
            const { contacts } = writtenWith((org) => {
              org.insert(empty(1));
              org.insert(empty(9_999));
            });
            for (let n = 2_001; n <= 4_600; n++) {
              contacts.rows.push({ ...person(n), CreatedById: COLLEAGUE });
            }

            await run(keep);

            const answer = last('dataops:anonymize:response');
            expect(answer).toMatchObject({ status: 'success', recordsNotMasked: 0 });
            expect((answer?.objects as object[])[0]).not.toHaveProperty(field);
            expect(answer?.message).not.toContain('the user this run writes as');
          },
        );

        it('is counted with those the run met on a page of its own, once the flow had made them', async () => {
          // One behind what it was writing, one past it, on a page it had not read.
          const { contacts } = writtenWith((org) => {
            org.insert({ ...late(idOf('003', 1)), CreatedById: RUN_USER });
            org.insert({ ...late(idOf('003', 9_999)), CreatedById: RUN_USER });
          });
          for (let n = 2_001; n <= 4_600; n++) {
            contacts.rows.push({ ...person(n), CreatedById: COLLEAGUE });
          }

          await run({ snapshot: true });

          expect(last('dataops:anonymize:response')).toMatchObject({
            recordsNotInSnapshot: 2,
            objects: [{ notInSnapshot: 2, createdByRunUser: 2 }],
          });
        });

        it('asks the org nothing more of a run behind which nothing came', async () => {
          const { contacts } = writtenWith(() => undefined);

          await run({ snapshot: true });

          expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
          expect(identitiesOf(contacts)).toBe(0);
        });
      });

      it('is not counted when it falls outside the filter of the run', async () => {
        const org = writtenThen(2, (o) => o.insert(late()));

        await run({ snapshot: true, where: "(Email LIKE 'person%')" });

        expect(last('dataops:anonymize:response')).toMatchObject({
          status: 'success',
          recordsNotMasked: 0,
        });
        expect(readsOfCreated(org)).toEqual([]);
        expect(org.journal.some(({ soql }) => soql?.includes(' AND CreatedDate >= '))).toBe(true);
      });

      it('is masked, and it alone, by the resume of a run that kept no value', async () => {
        const org = writtenThen(2_500, (o) => {
          o.insert(late());
          o.insert(late(idOf('003', 9_999)));
        });
        const templateId = await template(EMAIL);

        await run({ templateId });

        // The one past the page being written was read, and masked with the others.
        expect(org.row(idOf('003', 9_999))?.Email).toBe(MASKED);
        expect(org.row(LATE)?.Email).toBe(REAL);
        const answer = last('dataops:anonymize:response');
        expect(answer).toMatchObject({
          status: 'partial',
          recordsProcessed: 2_501,
          recordsFailed: 0,
          recordsNotMasked: 1,
          objects: [{ notMasked: 1, createdDuring: 1, createdDuringIds: [LATE] }],
        });
        expect(answer).not.toHaveProperty('recordsNotInSnapshot');
        expect(answer?.message).toContain('too late for it to mask them (Contact 1)');
        expect(answer?.message).toContain('Resume masks only what this run left');

        const before = org.journal.length;
        await run({ templateId, resumeFrom: 'm1' }, 'm2');

        expect(org.row(LATE)?.Email).toBe(MASKED);
        expect(
          org.journal.slice(before).flatMap(({ kind, ids }) => (kind === 'update' ? ids : [])),
        ).toEqual([LATE]);
        expect(last('dataops:anonymize:response')).toMatchObject({
          status: 'success',
          recordsProcessed: 1,
          recordsNotMasked: 0,
        });
      });

      it.each([
        ['one that kept the values first', { snapshot: true }],
        ['one that kept none', {}],
      ])('is counted by the resume, not by the run it carries on, of %s', async (_what, keep) => {
        // Created behind the first batch, as the run is cancelled.
        const org = writtenThen(250, (o) => {
          o.insert(late());
          registry.abort('m1');
        });
        const templateId = await template(EMAIL);
        await run({ templateId, ...keep });
        const stopped = last('dataops:anonymize:response');
        // It says what it did not reach, and claims nothing of what came meanwhile.
        expect(stopped).toMatchObject({ cancelled: true, recordsNotMasked: 50 });
        expect(stopped).not.toHaveProperty('lateNotCounted');
        expect(readsOfCreated(org)).toEqual([]);

        await run({ templateId, resumeFrom: 'm1' }, 'm2');

        const answer = last('dataops:anonymize:response');
        expect(answer).toMatchObject({
          status: 'partial',
          recordsProcessed: 50,
          recordsNotMasked: 1,
        });
        expect(answer?.message).toContain('(Contact 1)');
        expect(org.rows.filter((row) => row.Email !== MASKED).map((row) => row.Id)).toEqual([LATE]);
        if ('snapshot' in keep) expect((await verified()).totals.notKept).toBe(1);
      });

      it('has no value kept anywhere, after a run that kept none, its resume and the resume of that', async () => {
        const org = writtenThen(450, () => registry.abort('m1'));
        const templateId = await template(EMAIL);
        await run({ templateId });
        const kept = (): unknown => last('dataops:anonymize:response')?.valuesKeptIn;
        expect(last('dataops:anonymize:response')).toMatchObject({ cancelled: true });
        expect(kept()).toBeNull();

        // The resume is stopped in its turn, and carried on from where it was.
        const left = org.rows.find((row) => row.Email !== MASKED)?.Id;
        org.refuse.set(String(left), 'Blocked by a validation rule');
        await run({ templateId, resumeFrom: 'm1' }, 'm2');
        expect(last('dataops:anonymize:response')).toMatchObject({ recordsNotMasked: 1 });
        expect(kept()).toBeNull();

        org.refuse.clear();
        await run({ templateId, resumeFrom: 'm1' }, 'm3');
        expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
        expect(kept()).toBeNull();
        // And the audit trail says so of each, for whoever reads the run again.
        const runs = new AuditTrailStore(deps.configStore)
          .list()
          .entries.filter((one) => one.action === 'anonymize_execute');
        expect(runs.map((one) => one.details?.keptNoValues)).toEqual([true, true, true]);
      });

      it('has its values in the snapshot of the run its resumes carry on, which verifies them', async () => {
        const org = writtenThen(450, () => registry.abort('m1'));
        const templateId = await template(EMAIL);
        await run({ templateId, snapshot: true });
        const kept = (): unknown => last('dataops:anonymize:response')?.valuesKeptIn;
        expect(kept()).toBe('m1-snapshot');

        const left = org.rows.find((row) => row.Email !== MASKED)?.Id;
        org.refuse.set(String(left), 'Blocked by a validation rule');
        await run({ templateId, resumeFrom: 'm1' }, 'm2');
        expect(kept()).toBe('m1-snapshot');

        org.refuse.clear();
        await run({ templateId, resumeFrom: 'm1' }, 'm3');
        expect(kept()).toBe('m1-snapshot');
        expect((await verified()).verdict).toBe('clean');
      });

      it('is looked for from when the snapshot was read, by the resume of a run that kept no date', async () => {
        const org = writtenThen(250, (o) => {
          o.insert(late());
          registry.abort('m1');
        });
        const templateId = await template(EMAIL);
        await run({ templateId, snapshot: true });
        forgetWhenItBegan(templateId);

        await run({ templateId, resumeFrom: 'm1' }, 'm2');

        expect(last('dataops:anonymize:response')).toMatchObject({ recordsNotInSnapshot: 1 });
        expect(org.row(LATE)?.Email).toBe(REAL);
      });

      it('is said not to be known, by the resume of a run that kept neither date nor value', async () => {
        writtenThen(250, () => registry.abort('m1'));
        const templateId = await template(EMAIL);
        await run({ templateId });
        forgetWhenItBegan(templateId);

        await run({ templateId, resumeFrom: 'm1' }, 'm2');

        const answer = last('dataops:anonymize:response');
        expect(answer).toMatchObject({
          status: 'partial',
          recordsNotMasked: 0,
          lateNotCounted: ['Contact'],
        });
        expect(answer?.message).toContain('did not keep when it began');
        expect(answer?.message).toContain('Run it again');

        // The way it names.
        await run({ templateId }, 'm3');
        expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
      });

      it('is said not to be known when the org refuses that read, and the verification says incomplete', async () => {
        const org = writtenThen(2, (o) => o.insert(late()));
        refuses = (soql) => soql.includes('CreatedDate >= ');

        await run({ snapshot: true });

        const answer = last('dataops:anonymize:response');
        expect(answer).toMatchObject({
          status: 'partial',
          recordsProcessed: 2,
          recordsNotMasked: 0,
          lateNotCounted: ['Contact'],
        });
        expect(answer).not.toHaveProperty('recordsNotInSnapshot');
        expect(answer?.message).toContain(
          'could not check whether records were created in Contact (QUERY_TIMEOUT',
        );
        const found = await verified();
        expect(found).toMatchObject({ verdict: 'incomplete', leftUnsaid: true });
        expect(attestationMarkdown(found)).not.toContain('No value left');

        // The way it names, once the org answers.
        refuses = () => false;
        await run({ snapshot: true }, 'm2');
        expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
        expect((await verified('m2')).verdict).toBe('clean');
        expect(new Set(emails(org))).toEqual(new Set([MASKED]));
      });

      it.each([
        ['keeps the values first', { snapshot: true }],
        ['keeps none', {}],
      ])(
        'is said not to be known in an object that dates no record, of a run that %s',
        async (_what, keep) => {
          const org = orgOf([person(1), person(2)], { fields: ['Id', 'Email'] });

          await run(keep);

          expect(new Set(emails(org))).toEqual(new Set([MASKED]));
          const answer = last('dataops:anonymize:response');
          expect(answer).toMatchObject({ status: 'partial', lateNotCounted: ['Contact'] });
          expect(answer?.message).toContain('the user reads no CreatedDate on it');
          expect(answer?.message).toContain('while nothing else writes to the org');
        },
      );

      it('is looked for in an object the run had finished long before its end', async () => {
        const contacts = orgOf([person(1), person(2)]);
        const leads = new SlicedOrg([lead(1)], {
          objectApiName: 'Lead',
          afterUpdate: () => contacts.insert(late()),
        });
        reach(contacts, leads);
        const templateId = await template(CONTACTS_THEN_LEADS);

        await run({ templateId, objects: ['Contact', 'Lead'], snapshot: true });

        expect(last('dataops:anonymize:response')).toMatchObject({
          status: 'partial',
          recordsNotInSnapshot: 1,
          objects: [
            { objectApiName: 'Contact', notInSnapshotIds: [LATE] },
            { objectApiName: 'Lead', notMasked: 0 },
          ],
        });
      });

      it('is looked for on a clock taken an hour back when the org does not say its own', async () => {
        const org = writtenThen(2, (o) => o.insert(late()));
        const { connection } = org;
        vi.mocked(getJsforceConnection).mockResolvedValue({
          ...connection,
          soap: { getServerTimestamp: () => Promise.reject(new Error('ECONNRESET')) },
        } as never);

        await run({ snapshot: true });

        expect(last('dataops:anonymize:response')).toMatchObject({ recordsNotInSnapshot: 1 });
        const since = /CreatedDate >= (\S+)/.exec(readsOfCreated(org)[0])?.[1] ?? '';
        const back = Date.now() - Date.parse(since);
        expect(back).toBeGreaterThanOrEqual(3_600_000);
        expect(back).toBeLessThan(3_700_000);
      });
    });

    it('has its restore give back every value it wrote over', async () => {
      const org = meanwhileOrg(2, (o) => o.insert(person(3)));
      await run({ snapshot: true });

      await send('dataops:rollback', { operationId: 'm1-snapshot' }, 'r1');

      expect(last('dataops:rollback:response')).toMatchObject({ status: 'success' });
      expect(emails(org)).toEqual([1, 2, 3].map((n) => `person${n}@corp-sample.test`));
    });

    it('is counted by the verification of the run, whose attestation says it is not masked', async () => {
      meanwhileOrg(2, (o) => o.insert(person(3)));
      await run({ snapshot: true });

      await send('dataops:anonymize:verify', { backupId: 'm1-snapshot' }, 'v1', verifier);

      const verification = last(
        'dataops:anonymize:verify:response',
      ) as unknown as MaskingVerification;
      expect(verification).toMatchObject({
        verdict: 'incomplete',
        totals: { kept: 2, verified: 2, valuesLeft: 0, notRead: 0, notKept: 1 },
        objects: [{ objectApiName: 'Contact', kept: 2, verified: 2, notKept: 1 }],
      });
      const markdown = attestationMarkdown(verification);
      expect(markdown).not.toContain('No value left');
      expect(markdown).toContain(
        '1 record(s) of Contact are not in the snapshot: the run left them as they were, not ' +
          'masked.',
      );
      expect(`${attestationJson(verification).text}${markdown}`).not.toContain(idOf('003', 3));
    });

    it('offers no resume over that contact alone, which a resume would find in no snapshot either', async () => {
      meanwhileOrg(2, (o) => o.insert(person(3)));
      const templateId = await template(EMAIL);
      await run({ templateId, snapshot: true });
      expect(last('dataops:anonymize:response')?.message).not.toContain('Resume');

      await send('dataops:anonymize:coverage', { templateId, objects: ['Contact'] }, 'c1');

      expect(last('dataops:anonymize:coverage:response')?.checkpoint).toBeUndefined();
    });

    /** A run of 250 contacts stopped by a cancel after its first 200, then a contact created. */
    async function stoppedThenCreated(
      templateId: string,
      more: Record<string, unknown>,
    ): Promise<SlicedOrg> {
      const org = orgOf(
        Array.from({ length: 250 }, (_, i) => person(i + 1)),
        { afterUpdate: () => registry.abort('m1') },
      );
      await run({ templateId, ...more });
      expect(last('dataops:anonymize:response')).toMatchObject({
        cancelled: true,
        recordsNotMasked: 50,
      });
      org.insert(person(251));
      return org;
    }

    it('is held to by a resume, which masks only what the snapshot of the run it carries on holds', async () => {
      const templateId = await template(EMAIL);
      const org = await stoppedThenCreated(templateId, { snapshot: true });

      await run({ templateId, resumeFrom: 'm1' }, 'm2');

      expect(org.row(idOf('003', 250))?.Email).toBe(MASKED);
      expect(org.row(idOf('003', 251))?.Email).toBe('person251@corp-sample.test');
      expect(last('dataops:anonymize:response')).toMatchObject({
        status: 'partial',
        recordsProcessed: 50,
        recordsNotMasked: 1,
        recordsNotInSnapshot: 1,
      });
      await send('dataops:rollback', { operationId: 'm1-snapshot' }, 'r1');
      expect(emails(org)).toEqual(org.rows.map((_, i) => `person${i + 1}@corp-sample.test`));
    });

    /** Delete the snapshot a masking that stopped waits for: refused, then accepted. */
    async function deletedWhileItWaits(snapshotId: string): Promise<void> {
      await send('backup:delete', { operationIds: [snapshotId] }, 'd0');
      expect(last('dataops:error')).toMatchObject({ code: 'BACKUP_AWAITED' });
      await send('backup:delete', { operationIds: [snapshotId], acceptWaitingMasking: true }, 'd1');
      expect(last('backup:delete:result')).toMatchObject({ deleted: [snapshotId] });
    }

    it('refuses the resume of a run whose snapshot was deleted since, and offers none', async () => {
      const templateId = await template(EMAIL);
      const org = await stoppedThenCreated(templateId, { snapshot: true });
      await deletedWhileItWaits('m1-snapshot');

      await send('dataops:anonymize:coverage', { templateId, objects: ['Contact'] }, 'c1');
      const coverage = last('dataops:anonymize:coverage:response');
      expect(coverage?.checkpoint).toBeUndefined();
      expect(coverage?.resumeRefused).toContain('m1-snapshot');

      await run({ templateId, resumeFrom: 'm1' }, 'm2');
      expect(last('dataops:error')).toMatchObject({ code: 'NOTHING_TO_RESUME' });
      expect(org.row(idOf('003', 250))?.Email).toBe('person250@corp-sample.test');

      // The way it names.
      await run({ templateId, snapshot: true }, 'm3');
      expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
      expect(new Set(emails(org))).toEqual(new Set([MASKED]));
    });

    describe('left by a run stopped in a version that did not say whether it kept the values first', () => {
      /** Take off where the run stopped what this version says of its snapshot. */
      function asKeptBefore(templateId: string): void {
        keptByEarlierVersion(deps.configStore, 'org-1', templateId);
        editStoppingPoint(deps.configStore, 'org-1', templateId, ({ snapshot, ...before }) => {
          expect(snapshot).toBeDefined();
          return before;
        });
      }

      it('is written over by no resume once the snapshot of that run is gone: none is offered, and a new run masks it', async () => {
        const templateId = await template(EMAIL);
        const org = await stoppedThenCreated(templateId, { snapshot: true });
        asKeptBefore(templateId);
        await deletedWhileItWaits('m1-snapshot');

        await send('dataops:anonymize:coverage', { templateId, objects: ['Contact'] }, 'c1');
        const coverage = last('dataops:anonymize:coverage:response');
        expect(coverage?.checkpoint).toBeUndefined();
        expect(coverage?.resumeRefused).toContain('m1-snapshot');
        expect(coverage?.resumeRefused).toContain('did not say whether');

        await run({ templateId, resumeFrom: 'm1' }, 'm2');
        expect(last('dataops:error')).toMatchObject({ code: 'NOTHING_TO_RESUME' });
        expect(org.row(idOf('003', 250))?.Email).toBe('person250@corp-sample.test');

        // The way both name.
        await run({ templateId, snapshot: true }, 'm3');
        expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
        expect(new Set(emails(org))).toEqual(new Set([MASKED]));
      });

      it('is left by its resume, which holds to that snapshot while it is kept', async () => {
        const templateId = await template(EMAIL);
        const org = await stoppedThenCreated(templateId, { snapshot: true });
        asKeptBefore(templateId);

        await run({ templateId, resumeFrom: 'm1' }, 'm2');

        expect(last('dataops:anonymize:response')).toMatchObject({
          status: 'partial',
          recordsProcessed: 50,
          recordsNotInSnapshot: 1,
        });
        expect(org.row(idOf('003', 251))?.Email).toBe('person251@corp-sample.test');
      });
    });

    it('resumes a run that kept no value over every record, as before', async () => {
      const templateId = await template(EMAIL);
      const org = await stoppedThenCreated(templateId, {});

      await run({ templateId, resumeFrom: 'm1' }, 'm2');

      expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
      expect(new Set(emails(org))).toEqual(new Set([MASKED]));
    });

    it('masks it in a run asked to keep no value', async () => {
      const org = meanwhileOrg(2, (o) => o.insert(person(3)));

      await run();

      expect(emails(org)).toEqual([MASKED, MASKED, MASKED]);
      expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
      expect(last('dataops:anonymize:response')).not.toHaveProperty('recordsNotInSnapshot');
    });

    it('leaves a contact that left the filter since as it is too, and says its snapshot holds it', async () => {
      const org = meanwhileOrg(3, (o) => {
        Object.assign(o.row(idOf('003', 2)) ?? {}, { Email: 'elsewhere2@corp-sample.test' });
      });

      await run({ snapshot: true, where: "(Email LIKE 'person%')" });

      expect(emails(org)).toEqual([MASKED, 'elsewhere2@corp-sample.test', MASKED]);
      const answer = last('dataops:anonymize:response');
      expect(answer).toMatchObject({ status: 'success', recordsProcessed: 2, recordsNotMasked: 0 });
      expect(answer?.message).toContain('1 record(s) of its snapshot');
      expect(answer?.objects).toEqual([
        expect.objectContaining({ total: 3, processed: 2, notMasked: 0, leftSince: 1 }),
      ]);
    });

    describe('that its snapshot cannot be told of, as the store takes no more', () => {
      const disk = 'ENOSPC: no space left on device, write';
      const NO_VALUE_LEFT = 'No value left';
      /** From now on, the store refuses what `refuses` says of the metadata of the run's snapshot. */
      function storeRefuses(refuses: (kept: { masking?: object } | undefined) => boolean): void {
        const store = deps.configStore;
        const set = store.set.bind(store);
        store.set = ((key: string, value: unknown, category?: string) => {
          if (key === 'backup:m1-snapshot' && refuses(store.get(key))) throw new Error(disk);
          set(key, value, category);
        }) as typeof store.set;
      }
      const verified = async (): Promise<{ found: MaskingVerification; markdown: string }> => {
        await send('dataops:anonymize:verify', { backupId: 'm1-snapshot' }, 'v1', verifier);
        const found = last('dataops:anonymize:verify:response') as unknown as MaskingVerification;
        return { found, markdown: attestationMarkdown(found) };
      };

      it('is said by the run, and its verification says incomplete, never that no value is left', async () => {
        const org = meanwhileOrg(2, (o) => o.insert(person(3)));
        storeRefuses((kept) => kept !== undefined);

        await run({ snapshot: true });

        expect(emails(org)).toEqual([MASKED, MASKED, 'person3@corp-sample.test']);
        const answer = last('dataops:anonymize:response');
        expect(answer).toMatchObject({
          status: 'partial',
          recordsNotInSnapshot: 1,
          leftNotKept: true,
        });
        expect(answer?.message).toContain(`could not be told what the run left (${disk})`);
        const { found, markdown } = await verified();
        expect(found).toMatchObject({
          verdict: 'incomplete',
          leftUnsaid: true,
          totals: { valuesLeft: 0, notRead: 0, notKept: 0 },
        });
        expect(markdown).not.toContain(NO_VALUE_LEFT);
        expect(markdown).toContain('did not say, with its snapshot, every record it left');
        expect(attestationJson(found).text).toContain('"leftUnsaid": true');
      });

      it('ends a run that left none partial all the same, and the way it names can be verified', async () => {
        const org = meanwhileOrg(2, () => undefined);
        storeRefuses((kept) => kept !== undefined);
        const templateId = await template(EMAIL);

        await run({ templateId, snapshot: true });

        expect(last('dataops:anonymize:response')).toMatchObject({
          status: 'partial',
          recordsNotMasked: 0,
          leftNotKept: true,
        });
        expect((await verified()).found.verdict).toBe('incomplete');

        // A new run, with a snapshot of its own.
        await run({ templateId, snapshot: true }, 'm2');
        expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
        expect(last('dataops:anonymize:response')).not.toHaveProperty('leftNotKept');
        await send('dataops:anonymize:verify', { backupId: 'm2-snapshot' }, 'v2', verifier);
        const found = last('dataops:anonymize:verify:response') as unknown as MaskingVerification;
        // The addresses it kept are the ones a masking had written: the constant is written so.
        expect(found.verdict).toBe('clean');
        expect(found).not.toHaveProperty('leftUnsaid');
        expect(attestationMarkdown(found)).toContain(NO_VALUE_LEFT);
        expect(new Set(emails(org))).toEqual(new Set([MASKED]));
      });

      it('is not known of a run stopped before its end until its resume read every record', async () => {
        const templateId = await template(EMAIL);
        let stopped = false;
        orgOf(
          Array.from({ length: 250 }, (_, i) => person(i + 1)),
          {
            afterUpdate: () => {
              if (!stopped) registry.abort('m1');
              stopped = true;
            },
          },
        );
        await run({ templateId, snapshot: true });
        expect(last('dataops:anonymize:response')).toMatchObject({ cancelled: true });
        expect(last('dataops:anonymize:response')).not.toHaveProperty('leftNotKept');
        expect((await verified()).found.leftUnsaid).toBe(true);

        await run({ templateId, resumeFrom: 'm1' }, 'm2');

        expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
        const { found, markdown } = await verified();
        expect(found.verdict).toBe('clean');
        expect(markdown).toContain(NO_VALUE_LEFT);
      });

      it('stops a resume before its first write when the snapshot cannot be told it goes on', async () => {
        const templateId = await template(EMAIL);
        const org = orgOf(
          Array.from({ length: 250 }, (_, i) => person(i + 1)),
          { afterUpdate: () => registry.abort('m1') },
        );
        org.refuse.set(idOf('003', 1), 'This contact is locked.');
        await run({ templateId, snapshot: true });
        const kept = deps.configStore.get<{ masking: object }>('backup:m1-snapshot')!;
        // As a run read to its end leaves it: it said all it left.
        const said: Record<string, unknown> = { ...kept.masking };
        delete said.leftUnsaid;
        deps.configStore.set('backup:m1-snapshot', { ...kept, masking: said }, 'backups');
        const before = emails(org);
        storeRefuses(() => true);

        await run({ templateId, resumeFrom: 'm1' }, 'm2');

        expect(last('dataops:error')?.message).toContain('wrote nothing');
        expect(emails(org)).toEqual(before);
      });
    });

    describe('left by the run a resume carries on, in an object that run had finished', () => {
      /** The statements the org refuses from now on. */
      let refuses: (soql: string) => boolean;
      beforeEach(() => {
        refuses = () => false;
      });

      /**
       * Two contacts, a third created once the snapshot is read, then 250
       * leads whose first 200 are masked when the run `m1` is cancelled.
       */
      async function stoppedInLeads(): Promise<{
        contacts: SlicedOrg;
        leads: SlicedOrg;
        templateId: string;
      }> {
        const contacts = meanwhileOrg(2, (o) => o.insert(person(3)));
        let stopped = false;
        const leads = new SlicedOrg(
          Array.from({ length: 250 }, (_, i) => lead(i + 1)),
          {
            objectApiName: 'Lead',
            afterUpdate: () => {
              if (!stopped) registry.abort('m1');
              stopped = true;
            },
          },
        );
        reach(contacts, leads, (soql) => refuses(soql));
        const templateId = await template(CONTACTS_THEN_LEADS);
        await run({ templateId, objects: ['Contact', 'Lead'], snapshot: true });
        expect(last('dataops:anonymize:response')).toMatchObject({
          cancelled: true,
          recordsNotMasked: 51,
          recordsNotInSnapshot: 1,
        });
        return { contacts, leads, templateId };
      }
      const resume = (templateId: string): Promise<void> =>
        run({ templateId, objects: ['Contact', 'Lead'], resumeFrom: 'm1' }, 'm2');
      const verified = async (): Promise<MaskingVerification> => {
        await send('dataops:anonymize:verify', { backupId: 'm1-snapshot' }, 'v1', verifier);
        return last('dataops:anonymize:verify:response') as unknown as MaskingVerification;
      };

      it('is counted and named by the resume, which ends partial with every other record masked', async () => {
        const { contacts, leads, templateId } = await stoppedInLeads();

        await resume(templateId);

        expect(new Set(emails(leads))).toEqual(new Set([MASKED]));
        expect(emails(contacts)).toEqual([MASKED, MASKED, 'person3@corp-sample.test']);
        const answer = last('dataops:anonymize:response');
        expect(answer).toMatchObject({
          status: 'partial',
          recordsProcessed: 50,
          recordsNotMasked: 1,
          recordsNotInSnapshot: 1,
        });
        expect((answer?.objects as unknown[])[0]).toMatchObject({
          objectApiName: 'Contact',
          notMasked: 1,
          notInSnapshot: 1,
          notInSnapshotIds: [idOf('003', 3)],
        });
        expect(answer?.message).toContain('(Contact 1)');
        expect(await verified()).toMatchObject({ verdict: 'incomplete', totals: { notKept: 1 } });
      });

      it('is masked by the whole run the resume names, which ends in success and leaves nothing to resume', async () => {
        const { contacts, templateId } = await stoppedInLeads();
        await resume(templateId);

        await run({ templateId, objects: ['Contact', 'Lead'], snapshot: true }, 'm3');

        expect(last('dataops:anonymize:response')).toMatchObject({
          status: 'success',
          recordsNotMasked: 0,
        });
        expect(new Set(emails(contacts))).toEqual(new Set([MASKED]));
        await send(
          'dataops:anonymize:coverage',
          { templateId, objects: ['Contact', 'Lead'] },
          'c1',
        );
        expect(last('dataops:anonymize:coverage:response')?.checkpoint).toBeUndefined();
      });

      it('is counted no more once it was deleted: the resume says so and ends in success', async () => {
        const { contacts, templateId } = await stoppedInLeads();
        contacts.delete(idOf('003', 3));

        await resume(templateId);

        const answer = last('dataops:anonymize:response');
        expect(answer).toMatchObject({ status: 'success', recordsNotMasked: 0 });
        expect(answer).not.toHaveProperty('recordsNotInSnapshot');
        expect(answer?.message).toContain('1 record(s) an earlier run left (Contact 1)');
        expect(await verified()).toMatchObject({ verdict: 'clean', totals: { notKept: 0 } });
      });

      it('is counted no more once another masking wrote it, as the address it holds proves', async () => {
        const { contacts, templateId } = await stoppedInLeads();
        const other = await template([{ fieldPattern: 'Contact.Email', ruleType: 'fake' }]);
        await run({ templateId: other, snapshot: true, where: "(Email LIKE 'person3%')" }, 'o1');
        expect(contacts.row(idOf('003', 3))?.Email).toMatch(/@example\.invalid$/);

        await resume(templateId);

        expect(last('dataops:anonymize:response')).toMatchObject({
          status: 'success',
          recordsNotMasked: 0,
        });
      });

      it.each([
        ['what it holds now proves nothing', false],
        ['the org would not read it', true],
      ])('stays counted when %s', async (_why, unread) => {
        const { contacts, templateId } = await stoppedInLeads();
        Object.assign(contacts.row(idOf('003', 3)) ?? {}, { Email: 'new@corp-sample.test' });
        refuses = (soql) => unread && soql.includes(' FROM Contact WHERE Id IN (');

        await resume(templateId);

        expect(last('dataops:anonymize:response')).toMatchObject({
          status: 'partial',
          recordsNotMasked: 1,
          recordsNotInSnapshot: 1,
        });
      });
    });

    describe('as its snapshot no longer gives back what it kept', () => {
      const fileOf = (object: string): string => {
        const file = [...files.keys()].find((path) =>
          path.endsWith(`m1-snapshot__${object}.ndjson`),
        );
        if (file === undefined) throw new Error(`No file of ${object}`);
        return file;
      };
      /** What befalls the file of an object in the snapshot of `m1`, and how a masking says it. */
      const HARMS: Array<[string, (object: string) => void, string]> = [
        [
          'is cut short',
          (object) => files.set(fileOf(object), files.get(fileOf(object))!.slice(0, -20)),
          'is damaged at line 3 of its file',
        ],
        [
          'lost a record',
          (object) =>
            files.set(fileOf(object), files.get(fileOf(object))!.split('\n').slice(1).join('\n')),
          'holds 2 of the 3',
        ],
        ['is gone', (object) => void files.delete(fileOf(object)), 'holds none of the 3'],
      ];
      const both = { objects: ['Contact', 'Lead'] };
      const REAL = [1, 2, 3].map((n) => `lead${n}@corp-sample.test`);

      /** Three contacts masked, then `harm` before the three leads are. */
      async function harmedBeforeLeads(harm: (object: string) => void): Promise<{
        contacts: SlicedOrg;
        leads: SlicedOrg;
        templateId: string;
      }> {
        let harmed = false;
        const contacts = orgOf([person(1), person(2), person(3)], {
          afterUpdate: () => {
            if (!harmed) harm('Lead');
            harmed = true;
          },
        });
        const leads = new SlicedOrg([lead(1), lead(2), lead(3)], { objectApiName: 'Lead' });
        reach(contacts, leads);
        const templateId = await template(CONTACTS_THEN_LEADS);
        await run({ templateId, ...both, snapshot: true });
        return { contacts, leads, templateId };
      }

      it.each(HARMS)(
        'stops the run before it writes the leads when their file %s, says why, and a whole run masks them',
        async (_harm, harm, why) => {
          const { contacts, leads, templateId } = await harmedBeforeLeads(harm);

          expect(emails(leads)).toEqual(REAL);
          expect(new Set(emails(contacts))).toEqual(new Set([MASKED]));
          const refused = last('dataops:error');
          expect(refused).toMatchObject({
            code: 'SNAPSHOT_DAMAGED',
            recordsNotMasked: 3,
            snapshot: { operationId: 'm1-snapshot' },
          });
          expect(refused?.message).toContain(why);
          expect(refused?.message).toContain('a new run goes over every record');
          expect(refused?.message).not.toContain('created after');

          // A resume would hold to that snapshot: none is offered, nor made.
          await send('dataops:anonymize:coverage', { templateId, ...both }, 'c1');
          const coverage = last('dataops:anonymize:coverage:response');
          expect(coverage?.checkpoint).toBeUndefined();
          expect(coverage?.resumeRefused).toContain(why);
          await run({ templateId, ...both, resumeFrom: 'm1' }, 'm2');
          expect(last('dataops:error')).toMatchObject({ code: 'NOTHING_TO_RESUME' });
          expect(last('dataops:error')?.message).toContain(
            'masks every record of its objects again',
          );
          expect(emails(leads)).toEqual(REAL);

          // The way both name.
          await run({ templateId, ...both, snapshot: true }, 'm3');
          expect(last('dataops:anonymize:response')).toMatchObject({
            status: 'success',
            recordsNotMasked: 0,
          });
          expect(new Set(emails(leads))).toEqual(new Set([MASKED]));
        },
      );

      it.each(HARMS)(
        'counts as not read, in a verification, what their file no longer gives back once it %s',
        async (_harm, harm) => {
          const contacts = orgOf([person(1), person(2), person(3)]);
          const leads = new SlicedOrg([lead(1), lead(2), lead(3)], { objectApiName: 'Lead' });
          reach(contacts, leads);
          const templateId = await template(CONTACTS_THEN_LEADS);
          await run({ templateId, ...both, snapshot: true });
          expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
          harm('Lead');

          await send('dataops:anonymize:verify', { backupId: 'm1-snapshot' }, 'v1', verifier);

          const verified = last(
            'dataops:anonymize:verify:response',
          ) as unknown as MaskingVerification;
          expect(verified.verdict).toBe('incomplete');
          expect(verified.totals.kept).toBe(6);
          expect(verified.totals.verified + verified.totals.notRead).toBe(6);
          expect(verified.totals.notRead).toBeGreaterThan(0);
          expect(attestationMarkdown(verified)).not.toContain('No value left');
        },
      );

      it('goes on with a resume when the file harmed is of an object the run had finished', async () => {
        const contacts = orgOf([person(1), person(2)]);
        const leads = new SlicedOrg(
          Array.from({ length: 250 }, (_, i) => lead(i + 1)),
          { objectApiName: 'Lead', afterUpdate: () => registry.abort('m1') },
        );
        reach(contacts, leads);
        const templateId = await template(CONTACTS_THEN_LEADS);
        await run({ templateId, ...both, snapshot: true });
        expect(last('dataops:anonymize:response')).toMatchObject({ recordsNotMasked: 50 });
        files.delete(fileOf('Contact'));

        await run({ templateId, ...both, resumeFrom: 'm1' }, 'm2');

        expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
        expect(new Set(emails(leads))).toEqual(new Set([MASKED]));
      });
    });

    describe('in an object that held none when the run counted it', () => {
      const both = { objects: ['Contact', 'Lead'] };
      const REAL = 'lead1@corp-sample.test';
      /** The statements the org refuses from now on. */
      let refuses: (soql: string) => boolean | string;
      beforeEach(() => {
        refuses = () => false;
      });

      /**
       * `count` contacts and no lead; a lead comes as the first contacts are
       * written, and `then` happens.
       */
      function filledMeanwhile(count: number, then: () => void = () => undefined) {
        let came = false;
        const leads = new SlicedOrg([], { objectApiName: 'Lead', fields: Object.keys(lead(1)) });
        const contacts = orgOf(
          Array.from({ length: count }, (_, i) => person(i + 1)),
          {
            afterUpdate: () => {
              if (came) return;
              came = true;
              leads.insert(lead(1));
              then();
            },
          },
        );
        reach(contacts, leads, (soql) => refuses(soql));
        return { contacts, leads };
      }
      const resumeOffered = async (templateId: string): Promise<unknown> => {
        await send('dataops:anonymize:coverage', { templateId, ...both }, 'c1');
        return last('dataops:anonymize:coverage:response')?.checkpoint;
      };
      const verdict = async (): Promise<unknown> => {
        await send('dataops:anonymize:verify', { backupId: 'm1-snapshot' }, 'v1', verifier);
        return last('dataops:anonymize:verify:response')?.verdict;
      };

      it('is counted and named by the run, which ends partial, and a new run masks it', async () => {
        const { leads } = filledMeanwhile(2);
        const templateId = await template(CONTACTS_THEN_LEADS);

        await run({ templateId, ...both, snapshot: true });

        expect(emails(leads)).toEqual([REAL]);
        const answer = last('dataops:anonymize:response');
        expect(answer).toMatchObject({
          status: 'partial',
          recordsProcessed: 2,
          recordsNotMasked: 1,
          recordsNotInSnapshot: 1,
        });
        expect((answer?.objects as unknown[])[1]).toMatchObject({
          objectApiName: 'Lead',
          notMasked: 1,
          notInSnapshot: 1,
          notInSnapshotIds: [idOf('00Q', 1)],
        });
        expect(answer?.message).toContain('(Lead 1)');
        expect(answer?.message).toContain('Run it again');
        expect(await verdict()).toBe('incomplete');
        expect(await resumeOffered(templateId)).toBeUndefined();

        await run({ templateId, ...both, snapshot: true }, 'm2');
        expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
        expect(emails(leads)).toEqual([MASKED]);
      });

      it('is masked by the resume of a run that kept no value, which ended partial for it', async () => {
        const { leads } = filledMeanwhile(2);
        const templateId = await template(CONTACTS_THEN_LEADS);

        await run({ templateId, ...both });

        expect(emails(leads)).toEqual([REAL]);
        const answer = last('dataops:anonymize:response');
        expect(answer).toMatchObject({ status: 'partial', recordsNotMasked: 1 });
        expect(answer).not.toHaveProperty('recordsNotInSnapshot');
        expect(answer?.message).toContain('Lead 1');
        expect(answer?.message).toContain('Resume masks only what this run left');
        expect(await resumeOffered(templateId)).toMatchObject({
          id: 'm1',
          objects: [
            { objectApiName: 'Contact', done: true },
            { objectApiName: 'Lead', done: false, toRead: 1 },
          ],
        });

        await run({ templateId, ...both, resumeFrom: 'm1' }, 'm2');
        expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
        expect(emails(leads)).toEqual([MASKED]);
      });

      it.each([
        ['names it, with no copy of it,', { snapshot: true }, 'partial', REAL],
        ['masks it, no value kept,', {}, 'success', MASKED],
      ])('%s in the resume of a run stopped before its end', async (_what, keep, status, email) => {
        const { contacts, leads } = filledMeanwhile(250, () => registry.abort('m1'));
        const templateId = await template(CONTACTS_THEN_LEADS);
        await run({ templateId, ...both, ...keep });
        expect(last('dataops:anonymize:response')).toMatchObject({ cancelled: true });

        await run({ templateId, ...both, resumeFrom: 'm1' }, 'm2');

        expect(new Set(emails(contacts))).toEqual(new Set([MASKED]));
        expect(emails(leads)).toEqual([email]);
        expect(last('dataops:anonymize:response')).toMatchObject({ status });
        if (status === 'success') return;
        expect(last('dataops:anonymize:response')?.message).toContain('(Lead 1)');
        expect(await verdict()).toBe('incomplete');
      });

      it('is named when no object held any, by a run that took no snapshot, which no resume carries on', async () => {
        const leads = new SlicedOrg([], { objectApiName: 'Lead', fields: Object.keys(lead(1)) });
        const contacts = orgOf([], { fields: Object.keys(person(1)) });
        let counts = 0;
        reach(contacts, leads, (soql) => {
          // Once both are counted.
          if (soql.startsWith('SELECT COUNT()') && ++counts === 2) {
            queueMicrotask(() => leads.insert(lead(1)));
          }
          return false;
        });
        const templateId = await template(CONTACTS_THEN_LEADS);

        await run({ templateId, ...both, snapshot: true });

        expect(emails(leads)).toEqual([REAL]);
        const answer = last('dataops:anonymize:response');
        expect(answer).toMatchObject({ status: 'partial', recordsNotMasked: 1 });
        expect(answer?.message).toContain('(Lead 1)');
        expect(answer?.message).toContain('Run it again');
        expect(await resumeOffered(templateId)).toBeUndefined();
      });

      it('offers to reconnect the org whose session ended before that object was read again, and says what may be left', async () => {
        const { contacts, leads } = filledMeanwhile(2, () => {
          refuses = (soql) =>
            soql.includes(' FROM Lead') && 'INVALID_SESSION_ID: Session expired or invalid';
        });
        noteRefusedSession({ org: 'org-1', alias: 'UAT', renewal: 'Click Reconnect.' });
        try {
          const templateId = await template(CONTACTS_THEN_LEADS);
          await run({ templateId, ...both, snapshot: true });
        } finally {
          forgetRefusedSessions();
        }

        expect(new Set(emails(contacts))).toEqual(new Set([MASKED]));
        expect(emails(leads)).toEqual([REAL]);
        const error = last('dataops:error');
        // The code of a run that masked what it counted, and the Reconnect beside it.
        expect(error).toMatchObject({
          code: 'COUNT_FAILED',
          recordsProcessed: 2,
          orgId: 'org-1',
          sessionEnded: true,
        });
        expect(error?.message).toContain('a record that came meanwhile keeps its values');
        expect(error?.message).toContain('The session with "UAT" expired');
      });

      it('has the run fail, and its verification say incomplete, when that object cannot be read again', async () => {
        const { contacts, leads } = filledMeanwhile(2, () => {
          refuses = (soql) => soql.includes(' FROM Lead');
        });
        const templateId = await template(CONTACTS_THEN_LEADS);

        await run({ templateId, ...both, snapshot: true });

        expect(new Set(emails(contacts))).toEqual(new Set([MASKED]));
        expect(emails(leads)).toEqual([REAL]);
        expect(last('dataops:anonymize:response')).toBeUndefined();
        const error = last('dataops:error');
        expect(error).toMatchObject({ code: 'COUNT_FAILED', recordsProcessed: 2 });
        expect(error?.message).toContain('Lead');
        expect(error?.message).toContain('QUERY_TIMEOUT');
        expect(error?.message).toContain('Run it again');
        expect(await verdict()).toBe('incomplete');

        // The way it names, once the org answers.
        refuses = () => false;
        await run({ templateId, ...both, snapshot: true }, 'm2');
        expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
        expect(emails(leads)).toEqual([MASKED]);
      });

      it('is counted by a run in slices, whose resume masks it with a snapshot of its own', async () => {
        settings['backup.maxRecordsPerObject'] = 100;
        const { leads } = filledMeanwhile(150);
        const templateId = await template(CONTACTS_THEN_LEADS);

        await run({ templateId, ...both, snapshot: true, slices: true });

        expect(emails(leads)).toEqual([REAL]);
        expect(last('dataops:anonymize:response')).toMatchObject({
          status: 'partial',
          recordsProcessed: 150,
          recordsNotMasked: 1,
          slices: { state: 'open' },
        });

        await run({ templateId, ...both, slices: true, resumeFrom: 'm1' }, 'm2');
        expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
        expect(emails(leads)).toEqual([MASKED]);
        expect(files.get(path.join('/storage', 'backups', 'm1-s0003__Lead.ndjson'))).toContain(
          REAL,
        );
      });

      it('ends in success when none came, with one more read of that object', async () => {
        const leads = new SlicedOrg([], { objectApiName: 'Lead', fields: Object.keys(lead(1)) });
        const contacts = orgOf([person(1)]);
        reach(contacts, leads);
        const templateId = await template(CONTACTS_THEN_LEADS);

        await run({ templateId, ...both, snapshot: true });

        expect(last('dataops:anonymize:response')).toMatchObject({
          status: 'success',
          recordsNotMasked: 0,
        });
        expect(leads.journal.filter((call) => call.kind === 'query').map((c) => c.soql)).toEqual([
          'SELECT COUNT() FROM Lead',
          'SELECT Id FROM Lead ORDER BY Id LIMIT 2000',
        ]);
        expect(await verdict()).toBe('clean');
      });
    });
  });

  describe('whose update the org refuses', () => {
    const DESCRIPTION = [
      {
        fieldPattern: 'Task.Description',
        ruleType: 'constant',
        config: { constantValue: 'masked' },
      },
    ];
    const RULE = 'A task keeps its description';
    /** Three tasks, all refused; `letGo` lifts the rule off the first ones. */
    function refusingOrg(): { letGo: (count: number) => void } {
      const org = orgOf(tasksOf(3, 3), { objectApiName: 'Task' });
      for (const row of org.rows) org.refuse.set(String(row.Id), RULE);
      return {
        letGo: (count) => {
          for (let n = 1; n <= count; n++) org.refuse.delete(idOf('00T', n));
        },
      };
    }
    const answer = () => last('dataops:anonymize:response') ?? {};
    const mask = (templateId: string, id: string, more: Record<string, unknown> = {}) =>
      send('dataops:anonymize', { templateId, objects: ['Task'], snapshot: true, ...more }, id);

    it('answers that nothing was written, and every refusal by object and reason', async () => {
      refusingOrg();
      await mask(await template(DESCRIPTION), 'm1');

      expect(answer()).toMatchObject({ status: 'failure', recordsFailed: 3, wroteNothing: true });
      expect(answer().refusals).toEqual([
        {
          objectApiName: 'Task',
          records: 3,
          groups: [
            {
              code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
              fields: [],
              count: 3,
              example: `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE}`,
            },
          ],
        },
      ]);
    });

    it('says it of a resume refused again whole, and no more once a row of the run is written', async () => {
      const org = refusingOrg();
      const templateId = await template(DESCRIPTION);
      await mask(templateId, 'm1');

      await mask(templateId, 'm2', { snapshot: false, resumeFrom: 'm1' });
      expect(answer()).toMatchObject({ recordsFailed: 3, wroteNothing: true });

      org.letGo(1);
      await mask(templateId, 'm3', { snapshot: false, resumeFrom: 'm1' });
      expect(answer()).toMatchObject({ recordsProcessed: 1, recordsFailed: 2 });
      expect(answer()).not.toHaveProperty('wroteNothing');

      // The row written before stays written, whatever this one is refused.
      await mask(templateId, 'm4', { snapshot: false, resumeFrom: 'm1' });
      expect(answer()).toMatchObject({ recordsProcessed: 0, recordsFailed: 2 });
      expect(answer()).not.toHaveProperty('wroteNothing');
    });

    it('says it of a run in slices by what its slices hold', async () => {
      settings['backup.maxRecordsPerObject'] = 100;
      const org = orgOf(tasksOf(150, 150), { objectApiName: 'Task' });
      for (const row of org.rows) org.refuse.set(String(row.Id), RULE);
      await mask(await template(DESCRIPTION), 'm1', { slices: true });
      expect(answer()).toMatchObject({ recordsFailed: 150, wroteNothing: true });
      expect(answer().refusals).toMatchObject([{ records: 150, groups: [{ count: 150 }] }]);
    });

    it('says it of a run in slices refused again whole once resumed', async () => {
      settings['backup.maxRecordsPerObject'] = 100;
      const org = orgOf(tasksOf(150, 150), { objectApiName: 'Task' });
      for (const row of org.rows) org.refuse.set(String(row.Id), RULE);
      const templateId = await template(DESCRIPTION);
      await mask(templateId, 'm1', { slices: true });

      await mask(templateId, 'm2', { slices: true, resumeFrom: 'm1' });

      expect(answer()).toMatchObject({ recordsFailed: 150, wroteNothing: true });
    });

    it('does not say it of a run in slices whose first write went in, its answer lost', async () => {
      settings['backup.maxRecordsPerObject'] = 100;
      let cut = true;
      const org = orgOf(tasksOf(150, 150), {
        objectApiName: 'Task',
        afterUpdate: () => {
          if (!cut) return;
          cut = false;
          throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
        },
      });
      const templateId = await template(DESCRIPTION);
      await mask(templateId, 'm1', { slices: true });
      for (const row of org.rows) org.refuse.set(String(row.Id), RULE);

      await mask(templateId, 'm2', { slices: true, resumeFrom: 'm1' });

      expect(org.rows.filter((row) => row.Description === 'masked')).toHaveLength(100);
      expect(answer()).toMatchObject({
        status: 'partial',
        recordsProcessed: 100,
        recordsFailed: 50,
        alreadyMasked: 100,
      });
      expect(answer()).not.toHaveProperty('wroteNothing');
    });
  });
});
