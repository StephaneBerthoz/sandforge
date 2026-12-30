import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditLogEntry, BaseMessage, MaskingVerification } from '@sandforge/shared';

import {
  DataOpsVerifyHandler,
  MASKING_STILL_RUNNING,
  RECORD_NOT_LISTED,
  VERIFICATION_NOT_FOUND,
} from './DataOpsVerifyHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import type { ExternalBrowserAdapter } from '../../adapters/browser/ExternalBrowserAdapter.js';
import type { SaveDialogAdapter } from '../../adapters/fs/SaveDialogAdapter.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { maskingOfSnapshot } from '../../modules/dataops/maskingVerification.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

const ID_1 = '003000000000001AAA';
const ID_2 = '003000000000002AAA';
const ADDRESS = 'jeanne.m@corp-sample.test';

/** The contacts as the masking left them: one address kept in a description. */
const NOW: Record<string, Record<string, unknown>> = {
  [ID_1]: { Id: ID_1, Email: 'avery@example.invalid', Description: `Mail ${ADDRESS}` },
  [ID_2]: { Id: ID_2, Email: 'robin@example.invalid', Description: null },
};

/** A task on the first contact, whose text the masking of the contacts left as it was. */
const TASK_ID = '00T000000000001AAA';
const TASK = { Id: TASK_ID, WhoId: ID_1, Subject: 'Call', Description: `Write to ${ADDRESS}` };

/** The text fields of the objects tied to a contact, as this org describes them. */
const TIED_FIELDS: Record<string, string> = {
  Task: 'Description',
  Event: 'Description',
  Case: 'Description',
  EmailMessage: 'TextBody',
  EmailMessageRelation: 'RelationAddress',
};

