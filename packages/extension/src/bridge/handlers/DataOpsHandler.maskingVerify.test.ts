import { existsSync, readFileSync, rmSync } from 'node:fs';
import * as path from 'node:path';

import { describe, it, expect, vi, beforeEach } from 'vitest';

import type { BaseMessage, BackupSummary, MaskingVerification } from '@sandforge/shared';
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
import type { MaskingOfSnapshot } from '../../modules/dataops/maskingVerification.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import {
  dataChangesFileOf,
  dataChangesOfOrg,
  markDataChange,
} from '../../modules/checkpoint/dataChangeMarks.js';
import { defaultCheckpointStoreRoot } from '../../modules/checkpoint/OrgCheckpointStore.js';

// Nothing fires as a masking writes: an org without flows or triggers.
vi.mock('../../modules/forge/TargetAutomationReader.js', () => ({
  TargetAutomationReader: class {
    read(_orgId: string, objects: readonly string[]) {
      return Promise.resolve({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      });
    }
  },
  targetAutomationQueries: () => ({}),
}));

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/**
 * A masking run of the page, with Keep the values first, then its
 * verification: what the snapshot keeps of the run, and what a verification
 * of it finds in the org the run left — the masking engine's own values.
 */

const CONTACT_FIELDS = [
  'Id',
  'FirstName',
  'LastName',
  'Email',
  'Phone',
  'MailingStreet',
  'MailingCity',
  'MailingPostalCode',
  'Department',
  // The fields GDPR Complete masks beside GDPR Standard's.
  'MobilePhone',
  'HomePhone',
  'OtherPhone',
  'Birthdate',
  'OtherStreet',
  'OtherCity',
  'OtherPostalCode',
  'Fax',
  'MailingLatitude',
  'MailingLongitude',
  'OtherLatitude',
  'OtherLongitude',
  'AssistantName',
  'AssistantPhone',
  'Description',
  'CreatedDate',
];

/** The describe type of a field of the contacts above. */
function typeOf(name: string): string {
  if (name === 'Id') return 'id';
  if (name === 'Email') return 'email';
  if (name === 'Birthdate') return 'date';
  if (name === 'CreatedDate') return 'datetime';
  if (name === 'Description') return 'textarea';
  if (/(?:Lat|Long)itude$/.test(name)) return 'double';
  return name.endsWith('Phone') || name === 'Fax' ? 'phone' : 'string';
}

const contactDescribe = {
  name: 'Contact',
  label: 'Contact',
  createable: true,
  updateable: true,
  deletable: true,
  queryable: true,
  fields: CONTACT_FIELDS.map((name) => ({
    name,
    label: name,
    type: typeOf(name),
    createable: name !== 'Id' && name !== 'CreatedDate',
    updateable: name !== 'Id' && name !== 'CreatedDate',
    permissionable: name !== 'Id' && name !== 'CreatedDate',
  })),
  recordTypeInfos: [],
  childRelationships: [],
};

function contactsOf(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, i) => ({
    Id: `003${String(i + 1).padStart(12, '0')}`,
    FirstName: `Prenom${i + 1}`,
    LastName: `Nom${i + 1}`,
    Email: `person${i + 1}@corp-sample.test`,
    Phone: `+33 6 12 34 56 ${String(i + 10).padStart(2, '0')}`,
    MailingStreet: `${i + 1} rue Example`,
    MailingCity: 'Example City',
    MailingPostalCode: '75000',
    Department: 'Unmasked',
    // Written by hand on the record: its own name, address and number.
    Description: `Call Prenom${i + 1} Nom${i + 1} at person${i + 1}@corp-sample.test or +33 6 12 34 56 ${String(i + 10).padStart(2, '0')}.`,
  }));
}

/**
 * An org of contacts, read by Id or a page at a time, and written by Id. The
 * rows whose Id `recycleBin` holds are deleted: read only through the bin,
 * and live again once undeleted.
 */
