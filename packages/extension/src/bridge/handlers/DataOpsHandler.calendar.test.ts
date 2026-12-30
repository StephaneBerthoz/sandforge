import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BaseMessage } from '@sandforge/shared';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AnonymizationTemplateStore } from '../../modules/dataops/AnonymizationTemplateStore.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import {
  CALENDAR,
  CALENDAR_FIELDS,
  anEventThatInvites,
  readCalendar,
  type CalendarRow,
} from '../../test/calendarOrg.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { DataOpsHandler } from './DataOpsHandler.js';
import { DataOpsVerifyHandler } from './DataOpsVerifyHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';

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

/*
 * An event that invites two users, three rows of Event, masked and put back:
 * in an org that takes no update of a copy, and writes the copies as it
 * writes the event.
 */

const COPIES = ['00U000000000010AAA', '00U000000000011AAA'];
/** What Salesforce alone writes of an event, beside the fields the test calendar has. */
const SYSTEM = [
  { name: 'CreatedDate', type: 'datetime' },
  { name: 'IsDeleted', type: 'boolean' },
  { name: 'IsArchived', type: 'boolean' },
].map((field) => ({ ...field, createable: false, updateable: false }));
const TEMPLATE = 'tpl-saved-events';

class InvitingOrg {
  /** The rows of every update sent, in order. */
  readonly sent: CalendarRow[] = [];
  /** Whether the copies take what their event is written, as Salesforce has them do. */
  copiesFollow = true;
  /** Whether the org refuses to count the copies alone. */
  countsNoCopy = false;
  /** The fields it no longer has, or hides. */
  readonly gone = new Set<string>();
  /** Whether it refuses to read a row by its Id. */
  readsNoneById = false;
  readonly events: CalendarRow[] = anEventThatInvites()['Event'].map((row) => ({
    ...row,
    IsDeleted: false,
    IsArchived: false,
    CreatedDate: '2026-01-05T09:00:00.000+0000',
  }));

  subjects(): unknown[] {
    return this.events.map((row) => row['Subject']);
  }

  private async query(soql: string) {
    if (soql === 'SELECT Id FROM Organization') {
      return { records: [{ Id: '00D000000000001AAA' }], done: true, totalSize: 1 };
    }
    if (this.countsNoCopy && soql.includes('IsChild = true')) throw new Error('QUERY_TIMEOUT');
    if (this.readsNoneById && soql.includes('Id IN (')) {
      throw Object.assign(new Error('no'), { errorCode: 'QUERY_TIMEOUT' });
    }
    const rows = readCalendar({ Event: this.events }, soql);
    return { records: soql.includes('COUNT()') ? [] : rows, done: true, totalSize: rows.length };
  }

  private write(rows: CalendarRow[]) {
    this.sent.push(...rows);
    return rows.map((sent) => {
      const row = this.events.find((each) => each['Id'] === sent['Id']);
      if (row?.['IsChild'] === true) {
        const message = 'you may not edit a copy of an event but for its reminder';
        return { success: false, id: sent['Id'], errors: [{ message, statusCode: 'REFUSED' }] };
      }
      Object.assign(row ?? {}, sent);
      const values = Object.fromEntries(Object.entries(sent).filter(([field]) => field !== 'Id'));
      if (this.copiesFollow) {
        for (const copy of this.events) if (copy['IsChild'] === true) Object.assign(copy, values);
      }
      return { success: true, id: sent['Id'], errors: [] };
    });
  }

  readonly connection = {
    query: vi.fn((soql: string) => this.query(soql)),
    queryMore: vi.fn(),
    describe: vi.fn(async (name: string) => ({
      name,
      label: name,
      createable: true,
      updateable: true,
      deletable: true,
      queryable: true,
      fields: [...CALENDAR_FIELDS[name], ...SYSTEM]
        .filter((field) => !this.gone.has(field.name))
        .map((field) => ({ ...field, label: field.name, permissionable: field.updateable })),
      recordTypeInfos: [],
      childRelationships: [],
    })),
    sobject: vi.fn(() => ({
      update: vi.fn(async (rows: CalendarRow[]) => this.write(rows)),
      upsert: vi.fn(async (rows: CalendarRow[]) => this.write(rows)),
    })),
    soap: { undelete: vi.fn(async () => []) },
  };
}

