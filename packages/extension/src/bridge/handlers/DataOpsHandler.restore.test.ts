import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BaseMessage } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { realDescribe, writeRefusal } from '../../test/realDescribes.js';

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

interface Field {
  name: string;
  type: string;
  createable: boolean;
  updateable: boolean;
  permissionable: boolean;
  referenceTo?: string[];
}

/** Fields of a standard object, as a real org describes them. */
function fieldsOf(objectApiName: string, names: readonly string[]): Field[] {
  const described = realDescribe(objectApiName);
  return names.map((name) => {
    const [type, ...flags] = described?.fields[name] ?? [];
    if (type === undefined) throw new Error(`${objectApiName}.${name} is not in the describes.`);
    const createable = flags.includes('create');
    const updateable = flags.includes('update');
    return { name, type, createable, updateable, permissionable: createable || updateable };
  });
}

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
  /** The orders of undelete the org was given, as object names. */
  readonly undeleted: string[] = [];

  constructor(readonly objects: RestoreObject[]) {
    vi.mocked(getJsforceConnection).mockResolvedValue(this.connection as never);
  }

  object(name: string): RestoreObject {
    const found = this.objects.find((o) => o.name === name);
    if (!found) throw new Error(`${name} is not in the org.`);
    return found;
  }

  /** Delete a record, and what goes along with it. */
  delete(object: string, id: string): void {
    const of = this.object(object);
    const at = of.rows.findIndex((row) => row.Id === id);
    if (at >= 0) of.bin.push(...of.rows.splice(at, 1));
    for (const child of this.objects) {
      if (child.parent?.object !== object) continue;
      const field = child.parent.field;
      for (const row of [...child.rows]) if (row[field] === id) this.delete(child.name, row.Id);
    }
  }

  private undelete(id: string): { success: boolean; id: string } {
    for (const object of this.objects) {
      const at = object.bin.findIndex((row) => row.Id === id);
      if (at < 0) continue;
      const parent = object.parent;
      const parentId = parent ? object.bin[at][parent.field] : undefined;
      // Deleted with its parent, a record does not come back before it.
      if (parent && this.object(parent.object).bin.some((row) => row.Id === parentId)) {
        return { success: false, id };
      }
      this.undeleted.push(object.name);
      this.bringBack(object, id);
      return { success: true, id };
    }
    return { success: false, id };
  }

  private bringBack(object: RestoreObject, id: string): void {
    const at = object.bin.findIndex((row) => row.Id === id);
    if (at < 0) return;
    object.rows.push(...object.bin.splice(at, 1));
    for (const child of this.objects) {
      if (child.parent?.object !== object.name) continue;
      const field = child.parent.field;
      for (const row of [...child.bin]) if (row[field] === id) this.bringBack(child, row.Id);
    }
  }

  private async query(soql: string, options?: { scanAll?: boolean }) {
    this.statements.push(soql);
    if (soql.includes(' FROM Organization')) {
      return { records: [{ Id: '00D000000000001AAA' }], done: true, totalSize: 1 };
    }
    const of = this.objects.find((o) => new RegExp(` FROM ${o.name}\\b`).test(soql));
    if (!of) return { records: [], done: true, totalSize: 0 };
    const all = options?.scanAll === true;
    const inBin = /\bIsDeleted = true\b/.test(soql);
    let kept = inBin ? (all ? of.bin : []) : of.rows.filter((r) => all || r.IsArchived !== true);
    if (all && !inBin && !/\bIsDeleted = false\b/.test(soql)) kept = [...kept, ...of.bin];
    const after = /\bId > '(\w+)'/.exec(soql)?.[1];
    const ids = /\bId IN \(([^)]*)\)/.exec(soql)?.[1]?.replace(/['\s]/g, '').split(',');
    kept = kept.filter((r) => (!after || r.Id > after) && (!ids || ids.includes(r.Id)));
    if (soql.startsWith('SELECT COUNT()'))
      return { records: [], done: true, totalSize: kept.length };
    kept = kept.slice(0, Number(/\bLIMIT (\d+)/.exec(soql)?.[1] ?? kept.length));
    const fields = (/^SELECT (.+?) FROM /.exec(soql)?.[1] ?? '').split(',').map((f) => f.trim());
    return {
      records: kept.map((row) => ({
        attributes: { type: of.name },
        ...Object.fromEntries(fields.map((field) => [field, row[field] ?? null])),
      })),
      done: true,
      totalSize: kept.length,
    };
  }

  private async write(of: RestoreObject, batch: Row[]) {
    this.sent.push({ object: of.name, rows: batch.map((row) => ({ ...row })) });
    return batch.map((sent) => {
      const refused = writeRefusal(of.name, 'update', sent);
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
      Object.assign(row, sent);
      return { success: true, id: sent.Id };
    });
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
        fields: this.object(name).fields,
        recordTypeInfos: [],
        childRelationships: [],
      }),
      sobject: (name: string) => ({
        upsert: (batch: Row[]) => this.write(this.object(name), batch),
      }),
      soap: { undelete: async (ids: string[]) => ids.map((id) => this.undelete(id)) },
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
  });

  afterEach(() => rm(dir, { recursive: true, force: true }));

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

  function last(type: string): Record<string, unknown> | undefined {
    return vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map((call) => call[0] as Posted)
      .filter((message) => message.type === type)
      .at(-1)?.payload;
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
});