function orgOf(rows: Array<Record<string, unknown>>, recycleBin: string[] = []) {
  const kept = (soql: string): Array<Record<string, unknown>> => {
    // Every contact was created long before any run.
    if (soql.includes('CreatedDate >= ')) return [];
    const after = /\bId > '(\w+)'/.exec(soql)?.[1];
    const inList = /\bId IN \(([^)]*)\)/.exec(soql)?.[1];
    const ids = inList?.split(',').map((id) => id.trim().replace(/'/g, ''));
    const deleted = soql.includes('IsDeleted = true');
    return rows.filter(
      (r) =>
        recycleBin.includes(String(r.Id)) === deleted &&
        (after === undefined || String(r.Id) > after) &&
        (ids === undefined || ids.includes(String(r.Id))),
    );
  };
  const query = vi.fn(async (soql: string) => {
    if (soql === 'SELECT Id FROM Organization') {
      return { records: [{ Id: '00D000000000001AAA' }], done: true, totalSize: 1 };
    }
    if (soql.includes('IsDeleted = true')) {
      const records = kept(soql).map((r) => ({ Id: r.Id }));
      return { records, done: true, totalSize: records.length };
    }
    if (soql.startsWith('SELECT COUNT() ')) {
      return { records: [], done: true, totalSize: kept(soql).length };
    }
    const fields = /^SELECT (.+?) FROM /.exec(soql)?.[1].split(', ') ?? [];
    const limit = Number(/\bLIMIT (\d+)/.exec(soql)?.[1] ?? rows.length);
    const records = kept(soql)
      .slice(0, limit)
      .map((r) => Object.fromEntries(fields.map((f) => [f, r[f] ?? null])));
    return { records, done: true, totalSize: records.length };
  });
  const write = (batch: Array<Record<string, unknown>>) =>
    batch.map((sent) => {
      Object.assign(rows.find((r) => r.Id === sent.Id) ?? {}, sent);
      return { success: true, id: sent.Id };
    });
  const update = vi.fn(async (batch: Array<Record<string, unknown>>) => write(batch));
  const undelete = vi.fn(async (ids: string[]) =>
    ids.map((id) => {
      recycleBin.splice(recycleBin.indexOf(id), 1);
      return { success: true, id };
    }),
  );
  const describe = vi.fn().mockResolvedValue(contactDescribe);
  const conn = {
    query,
    queryMore: vi.fn(),
    describe,
    sobject: vi.fn(() => ({ update, upsert: update })),
    soap: {
      undelete,
      getServerTimestamp: async () => ({ timestamp: '2026-01-01T00:00:00.000Z' }),
    },
    limitInfo: {},
  };
  vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
  return { query, describe, update, undelete };
}

/** The backup files, kept in `files`. */
function memoryBackups(files = new Map<string, string>()): BackupRecordStore {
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

describe('DataOpsHandler — a masking with its values kept, then verified', () => {
  let deps: HandlerDeps;
  let handler: DataOpsHandler;
  let verifier: DataOpsVerifyHandler;
  let store: ConfigStore;
  let backupFiles: Map<string, string>;

  beforeEach(() => {
    vi.clearAllMocks();
    rmSync(defaultCheckpointStoreRoot(), { recursive: true, force: true });
    store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    let ids = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn(() => ({ alias: 'ORG', orgType: 'Sandbox' })) },
      orgRegistry: {},
      configStore: store,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      infraServices: {
        productionGuard: new ProductionGuard({ requestConfirmation: async () => false }),
        backgroundRegistry: new BackgroundOperationRegistry(),
      },
      nextId: () => String(++ids),
    } as unknown as HandlerDeps;
    backupFiles = new Map();
    const backups = memoryBackups(backupFiles);
    handler = new DataOpsHandler(deps);
    handler.setBackupRecordStore(backups);
    verifier = new DataOpsVerifyHandler(deps);
    verifier.setBackupRecordStore(backups);
  });

  /** Send what the page sends: an id with no colon, which a snapshot's id is made of. */
  async function send(
    target: { handle(msg: never): Promise<boolean> },
    type: string,
    payload: object,
    id = `req-${type.replaceAll(':', '-')}`,
  ) {
    await target.handle(
      inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage) as never,
    );
  }

  function last(type: string): (BaseMessage & { payload: Record<string, unknown> }) | undefined {
    return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0] as BaseMessage & { payload: Record<string, unknown> })
      .filter((m) => m.type === type)
      .at(-1);
  }

  /** Mask the contacts with a template, GDPR Standard unless said, the values kept first; the snapshot's id. */
  async function maskKept(templateId = 'tpl-gdpr-standard'): Promise<string> {
    await send(handler, 'dataops:anonymize', {
      orgId: 'org-1',
      templateId,
      objects: ['Contact'],
      snapshot: true,
    });
    const snapshot = last('dataops:anonymize:response')?.payload.snapshot as {
      operationId: string;
    };
    return snapshot.operationId;
  }

  it('keeps with its snapshot the run, the template and each field it masks, never a salt', async () => {
    orgOf(contactsOf(5));

    const snapshotId = await maskKept();

    const masking = store.get<{ masking?: MaskingOfSnapshot }>(`backup:${snapshotId}`)?.masking;
    expect(masking).toMatchObject({
      runId: snapshotId.replace(/-snapshot$/, ''),
      templateId: 'tpl-gdpr-standard',
      templateName: 'GDPR Standard',
    });
    expect(masking?.rules.map((r) => `${r.fieldApiName}:${r.method}`)).toEqual([
      'FirstName:fake',
      'LastName:fake',
      'Email:fake',
      'Phone:mask',
      'MailingStreet:fake',
      'MailingCity:fake',
      'MailingPostalCode:mask',
    ]);
    expect(JSON.stringify(masking)).not.toContain('hashSalt');

    await send(handler, 'backup:list', { orgId: 'org-1' });
    const listed = (last('backup:list:result')?.payload.backups as BackupSummary[])[0];
    expect(listed).toMatchObject({
      operationId: snapshotId,
      masking: { templateId: 'tpl-gdpr-standard', templateName: 'GDPR Standard' },
    });
  });

  it('keeps, as it ends, the fields it masked beside the org’s checkpoints, by the org’s id and with no value', async () => {
    orgOf(contactsOf(3));
    (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
      alias: 'ORG',
      orgType: 'Sandbox',
      orgId: '00D000000000001AAA',
    });

    await maskKept();

    const kept = readFileSync(
      dataChangesFileOf(defaultCheckpointStoreRoot(), '00D000000000001AAA'),
      'utf8',
    );
    const lines = kept
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { kind: string; fields: string[] });
    // One before its first write, for a run killed on its way, and one as it ends.
    expect(lines.map((line) => line.kind)).toEqual(['masking', 'masked']);
    expect(lines[0]?.fields).toEqual(lines[1]?.fields);
    expect(lines[1]?.fields).toEqual([
      'Contact.FirstName',
      'Contact.LastName',
      'Contact.Email',
      'Contact.Phone',
      'Contact.MailingStreet',
      'Contact.MailingCity',
      'Contact.MailingPostalCode',
    ]);
    expect(kept).not.toContain('corp-sample');
    // The whole ids: their prefix alone is also what a line written at .003 s reads.
    for (const { Id } of contactsOf(3)) expect(kept).not.toContain(Id);
  });

  it('keeps the fields it masked before it answers, however it ended, so a host that closes on its answer leaves the line', async () => {
    // Without a mute, the answer left before the end of the run kept its
    // line: a host that closed on the answer, as a gate's did, kept none, and
    // a rewind started on the answer could not see the masking.
    (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
      alias: 'ORG',
      orgType: 'Sandbox',
      orgId: '00D000000000001AAA',
    });
    const file = dataChangesFileOf(defaultCheckpointStoreRoot(), '00D000000000001AAA');
    const keptWhenAnswered: Array<[string, boolean]> = [];
    (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mockImplementation(
      (message: BaseMessage) => {
        if (message.type === 'dataops:anonymize:response' || message.type === 'dataops:error') {
          keptWhenAnswered.push([message.type, existsSync(file)]);
        }
      },
    );

    orgOf(contactsOf(3));
    await maskKept();
    rmSync(file);
    // A run cut as it writes, no answer back: what it sent may be written all the same.
    orgOf(contactsOf(3));
    const failing = (await getJsforceConnection('org-1', {} as never, {} as never)) as unknown as {
      sobject: ReturnType<typeof vi.fn>;
    };
    failing.sobject.mockReturnValue({
      update: vi.fn(async () => {
        throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      }),
    });
    await send(handler, 'dataops:anonymize', {
      orgId: 'org-1',
      templateId: 'tpl-gdpr-standard',
      objects: ['Contact'],
    });

    expect(keptWhenAnswered).toEqual([
      ['dataops:anonymize:response', true],
      ['dataops:error', true],
    ]);
  });

  describe('beside the org’s checkpoints, what it still holds', () => {
    const ORG_ID = '00D000000000001AAA';
    const maskedFields = async (): Promise<string[]> =>
      (await dataChangesOfOrg(ORG_ID)).flatMap((mark) =>
        mark.kind === 'masked' ? mark.fields : [],
      );
    let restores = 0;
    /** Restore a backup, or slices of a set, under a request of its own. */
    const restore = (operationId: string, more: object = {}): Promise<boolean> =>
      handler.handle(
        inboundRequest({
          id: `req-restore-${++restores}`,
          type: 'dataops:rollback',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', operationId, ...more },
        } as BaseMessage) as never,
      );

    beforeEach(() => {
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
        alias: 'ORG',
        orgType: 'Sandbox',
        orgId: ORG_ID,
      });
    });

    it('is known before the first record is written: a run killed there leaves its fields', async () => {
      const { update } = orgOf(contactsOf(3));
      let atFirstWrite: string[] = [];
      update.mockImplementationOnce(async (batch) => {
        atFirstWrite = await maskedFields();
        return batch.map((sent) => ({ success: true, id: sent.Id }));
      });

      await maskKept();

      expect(atFirstWrite).toContain('Contact.Email');
      expect(await maskedFields()).toEqual(atFirstWrite);
    });

    it('is nothing once the restore of its own snapshot put every record back', async () => {
      orgOf(contactsOf(3));
      const snapshotId = await maskKept();
      expect(await maskedFields()).toContain('Contact.Email');

      await restore(snapshotId);

      expect(last('dataops:rollback:response')?.payload).toMatchObject({
        status: 'success',
        totalRestored: 3,
      });
      expect(await maskedFields()).toEqual([]);
    });

    it('is what it masked still, after a restore the org refused a record of', async () => {
      const contacts = contactsOf(3);
      const { update } = orgOf(contacts);
      const snapshotId = await maskKept();
      update.mockImplementationOnce(async (batch) =>
        batch.map((sent, at) => {
          // The first refused, the others written.
          if (at > 0) Object.assign(contacts.find((row) => row.Id === sent.Id) ?? {}, sent);
          return {
            success: at > 0,
            id: sent.Id,
            errors: at > 0 ? [] : [{ message: 'Validation rule', statusCode: 'X' }],
          };
        }),
      );

      await restore(snapshotId);

      expect(last('dataops:rollback:response')?.payload).toMatchObject({ status: 'partial' });
      expect(await maskedFields()).toContain('Contact.Email');
    });

    /** Mask the contacts in slices of a hundred, the least a snapshot is held to; the set and its slices. */
    async function maskInSlices(): Promise<{ setId: string; slices: number[] }> {
      deps.services = {
        getSandforgeSetting: (key: string, fallback: unknown) =>
          key === 'backup.maxRecordsPerObject' ? 100 : fallback,
      } as unknown as HandlerDeps['services'];
      await send(handler, 'dataops:anonymize', {
        orgId: 'org-1',
        templateId: 'tpl-gdpr-standard',
        objects: ['Contact'],
        snapshot: true,
        slices: true,
      });
      const set = last('dataops:anonymize:response')?.payload.slices as {
        setId: string;
        objects: Array<{ slices: Array<{ index: number }> }>;
      };
      return {
        setId: set.setId,
        slices: set.objects.flatMap((o) => o.slices.map((slice) => slice.index)),
      };
    }

    it('is all of a masking in slices put back slice by slice until the last of them, and nothing then', async () => {
      orgOf(contactsOf(250));
      const { setId, slices } = await maskInSlices();
      expect(slices).toEqual([1, 2, 3]);

      for (const index of slices.slice(0, -1)) {
        await restore(setId, { slices: [index] });
        expect(last('dataops:rollback:response')?.payload).toMatchObject({ status: 'success' });
        expect(await maskedFields()).toContain('Contact.Email');
      }

      await restore(setId, { slices: slices.slice(-1) });
      expect(await maskedFields()).toEqual([]);
    });

    it('is a masking in slices again once one slice alone writes back what it read as another was masked, the others changed since, until all of them are back', async () => {
      const contacts = contactsOf(250);
      orgOf(contacts);
      const { setId } = await maskInSlices();
      await restore(setId, { rewriteAll: true });
      expect(await maskedFields()).toEqual([]);

      for (const at of [50, 150]) {
        Object.assign(contacts[at] ?? {}, { Email: 'changed@corp-sample.test' });
      }
      await restore(setId, { slices: [2] });
      expect(last('dataops:rollback:response')?.payload).toMatchObject({
        totalRestored: 1,
        maskingLifted: false,
      });
      expect(await maskedFields()).toContain('Contact.Email');

      await restore(setId, { rewriteAll: true });
      expect(await maskedFields()).toEqual([]);
    });

    it('is what it masked still, after a restore that did not find every record it wrote when it read them again', async () => {
      const contacts = contactsOf(3);
      const { update } = orgOf(contacts);
      const snapshotId = await maskKept();
      // The org takes the three, then a colleague deletes one before the read.
      update.mockImplementationOnce(async (batch) => {
        for (const sent of batch) {
          Object.assign(contacts.find((row) => row.Id === sent.Id) ?? {}, sent);
        }
        contacts.splice(0, 1);
        return batch.map((sent) => ({ success: true, id: sent.Id }));
      });

      await restore(snapshotId);

      expect(last('dataops:rollback:response')?.payload).toMatchObject({ totalRestored: 3 });
      expect(await maskedFields()).toContain('Contact.Email');
    });

    it('is a masking in slices still, once a slice’s file held fewer contacts than its snapshot', async () => {
      orgOf(contactsOf(250));
      const { setId } = await maskInSlices();
      const file = [...backupFiles.keys()].find((name) => name.includes('s0002')) ?? '';
      const lines = (backupFiles.get(file) ?? '').trimEnd().split('\n');
      backupFiles.set(file, `${lines.slice(0, -1).join('\n')}\n`);

      await restore(setId);

      expect(last('dataops:rollback:response')?.payload).toMatchObject({ status: 'success' });
      expect(await maskedFields()).toContain('Contact.Email');
    });

    it('is nothing once its restore put every record back, a contact created after its snapshot left unmasked', async () => {
      const contacts = contactsOf(3);
      const late = { ...contactsOf(4)[3] };
      orgOf(contacts);
      const keep = store.set.bind(store);
      vi.spyOn(store, 'set').mockImplementation((key, ...rest) => {
        keep(key, ...rest);
        if (/^backup:.*-snapshot$/.test(key) && !contacts.includes(late)) contacts.push(late);
      });

      const snapshotId = await maskKept();
      expect(late.Email).toBe('person4@corp-sample.test');
      expect(await maskedFields()).toContain('Contact.Email');
      await restore(snapshotId);

      expect(last('dataops:rollback:response')?.payload).toMatchObject({
        status: 'success',
        totalRestored: 3,
      });
      expect(await maskedFields()).toEqual([]);
    });

    it('is nothing of what a run stopped and its resume masked, once the one snapshot of them is put back', async () => {
      const { update } = orgOf(contactsOf(3));
      update.mockImplementationOnce(async () => {
        throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      });
      const first = {
        orgId: 'org-1',
        templateId: 'tpl-gdpr-standard',
        objects: ['Contact'],
        snapshot: true,
      };
      await send(handler, 'dataops:anonymize', first);
      const snapshot = last('dataops:error')?.payload.snapshot as { operationId: string };
      const resumeFrom = snapshot.operationId.replace(/-snapshot$/, '');
      await send(
        handler,
        'dataops:anonymize',
        { ...first, snapshot: undefined, resumeFrom },
        'req-resume',
      );
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });

      expect(await maskedFields()).toContain('Contact.Email');

      // Ten minutes on, the org is through with the call that broke.
      vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ['Date'] });
      await restore(snapshot.operationId);

      expect(last('dataops:rollback:response')?.payload).toMatchObject({
        status: 'success',
        maskingLifted: true,
      });
      expect(await maskedFields()).toEqual([]);
    });

    /** The fields of the maskings killed on their way that nothing ended since. */
    const unfinished = async (): Promise<string[]> =>
      (await dataChangesOfOrg(ORG_ID)).flatMap((mark) =>
        mark.kind === 'masked' && mark.unfinished ? mark.fields : [],
      );

    it('is a masking without an end still, when its resume stopped before it had counted what was left', async () => {
      const { query, describe: described, update } = orgOf(contactsOf(3));
      // The same people as leads, whose address goes by names of its own.
      const text = contactDescribe.fields.find(({ name }) => name === 'Description');
      const address = ['Street', 'City', 'PostalCode'].map((name) => ({ ...text, name }));
      described.mockResolvedValue({
        ...contactDescribe,
        fields: [...contactDescribe.fields, ...address],
      });
      const objects = ['Contact', 'Lead'];
      const asked = { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects };
      const write = update.getMockImplementation();
      let updates = 0;
      update.mockImplementation(async (batch) => {
        if (++updates > 1) throw Object.assign(new Error('INVALID_SESSION_ID'), { code: 'X' });
        return write ? write(batch) : [];
      });
      await send(handler, 'dataops:anonymize', asked, 'req-first');
      // As a process killed at the same point leaves it: no line of its end.
      rmSync(defaultCheckpointStoreRoot(), { recursive: true, force: true });
      await markDataChange(ORG_ID, {
        kind: 'masking',
        fields: ['Contact.Email'],
        run: 'req-first',
      });
      const answer = query.getMockImplementation();
      query.mockImplementation(async (soql) => {
        if (soql.startsWith('SELECT COUNT() FROM Lead')) throw new Error('QUERY_TIMEOUT');
        return answer ? answer(soql) : { records: [], done: true, totalSize: 0 };
      });

      await send(handler, 'dataops:anonymize', { ...asked, resumeFrom: 'req-first' }, 'req-second');

      expect(String(last('dataops:error')?.payload.message)).toContain('QUERY_TIMEOUT');
      expect(await unfinished()).toEqual(['Contact.Email']);
    });

    it('has an end once the set of slices it was killed in is given up', async () => {
      const { update } = orgOf(contactsOf(250));
      let killed: () => void = () => undefined;
      const hung = new Promise<void>((resolve) => (killed = resolve));
      update.mockImplementationOnce(() => {
        killed();
        return new Promise<never>(() => undefined);
      });
      void maskInSlices().catch(() => undefined);
      await hung;
      expect(await unfinished()).toContain('Contact.Email');

      const next = new DataOpsHandler(deps);
      next.setBackupRecordStore(memoryBackups(backupFiles));
      const asked = { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects: ['Contact'] };
      await send(next, 'dataops:anonymize', { ...asked, abandon: true }, 'req-give-up');

      expect(String(last('dataops:anonymize:response')?.payload.message)).toContain('given up');
      expect(await unfinished()).toEqual([]);
      expect(await maskedFields()).toContain('Contact.Email');
    });

    it('is the first masking again once the snapshot of a second is put back over the values the first gave back', async () => {
      const contacts = contactsOf(3);
      orgOf(contacts);
      const first = await maskKept();
      const masked = contacts[0]?.Email;
      await send(
        handler,
        'dataops:anonymize',
        {
          orgId: 'org-1',
          templateId: 'tpl-gdpr-complete',
          objects: ['Contact'],
          snapshot: true,
        },
        'req-second',
      );
      const second = (
        last('dataops:anonymize:response')?.payload.snapshot as { operationId: string }
      ).operationId;

      await restore(first);
      expect(contacts[0]?.Email).toBe('person1@corp-sample.test');
      await restore(second);

      // What the second masking kept is what the first had written.
      expect(contacts[0]?.Email).toBe(masked);
      expect(await maskedFields()).toContain('Contact.Email');
      // The second masking's own fields hold what they held before both.
      expect(await maskedFields()).not.toContain('Contact.Birthdate');
    });

    it('is a masking again once a backup taken while it held is put back, whatever masked nothing since', async () => {
      orgOf(contactsOf(3));
      const snapshotId = await maskKept();
      await send(handler, 'backup:execute', { orgId: 'org-1', objects: ['Contact'] });
      const { operationId } = last('dataops:backup:response')?.payload as { operationId: string };

      await restore(snapshotId);
      expect(await maskedFields()).toEqual([]);
      await restore(operationId);

      expect(last('dataops:rollback:response')?.payload).toMatchObject({ totalRestored: 3 });
      expect(await maskedFields()).toContain('Contact.Email');
    });

    it('is what it masked still, when the org’s automation set a value again as it was put back', async () => {
      const contacts = contactsOf(3);
      const { update } = orgOf(contacts);
      const snapshotId = await maskKept();
      update.mockImplementationOnce(async (batch) =>
        batch.map((sent, at) => {
          Object.assign(contacts.find((row) => row.Id === sent.Id) ?? {}, sent);
          if (at === 0) contacts[0].Email = 'set.again@example.com.invalid';
          return { success: true, id: sent.Id };
        }),
      );

      await restore(snapshotId);

      expect(last('dataops:rollback:response')?.payload.notHeld).toMatchObject({ total: 1 });
      expect(await maskedFields()).toContain('Contact.Email');
    });

    it('is what it masked still, when what was put back could not be read again', async () => {
      const { query, update } = orgOf(contactsOf(3));
      const snapshotId = await maskKept();
      update.mockImplementationOnce(async (batch) => {
        query.mockRejectedValueOnce(new Error('UNABLE_TO_LOCK_ROW'));
        return batch.map((sent) => ({ success: true, id: sent.Id }));
      });

      await restore(snapshotId);

      expect(last('dataops:rollback:response')?.payload).toMatchObject({ status: 'success' });
      expect(await maskedFields()).toContain('Contact.Email');
    });

    it('is the one field the restore could not write, the others put back', async () => {
      const { describe: described } = orgOf(contactsOf(3));
      const snapshotId = await maskKept();
      described.mockResolvedValue({
        ...contactDescribe,
        fields: contactDescribe.fields.map((field) =>
          field.name === 'Email' ? { ...field, updateable: false } : field,
        ),
      });
      handler.setBackupRecordStore(memoryBackups(backupFiles));

      await restore(snapshotId);

      expect(last('dataops:rollback:response')?.payload).toMatchObject({ status: 'success' });
      expect(await maskedFields()).toEqual(['Contact.Email']);
    });
  });

  it('verifies a complete masking to no value left, on the values the engine wrote, its descriptions redacted', async () => {
    orgOf(contactsOf(5));
    const snapshotId = await maskKept('tpl-gdpr-complete');

    await send(verifier, 'dataops:anonymize:verify', { orgId: 'org-1', backupId: snapshotId });

    const found = last('dataops:anonymize:verify:response')
      ?.payload as unknown as MaskingVerification;
    expect(found.verdict).toBe('clean');
    expect(found.totals).toMatchObject({ kept: 5, verified: 5, valuesLeft: 0, foundElsewhere: 0 });
  });

  it('names, in a description the template leaves, the address, the number and the name it kept', async () => {
    orgOf(contactsOf(3));
    const snapshotId = await maskKept();

    await send(verifier, 'dataops:anonymize:verify', { orgId: 'org-1', backupId: snapshotId });

    const found = last('dataops:anonymize:verify:response')
      ?.payload as unknown as MaskingVerification;
    expect(found.verdict).toBe('left');
    expect(found.objects[0]!.elsewhere.map((e) => [e.fieldApiName, e.as, e.records])).toEqual([
      ['Description', 'email', 3],
      ['Description', 'phone', 3],
      ['Description', 'name', 3],
    ]);
    expect(found.totals.valuesLeft).toBe(0);
  });

  it('names a value a flow wrote back and an address copied into another field', async () => {
    const rows = contactsOf(5).map((row): Record<string, unknown> => ({
      ...row,
      Description: null,
    }));
    const before = rows.map((r) => ({ ...r }));
    orgOf(rows);
    const snapshotId = await maskKept();
    // After the run: one email written back, another copied into a field the template leaves.
    rows[0]!.Email = before[0]!.Email;
    rows[1]!.Department = `Reach at ${String(before[1]!.Email)}`;

    await send(verifier, 'dataops:anonymize:verify', { orgId: 'org-1', backupId: snapshotId });

    const found = last('dataops:anonymize:verify:response')
      ?.payload as unknown as MaskingVerification;
    expect(found.verdict).toBe('left');
    const contact = found.objects[0]!;
    expect(contact.fields.find((f) => f.fieldApiName === 'Email')).toMatchObject({
      left: 1,
      leftIds: [before[0]!.Id],
    });
    expect(contact.elsewhere).toEqual([
      { fieldApiName: 'Department', as: 'email', records: 1, ids: [before[1]!.Id] },
    ]);
  });

  it('names the method of each field a masking in slices wrote, once its template is changed or gone', async () => {
    orgOf(contactsOf(5));
    await send(handler, 'dataops:anonymization-template:save', {
      name: 'mine',
      rules: [
        { fieldPattern: 'Contact.Email', ruleType: 'fake' },
        { fieldPattern: 'Contact.Phone', ruleType: 'mask', config: { maskKeepLast: 2 } },
      ],
    });
    const { id: templateId } = last('dataops:anonymization-template:save:response')?.payload
      .template as { id: string };
    await send(handler, 'dataops:anonymize', {
      orgId: 'org-1',
      templateId,
      objects: ['Contact'],
      snapshot: true,
      slices: true,
    });
    await send(handler, 'dataops:anonymization-template:delete', { templateId });
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });

    await send(verifier, 'dataops:anonymize:verify', {
      orgId: 'org-1',
      backupId: 'req-dataops-anonymize',
    });

    const found = last('dataops:anonymize:verify:response')
      ?.payload as unknown as MaskingVerification;
    expect(found.objects[0]!.fields.map((f) => [f.fieldApiName, f.method])).toEqual([
      ['Email', 'fake'],
      ['Phone', 'mask'],
    ]);
    expect(found.totals).toMatchObject({ kept: 5, verified: 5, valuesLeft: 0 });
  });

  describe('restored after a subject erasure', () => {
    const ORGANIZATION = '00D000000000001AAA';

    let restores = 0;
    /** The page's restore of `snapshotId`, its question answered as `asked` says: a request of its own. */
    async function restore(snapshotId: string, asked: Record<string, unknown> = {}) {
      const payload = { orgId: 'org-1', operationId: snapshotId, fromPage: true, ...asked };
      await handler.handle(
        inboundRequest({
          id: `req-restore-${++restores}`,
          type: 'dataops:rollback',
          timestamp: Date.now(),
          payload,
        } as BaseMessage) as never,
      );
    }

    beforeEach(() => {
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
        alias: 'ORG',
        orgType: 'Sandbox',
        orgId: ORGANIZATION,
      });
    });

    it('refuses to bring back from the recycle bin a person erased since the snapshot, writing nothing, unless its box is ticked', async () => {
      // Run for real: the snapshot a masking kept, restored once the panel
      // had erased one of its contacts, brought that person back from the
      // recycle bin with their values, "Restored Contact (5/5)", exit 0.
      const contacts = contactsOf(3);
      const bin: string[] = [];
      const org = orgOf(contacts, bin);
      const snapshotId = await maskKept();
      const erasedId = String(contacts[0]?.Id);
      bin.push(erasedId);
      await markDataChange(
        ORGANIZATION,
        { kind: 'erased', objects: ['Contact'] },
        { now: new Date(Date.now() + 60_000) },
      );
      const writesBefore = org.update.mock.calls.length;

      await send(handler, 'backup:list', { orgId: 'org-1' });
      const listed = (last('backup:list:result')?.payload.backups as BackupSummary[])[0];
      expect(listed?.erasedSince?.objects).toEqual(['Contact']);

      await restore(snapshotId);

      const refused = last('dataops:error')?.payload;
      expect(refused?.code).toBe('RESTORE_PREDATES_ERASURE');
      expect(String(refused?.message)).toContain(
        "DataOps erased a person's records from ORG (Contact)",
      );
      expect(String(refused?.message)).toContain('Nothing was written.');
      expect(refused?.erasedSince).toMatchObject({ objects: ['Contact'] });
      expect(org.undelete).not.toHaveBeenCalled();
      expect(org.update.mock.calls.length).toBe(writesBefore);
      expect(bin).toEqual([erasedId]);
      expect(last('dataops:rollback:response')).toBeUndefined();
      const entry = new AuditTrailStore(store)
        .list({ orgId: ORGANIZATION })
        .entries.find((e) => e.action === 'backup_restore');
      expect(entry).toMatchObject({
        outcome: 'stopped',
        details: { code: 'RESTORE_PREDATES_ERASURE' },
      });

      await restore(snapshotId, { acceptErased: true });

      expect(org.undelete).toHaveBeenCalledWith([erasedId]);
      expect(bin).toEqual([]);
      expect(last('dataops:rollback:response')?.payload.totalRestored).toBe(3);
    });

    it('takes the box for the list it was ticked under alone: a person erased after that list was read refuses the restore', async () => {
      // The box answered for whatever had been erased by the time the restore
      // was sent: a person erased in between came back too, on a yes said to
      // another list.
      const contacts = contactsOf(3);
      const bin: string[] = [];
      const org = orgOf(contacts, bin);
      const snapshotId = await maskKept();
      const kept = Date.now();
      const erasedAt = (minutes: number): Promise<void> =>
        markDataChange(
          ORGANIZATION,
          { kind: 'erased', objects: ['Contact'] },
          { now: new Date(kept + minutes * 60_000) },
        );
      const shown = async (): Promise<string | undefined> => {
        await send(handler, 'backup:list', { orgId: 'org-1' });
        return (last('backup:list:result')?.payload.backups as BackupSummary[])[0]?.erasedSince?.at;
      };
      bin.push(String(contacts[0]?.Id));
      await erasedAt(1);
      const first = await shown();
      bin.push(String(contacts[1]?.Id));
      await erasedAt(2);
      const writesBefore = org.update.mock.calls.length;

      await restore(snapshotId, { acceptErased: true, erasedShownAt: first, fromPage: true });

      const refused = last('dataops:error')?.payload;
      expect(refused?.code).toBe('RESTORE_PREDATES_ERASURE');
      expect(String(refused?.message)).toContain('after the list you accepted was read');
      expect(refused?.afterList).toBe(true);
      expect(refused?.erasedSince).toMatchObject({
        at: new Date(kept + 2 * 60_000).toISOString(),
      });
      expect(org.undelete).not.toHaveBeenCalled();
      expect(org.update.mock.calls.length).toBe(writesBefore);
      expect(last('dataops:rollback:response')).toBeUndefined();

      // The list read again, and its box ticked: it goes.
      const erased = await shown();
      expect(erased).not.toBe(first);
      await restore(snapshotId, { acceptErased: true, erasedShownAt: erased, fromPage: true });

      expect(bin).toEqual([]);
      expect(last('dataops:rollback:response')?.payload.totalRestored).toBe(3);
    });

    it('restores as before a snapshot taken after the erasure, or one of objects the erasure did not write', async () => {
      orgOf(contactsOf(2));
      await markDataChange(
        ORGANIZATION,
        { kind: 'erased', objects: ['Contact'] },
        { now: new Date(Date.now() - 60_000) },
      );
      await markDataChange(
        ORGANIZATION,
        { kind: 'erased', objects: ['Lead'] },
        { now: new Date(Date.now() + 60_000) },
      );
      const snapshotId = await maskKept();

      await restore(snapshotId);

      expect(last('dataops:error')).toBeUndefined();
      expect(last('dataops:rollback:response')?.payload.totalRestored).toBe(2);
    });
  });
});