describe('DataOpsHandler — an event and its copies in the calendars of the users it invites', () => {
  let org: InvitingOrg;
  let deps: HandlerDeps;
  let handler: DataOpsHandler;
  let verifier: DataOpsVerifyHandler;
  let folder: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    folder = await mkdtemp(join(tmpdir(), 'sandforge-calendar-'));
    org = new InvitingOrg();
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    new AnonymizationTemplateStore(store).save({
      id: TEMPLATE,
      name: 'Events',
      description: '',
      complianceFramework: 'custom',
      rules: [{ fieldPattern: 'Event.Subject', ruleType: 'hash', description: '' }],
      saved: true,
      createdAt: '2026-10-01T00:00:00.000Z',
    });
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
      services: { getSandforgeSetting: (_key: string, fallback: unknown) => fallback },
      infraServices: {
        productionGuard: new ProductionGuard({ requestConfirmation: async () => true }),
        backgroundRegistry: new BackgroundOperationRegistry(),
      },
      nextId: () => String(++ids),
    } as unknown as HandlerDeps;
    handler = new DataOpsHandler(deps);
    verifier = new DataOpsVerifyHandler(deps);
    const backups = new BackupRecordStore(nodeBackupFiles(folder));
    handler.setBackupRecordStore(backups);
    verifier.setBackupRecordStore(backups);
  });

  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  /** Ask the handler what the page, or the command line, asks, and answer what it said. */
  async function ask(
    type: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const asked = { id: `req-${type}`, type, timestamp: Date.now(), payload } as BaseMessage;
    const to = type === 'dataops:anonymize:verify' ? verifier : handler;
    await to.handle(inboundRequest(asked));
    const said = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: Record<string, unknown> });
    const answer = said.filter((message) => message.type === `${type}:response`).at(-1);
    if (!answer) throw new Error(JSON.stringify(said.at(-1)?.payload));
    return answer.payload;
  }

  const masking = { orgId: 'org-1', templateId: TEMPLATE, objects: ['Event'] };

  it('masks the event alone, which Salesforce writes its copies with, and says how many it left to it', async () => {
    const result = await ask('dataops:anonymize', { ...masking, snapshot: true });

    expect(org.sent.map((row) => row['Id'])).toEqual([CALENDAR.event]);
    expect(new Set(org.subjects()).size).toBe(1);
    expect(org.subjects()).not.toContain('Visit');
    expect(result).toMatchObject({
      status: 'success',
      recordsFailed: 0,
      objects: [{ objectApiName: 'Event', total: 3, processed: 3, nothingToMask: 2, copies: 2 }],
    });
    expect(result['message']).toContain(
      "2 copies of events in invitees' calendars were not written: Salesforce writes them with the event.",
    );
    // What they held is masked with the event: none of them held nothing to mask.
    expect(result['message']).toContain('Anonymization completed: 3 records processed.');
    expect(result).not.toHaveProperty('recordsNothingToMask');
  });

  /** The calendar of one user it invites: their copy is in the filter, and the event is not. */
  const inOneCalendar = { ...masking, where: `OwnerId = '${CALENDAR.ada}'` };

  it('ends in part when a copy keeps what it held, its event outside the filter, and says what masks it', async () => {
    const result = await ask('dataops:anonymize', inOneCalendar);

    expect(org.sent).toEqual([]);
    expect(org.subjects()).toEqual(['Visit', 'Visit', 'Visit']);
    expect(result).toMatchObject({
      status: 'partial',
      recordsProcessed: 0,
      recordsFailed: 0,
      recordsNotMasked: 1,
      objects: [
        {
          objectApiName: 'Event',
          total: 1,
          processed: 0,
          failed: 0,
          notMasked: 1,
          copies: 1,
          copiesLeft: 1,
          copiesLeftIds: [COPIES[0]],
        },
      ],
    });
    expect(result['message']).toContain(
      "1 copy of an event in an invitee's calendar still holds what the masking was to replace " +
        `(${COPIES[0]}): Salesforce writes a copy with its event alone. Mask the event itself, or ` +
        'widen the filter to take it in.',
    );
  });

  it('counts as masked no copy it could not read again, and says so', async () => {
    org.readsNoneById = true;

    const result = await ask('dataops:anonymize', masking);

    expect(org.sent.map((row) => row['Id'])).toEqual([CALENDAR.event]);
    expect(result).toMatchObject({
      status: 'partial',
      recordsNotMasked: 2,
      objects: [{ processed: 1, notMasked: 2, copies: 2, copiesLeft: 2, copiesNotRead: 2 }],
    });
    expect(result['message']).toContain(
      "2 copies of events in invitees' calendars were not read again once the events were written " +
        '(QUERY_TIMEOUT), and may still hold what the masking was to replace: verify the masking, ' +
        'or mask the events again.',
    );
  });

  it('counts as done a copy that holds nothing a masking would change', async () => {
    for (const row of org.events) row['Subject'] = null;

    const result = await ask('dataops:anonymize', inOneCalendar);

    expect(result).toMatchObject({
      status: 'success',
      objects: [{ processed: 1, notMasked: 0, nothingToMask: 1, copies: 1 }],
    });
  });

  it('says before a run held to a filter that a copy whose event it leaves out keeps its value', async () => {
    const held = await ask('dataops:anonymize:coverage', inOneCalendar);
    const whole = await ask('dataops:anonymize:coverage', masking);

    expect(held['objects']).toMatchObject([{ count: 1, copies: 1, copiesUnderFilter: true }]);
    expect(whole['objects']).toMatchObject([{ count: 3, copies: 2 }]);
    expect(JSON.stringify(whole['objects'])).not.toContain('copiesUnderFilter');
  });

  it('says before the run how many of the rows it counts are copies, and shows the event alone', async () => {
    const coverage = await ask('dataops:anonymize:coverage', masking);
    const preview = await ask('dataops:anonymize:preview', masking);

    expect(coverage['objects']).toMatchObject([{ objectApiName: 'Event', count: 3, copies: 2 }]);
    expect(preview['objects']).toMatchObject([
      { objectApiName: 'Event', rows: [{ id: CALENDAR.event, before: { Subject: 'Visit' } }] },
    ]);
    expect(org.sent).toEqual([]);
  });

  it('says the copies were not counted when the org gives no count of them', async () => {
    org.countsNoCopy = true;

    const coverage = await ask('dataops:anonymize:coverage', masking);

    expect(coverage['objects']).toMatchObject([{ objectApiName: 'Event', count: 3, copies: null }]);
  });

  it('has the verification of the masking find a copy that kept what its event held', async () => {
    org.copiesFollow = false;
    const masked = await ask('dataops:anonymize', { ...masking, snapshot: true });
    expect(masked).toMatchObject({ status: 'partial', recordsProcessed: 1, recordsNotMasked: 2 });
    const { snapshot } = masked;

    const found = await ask('dataops:anonymize:verify', {
      orgId: 'org-1',
      backupId: (snapshot as { operationId: string }).operationId,
    });

    expect(found).toMatchObject({
      verdict: 'left',
      objects: [{ objectApiName: 'Event', fields: [{ fieldApiName: 'Subject', leftIds: COPIES }] }],
    });
  });

  it('puts the event back and leaves its copies to Salesforce, which writes them with it', async () => {
    const { snapshot } = await ask('dataops:anonymize', { ...masking, snapshot: true });
    org.sent.length = 0;

    const restored = await ask('dataops:rollback', {
      orgId: 'org-1',
      operationId: (snapshot as { operationId: string }).operationId,
    });

    expect(org.sent.map((row) => row['Id'])).toEqual([CALENDAR.event]);
    expect(org.subjects()).toEqual(['Visit', 'Visit', 'Visit']);
    expect(restored).toMatchObject({ status: 'success', totalRestored: 1, totalFailed: 0 });
    expect(restored['message']).toBe(
      "Rollback completed: 1 records restored; 2 copies of events in invitees' calendars were not " +
        'written: Salesforce writes them with the event',
    );
  });

  it('names an event once for a field the org no longer has, and none of its copies', async () => {
    const { snapshot } = await ask('dataops:anonymize', { ...masking, snapshot: true });
    org.gone.add('Subject');

    const restored = await ask('dataops:rollback', {
      orgId: 'org-1',
      operationId: (snapshot as { operationId: string }).operationId,
    });

    const said = JSON.stringify(restored);
    expect(restored).toMatchObject({ status: 'partial' });
    expect(said).toContain(CALENDAR.event);
    for (const copy of COPIES) expect(said).not.toContain(copy);
  });
});
