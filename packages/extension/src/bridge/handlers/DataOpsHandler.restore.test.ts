import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { BaseMessage } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { SENT_TWICE, SENT_TWICE_MESSAGE } from './sentTwice.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import {
  CHANGED_SINCE_REFUSAL,
  type WriteCondition,
} from '../../core/common/updateUnlessChanged.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { conditionSent } from '../../test/memoryRemovalOrg.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import {
  MaskingCheckpointStore,
  unconfirmedRowOf,
} from '../../modules/dataops/MaskingCheckpointStore.js';
import { RUN_FORGOTTEN } from '../../modules/dataops/restoredRuns.js';
import { BackupSetStore } from '../../modules/dataops/slices/backupSet.js';
import { writeRefusal } from '../../test/realDescribes.js';
import { CallsOut, callsOutIn } from '../../modules/sync/callsOut.js';
import { nodeSyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import { writtenEarlier } from '../../test/writtenBy.js';
import { CLOSED_TO_ALL, describedAccess, type AccessDescribe } from '../../test/closedFields.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * A backup of every field put back over records changed or deleted since,
 * against an org that answers a write as Salesforce does: a field its describe
 * does not let a user change refuses the row whole, a deleted record comes
 * back with its parent, a file's content is read as the address it is at.
 */

type Row = Record<string, unknown> & { Id: string };

type Field = AccessDescribe;

/** Fields of a standard object, as a real org describes them. */
const fieldsOf = (objectApiName: string, names: readonly string[]): Field[] =>
  describedAccess(objectApiName, names);

/** An object of the org: its fields, and the rows it holds, live or in the recycle bin. */
class RestoreObject {
  readonly bin: Row[] = [];
  constructor(
    readonly name: string,
    readonly fields: Field[],
    readonly rows: Row[],
    /** The lookup whose parent takes the row along to the bin, and back. */
    readonly parent?: { field: string; object: string },
  ) {}
}

/** An org of a few objects: see the comment at the head of the file. */
class RestoreOrg {
  readonly sent: Array<{ object: string; rows: Row[] }> = [];
  readonly statements: string[] = [];
  /** The object of each record an undelete brought back by its own Id, in order. */
  readonly undeleted: string[] = [];
  /** Called once an undelete is answered: what a test stops the restore from. */
  afterUndelete: () => void = () => undefined;
  /** What the org refuses every row of a write for, when it does. */
  refuses?: string;
  /** What the org refuses a row for, as it would hold it once written, when it does. */
  refusesHeld: (object: string, row: Row) => string | undefined = () => undefined;
  /** Whether a row is answered as someone having changed it while its call waited to go again. */
  changedMeanwhile?: (id: unknown) => boolean;
  /** What the org's automation sets on a row it saved, once it answered success. */
  automation: (row: Row) => void = () => undefined;
  /** Set, a write reaches the org and is never answered: told what has the org run it. */
  held?: (runs: () => void) => void;
  /** Set, a write is never answered: the connection is gone. An error: the org answers it to the call. */
  down: boolean | Error = false;
  /** Set, the org refuses to be asked what its recycle bin holds. */
  binUnread = false;
  /** The object whose rows the org refuses to read, when there is one. */
  unreadObject?: string;
  /** Called once a write is saved: what the org's automation sets again. */
  afterWrite: () => void = () => undefined;
  /** Whether the user lacks View Encrypted Data, and reads every encrypted field masked. */
  readsMasked = false;
  /** The code the org refuses the read of a Bulk API job with. */
  jobRefused = 'NOT_FOUND';

  /** Each record in the bin that went there with its parent, and that parent. */
  private readonly wentWith = new Map<string, string>();

  constructor(readonly objects: RestoreObject[]) {
    vi.mocked(getJsforceConnection).mockResolvedValue(this.connection as never);
  }

  object(name: string): RestoreObject {
    const found = this.objects.find((o) => o.name === name);
    if (!found) throw new Error(`${name} is not in the org.`);
    return found;
  }

  /** Delete a record, and what goes along with it, `along` told by the record it went with. */
  delete(object: string, id: string, along?: string): void {
    const of = this.object(object);
    const at = of.rows.findIndex((row) => row.Id === id);
    if (at >= 0) of.bin.push(...of.rows.splice(at, 1));
    if (along !== undefined) this.wentWith.set(id, along);
    for (const child of this.objects) {
      if (child.parent?.object !== object) continue;
      const field = child.parent.field;
      for (const row of [...child.rows]) if (row[field] === id) this.delete(child.name, row.Id, id);
    }
  }

  private undelete(id: string): { success: boolean; id: string } {
    const object = this.objects.find((o) => o.bin.some((row) => row.Id === id));
    // Deleted with its parent, a record comes back with it alone.
    if (!object || this.wentWith.has(id)) return { success: false, id };
    this.undeleted.push(object.name);
    this.bringBack(id);
    return { success: true, id };
  }

  private bringBack(id: string): void {
    for (const object of this.objects) {
      const at = object.bin.findIndex((row) => row.Id === id);
      if (at >= 0) object.rows.push(...object.bin.splice(at, 1));
    }
    for (const [child, parent] of [...this.wentWith]) {
      if (parent !== id) continue;
      this.wentWith.delete(child);
      this.bringBack(child);
    }
  }

  private async query(soql: string, options?: { scanAll?: boolean }) {
    this.statements.push(soql);
    if (soql.includes(' FROM Organization')) {
      return { records: [{ Id: '00D000000000001AAA' }], done: true, totalSize: 1 };
    }
    if (soql.includes(' FROM UserPermissionAccess')) {
      const records = [{ PermissionsViewEncryptedData: !this.readsMasked }];
      return { records, done: true, totalSize: 1 };
    }
    const of = this.objects.find((o) => new RegExp(` FROM ${o.name}\\b`).test(soql));
    if (!of) return { records: [], done: true, totalSize: 0 };
    if (of.name === this.unreadObject) throw new Error('QUERY_TIMEOUT');
    const all = options?.scanAll === true;
    const inBin = /\bIsDeleted = true\b/.test(soql);
    if (inBin && this.binUnread) throw new Error('REQUEST_LIMIT_EXCEEDED');
    let kept = inBin ? (all ? of.bin : []) : of.rows.filter((r) => all || r.IsArchived !== true);
    if (all && !inBin && !/\bIsDeleted = false\b/.test(soql)) kept = [...kept, ...of.bin];
    if (/\bIsArchived = true\b/.test(soql)) kept = kept.filter((r) => r.IsArchived === true);
    const after = /\bId > '(\w+)'/.exec(soql)?.[1];
    const ids = /\bId IN \(([^)]*)\)/.exec(soql)?.[1]?.replace(/['\s]/g, '').split(',');
    kept = kept.filter((r) => (!after || r.Id > after) && (!ids || ids.includes(r.Id)));
    for (const [, field, values] of soql.matchAll(/\b(\w+2Id) (?:= |IN \()((?:'\w+'(?:, )?)+)/g)) {
      kept = kept.filter((r) => values.includes(`'${String(r[field])}'`));
    }
    if (soql.startsWith('SELECT COUNT()'))
      return { records: [], done: true, totalSize: kept.length };
    kept = kept.slice(0, Number(/\bLIMIT (\d+)/.exec(soql)?.[1] ?? kept.length));
    const fields = (/^SELECT (.+?) FROM /.exec(soql)?.[1] ?? '').split(',').map((f) => f.trim());
    const unknown = fields.find((name) => this.lacks(of, name));
    if (unknown)
      throw new Error(`INVALID_FIELD: No such column '${unknown}' on entity '${of.name}'`);
    return {
      records: kept.map((row) => ({
        attributes: { type: of.name },
        ...Object.fromEntries(fields.map((field) => [field, this.readAs(of, field, row[field])])),
      })),
      done: true,
      totalSize: kept.length,
    };
  }

  /** Whether the org has no such custom field, or hides it from the user. */
  private lacks(of: RestoreObject, name: string): boolean {
    return name.endsWith('__c') && !of.fields.some((field) => field.name === name);
  }

  /** A field's value as the user reads it: an encrypted one masked but for its end. */
  private readAs(of: RestoreObject, field: string, value: unknown): unknown {
    const encrypted = of.fields.some((f) => f.name === field && f.type === 'encryptedstring');
    return encrypted && this.readsMasked && typeof value === 'string'
      ? `XXXXX${value.slice(-4)}`
      : (value ?? null);
  }

  /** The org's refusal of a row that sets a custom field its user may not write, or it does not have. */
  private closedRefusal(of: RestoreObject, sent: Row) {
    const custom = Object.keys(sent).filter((name) => name.endsWith('__c'));
    const unknown = custom.find((name) => this.lacks(of, name));
    if (unknown) {
      return { errorCode: 'INVALID_FIELD', message: `No such column '${unknown}' on ${of.name}` };
    }
    const closed = custom.filter((name) => !of.fields.find((f) => f.name === name)?.updateable);
    if (closed.length === 0) return undefined;
    const message = `Unable to create/update fields: ${closed.join(', ')}. Please check the security settings of this field and verify that it is read/write for your profile or permission set.`;
    return { errorCode: 'INVALID_FIELD_FOR_INSERT_UPDATE', message };
  }

  private async write(of: RestoreObject, batch: Row[], condition?: WriteCondition) {
    if (this.down) throw this.down === true ? new Error('ECONNRESET') : this.down;
    if (this.held) {
      const { held } = this;
      return new Promise<never>(() => held(() => void this.saved(of, batch, condition)));
    }
    return this.saved(of, batch, condition);
  }

  private saved(of: RestoreObject, batch: Row[], condition?: WriteCondition) {
    this.sent.push({ object: of.name, rows: batch.map((row) => ({ ...row })) });
    const answers = batch.map((sent) => {
      if (this.refuses !== undefined) {
        const refusal = { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: this.refuses };
        return { success: false, errors: [refusal] };
      }
      if (this.changedMeanwhile?.(sent.Id)) {
        const message = 'This record was changed in the org before its call could go again.';
        return { success: false, errors: [{ statusCode: 'CHANGED_SINCE_SENT', message }] };
      }
      const refused = writeRefusal(of.name, 'update', sent) ?? this.closedRefusal(of, sent);
      if (refused) {
        return {
          success: false,
          errors: [{ statusCode: refused.errorCode, message: refused.message }],
        };
      }
      const row = of.rows.find((r) => r.Id === sent.Id);
      if (!row) {
        const message = 'entity is deleted';
        return { success: false, errors: [{ statusCode: 'ENTITY_IS_DELETED', message }] };
      }
      if (condition && Date.parse(String(row.LastModifiedDate)) > condition.unmodifiedSince) {
        return { success: false, errors: [{ ...CHANGED_SINCE_REFUSAL }] };
      }
      const why = this.refusesHeld(of.name, { ...row, ...sent });
      if (why !== undefined) {
        const statusCode = 'FIELD_INTEGRITY_EXCEPTION';
        return { success: false, errors: [{ statusCode, message: why, fields: [] }] };
      }
      Object.assign(row, sent);
      this.automation(row);
      return { success: true, id: sent.Id };
    });
    this.afterWrite();
    return answers;
  }

  get connection(): Record<string, unknown> {
    return {
      query: (soql: string, options?: { scanAll?: boolean }) => this.query(soql, options),
      describe: async (name: string) => ({
        name,
        label: name,
        createable: true,
        updateable: true,
        deletable: true,
        queryable: true,
        fields: this.object(name).fields.map((field) => {
          const parent = this.object(name).parent;
          return field.name === parent?.field ? { ...field, referenceTo: [parent.object] } : field;
        }),
        recordTypeInfos: [],
        childRelationships: [],
      }),
      describeGlobal: async () => ({
        sobjects: this.objects.map(({ name }) => ({ name, queryable: true, deletable: true })),
      }),
      bulk2: {
        job: () => ({
          check: async () => {
            throw Object.assign(new Error('no read'), { errorCode: this.jobRefused });
          },
        }),
      },
      sobject: (name: string) => ({
        upsert: (batch: Row[]) => this.write(this.object(name), batch),
        update: (batch: Row[], options?: { headers?: Record<string, string> }) =>
          this.write(this.object(name), batch, conditionSent(options)),
      }),
      soap: {
        getServerTimestamp: async () => ({ timestamp: new Date().toISOString() }),
        undelete: async (ids: string[]) => {
          const answers = ids.map((id) => this.undelete(id));
          this.afterUndelete();
          return answers;
        },
      },
    };
  }
}

type Posted = BaseMessage & { payload: Record<string, unknown> };

describe('DataOpsHandler — a backup of every field put back', () => {
  let deps: HandlerDeps;
  let handler: DataOpsHandler;
  let dir: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
    configStore.initialize();
    dir = await mkdtemp(join(tmpdir(), 'sandforge-restore-'));
    let ids = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn(() => ({ alias: 'ORG', orgType: 'Sandbox' })) },
      orgRegistry: {},
      configStore,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      services: { getSandforgeSetting: (_key: string, fallback: unknown) => fallback },
      infraServices: {
        productionGuard: new ProductionGuard({ requestConfirmation: vi.fn(async () => false) }),
        backgroundRegistry: new BackgroundOperationRegistry(),
      },
      nextId: () => String(++ids),
    } as unknown as HandlerDeps;
    openHandler();
  });

  afterEach(() => rm(dir, { recursive: true, force: true }));

  /** The handler of a window: of the next one, called again. */
  function openHandler(): void {
    handler = new DataOpsHandler(deps);
    handler.setBackupRecordStore(new BackupRecordStore(nodeBackupFiles(dir)));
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
    });
  }

  async function send(type: string, payload: Record<string, unknown>, id: string): Promise<void> {
    await handler.handle(
      inboundRequest({
        id,
        type,
        timestamp: Date.now(),
        payload: { orgId: 'org-1', ...payload },
      } as BaseMessage),
    );
  }

  function allOf(type: string): Array<Record<string, unknown> | undefined> {
    return vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map((call) => call[0] as Posted)
      .filter((message) => message.type === type)
      .map((message) => message.payload);
  }

  function last(type: string): Record<string, unknown> | undefined {
    return allOf(type).at(-1);
  }

  function logged(): string {
    return vi.mocked(deps.log).mock.calls.flat().join('\n');
  }

  describe('the fields Salesforce takes on a new record alone', () => {
    it.each([
      ['Lead', 'LastName', { IsConverted: false }],
      ['Opportunity', 'Name', { ContactId: null }],
      ['Task', 'Subject', { IsRecurrence: false, TaskSubtype: 'Task' }],
      ['Event', 'Subject', { IsRecurrence: false, EventSubtype: 'Event' }],
      [
        'OpportunityLineItem',
        'Description',
        {
          OpportunityId: '006000000000001AAA',
          PricebookEntryId: '01u000000000001AAA',
          Product2Id: '01t000000000001AAA',
        },
      ],
      [
        'CampaignMember',
        'Status',
        { CampaignId: '701000000000001AAA', ContactId: '003000000000001AAA', LeadId: null },
      ],
      ['Account', 'Name', { Phone: '1' }],
    ] as Array<[string, string, Record<string, unknown>]>)(
      'puts a %s changed since the backup back without them',
      async (object, field, others) => {
        const row: Row = { Id: '0AA000000000001AAA', [field]: 'as backed up', ...others };
        const fields = fieldsOf(object, ['Id', field, ...Object.keys(others)]);
        new RestoreOrg([new RestoreObject(object, fields, [row])]);
        await send('backup:execute', { objects: [object] }, 'bk-1');
        row[field] = 'changed since';

        await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

        expect(last('dataops:rollback:response')).toMatchObject({
          status: 'success',
          totalRestored: 1,
          errors: [],
        });
        expect(row).toMatchObject({ [field]: 'as backed up', ...others });
        const createOnly = fields.filter((f) => f.createable && !f.updateable).map((f) => f.name);
        for (const name of createOnly) {
          expect(logged()).toMatch(new RegExp(`only on a new record.*\\b${name}\\b`));
        }
      },
    );
  });

  describe("the fields the user may not write, Salesforce's own or closed to them", () => {
    const ID = '0AA000000000001AAA';
    /** A value a field of the type may hold. */
    const VALUES: Record<string, unknown> = {
      boolean: false,
      int: 3,
      double: 3,
      currency: 300,
      percent: 10,
      date: '2026-01-31',
      datetime: '2026-01-31T10:00:00.000+0000',
    };
    /** A record holding a value in each field of a standard object, and that object. */
    function everyFieldOf(object: string, more: Field[] = []): { of: RestoreObject; row: Row } {
      const fields = [...describedAccess(object), ...more];
      const row: Row = Object.assign(
        Object.fromEntries(fields.map(({ name, type }) => [name, VALUES[type] ?? `${name} v`])),
        { Id: ID },
      );
      return { of: new RestoreObject(object, fields, [row]), row };
    }
    const custom = (name: string, writable: boolean): Field => ({
      name,
      type: 'string',
      createable: writable,
      updateable: writable,
      permissionable: true,
    });
    const answer = () => last('dataops:rollback:response');
    const restore = (id = 'rb-1', operationId = 'bk-1') =>
      send('dataops:rollback', { operationId }, id);

    it.each([
      ['Case', 'Subject'],
      ['Opportunity', 'Name'],
      ['Campaign', 'Name'],
      ['Order', 'Description'],
      ['Contract', 'Description'],
      ['Asset', 'Name'],
      ['Quote', 'Name'],
      ['Entitlement', 'Name'],
    ])(
      'do not keep a %s of a backup of every field from going back, and are not named when they hold its values',
      async (object, field) => {
        const { of, row } = everyFieldOf(object);
        const org = new RestoreOrg([of]);
        await send('backup:execute', { objects: [object] }, 'bk-1');
        // Said as it is taken, and kept with it, before the day it is needed.
        const [taken] = last('dataops:backup:response')?.objects as Array<{
          notWritable: string[];
        }>;
        expect([...taken.notWritable].sort()).toEqual([...CLOSED_TO_ALL[object]].sort());
        const before = { ...row };
        row[field] = 'changed since';

        await restore();

        expect(last('dataops:error')).toBeUndefined();
        expect(answer()).toMatchObject({ status: 'success', totalRestored: 1, totalFailed: 0 });
        expect(answer()).not.toHaveProperty('valuesRefused');
        expect(row).toEqual(before);
        const sent = Object.keys(org.sent[0].rows[0]);
        for (const name of CLOSED_TO_ALL[object]) {
          expect(sent).not.toContain(name);
          expect(logged()).toMatch(new RegExp(`may not write.*\\b${name}\\b`));
        }
      },
    );

    it('are named with the records that hold another value once the rest is back, and the restore is partial', async () => {
      const { of, row } = everyFieldOf('Case');
      const org = new RestoreOrg([of]);
      const other: Row = { ...row, Id: '0AA000000000002AAA' };
      of.rows.push(other);
      await send('backup:execute', { objects: ['Case'] }, 'bk-1');
      const closedAgain = '2026-02-28T10:00:00.000+0000';
      Object.assign(row, { Subject: 'changed since', ClosedDate: closedAgain });

      await restore();

      expect(row).toMatchObject({ Subject: 'Subject v', ClosedDate: closedAgain });
      expect(answer()).toMatchObject({
        status: 'partial',
        totalRestored: 1,
        totalUnchanged: 1,
        totalFailed: 0,
        valuesRefused: {
          total: 1,
          fields: [
            {
              objectApiName: 'Case',
              field: 'ClosedDate',
              leftOut: 'notWritable',
              count: 1,
              ids: [ID],
              reason: expect.stringContaining('Salesforce sets it itself, or that user has no'),
            },
          ],
        },
      });
      expect(answer()?.message).toContain(
        `Rollback partial: 1 records restored; 1 keep what the org holds in a field this restore ` +
          `does not write — Case.ClosedDate: ${ID} (the user`,
      );
      expect(answer()?.message).toContain(
        "; 1 already held the backup's values in every field this restore writes and were not written",
      );
      expect(answer()?.message).not.toContain('2026-02-28');
      expect(last('notification')).toMatchObject({ level: 'warning' });
      expect(org.sent.flatMap((call) => call.rows.map((sent) => sent.Id))).toEqual([ID]);
    });

    it('are named, and nothing said written, when they alone differ from the backup', async () => {
      const { of, row } = everyFieldOf('Case');
      const org = new RestoreOrg([of]);
      await send('backup:execute', { objects: ['Case'] }, 'bk-1');
      row.ClosedDate = '2026-02-28T10:00:00.000+0000';

      await restore();

      expect(org.sent).toEqual([]);
      expect(answer()).toMatchObject({ status: 'partial', totalRestored: 0, totalUnchanged: 1 });
      const said = String(answer()?.message);
      expect(said).toContain('Rollback partial: 0 records restored; 1 keep what the org holds');
      expect(said).not.toContain('put back —');
      expect(said).toContain(
        "1 already held the backup's values in every field this restore writes and were not written",
      );
    });

    it('are compared once every object is back: Salesforce counts again as the records below come back', async () => {
      const { of: campaigns, row: campaign } = everyFieldOf('Campaign');
      const member: Row = { Id: '00v000000000001AAA', CampaignId: ID, Status: 'Sent' };
      const org = new RestoreOrg([
        campaigns,
        new RestoreObject(
          'CampaignMember',
          fieldsOf('CampaignMember', ['Id', 'CampaignId', 'Status']),
          [member],
        ),
      ]);
      await send('backup:execute', { objects: ['Campaign', 'CampaignMember'] }, 'bk-1');
      Object.assign(campaign, { Name: 'changed since', NumberOfResponses: 0 });
      member.Status = 'Changed';
      org.afterWrite = () => {
        if (member.Status === 'Sent') campaign.NumberOfResponses = 3;
      };

      await restore();

      expect(org.sent.map((call) => call.object)).toEqual(['Campaign', 'CampaignMember']);
      expect(answer()).toMatchObject({ status: 'success', totalRestored: 2 });
      expect(answer()).not.toHaveProperty('valuesRefused');
    });

    it('are never dropped in silence when they are a business field closed to the user since the backup', async () => {
      const discount = custom('Discount__c', true);
      const { of, row } = everyFieldOf('Account', [discount]);
      new RestoreOrg([of]);
      await send('backup:execute', { objects: ['Account'] }, 'bk-1');
      Object.assign(row, { Name: 'changed since', Discount__c: 'changed since' });
      Object.assign(discount, { createable: false, updateable: false });

      await restore();

      expect(row).toMatchObject({ Name: 'Name v', Discount__c: 'changed since' });
      expect(answer()).toMatchObject({
        status: 'partial',
        totalRestored: 1,
        valuesRefused: {
          total: 1,
          fields: [
            {
              field: 'Discount__c',
              leftOut: 'notWritable',
              reason: 'the user SandForge connects as has no edit access to it',
            },
          ],
        },
      });

      // Given the access the message names, the same line puts the value back, and says no more.
      Object.assign(discount, { createable: true, updateable: true });
      await restore('rb-2');
      expect(row.Discount__c).toBe('Discount__c v');
      expect(answer()).toMatchObject({ status: 'success', totalRestored: 1 });
      expect(answer()).not.toHaveProperty('valuesRefused');
    });

    it('go back, of what a Sync run wrote over, by the restore their message names: it includes the records changed since', async () => {
      const discount = custom('Discount__c', true);
      const { of, row } = everyFieldOf('Account', [discount]);
      const org = new RestoreOrg([of]);
      await send('backup:execute', { objects: ['Account'] }, 'bk-1');
      const day = (n: number): string => `2026-10-0${n}T00:00:00.000Z`;
      const kept = deps.configStore.get<Record<string, unknown>>('backup:bk-1');
      deps.configStore.set('backup:bk-1', { ...kept, origin: 'sync', runId: 'run-1' }, 'backups');
      handler.setSyncRuns({
        get: async () => ({ startedAt: day(1), lastWriteAt: day(2), created: [] }) as never,
      });
      const written = { Name: 'the run', Discount__c: 'the run', LastModifiedDate: day(2) };
      Object.assign(row, written);
      org.automation = (saved) => Object.assign(saved, { LastModifiedDate: day(4) });
      Object.assign(discount, { createable: false, updateable: false });

      await restore();
      expect(row).toMatchObject({ Name: 'Name v', Discount__c: 'the run' });
      expect(answer()?.message).toContain(
        'a restore that includes the records changed since the Sync run puts it back',
      );
      expect(answer()?.message).not.toContain('the same restore puts it back');

      // The same one leaves the record: it reads as changed since the run.
      Object.assign(discount, { createable: true, updateable: true });
      await restore('rb-2');
      expect(answer()).toMatchObject({ totalRestored: 0, keptChanged: { total: 1 } });
      await send('dataops:rollback', { operationId: 'bk-1', includeChanged: true }, 'rb-3');
      expect(answer()).toMatchObject({ status: 'success', totalRestored: 1 });
      expect(row.Discount__c).toBe('Discount__c v');
    });

    it('are named too when the org no longer has the field, or hides it: the rest goes back', async () => {
      const { of, row } = everyFieldOf('Account', [
        custom('Old__c', true),
        custom('Empty__c', true),
      ]);
      const org = new RestoreOrg([of]);
      row.Empty__c = null;
      await send('backup:execute', { objects: ['Account'] }, 'bk-1');
      row.Name = 'changed since';
      of.fields.splice(-2);

      await restore();

      expect(row.Name).toBe('Name v');
      expect(answer()).toMatchObject({
        status: 'partial',
        totalRestored: 1,
        totalFailed: 0,
        valuesRefused: {
          total: 1,
          fields: [{ field: 'Old__c', leftOut: 'notInOrg', count: 1, ids: [ID] }],
        },
      });
      expect(Object.keys(org.sent[0].rows[0])).not.toContain('Old__c');
      expect(answer()?.message).toContain('the org no longer has this field, or hides it');
    });

    it.each([
      ['a value', '2026-01-31T10:00:00.000+0000'],
      ['none', null],
    ])(
      'are said not compared when the org can no longer be read, the backup holding %s',
      async (_, closedDate) => {
        const { of, row } = everyFieldOf('Case');
        row.ClosedDate = closedDate;
        const org = new RestoreOrg([of]);
        await send('backup:execute', { objects: ['Case'] }, 'bk-1');
        Object.assign(row, {
          Subject: 'changed since',
          ClosedDate: '2026-02-28T10:00:00.000+0000',
        });
        org.afterWrite = () => {
          org.unreadObject = 'Case';
        };

        await restore();

        expect(row.Subject).toBe('Subject v');
        expect(answer()).toMatchObject({
          status: 'partial',
          valuesRefused: { total: 1, fields: [{ field: 'ClosedDate', leftOut: 'notCompared' }] },
        });
        expect(answer()?.message).toContain("not compared with the backup's value: QUERY_TIMEOUT");
      },
    );

    it('come back with a record from the recycle bin, and are not named', async () => {
      const { of, row } = everyFieldOf('Case');
      const org = new RestoreOrg([of]);
      await send('backup:execute', { objects: ['Case'] }, 'bk-1');
      org.delete('Case', ID);

      await restore();

      expect(answer()).toMatchObject({ status: 'success', totalBroughtBack: 1 });
      expect(answer()).not.toHaveProperty('valuesRefused');
      expect(of.rows).toEqual([row]);
    });

    it('are said not written nor compared when the restore is stopped, without a request, and the same one compares them', async () => {
      const { of, row } = everyFieldOf('Case');
      const org = new RestoreOrg([of]);
      const another = new RestoreObject('Account', fieldsOf('Account', ['Id', 'Name']), [
        { Id: '001000000000001AAA', Name: 'Backed up' },
      ]);
      org.objects.push(another);
      await send('backup:execute', { objects: ['Case', 'Account'] }, 'bk-1');
      Object.assign(row, { Subject: 'changed since', ClosedDate: null });
      org.afterWrite = () => deps.infraServices?.backgroundRegistry?.abort('rb-1');
      org.statements.length = 0;

      await restore();
      expect(answer()).toMatchObject({ cancelled: true, totalRestored: 1 });
      expect(answer()).not.toHaveProperty('valuesRefused');
      const said =
        'Case.ClosedDate was not written, and not compared with the backup: the same restore ' +
        'compares it once it has written the rest, and names each record that holds another value.';
      expect(answer()?.message).toContain(said);
      expect(last('notification')?.message).toContain(said);
      const notice = {
        code: 'RESTORE_FIELDS_NOT_COMPARED',
        params: { count: 1, fields: 'Case.ClosedDate' },
      };
      expect(last('notification')).toMatchObject({ restoreEnded: { notices: [notice] } });
      expect(org.statements.filter((soql) => /^SELECT Id, ClosedDate FROM/.test(soql))).toEqual([]);

      org.afterWrite = () => undefined;
      await restore('rb-2');
      expect(answer()).toMatchObject({
        status: 'partial',
        valuesRefused: { total: 1, fields: [{ field: 'ClosedDate' }] },
      });
      expect(answer()?.message).not.toContain('was not written, and not compared');
    });

    it('are said with the error of a restore cut off, of the objects it had come to alone', async () => {
      const discount = custom('Discount__c', true);
      const old = custom('Old__c', true);
      const { of: accounts, row } = everyFieldOf('Account', [discount, old]);
      const { of: cases, row: aCase } = everyFieldOf('Case');
      const { of: campaigns } = everyFieldOf('Campaign');
      const org = new RestoreOrg([accounts, cases, campaigns]);
      await send('backup:execute', { objects: ['Account', 'Case', 'Campaign'] }, 'bk-1');
      Object.assign(row, { Name: 'changed since', Discount__c: 'changed since' });
      aCase.Subject = 'changed since';
      Object.assign(discount, { createable: false, updateable: false });
      accounts.fields.splice(accounts.fields.indexOf(old), 1);
      // The accounts go back, and the write of the cases is never answered.
      org.afterWrite = () => {
        org.down = true;
      };

      await restore();

      expect(row).toMatchObject({ Name: 'Name v', Discount__c: 'changed since' });
      expect(last('dataops:rollback:response')).toBeUndefined();
      expect(last('dataops:error')?.message).toBe(
        'ECONNRESET. It had written back 1 record(s) before it stopped: Account (1). The same ' +
          'restore, run again, writes back the rest. ' +
          'Account.Discount__c, Account.Old__c, Case.ClosedDate were not written, and ' +
          'not compared with the backup: the same restore compares them once it has written ' +
          'the rest, and names each record that holds another value.',
      );
      expect(last('dataops:error')).toMatchObject({
        restoreBroken: {
          said: 'ECONNRESET',
          notices: [
            { code: 'RESTORE_BROKE_AFTER', params: { count: 1, objects: 'Account (1)' } },
            { code: 'RESTORE_FIELDS_NOT_COMPARED', params: { count: 3 } },
          ],
        },
      });
    });
  });

  describe('a price that uses the standard price, which the org holds to that amount', () => {
    const [STANDARD_BOOK, PARTNERS] = ['01s000000000001AAA', '01s000000000002AAA'];
    const Product2Id = '01t000000000001AAA';
    const [FOLLOWER, STANDARD] = ['01u000000000001AAA', '01u000000000002AAA'];
    const price = (Id: string, UnitPrice: number): Row => ({
      Id,
      Pricebook2Id: Id === STANDARD ? STANDARD_BOOK : PARTNERS,
      Product2Id,
      UnitPrice,
      UseStandardPrice: Id !== STANDARD,
      IsActive: true,
    });

    /** An org of one product, its prices `held`: one that uses the standard price takes no other amount. */
    function pricing(...held: Row[]): RestoreOrg {
      const prices = new RestoreObject(
        'PricebookEntry',
        fieldsOf('PricebookEntry', Object.keys(price(STANDARD, 0))),
        held,
      );
      const books = new RestoreObject('Pricebook2', fieldsOf('Pricebook2', ['Id', 'IsStandard']), [
        { Id: STANDARD_BOOK, IsStandard: true },
      ]);
      const org = new RestoreOrg([prices, books]);
      org.refusesHeld = (object, row) => {
        if (object !== 'PricebookEntry' || row.UseStandardPrice !== true) return undefined;
        const standard = prices.rows.find((of) => of.Id === STANDARD);
        return standard?.UnitPrice === row.UnitPrice ? undefined : 'field integrity exception';
      };
      return org;
    }
    const restore = async (id = 'rb-1'): Promise<Record<string, unknown> | undefined> => {
      await send('dataops:rollback', { operationId: 'bk-1' }, id);
      return last('dataops:rollback:response');
    };
    const amountsSent = (org: RestoreOrg): unknown[][] =>
      org.sent.map(({ rows }) => rows.map((row) => row.UnitPrice));

    it('goes back at the amount of the backup, after the standard price put back with it', async () => {
      const [follower, standard] = [price(FOLLOWER, 10), price(STANDARD, 10)];
      const org = pricing(follower, standard);
      await send('backup:execute', { objects: ['PricebookEntry'] }, 'bk-1');
      follower.UnitPrice = 12;
      standard.UnitPrice = 12;

      const answer = await restore();

      expect(answer).toMatchObject({ status: 'success', totalRestored: 2, totalFailed: 0 });
      expect(answer).not.toHaveProperty('valuesRefused');
      expect([follower.UnitPrice, standard.UnitPrice]).toEqual([10, 10]);
      expect(org.sent.map(({ rows }) => rows.map(({ Id }) => Id))).toEqual([
        [STANDARD],
        [FOLLOWER],
      ]);
    });

    it('takes the amount the org holds that one at, where the backup has it not, and says so', async () => {
      const follower = price(FOLLOWER, 10);
      const org = pricing(follower);
      await send('backup:execute', { objects: ['PricebookEntry'] }, 'bk-1');
      Object.assign(follower, { UnitPrice: 12, IsActive: false });
      org.object('PricebookEntry').rows.push(price(STANDARD, 12));

      const answer = await restore();

      expect(amountsSent(org)).toEqual([[12]]);
      expect(follower).toMatchObject({ UnitPrice: 12, IsActive: true });
      expect(answer).toMatchObject({ status: 'partial', totalRestored: 1, totalFailed: 0 });
      expect(answer?.valuesRefused).toMatchObject({
        total: 1,
        fields: [
          {
            objectApiName: 'PricebookEntry',
            field: 'UnitPrice',
            leftOut: 'standardPrice',
            count: 1,
            ids: [FOLLOWER],
          },
        ],
      });
      expect(answer).not.toHaveProperty('notHeld');
      expect(answer?.message).toContain(
        '; 1 price(s) that use the standard price (UseStandardPrice) hold the amount of that one ' +
          `in the org and not the backup's, as Salesforce requires — PricebookEntry.UnitPrice: ${FOLLOWER}`,
      );
      expect(answer?.message).toContain(
        'To put it back, give the standard price of the product the amount of the backup, then ' +
          'run the same restore',
      );
    });

    it('is not written for its amount alone, which the org would refuse, and is said all the same', async () => {
      const follower = price(FOLLOWER, 10);
      const org = pricing(follower);
      await send('backup:execute', { objects: ['PricebookEntry'] }, 'bk-1');
      follower.UnitPrice = 12;
      org.object('PricebookEntry').rows.push(price(STANDARD, 12));

      const answer = await restore();

      expect(org.sent).toEqual([]);
      expect(answer).toMatchObject({ status: 'partial', totalUnchanged: 1, totalFailed: 0 });
      expect(answer?.valuesRefused).toMatchObject({ total: 1 });
    });

    it('is a value the slice it is of went back without, for a restore of the set to take up again', async () => {
      const follower = price(FOLLOWER, 10);
      const org = pricing(follower);
      const asked = { objects: ['PricebookEntry'], slices: true };
      await send('backup:execute', asked, 'bk-1');
      const standard = price(STANDARD, 12);
      follower.UnitPrice = 12;
      org.object('PricebookEntry').rows.push(standard);

      const answer = await restore();

      expect(answer?.slices).toMatchObject([{ unchanged: 1, valuesRefused: 1 }]);
      const [slice] = new BackupSetStore(deps.configStore).get('bk-1')?.objects[0].slices ?? [];
      expect(slice).toMatchObject({ state: 'restored', restoredBut: { fields: ['UnitPrice'] } });

      standard.UnitPrice = 10;
      expect(await restore('rb-2')).toMatchObject({ status: 'success', totalRestored: 1 });
      expect(follower.UnitPrice).toBe(10);
    });

    it('goes as the backup holds it where the standard prices cannot be read, which the log says', async () => {
      const follower = price(FOLLOWER, 10);
      const org = pricing(follower);
      await send('backup:execute', { objects: ['PricebookEntry'] }, 'bk-1');
      follower.UnitPrice = 12;
      org.object('PricebookEntry').rows.push(price(STANDARD, 12));
      org.unreadObject = 'Pricebook2';

      const answer = await restore();

      expect(amountsSent(org)).toEqual([[10]]);
      expect(answer).toMatchObject({ status: 'failure', totalFailed: 1 });
      expect(logged()).toMatch(
        /\[WARN\] Rollback on PricebookEntry: the standard prices of the org could not be read.*QUERY_TIMEOUT/,
      );
    });
  });

  it('says what it had written back of each object, to the page and to the trail, when the org refuses every call from its last batch on, and the same restore writes the rest', async () => {
    const account: Row = { Id: '001000000000001AAA', Name: 'Backed up' };
    const contacts = Array.from({ length: 201 }, (_, at): Row => ({
      Id: `003000000000${String(at).padStart(3, '0')}AAA`,
      LastName: 'Backed up',
    }));
    const org = new RestoreOrg([
      new RestoreObject('Account', fieldsOf('Account', ['Id', 'Name']), [account]),
      new RestoreObject('Contact', fieldsOf('Contact', ['Id', 'LastName']), contacts),
    ]);
    await send('backup:execute', { objects: ['Account', 'Contact'] }, 'bk-1');
    account.Name = 'Changed';
    for (const contact of contacts) contact.LastName = 'Changed';
    org.afterWrite = () => {
      if (org.sent.length < 2) return;
      org.down = Object.assign(new Error('TotalRequests Limit exceeded.'), {
        name: 'REQUEST_LIMIT_EXCEEDED',
        errorCode: 'REQUEST_LIMIT_EXCEEDED',
      });
    };

    await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

    expect(contacts.filter(({ LastName }) => LastName === 'Backed up')).toHaveLength(200);
    expect(last('dataops:error')).toMatchObject({
      message:
        'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded. It had written back 201 record(s) before it stopped: Account (1), ' +
        'Contact (200). The same restore, run again, writes back the rest.',
      restoreBroken: {
        said: 'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.',
        notices: [
          {
            code: 'RESTORE_BROKE_AFTER',
            params: { count: 201, objects: 'Account (1), Contact (200)' },
          },
        ],
      },
    });
    expect(new AuditTrailStore(deps.configStore!).list().entries[0]).toMatchObject({
      action: 'backup_restore',
      outcome: 'failure',
      objects: [
        { objectApiName: 'Account', updated: 1 },
        { objectApiName: 'Contact', updated: 200 },
      ],
    });

    org.afterWrite = () => undefined;
    org.down = false;
    await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-2');
    expect(last('dataops:rollback:response')).toMatchObject({
      status: 'success',
      totalRestored: 1,
      totalUnchanged: 201,
    });
  });

  describe('an encrypted field its user reads masked', () => {
    /**
     * A contact with an encrypted field, backed up by a user who reads it in
     * clear, changed since, and put back by one who reads it masked.
     */
    async function putBackMasked(set?: (row: Row) => void): Promise<Row> {
      const row: Row = { Id: '003000000000001AAA', LastName: 'Backed up', Secret__c: '123456789' };
      const org = new RestoreOrg([
        new RestoreObject(
          'Contact',
          [
            ...fieldsOf('Contact', ['Id', 'LastName']),
            {
              name: 'Secret__c',
              type: 'encryptedstring',
              createable: true,
              updateable: true,
              permissionable: true,
            },
          ],
          [row],
        ),
      ]);
      await send('backup:execute', { objects: ['Contact'] }, 'bk-1');
      Object.assign(row, { LastName: 'Changed', Secret__c: '000000000' });
      org.readsMasked = true;
      if (set) org.afterWrite = () => set(row);

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');
      return row;
    }

    it('is written back, counted restored, and said not read back: no automation is accused', async () => {
      const row = await putBackMasked();

      expect(row).toMatchObject({ LastName: 'Backed up', Secret__c: '123456789' });
      const answer = last('dataops:rollback:response');
      expect(answer).toMatchObject({
        status: 'success',
        totalRestored: 1,
        notReadBack: {
          total: 1,
          objects: [{ objectApiName: 'Contact', count: 1, fields: ['Secret__c'] }],
        },
      });
      expect(answer?.notHeld).toBeUndefined();
      expect(answer?.message).toContain(
        'Rollback completed: 1 records restored; 1 written, not read back',
      );
      expect(answer?.message).not.toContain('automation');
      expect(answer?.message).not.toContain('6789');
      // The page reads the notifications alone.
      expect(last('notification')?.message).toContain('not read back');
    });

    it('says a restore sent twice in a sentence, under its code, and with no internal id', async () => {
      const row = await putBackMasked();
      row.LastName = 'Typed since';

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(row.LastName).toBe('Typed since');
      expect(last('dataops:error')).toEqual({
        message: SENT_TWICE_MESSAGE,
        code: SENT_TWICE,
        retryable: false,
      });
      expect(last('operation:failed')).toMatchObject({ error: SENT_TWICE_MESSAGE });
    });

    it('hides no field the automation did set again', async () => {
      await putBackMasked((row) => {
        row.LastName = 'Set by a flow';
      });

      const answer = last('dataops:rollback:response');
      expect(answer).toMatchObject({
        status: 'partial',
        totalRestored: 0,
        notHeld: {
          total: 1,
          objects: [{ objectApiName: 'Contact', count: 1, fields: ['LastName'] }],
        },
        notReadBack: { total: 1 },
      });
    });
  });

  describe('the records deleted since the backup', () => {
    const ACCOUNT_ID = '001000000000001AAA';
    const contactId = (n: number): string => `00300000000000${n}AAA`;
    /** An org's own lookup of an account to a contact, which has the two point at each other. */
    const MAIN_CONTACT: Field = {
      name: 'MainContact__c',
      type: 'reference',
      createable: true,
      updateable: true,
      permissionable: true,
    };

    /**
     * An account with four contacts, three of them its own, backed up in the
     * order given: each object a slice of a set with `slices`, the account
     * pointing at a contact too with `circle`.
     */
    async function backedUp(
      order: string[],
      { slices, circle }: { slices?: true; circle?: true } = {},
    ): Promise<RestoreOrg> {
      const contacts = [1, 2, 3, 4].map((n) => ({
        Id: contactId(n),
        LastName: `Contact ${n}`,
        Title: 'as backed up',
        AccountId: n === 4 ? null : ACCOUNT_ID,
      }));
      const org = new RestoreOrg([
        new RestoreObject(
          'Contact',
          fieldsOf('Contact', ['Id', 'LastName', 'Title', 'AccountId']),
          contacts,
          { field: 'AccountId', object: 'Account' },
        ),
        new RestoreObject(
          'Account',
          [...fieldsOf('Account', ['Id', 'Name']), ...(circle ? [MAIN_CONTACT] : [])],
          [{ Id: ACCOUNT_ID, Name: 'Shop' }],
          circle && { field: MAIN_CONTACT.name, object: 'Contact' },
        ),
      ]);
      await send('backup:execute', { objects: order, ...(slices ? { slices } : {}) }, 'bk-1');
      return org;
    }

    /** A masking of the org stopped past its last contact, which a resume does not read again. */
    const maskingPastTheContacts = (): void =>
      new MaskingCheckpointStore(deps.configStore!).save({
        id: 'mask-1',
        orgId: 'org-1',
        templateId: 'tpl-gdpr-standard',
        fingerprint: 'a'.repeat(64),
        // After the backup's read began, not in the same millisecond.
        savedAt: new Date(Date.now() + 1_000).toISOString(),
        objects: [{ objectApiName: 'Contact', done: true, afterId: contactId(4), refused: [] }],
      });

    it('come back parents first, whatever the order of the backup, before any value is written', async () => {
      const org = await backedUp(['Contact', 'Account']);
      const contacts = org.object('Contact');
      contacts.rows[0].Title = 'changed since';
      org.delete('Contact', contactId(2));
      org.delete('Account', ACCOUNT_ID);
      expect(contacts.rows).toHaveLength(1);

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'success',
        totalRestored: 1,
        // The account, the two contacts deleted along with it, and the one deleted alone.
        totalBroughtBack: 4,
        totalFailed: 0,
        totalUnchanged: 4,
      });
      expect(contacts.rows).toHaveLength(4);
      expect(contacts.rows.map((row) => row.Title)).toEqual(Array(4).fill('as backed up'));
      // The two that went with the account came back with it: only the one deleted alone is asked for.
      expect(org.undeleted).toEqual(['Account', 'Contact']);
    });

    it('are noted while the call that brings them back is out, and no longer once it answered', async () => {
      const org = await backedUp(['Contact']);
      org.delete('Contact', contactId(1));
      let out: ReturnType<typeof callsOutIn> = [];
      org.afterUndelete = () => {
        out = callsOutIn('org-1');
      };

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(out).toEqual([
        expect.objectContaining({
          by: 'restore',
          doing: 'undelete',
          objectApiName: 'Contact',
          sent: [{ id: contactId(1), fields: [], digest: '' }],
        }),
      ]);
      expect(callsOutIn('org-1')).toEqual([]);
    });

    it('are noted once what others change in their account is read, one deleted as the restore of a Sync run’s backup reads the org', async () => {
      const org = await backedUp(['Account', 'Contact']);
      const day = (n: number): string => `2026-10-0${n}T00:00:00.000Z`;
      const kept = deps.configStore.get<Record<string, unknown>>('backup:bk-1');
      deps.configStore.set('backup:bk-1', { ...kept, origin: 'sync', runId: 'run-1' }, 'backups');
      handler.setSyncRuns({
        get: async () => ({ startedAt: day(1), lastWriteAt: day(2), created: [] }) as never,
      });
      for (const { rows } of org.objects) for (const row of rows) row.LastModifiedDate = day(2);
      const calls: Array<[when: string, out: number]> = [];
      const { connection } = org;
      const query = connection.query as (soql: string, options?: object) => Promise<unknown>;
      vi.mocked(getJsforceConnection).mockResolvedValue({
        ...connection,
        identity: async () => ({ user_id: '005000000000001AAA' }),
        query: async (soql: string, options?: object) => {
          if (soql.includes(' NOT IN (')) calls.push(['read', callsOutIn('org-1').length]);
          const answer = await query(soql, options);
          // Whether it changed since the run is told by then.
          if (soql.includes('LastModifiedDate') && soql.includes(' FROM Contact ')) {
            org.delete('Contact', contactId(1));
          }
          return answer;
        },
      } as never);
      org.afterUndelete = () => void calls.push(['undelete', callsOutIn('org-1').length]);

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(org.undeleted).toEqual(['Contact']);
      expect(calls).toEqual([
        ['read', 0],
        ['undelete', 1],
      ]);
      expect(callsOutIn('org-1')).toEqual([]);
    });

    it('are counted when bringing them back was all the restore had to do', async () => {
      const org = await backedUp(['Contact', 'Account']);
      for (const n of [1, 2, 4]) org.delete('Contact', contactId(n));

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      // They came back as the backup holds them: no value was left to write.
      expect(org.sent).toEqual([]);
      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'success',
        totalRestored: 0,
        totalBroughtBack: 3,
        totalUnchanged: 5,
        message:
          'Rollback completed: 3 records brought back from the recycle bin; 5 already held the ' +
          "backup's values and were not written, 3 of them brought back",
      });
      expect(last('dataops:rollback:response')).not.toHaveProperty('broughtBackAtLeast');
      // Said by a notification too: the tab may not be the one looked at, and
      // three people deleted since are back in the org.
      expect(last('notification')).toMatchObject({
        level: 'success',
        message: expect.stringContaining('3 records brought back from the recycle bin'),
        code: 'RECORDS_BROUGHT_BACK',
        params: { records: 3 },
      });
      expect(last('operation:completed')).toMatchObject({
        result: { status: 'success', totalRecords: 3, totalRestored: 0, totalBroughtBack: 3 },
      });
      expect(new AuditTrailStore(deps.configStore!).list().entries[0]).toMatchObject({
        action: 'backup_restore',
        outcome: 'success',
        objects: [
          { objectApiName: 'Contact', created: 0, updated: 0, failed: 0, broughtBack: 3 },
          { objectApiName: 'Account', created: 0, updated: 0, failed: 0 },
        ],
      });
    });

    it('are said by no notification when the restore brought none back', async () => {
      const org = await backedUp(['Contact', 'Account']);
      (org.object('Contact').rows[0] as Row).Title = 'changed since';

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(last('dataops:rollback:response')).toMatchObject({ totalRestored: 1 });
      expect(last('notification')).toBeUndefined();
    });

    it('are counted beside the records written back, one that is both in each count', async () => {
      const org = await backedUp(['Contact', 'Account']);
      const contacts = org.object('Contact');
      for (const n of [1, 2]) org.delete('Contact', contactId(n));
      // Changed before it was deleted: it comes back so, and is written over.
      (contacts.bin[0] as Row).Title = 'changed since';
      (contacts.rows[0] as Row).Title = 'changed since';

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'success',
        totalRestored: 2,
        totalBroughtBack: 2,
        totalUnchanged: 3,
        message:
          'Rollback completed: 2 records restored, 2 records brought back from the recycle bin, ' +
          "1 of them written over; 3 already held the backup's values and were not written, 1 of them brought back",
      });
      // Three records were touched: the one that is both counts once.
      expect(last('operation:completed')).toMatchObject({ result: { totalRecords: 3 } });
    });

    it('are masked by the next run of a masking that had passed them, those back with their account too', async () => {
      // The contacts came back with the account, holding the backup's values:
      // none was written, and the masking that had stopped past them was not
      // told. Its resume read on and left them in clear.
      const org = await backedUp(['Contact', 'Account']);
      maskingPastTheContacts();
      org.delete('Account', ACCOUNT_ID);

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(org.sent).toEqual([]);
      expect(last('dataops:rollback:response')).toMatchObject({ totalBroughtBack: 4 });
      expect(last('dataops:rollback:response')?.message).toContain(RUN_FORGOTTEN);
    });

    it('are all counted when their account is put back first and points at a contact too', async () => {
      const org = await backedUp(['Account', 'Contact'], { circle: true });
      org.delete('Account', ACCOUNT_ID);

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(org.object('Contact').rows).toHaveLength(4);
      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'success',
        totalRestored: 0,
        totalBroughtBack: 4,
        message: expect.stringContaining(
          'Rollback completed: 4 records brought back from the recycle bin;',
        ),
      });
    });

    it('are counted, and masked by the next run of a masking, when their slice is left out of the restore', async () => {
      // The slice of the accounts alone: their contacts come back with them, of
      // another slice, and nothing counted them nor told the masking.
      const org = await backedUp(['Account', 'Contact'], { slices: true });
      maskingPastTheContacts();
      org.delete('Contact', contactId(4));
      org.delete('Account', ACCOUNT_ID);

      await send('dataops:rollback', { operationId: 'bk-1', slices: [1] }, 'rb-1');

      // The one deleted apart is the other slice's to put back.
      expect(org.object('Contact').bin.map((row) => row.Id)).toEqual([contactId(4)]);
      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'success',
        totalRestored: 0,
        totalBroughtBack: 4,
        slices: [{ index: 1, objectApiName: 'Account', broughtBack: 1 }],
      });
      expect(last('dataops:rollback:response')?.message).toContain(RUN_FORGOTTEN);
      expect(new AuditTrailStore(deps.configStore!).list().entries[0]?.objects).toEqual([
        expect.objectContaining({ objectApiName: 'Account', broughtBack: 1 }),
        expect.objectContaining({ objectApiName: 'Contact', updated: 0, broughtBack: 3 }),
      ]);
    });

    it('are masked by the next run of a masking when they come back with an account backed up without them', async () => {
      // The backup holds the account alone: its contacts came back with it in
      // clear, and the resume of the masking that had passed them left them so.
      const org = await backedUp(['Account']);
      maskingPastTheContacts();
      org.delete('Account', ACCOUNT_ID);

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(org.object('Contact').rows).toHaveLength(4);
      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'success',
        totalBroughtBack: 1,
      });
      expect(last('dataops:rollback:response')?.message).toContain(RUN_FORGOTTEN);
      // The page reads the notifications alone.
      expect(last('notification')?.message).toContain(RUN_FORGOTTEN);
    });

    it('are said to be masked by the next run too by a restore that broke once they were back', async () => {
      const org = await backedUp(['Account']);
      maskingPastTheContacts();
      org.delete('Account', ACCOUNT_ID);
      (org.object('Account').bin[0] as Row).Name = 'changed since';
      org.afterUndelete = () => (org.down = true);

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(org.object('Contact').rows).toHaveLength(4);
      expect(last('dataops:error')).toMatchObject({
        message: expect.stringMatching(/ECONNRESET\. Where a masking of these records had stopped/),
        restoreBroken: {
          said: expect.stringMatching(/ECONNRESET$/),
          notices: [{ code: 'MASKING_STARTS_OVER', params: {} }],
        },
      });
    });

    it('are said not looked for, with what to run then, when the org would not say what comes along', async () => {
      const org = await backedUp(['Account']);
      maskingPastTheContacts();
      org.delete('Account', ACCOUNT_ID);
      org.unreadObject = 'Contact';

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(org.object('Contact').rows).toHaveLength(4);
      const said = expect.stringMatching(
        /Which Contact records came back .* could not be read \(QUERY_TIMEOUT\).* run that masking again as a new run/,
      );
      expect(last('dataops:rollback:response')).toMatchObject({ status: 'success', message: said });
      // To the panel by its code too, for the notification to say it in its own language.
      const notices = [
        { code: 'MASKING_NOT_TOLD', params: { object: 'Contact', why: 'QUERY_TIMEOUT' } },
      ];
      expect(last('notification')).toMatchObject({
        level: 'warning',
        message: said,
        restoreEnded: { notices },
      });

      // Said by a restore that fails after them too.
      org.delete('Account', ACCOUNT_ID);
      (org.object('Account').bin[0] as Row).Name = 'changed since';
      org.down = true;
      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-2');
      expect(last('dataops:error')).toMatchObject({
        message: expect.stringMatching(
          /ECONNRESET\. Which Contact records came back .*QUERY_TIMEOUT/,
        ),
        // What broke it apart, in the words of the org.
        restoreBroken: { said: expect.stringMatching(/ECONNRESET$/), notices },
      });
    });

    it('are not looked for further than the backup when no masking is left stopped', async () => {
      const org = await backedUp(['Account']);
      org.delete('Account', ACCOUNT_ID);
      org.statements.length = 0;

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(org.statements.filter((soql) => soql.includes(' FROM Contact'))).toEqual([]);
    });

    it('leave a masking its place when the slice put back brings none of them along', async () => {
      const org = await backedUp(['Account', 'Contact'], { slices: true });
      maskingPastTheContacts();
      org.delete('Contact', contactId(4));
      (org.object('Account').rows[0] as Row).Name = 'changed since';

      await send('dataops:rollback', { operationId: 'bk-1', slices: [1] }, 'rb-1');

      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'success',
        totalRestored: 1,
        totalBroughtBack: 0,
      });
      expect(last('dataops:rollback:response')?.message).not.toContain(RUN_FORGOTTEN);
    });

    it('make a restore partial, not failed, when the org refuses the rows it writes after them', async () => {
      const org = await backedUp(['Contact', 'Account']);
      org.delete('Contact', contactId(1));
      (org.object('Contact').rows[0] as Row).Title = 'changed since';
      org.refuses = 'Title is locked';

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'partial',
        totalRestored: 0,
        totalFailed: 1,
        totalBroughtBack: 1,
        message: expect.stringContaining(
          'Rollback partial: 1 brought back from the recycle bin, 1 rejected by the org',
        ),
        refusals: [{ objectApiName: 'Contact', records: 1, groups: [{ count: 1 }] }],
      });
      // The panel says it in the language of the interface, from these.
      expect(last('notification')?.restoreEnded).toEqual({
        org: expect.any(String),
        written: 0,
        unchanged: expect.any(Number),
        failed: 1,
        refusal: { objectApiName: 'Contact', said: expect.stringContaining('Title is locked') },
        listed: true,
      });
    });

    it('are told from the rows left as someone changed them while their update waited, which the org never refused', async () => {
      const org = await backedUp(['Contact', 'Account']);
      const contacts = org.object('Contact').rows;
      for (const row of contacts.slice(0, 2)) (row as Row).Title = 'changed since';
      const left = String((contacts[0] as Row).Id);
      org.changedMeanwhile = (id) => id === left;

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'partial',
        totalRestored: 1,
        totalFailed: 1,
        changedMeanwhile: 1,
        changedMeanwhileIds: [left],
        message: expect.stringContaining(
          'Rollback partial: 1 restored, 1 left as someone changed it while its update waited to ' +
            `go again (Contact ${left}): the org refused nothing of it`,
        ),
      });
      expect(last('notification')?.message).not.toContain('rejected by the org');
      expect(last('notification')?.restoreEnded).toMatchObject({ failed: 0, changedMeanwhile: 1 });
      expect(last('notification')?.restoreEnded).not.toHaveProperty('refusal');
      expect((contacts[0] as Row).Title).toBe('changed since');

      org.changedMeanwhile = undefined;
      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-2');
      const again = last('dataops:rollback:response');
      expect(again).toMatchObject({ status: 'success', totalRestored: 1, totalFailed: 0 });
      expect(again).not.toHaveProperty('changedMeanwhile');
    });

    it('are counted among the recent operations when the org refuses every value written over them', async () => {
      const org = await backedUp(['Contact', 'Account']);
      const contacts = org.object('Contact');
      for (const n of [1, 2, 3]) org.delete('Contact', contactId(n));
      for (const row of contacts.bin) row.Title = 'changed since';
      org.refuses = 'Title is locked';

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(contacts.rows).toHaveLength(4);
      // The three are back, though the values they had when deleted stay: not "0 records".
      expect(last('operation:completed')).toMatchObject({
        result: { totalRecords: 3, totalRestored: 0, totalBroughtBack: 3, totalFailed: 3 },
      });
    });

    it('are counted among the recent operations when the automation of the org sets them again', async () => {
      const org = await backedUp(['Contact', 'Account']);
      const contacts = org.object('Contact');
      for (const n of [1, 2]) org.delete('Contact', contactId(n));
      for (const row of contacts.bin) row.Title = 'changed since';
      org.automation = (row) => {
        if (row.Id === contactId(1)) row.Title = 'set by a flow';
      };

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'partial',
        totalRestored: 1,
        totalBroughtBack: 2,
        notHeld: { total: 1 },
      });
      expect(last('operation:completed')).toMatchObject({ result: { totalRecords: 2 } });
      // The count goes out beside the warning, under its code, and is not in its words too.
      expect(allOf('notification')).toMatchObject([
        {
          level: 'info',
          message: '2 records brought back from the recycle bin, 1 of them written over',
          code: 'RECORDS_BROUGHT_BACK',
          params: { records: 2 },
        },
        { level: 'warning', message: expect.stringMatching(/^Rollback partial: /) },
      ]);
    });

    it('are in the trail of a restore that fails after them', async () => {
      const org = await backedUp(['Contact', 'Account']);
      org.delete('Contact', contactId(1));
      (org.object('Contact').rows[0] as Row).Title = 'changed since';
      org.afterUndelete = () => {
        org.down = true;
      };

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(last('dataops:rollback:response')).toBeUndefined();
      expect(new AuditTrailStore(deps.configStore!).list().entries[0]).toMatchObject({
        action: 'backup_restore',
        outcome: 'failure',
        objects: [{ objectApiName: 'Contact', updated: 0, broughtBack: 1 }],
      });
      // And said: its error names what broke, and the contact is back in the org.
      expect(allOf('notification')).toMatchObject([
        {
          level: 'info',
          message: '1 record brought back from the recycle bin',
          code: 'RECORDS_BROUGHT_BACK',
          params: { records: 1 },
        },
      ]);
    });

    it('are said brought back when a stop comes before any value is written', async () => {
      const org = await backedUp(['Contact', 'Account']);
      org.delete('Account', ACCOUNT_ID);
      org.afterUndelete = () => deps.infraServices?.backgroundRegistry?.abort('rb-1');

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(org.sent).toEqual([]);
      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'partial',
        cancelled: true,
        totalRestored: 0,
        totalBroughtBack: 1,
        broughtBackAtLeast: true,
        message:
          'Rollback cancelled: at least 1 record brought back from the recycle bin before the ' +
          'cancel; the rest still hold the values they had, and the same restore puts them back',
      });
      expect(allOf('notification')).toMatchObject([
        { level: 'info', code: 'RECORDS_BROUGHT_BACK_AT_LEAST', params: { records: 1 } },
        { level: 'warning' },
      ]);
      // Its account was not reached yet: the trail counts it all the same.
      expect(new AuditTrailStore(deps.configStore!).list().entries[0]).toMatchObject({
        outcome: 'cancelled',
        objects: expect.arrayContaining([
          expect.objectContaining({ objectApiName: 'Account', updated: 0, broughtBack: 1 }),
        ]),
        details: { broughtBackAtLeast: true },
      });
    });

    it.each([
      ['ended', false],
      ['failed', true],
    ])(
      'are said the least there were once the org would not say what came along, the restore %s',
      async (_, down) => {
        const org = await backedUp(['Contact', 'Account']);
        org.delete('Account', ACCOUNT_ID);
        (org.object('Contact').rows[0] as Row).Title = 'changed since';
        org.afterUndelete = () => {
          org.binUnread = true;
          org.down = down;
        };

        await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

        // The account's three contacts are back too, which no read could tell.
        expect(org.object('Contact').rows).toHaveLength(4);
        if (down) expect(last('dataops:rollback:response')).toBeUndefined();
        else {
          expect(last('dataops:rollback:response')).toMatchObject({
            totalBroughtBack: 1,
            broughtBackAtLeast: true,
            message: expect.stringContaining('at least 1 record brought back'),
          });
          expect(last('notification')).toMatchObject({
            code: 'RECORDS_BROUGHT_BACK_AT_LEAST',
            params: { records: 1 },
          });
        }
        expect(new AuditTrailStore(deps.configStore!).list().entries[0]).toMatchObject({
          outcome: down ? 'failure' : 'success',
          details: { broughtBackAtLeast: true },
        });
      },
    );
  });

  it.each([[undefined], [true as const]])(
    'names the encrypted fields its user reads masked, which it does not keep (slices: %s)',
    async (slices) => {
      const encrypted = { type: 'encryptedstring', createable: true, updateable: true };
      const org = new RestoreOrg([
        new RestoreObject(
          'Contact',
          [
            ...fieldsOf('Contact', ['Id', 'LastName']),
            { name: 'SSN__c', ...encrypted, permissionable: true },
          ],
          [{ Id: '003000000000001AAA', LastName: 'Lee', SSN__c: '123-45-1234' }],
        ),
      ]);
      org.readsMasked = true;

      await send('backup:execute', { objects: ['Contact'], ...(slices ? { slices } : {}) }, 'bk-1');

      expect(last('dataops:backup:response')).toMatchObject({
        status: 'completed',
        objects: [{ objectApiName: 'Contact', recordCount: 1, notKept: ['SSN__c'] }],
      });
      expect(logged()).toContain('Contact: SSN__c not kept');
      await send('backup:list', {}, 'list-1');
      const { backups, sets } = last('backup:list:result') as {
        backups: Array<{ objectResults: unknown[] }>;
        sets?: Array<{ notes?: unknown[] }>;
      };
      expect(slices ? sets?.[0]?.notes : backups[0].objectResults).toMatchObject([
        { objectApiName: 'Contact', notKept: ['SSN__c'] },
      ]);
    },
  );

  describe('the content of a file, which a query answers as its address', () => {
    const FILE = '00P000000000001AAA';
    const BODY = `/services/data/v66.0/sobjects/Attachment/${FILE}/Body`;

    /** An org that holds one attachment, as a query of it answers. */
    function attached(): { org: RestoreOrg; row: Row } {
      const row: Row = { Id: FILE, Name: 'a.pdf', Body: BODY };
      const fields = fieldsOf('Attachment', ['Id', 'Name', 'Body']);
      return { org: new RestoreOrg([new RestoreObject('Attachment', fields, [row])]), row };
    }

    it('is not kept, and is named', async () => {
      attached();
      await send('backup:execute', { objects: ['Attachment'] }, 'bk-1');

      expect(last('dataops:backup:response')).toMatchObject({
        status: 'completed',
        objects: [{ recordCount: 1, notKept: ['Body'], fileContents: ['Body'] }],
      });
      expect(logged()).toContain('Attachment: Body not kept, the content of files');
      const store = new BackupRecordStore(nodeBackupFiles(dir));
      const kept: unknown[] = [];
      for await (const page of (await store.batches('bk-1', 'Attachment', 200)) ?? []) {
        kept.push(...page);
      }
      expect(kept).toMatchObject([{ Id: FILE, Name: 'a.pdf' }]);
      expect(kept[0]).not.toHaveProperty('Body');
    });

    it('is left as the org holds it by the restore of a backup taken when its address was kept', async () => {
      const { org, row } = attached();
      await send('backup:execute', { objects: ['Attachment'] }, 'bk-1');
      const store = new BackupRecordStore(nodeBackupFiles(dir));
      await store.begin('bk-1', 'Attachment');
      await store.append('bk-1', 'Attachment', [{ ...row }]);
      row.Name = 'renamed.pdf';

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'success',
        totalRestored: 1,
      });
      expect(org.sent).toEqual([{ object: 'Attachment', rows: [{ Id: FILE, Name: 'a.pdf' }] }]);
      expect(logged()).toContain("a file's content the backup holds the address of alone — Body");
    });
  });

  describe('the activities the org has archived', () => {
    /** Three tasks, the last one archived by the org. */
    async function backedUp(slices?: true): Promise<{ org: RestoreOrg; tasks: Row[] }> {
      const tasks = [1, 2, 3].map((n) => ({
        Id: `00T00000000000${n}AAA`,
        Subject: 'as backed up',
        IsArchived: n === 3,
      }));
      const org = new RestoreOrg([
        new RestoreObject('Task', fieldsOf('Task', ['Id', 'Subject', 'IsArchived']), tasks),
      ]);
      await send('backup:execute', { objects: ['Task'], ...(slices ? { slices } : {}) }, 'bk-1');
      return { org, tasks };
    }

    it.each([[undefined], [true as const]])(
      'are held by a backup of tasks, which says how many (slices: %s)',
      async (slices) => {
        await backedUp(slices);
        expect(last('dataops:backup:response')).toMatchObject({
          totalRecords: 3,
          objects: [{ objectApiName: 'Task', recordCount: 3, archived: 1 }],
        });
        expect(logged()).toContain('1 archived');
      },
    );

    it('take only the room the live ones leave under the cap', async () => {
      (deps as { services: unknown }).services = {
        getSandforgeSetting: (key: string, fallback: unknown) =>
          key === 'backup.maxRecordsPerObject' ? 100 : fallback,
      };
      // The oldest tasks are the ones the org archived.
      const tasks = Array.from({ length: 120 }, (_, at) => ({
        Id: `00T${String(at + 1).padStart(12, '0')}AAA`,
        Subject: 'as backed up',
        IsArchived: at < 60,
      }));
      new RestoreOrg([
        new RestoreObject('Task', fieldsOf('Task', ['Id', 'Subject', 'IsArchived']), tasks),
      ]);

      await send('backup:execute', { objects: ['Task'] }, 'bk-1');

      expect(last('dataops:backup:response')).toMatchObject({
        totalRecords: 100,
        partial: true,
        objects: [
          {
            objectApiName: 'Task',
            recordCount: 100,
            truncated: true,
            orgCount: 120,
            stoppedAt: 'cap',
            archived: 40,
          },
        ],
      });
      const store = new BackupRecordStore(nodeBackupFiles(dir));
      const kept: Row[] = [];
      for await (const page of (await store.batches('bk-1', 'Task', 200)) ?? []) {
        kept.push(...(page as Row[]));
      }
      expect(kept.filter((row) => row.IsArchived !== true)).toHaveLength(60);
      expect(new Set(kept.map((row) => row.Id)).size).toBe(100);
    });

    it('are put back when they changed since, and not written when they did not', async () => {
      const { org, tasks } = await backedUp();
      tasks[0].Subject = 'changed since';
      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');
      expect(org.sent.flatMap(({ rows }) => rows.map((row) => row.Id))).toEqual([tasks[0].Id]);
      expect(last('dataops:rollback:response')).toMatchObject({ totalUnchanged: 2 });

      tasks[2].Subject = 'changed since';
      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-2');
      expect(tasks[2].Subject).toBe('as backed up');
      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'success',
        totalRestored: 1,
        totalUnchanged: 2,
      });
    });

    it('are left as they are by the restore of what a Sync run wrote over, once changed since the run', async () => {
      const { org, tasks } = await backedUp();
      const day = (n: number): string => `2026-10-0${n}T00:00:00.000Z`;
      // The run wrote on the 2nd; the archived task and a live one were changed on the 3rd.
      const kept = deps.configStore.get<Record<string, unknown>>('backup:bk-1');
      deps.configStore.set('backup:bk-1', { ...kept, origin: 'sync', runId: 'run-1' }, 'backups');
      handler.setSyncRuns({
        get: async () => ({ startedAt: day(1), lastWriteAt: day(2), created: [] }) as never,
      });
      tasks.forEach((task, at) => {
        task.Subject = `written since ${at + 1}`;
        task.LastModifiedDate = at === 0 ? day(2) : day(3);
      });

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(org.sent.flatMap(({ rows }) => rows.map((row) => row.Id))).toEqual([tasks[0].Id]);
      expect(tasks[2].Subject).toBe('written since 3');
      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'partial',
        totalRestored: 1,
        keptChanged: { total: 2, objects: [{ objectApiName: 'Task', count: 2 }] },
      });
    });

    it('are put back by the restore of what a Sync run wrote over, when an update of the run that got no answer wrote them once it had ended', async () => {
      const { org, tasks } = await backedUp();
      const kept = deps.configStore.get<Record<string, unknown>>('backup:bk-1');
      deps.configStore.set('backup:bk-1', { ...kept, origin: 'sync', runId: 'run-1' }, 'backups');
      // To the second, as the org dates a record.
      const now = Math.floor(Date.now() / 1_000) * 1_000;
      const ago = (minutes: number): string => new Date(now - minutes * 60_000).toISOString();
      const [user, colleague] = ['005000000000001AAA', '005000000000002AAA'];
      const overwritesOpen = [
        { objectApiName: 'Task', ids: tasks.map(({ Id }) => Id), at: ago(30) },
      ];
      handler.setSyncRuns({
        get: async () =>
          ({
            runId: 'run-1',
            runUserId: user,
            startedAt: ago(40),
            lastWriteAt: ago(30),
            created: [],
            overwritesOpen,
          }) as never,
      });
      tasks.forEach((task, at) => {
        task.Subject = `written since ${at + 1}`;
        task.LastModifiedDate = ago(26);
        task.LastModifiedById = at === 2 ? colleague : user;
      });

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(tasks.map((task) => task.Subject)).toEqual([
        'as backed up',
        'as backed up',
        'written since 3',
      ]);
      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'partial',
        totalRestored: 2,
        keptChanged: { total: 1, objects: [{ objectApiName: 'Task', count: 1 }] },
        message: expect.stringContaining("2 Task record(s) the run's user last changed after"),
      });
      expect(org.sent).toHaveLength(1);
    });

    it('are left as someone else made them while a Sync run was still writing, or by hand in a pause of a session', async () => {
      const [user, colleague] = ['005000000000001AAA', '005000000000002AAA'];
      const minute = (n: number): string => new Date(Date.UTC(2026, 9, 2, 9, n)).toISOString();
      const { org, tasks } = await backedUp();
      const kept = deps.configStore.get<Record<string, unknown>>('backup:bk-1');
      deps.configStore.set('backup:bk-1', { ...kept, origin: 'sync', runId: 'run-1' }, 'backups');
      handler.setSyncRuns({
        get: async () =>
          ({
            runId: 'run-1',
            runUserId: user,
            startedAt: minute(0),
            lastWriteAt: minute(40),
            clock: [{ at: minute(0), ahead: 0 }],
            realtime: true,
            pauses: [{ from: minute(1), to: minute(39) }],
            created: [],
            overwritten: [{ objectApiName: 'Task', ids: tasks.map(({ Id }) => Id) }],
          }) as never,
      });
      // The run wrote all three in its first minute, and others in its last.
      const changes = [
        [0, user],
        [20, colleague],
        [25, user],
      ] as const;
      tasks.forEach((task, at) => {
        task.Subject = `written ${at + 1}`;
        task.LastModifiedDate = minute(changes[at][0]);
        task.LastModifiedById = changes[at][1];
      });

      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');

      expect(tasks.map((task) => task.Subject)).toEqual(['as backed up', 'written 2', 'written 3']);
      expect(org.sent.flatMap(({ rows }) => rows.map((row) => row.Id))).toEqual([tasks[0].Id]);
      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'partial',
        totalRestored: 1,
        keptChanged: { total: 2, objects: [{ objectApiName: 'Task', count: 2 }] },
        message: expect.stringContaining(
          '; 2 changed or deleted since the Sync run were left as they are ' +
            'unless the restore includes them',
        ),
      });

      await send('dataops:rollback', { operationId: 'bk-1', includeChanged: true }, 'rb-2');
      expect(tasks.map((task) => task.Subject)).toEqual(Array(3).fill('as backed up'));
    });

    it('are not touched by the restore of what a Sync run wrote over while the org may still be writing them for the run', async () => {
      const { org, tasks } = await backedUp();
      const kept = deps.configStore.get<Record<string, unknown>>('backup:bk-1');
      deps.configStore.set('backup:bk-1', { ...kept, origin: 'sync', runId: 'run-1' }, 'backups');
      const at = new Date(Date.now() - 60_000).toISOString();
      const overwritesOpen = [{ objectApiName: 'Task', ids: tasks.map(({ Id }) => Id), at }];
      handler.setSyncRuns({
        get: async () => ({ runId: 'run-1', lastWriteAt: at, overwritesOpen }) as never,
      });
      for (const task of tasks) task.Subject = 'as the run wrote it';

      for (const includeChanged of [false, true]) {
        await send(
          'dataops:rollback',
          { operationId: 'bk-1', includeChanged },
          `rb-${includeChanged}`,
        );
        expect(last('dataops:error')).toMatchObject({
          code: 'RESTORE_CALL_UNDERWAY',
          message: expect.stringContaining('Nothing was restored.'),
        });
      }
      expect(org.sent).toEqual([]);
      expect(last('dataops:rollback:response')).toBeUndefined();
    });

    it('are not touched by the restore of what a Sync run wrote over while the file of what its removals did does not read, which it names', async () => {
      const { org, tasks } = await backedUp();
      const kept = deps.configStore.get<Record<string, unknown>>('backup:bk-1');
      const runId = 'sandforge-sync-44ecec1b-b6ab-48f8-bbcb-e5cd61e2ebb3';
      deps.configStore.set('backup:bk-1', { ...kept, origin: 'sync', runId }, 'backups');
      for (const task of tasks) task.Subject = 'as the run wrote it';
      const folder = mkdtempSync(join(tmpdir(), 'sf-restore-sync-run-'));
      try {
        mkdirSync(join(folder, 'sync-runs'));
        copyFileSync(writtenEarlier('syncRun'), join(folder, 'sync-runs', `${runId}.ndjson`));
        const removals = join(folder, 'sync-runs', `${runId}.removal.json`);
        writeFileSync(removals, '{"version":1,"undo":{');
        handler.setSyncRuns(nodeSyncRunCreations(folder));

        for (const includeChanged of [false, true]) {
          const id = `rb-${includeChanged}`;
          await send('dataops:rollback', { operationId: 'bk-1', includeChanged }, id);
          expect(last('dataops:error')).toMatchObject({
            code: 'RUN_UNREAD',
            message: expect.stringContaining(removals),
          });
        }
        expect(org.sent).toEqual([]);
        expect(last('dataops:rollback:response')).toBeUndefined();

        // The way out its message gives.
        rmSync(removals);
        await send('dataops:rollback', { operationId: 'bk-1', includeChanged: true }, 'rb-1');
        expect(tasks.map((task) => task.Subject)).toEqual(Array(3).fill('as backed up'));
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    });

    it('are not restored while the org may still be masking them for a run that stopped during a call, and are once it can no longer', async () => {
      const { org, tasks } = await backedUp();
      const masked = tasks.map(({ Id }) => ({ Id, Subject: 'masked' }));
      const stoppedAgo = (minutes: number): void =>
        new MaskingCheckpointStore(deps.configStore!).save({
          id: 'mask-1',
          orgId: 'org-1',
          templateId: 'tpl-gdpr-standard',
          fingerprint: 'a'.repeat(64),
          savedAt: new Date(Date.now() - minutes * 60_000).toISOString(),
          objects: [
            {
              objectApiName: 'Task',
              done: true,
              afterId: tasks[2].Id,
              refused: [],
              unconfirmed: masked.flatMap(unconfirmedRowOf),
            },
          ],
        });

      stoppedAgo(1);
      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');
      expect(last('dataops:error')).toMatchObject({
        code: 'RESTORE_CALL_UNDERWAY',
        message: expect.stringMatching(
          /Nothing was restored\. 3 Task record\(s\): .*ask again from \S+, in about 9 minute\(s\)/,
        ),
        retryAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/),
      });
      const { message, retryAt } = last('dataops:error') as Record<string, unknown>;
      expect(message).toContain(`ask again from ${String(retryAt)},`);
      expect(last('dataops:rollback:response')).toBeUndefined();

      // The org ran the call: what it sent is there, and is restored at once.
      for (const task of tasks) task.Subject = 'masked';
      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-2');
      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'success',
        totalRestored: 3,
      });
      expect(tasks.map((task) => task.Subject)).toEqual(Array(3).fill('as backed up'));

      // Never run by the org, ten minutes on: it can run it no more.
      stoppedAgo(11);
      await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-3');
      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'success',
        totalUnchanged: 3,
      });
      expect(org.sent).toHaveLength(1);
    });

    describe('over a Bulk API job of another run whose sender is gone, which cannot be read back', () => {
      const JOB = '750000000000001AAA';
      const minutesLater = (minutes: number): void => {
        vi.setSystemTime(Date.now() + minutes * 60_000);
      };
      /** Three tasks backed up, then changed, and a job of a Sync left out over them. */
      async function jobLeft(refused: string) {
        vi.useFakeTimers({ toFake: ['Date'] });
        onTestFinished(() => void vi.useRealTimers());
        const { org, tasks } = await backedUp();
        for (const task of tasks) task.Subject = 'changed since';
        org.jobRefused = refused;
        const run = new CallsOut({ orgId: 'org-1', runId: 'sync-1', by: 'sync' });
        run.goes({ doing: 'update', objectApiName: 'Task', rows: 3 });
        run.opened('Task', JOB);
        return { org, tasks };
      }

      it('are restored once it is priced to have ended, when the org says it does not hold it', async () => {
        const { org, tasks } = await jobLeft('NOT_FOUND');

        await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');
        expect(last('dataops:error')).toMatchObject({
          code: 'RESTORE_CALL_UNDERWAY',
          message: expect.stringMatching(/ask again from/),
        });
        expect(last('dataops:error')).not.toHaveProperty('unreadJobs');
        expect(org.sent).toEqual([]);

        minutesLater(30);
        await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-2');
        expect(last('dataops:rollback:response')).toMatchObject({
          status: 'success',
          totalRestored: 3,
        });
        expect(tasks.map((task) => task.Subject)).toEqual(Array(3).fill('as backed up'));
      });

      it('are restored once a person says it has ended, when the org refuses to be asked: the refusal names it to the page', async () => {
        const { org, tasks } = await jobLeft('INSUFFICIENT_ACCESS');
        minutesLater(24 * 60);

        await send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');
        expect(last('dataops:error')).toMatchObject({
          code: 'RESTORE_CALL_UNDERWAY',
          unreadJobs: [JOB],
        });
        // The page has a button for it: no flag is named there.
        expect(last('dataops:error')?.message).not.toContain('--accept-unread-job');
        expect(org.sent).toEqual([]);

        await send('dataops:rollback', { operationId: 'bk-1', acceptUnreadJobs: [JOB] }, 'rb-2');
        expect(last('dataops:rollback:response')).toMatchObject({
          status: 'success',
          totalRestored: 3,
        });
        expect(tasks.map((task) => task.Subject)).toEqual(Array(3).fill('as backed up'));
      });
    });

    it('are not restored while the org may still be putting back what a restore killed during a call sent, and are once it has', async () => {
      const { org, tasks } = await backedUp();
      for (const task of tasks) task.Subject = 'as backed up later';
      await send('backup:execute', { objects: ['Task'] }, 'bk-2');
      let landed: (() => void) | undefined;
      const killed = new Promise<void>((reached) => {
        org.held = (runs) => {
          landed = runs;
          reached();
        };
      });
      void send('dataops:rollback', { operationId: 'bk-1' }, 'rb-1');
      await killed;
      org.held = undefined;
      // The window that restored is gone: the next one knows what it noted.
      openHandler();

      await send('dataops:rollback', { operationId: 'bk-2' }, 'rb-2');
      expect(last('dataops:error')).toMatchObject({
        code: 'RESTORE_CALL_UNDERWAY',
        message: expect.stringMatching(
          /^A restore of this org stopped .* Nothing was restored\. 3 Task record\(s\): .*ask again from \S+, in about 10 minute\(s\)$/,
        ),
      });
      expect(org.sent).toEqual([]);

      landed?.();
      expect(tasks.map((task) => task.Subject)).toEqual(Array(3).fill('as backed up'));
      await send('dataops:rollback', { operationId: 'bk-2' }, 'rb-3');
      expect(last('dataops:rollback:response')).toMatchObject({
        status: 'success',
        totalRestored: 3,
      });
      expect(tasks.map((task) => task.Subject)).toEqual(Array(3).fill('as backed up later'));
    });
  });
});