/** A connection over the contacts above and their task, every query noted. */
function connection() {
  /** What a read answers: rows by Id, each field as the org gives it. */
  type Answer = { totalSize: number; records: Array<Record<string, unknown>> };
  const query = vi.fn(async (statement: string): Promise<Answer> => {
    const columns = /^SELECT (.+) FROM/.exec(statement)![1]!.split(', ');
    const ids = [...statement.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
    if (!statement.includes(' FROM Contact ')) {
      const tasks = statement.includes(' FROM Task ') && ids.includes(ID_1) ? [TASK] : [];
      return { totalSize: tasks.length, records: tasks };
    }
    const records = ids.map((id) =>
      Object.fromEntries(columns.map((c) => [c, NOW[id]?.[c] ?? null])),
    );
    return { totalSize: records.length, records };
  });
  return {
    query,
    describe: vi.fn(async (name: string) => ({
      name,
      fields: TIED_FIELDS[name]
        ? [{ name: TIED_FIELDS[name], type: 'textarea' }]
        : [
            { name: 'Id', type: 'id' },
            { name: 'Email', type: 'email' },
            { name: 'Description', type: 'textarea' },
          ],
    })),
    limitInfo: {},
  };
}

describe('DataOpsVerifyHandler', () => {
  let dir: string;
  let deps: HandlerDeps;
  let save: ReturnType<typeof vi.fn>;
  let handler: DataOpsVerifyHandler;
  let conn: ReturnType<typeof connection>;
  let running: string | undefined;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'verify-'));
    const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
    configStore.initialize();
    let id = 0;
    running = undefined;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      orgManager: { getOrg: vi.fn(() => ({ orgType: 'Sandbox', alias: 'UAT' })) },
      orgRegistry: {},
      configStore,
      nextId: () => String(++id),
      infraServices: {
        backgroundRegistry: {
          get: (operationId: string) =>
            operationId === running ? { status: 'running' } : undefined,
        },
      },
    } as unknown as HandlerDeps;
    conn = connection();
    vi.mocked(getJsforceConnection).mockReset();
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    save = vi.fn(async (name: string) => ({ status: 'saved', path: join(dir, name) }));
    handler = new DataOpsVerifyHandler(deps, { save } as unknown as SaveDialogAdapter);
    const store = new BackupRecordStore(nodeBackupFiles(dir));
    handler.setBackupRecordStore(store);
    // The snapshot a masking run took of Email before it wrote.
    await store.begin('run-1-snapshot', 'Contact');
    await store.append('run-1-snapshot', 'Contact', [
      { attributes: { type: 'Contact' }, Id: ID_1, Email: ADDRESS },
      { attributes: { type: 'Contact' }, Id: ID_2, Email: 'p.okafor@corp-sample.test' },
    ]);
    configStore.set('backup:run-1-snapshot', {
      operationId: 'run-1-snapshot',
      orgId: 'UAT',
      timestamp: '2026-12-01T10:00:00.000Z',
      totalRecords: 2,
      objects: [{ objectApiName: 'Contact', recordCount: 2 }],
      masking: maskingOfSnapshot('run-1', { id: 'tpl-gdpr-standard', name: 'GDPR Standard' }, [
        { objectApiName: 'Contact', fieldApiName: 'Email', method: 'fake', config: {} },
      ]),
    });
    configStore.set('backup:by-hand', {
      operationId: 'by-hand',
      orgId: 'UAT',
      objects: [{ objectApiName: 'Contact', recordCount: 2 }],
    });
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const posted = (): Array<BaseMessage & { payload?: Record<string, unknown> }> =>
    vi.mocked(deps.broker.postToWebview).mock.calls.map((c) => c[0] as BaseMessage);
  const answer = <T>(type: string): T =>
    posted()
      .filter((m) => m.type === type)
      .at(-1)?.payload as T;
  const send = (type: string, payload: Record<string, unknown>) =>
    handler.handle(inboundRequest({ id: `req-${type}`, type, timestamp: Date.now(), payload }));

  it('verifies a masking run’s snapshot and answers what it found, by object and field', async () => {
    await send('dataops:anonymize:verify', { orgId: 'UAT', backupId: 'run-1-snapshot' });

    const found = answer<MaskingVerification>('dataops:anonymize:verify:response');
    expect(found).toMatchObject({
      backupId: 'run-1-snapshot',
      from: 'snapshot',
      org: { name: 'UAT', type: 'Sandbox' },
      template: { id: 'tpl-gdpr-standard', name: 'GDPR Standard' },
      verdict: 'left',
      totals: { kept: 2, verified: 2, valuesLeft: 0, foundElsewhere: 1 },
    });
    expect(found.objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'Description', as: 'email', records: 1, ids: [ID_1] },
    ]);
    // Reads only: a describe, then the records by Id; then those tied to them.
    const read = conn.query.mock.calls.map((c) => c[0]);
    expect(read[0]).toBe(
      `SELECT Id, Email, Description FROM Contact WHERE Id IN ('${ID_1}', '${ID_2}')`,
    );
    expect(read.slice(1).every((soql) => soql.startsWith('SELECT Id, '))).toBe(true);
  });

  it('finds the address left in a task of the contact masked, and opens that task', async () => {
    await send('dataops:anonymize:verify', { orgId: 'UAT', backupId: 'run-1-snapshot' });

    const found = answer<MaskingVerification>('dataops:anonymize:verify:response');
    expect(found.tied).toEqual([
      {
        objectApiName: 'Task',
        read: 1,
        holding: 1,
        fields: [{ fieldApiName: 'Description', as: 'email', records: 1, ids: [TASK_ID] }],
      },
    ]);
    const [entry] = new AuditTrailStore(deps.configStore).list().entries as AuditLogEntry[];
    expect(entry?.details).toMatchObject({ tiedHolding: 1 });

    const { verificationId } = found;
    await send('dataops:anonymize:verify:open', { verificationId, recordId: TASK_ID });
    // Listed: what stops it is the org of this test, which has no address.
    expect(answer<{ message: string }>('dataops:error').message).not.toContain('is not one');
  });

  it('counts the lines of field history the masking left, and attests them', async () => {
    conn.describe.mockResolvedValue({
      name: 'Contact',
      fields: [
        { name: 'Id', type: 'id' },
        { name: 'Email', type: 'email' },
        { name: 'Description', type: 'textarea' },
      ],
      childRelationships: [
        { childSObject: 'ContactHistory', field: 'ContactId', relationshipName: 'Histories' },
      ],
    } as never);
    conn.query.mockImplementation(async (statement: string) =>
      !statement.includes(' FROM Contact ')
        ? { totalSize: statement.includes(' FROM ContactHistory ') ? 2 : 0, records: [] }
        : {
            totalSize: 2,
            records: [ID_1, ID_2].map((id) => ({
              Id: id,
              Email: NOW[id]!.Email,
              Description: NOW[id]!.Description,
            })),
          },
    );

    await send('dataops:anonymize:verify', { orgId: 'UAT', backupId: 'run-1-snapshot' });

    const found = answer<MaskingVerification>('dataops:anonymize:verify:response');
    expect(found.history).toEqual([
      { objectApiName: 'Contact', historyObject: 'ContactHistory', left: 2 },
    ]);
    expect(conn.query.mock.calls.map((c) => c[0])).toContain(
      "SELECT COUNT() FROM ContactHistory WHERE Field IN ('Email') AND ContactId IN " +
        `('${ID_1}', '${ID_2}')`,
    );
    const [entry] = new AuditTrailStore(deps.configStore).list().entries as AuditLogEntry[];
    expect(entry?.details).toMatchObject({ historyLeft: 2 });
  });

  it('counts the posts of the feed that still say a masked value, in the answer and in the audit trail', async () => {
    conn.describe.mockResolvedValue({
      name: 'Contact',
      feedEnabled: true,
      fields: [
        { name: 'Id', type: 'id' },
        { name: 'Email', type: 'email' },
      ],
      childRelationships: [
        { childSObject: 'ContactFeed', field: 'ParentId', relationshipName: 'Feeds' },
      ],
    } as never);
    conn.query.mockImplementation(async (statement: string) =>
      statement.includes('FROM FeedItem')
        ? {
            ...{ totalSize: 1, done: true },
            records: [
              {
                ...{ Id: '0D5000000000001AAA', CommentCount: 0 },
                FeedTrackedChanges: {
                  done: true,
                  records: [
                    { FieldName: 'Contact.Email', OldValue: 'a@b.test', NewValue: 'c@d.test' },
                  ],
                },
              },
            ],
          }
        : {
            totalSize: 2,
            records: [ID_1, ID_2].map((id) => ({ Id: id, Email: NOW[id]!.Email })),
          },
    );

    await send('dataops:anonymize:verify', { orgId: 'UAT', backupId: 'run-1-snapshot' });

    const found = answer<MaskingVerification>('dataops:anonymize:verify:response');
    expect(found.history).toContainEqual({
      ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true, left: 1 },
    });
    expect(found.verdict).toBe('left');
    const [entry] = new AuditTrailStore(deps.configStore).list().entries as AuditLogEntry[];
    expect(entry?.details).toMatchObject({ feedLeft: 1 });
    expect(JSON.stringify(entry)).not.toContain('a@b.test');
  });

  it('records the verification in the audit trail, counts and names alone', async () => {
    await send('dataops:anonymize:verify', { orgId: 'UAT', backupId: 'run-1-snapshot' });

    const [entry] = new AuditTrailStore(deps.configStore).list().entries as AuditLogEntry[];
    expect(entry).toMatchObject({
      action: 'masking_verify',
      module: 'dataops',
      outcome: 'failure',
      details: {
        backup: 'run-1-snapshot',
        template: 'GDPR Standard',
        verified: 2,
        valuesLeft: 0,
        foundElsewhere: 1,
        // A describe and a read of the contacts, and of each object tied to one.
        requests: 12,
      },
    });
    expect(JSON.stringify(entry)).not.toContain('corp-sample');
    expect(JSON.stringify(entry)).not.toContain(ID_1);
  });

  it('refuses a backup no masking kept, on the error channel, and reads nothing', async () => {
    await send('dataops:anonymize:verify', { orgId: 'UAT', backupId: 'by-hand' });

    expect(answer<{ code: string; message: string }>('dataops:error')).toMatchObject({
      code: 'MASKING_NOT_VERIFIABLE',
    });
    expect(getJsforceConnection).not.toHaveBeenCalled();
  });

  it('refuses a masking run still under way', async () => {
    running = 'run-1';

    await send('dataops:anonymize:verify', { orgId: 'UAT', backupId: 'run-1-snapshot' });

    expect(answer<{ code: string }>('dataops:error')).toMatchObject({
      code: MASKING_STILL_RUNNING,
    });
    expect(conn.query).not.toHaveBeenCalled();
  });

  it('refuses a request whose bound is no number of requests', async () => {
    await send('dataops:anonymize:verify', {
      orgId: 'UAT',
      backupId: 'run-1-snapshot',
      maxRequests: 0,
    });

    expect(answer<{ code: string }>('dataops:error')).toMatchObject({ code: 'INVALID_PAYLOAD' });
  });

  it('saves the attestation of a verification it made, in JSON, with its SHA-256', async () => {
    await send('dataops:anonymize:verify', { orgId: 'UAT', backupId: 'run-1-snapshot' });
    const { verificationId } = answer<MaskingVerification>('dataops:anonymize:verify:response');

    await send('dataops:anonymize:verify:export', { verificationId, format: 'json' });

    const [name, text, extensions] = save.mock.calls[0]!;
    expect(name).toMatch(/^sandforge-masking-attestation-\d{4}-\d{2}-\d{2}\.json$/);
    expect(extensions).toEqual(['json']);
    expect(String(text)).not.toContain(ID_1);
    expect(String(text)).not.toContain(ADDRESS);
    const saved = answer<{ sha256: string; saved: { status: string } }>(
      'dataops:anonymize:verify:export:response',
    );
    expect(saved.saved.status).toBe('saved');
    expect(saved.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('saves the attestation in Markdown, quoting the SHA-256 of its JSON', async () => {
    await send('dataops:anonymize:verify', { orgId: 'UAT', backupId: 'run-1-snapshot' });
    const { verificationId } = answer<MaskingVerification>('dataops:anonymize:verify:response');

    await send('dataops:anonymize:verify:export', { verificationId, format: 'markdown' });

    const [name, text] = save.mock.calls[0]!;
    expect(String(name)).toMatch(/\.md$/);
    const { sha256 } = answer<{ sha256: string }>('dataops:anonymize:verify:export:response');
    expect(String(text)).toContain(sha256);
  });

  it('refuses the attestation of a verification it does not hold', async () => {
    await send('dataops:anonymize:verify:export', { verificationId: 'unknown', format: 'json' });

    expect(answer<{ code: string }>('dataops:error')).toMatchObject({
      code: VERIFICATION_NOT_FOUND,
    });
    expect(save).not.toHaveBeenCalled();
  });

  describe('opening a record it listed', () => {
    let open: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      open = vi.fn(async () => ({ status: 'opened' }));
      handler = new DataOpsVerifyHandler(
        deps,
        { save } as unknown as SaveDialogAdapter,
        { open } as unknown as ExternalBrowserAdapter,
      );
      handler.setBackupRecordStore(new BackupRecordStore(nodeBackupFiles(dir)));
      vi.mocked(deps.orgManager.getOrg).mockReturnValue({
        orgType: 'Sandbox',
        alias: 'UAT',
        instanceUrl: 'https://example.my.salesforce.com',
      } as never);
    });

    /** Verify the masking, and the id of the verification the page holds. */
    async function verified(): Promise<string> {
      await send('dataops:anonymize:verify', { orgId: 'UAT', backupId: 'run-1-snapshot' });
      return answer<MaskingVerification>('dataops:anonymize:verify:response').verificationId;
    }

    it('opens the page of a record it found a value on, in the org it read, by the Id written either way', async () => {
      const verificationId = await verified();

      await send('dataops:anonymize:verify:open', { verificationId, recordId: ID_1 });
      await send('dataops:anonymize:verify:open', {
        verificationId,
        recordId: ID_1.slice(0, 15),
      });

      expect(open.mock.calls.map(([url]) => url)).toEqual([
        `https://example.my.salesforce.com/lightning/r/Contact/${ID_1}/view`,
        `https://example.my.salesforce.com/lightning/r/Contact/${ID_1}/view`,
      ]);
      expect(answer('dataops:anonymize:verify:open:response')).toEqual({ status: 'opened' });
    });

    it('holds a clone’s verification another handler made, its attestation saved and its copies opened', async () => {
      const verification: MaskingVerification = {
        verificationId: 'forge-verify-values-1',
        backupId: 'forge-run-1',
        from: 'clone',
        org: { name: 'UAT', type: 'Sandbox' },
        source: { name: 'Production copy' },
        rules: [{ objectApiName: 'Contact', fieldApiName: 'Email' }],
        objects: [
          {
            objectApiName: 'Contact',
            kept: 1,
            verified: 1,
            gone: 0,
            notRead: 0,
            fields: [{ fieldApiName: 'Email', compared: 1, left: 0, asItsRuleWrites: 0 }],
            elsewhere: [],
            textFields: 3,
            reachable: [{ fieldApiName: 'Phone', as: 'phone', records: 1, ids: [ID_2] }],
            toReadAgain: [{ fieldApiName: 'Title', as: 'sender', records: 1, ids: [ID_1] }],
          },
        ],
        totals: {
          kept: 1,
          verified: 1,
          valuesLeft: 0,
          foundElsewhere: 0,
          gone: 0,
          notRead: 0,
          notKept: 0,
          historyLeft: 0,
          reachable: 1,
        },
        reads: { requests: 4, maxRequests: 1000, stoppedAtBound: false, durationMs: 10 },
        verdict: 'left',
        verifiedAt: '2026-12-02T08:00:00.000Z',
        history: null,
      };

      handler.keep(verification, 'UAT');
      await send('dataops:anonymize:verify:open', {
        verificationId: verification.verificationId,
        recordId: ID_2,
      });
      await send('dataops:anonymize:verify:open', {
        verificationId: verification.verificationId,
        recordId: ID_1,
      });
      await send('dataops:anonymize:verify:export', {
        verificationId: verification.verificationId,
        format: 'markdown',
      });

      expect(open.mock.calls.map(([url]) => url)).toEqual([
        `https://example.my.salesforce.com/lightning/r/Contact/${ID_2}/view`,
        `https://example.my.salesforce.com/lightning/r/Contact/${ID_1}/view`,
      ]);
      const [, text] = save.mock.calls[0]!;
      expect(String(text)).toContain('- Copied from: Production copy');
      expect(String(text)).not.toContain(ID_2);
    });

    it('refuses a record the verification did not list, opening nothing', async () => {
      const verificationId = await verified();

      await send('dataops:anonymize:verify:open', { verificationId, recordId: ID_2 });

      expect(answer<{ code: string }>('dataops:error')).toMatchObject({
        code: RECORD_NOT_LISTED,
      });
      expect(open).not.toHaveBeenCalled();
    });

    it('refuses a verification it does not hold, and an org with no address over HTTPS', async () => {
      await send('dataops:anonymize:verify:open', { verificationId: 'unknown', recordId: ID_1 });
      expect(answer<{ code: string }>('dataops:error')).toMatchObject({
        code: VERIFICATION_NOT_FOUND,
      });

      const verificationId = await verified();
      vi.mocked(deps.orgManager.getOrg).mockReturnValue({
        orgType: 'Sandbox',
        alias: 'UAT',
        instanceUrl: 'http://example.my.salesforce.com',
      } as never);
      await send('dataops:anonymize:verify:open', { verificationId, recordId: ID_1 });
      expect(answer<{ code: string }>('dataops:error')).toMatchObject({
        code: 'INVALID_INSTANCE_URL',
      });
      expect(open).not.toHaveBeenCalled();
    });

    it('takes no address from the page', async () => {
      const verificationId = await verified();

      await send('dataops:anonymize:verify:open', {
        verificationId,
        recordId: ID_1,
        url: 'https://elsewhere.test/',
      });

      expect(answer<{ code: string }>('dataops:error')).toMatchObject({ code: 'INVALID_PAYLOAD' });
      expect(open).not.toHaveBeenCalled();
    });
  });

  it('leaves other messages to other handlers', async () => {
    expect(await send('dataops:anonymize', { orgId: 'UAT', templateId: 'x' })).toBe(false);
  });
});
