import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BaseMessage,
  SubjectRequestLogEntry,
  SubjectSearchResult,
  SubjectTexts,
} from '@sandforge/shared';

import type { SaveDialogAdapter } from '../../adapters/fs/SaveDialogAdapter.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { noFieldClassified } from '../../test/noFieldClassified.js';
import { lookupField, textField, textsOrg } from '../../test/textsOrg.js';
import { DataOpsComplianceHandler } from './DataOpsComplianceHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';

/** The objects what the org runs was read on, the last time it was. */
const read = vi.hoisted(() => ({ on: [] as string[] }));

vi.mock('../../modules/forge/TargetAutomationReader.js', () => ({
  TargetAutomationReader: class {
    read(_orgId: string, objects: readonly string[]) {
      read.on = [...objects];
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

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));

/**
 * What the texts of an org say of the person of an erasure, through the
 * page's own requests: said in the review, taken out or left, said in the
 * result and in the log of the request.
 */

const EMAIL = 'rkessler@web.example';
const CONTACT = '003000000000001AAA';
const CASE = '500000000000001AAA';

const LAST_CHANGE = [
  textField('LastModifiedDate', 'datetime', { updateable: false }),
  lookupField('LastModifiedById'),
];

const theirOrg = () =>
  textsOrg({
    Contact: {
      fields: [
        lookupField('Id'),
        textField('Name', 'string', { nameField: true, updateable: false, filterable: true }),
        textField('FirstName', 'string'),
        textField('LastName', 'string', { nillable: false }),
        textField('Email', 'email', { filterable: true }),
        textField('Phone', 'phone'),
        textField('Title', 'string'),
        textField('Description', 'textarea'),
        ...LAST_CHANGE,
      ],
      rows: [
        {
          Id: CONTACT,
          LastModifiedDate: '2026-01-05T09:00:00.000+0000',
          Name: 'Robert Kessler',
          FirstName: 'Robert',
          LastName: 'Kessler',
          Email: EMAIL,
          Phone: '(212) 555-0147',
          Title: 'Assistant of Robert Kessler',
          Description: 'Robert Kessler called from his new number (212) 555-0199.',
        },
      ],
      children: [{ childSObject: 'Case', field: 'ContactId' }],
    },
    Case: {
      fields: [
        lookupField('Id'),
        lookupField('ContactId'),
        textField('Subject', 'string'),
        textField('Description', 'textarea', { updateable: false }),
        ...LAST_CHANGE,
      ],
      rows: [
        {
          Id: CASE,
          ContactId: CONTACT,
          Subject: 'RE: Robert Kessler - refund',
          Description: 'Mr Kessler wants a refund.',
        },
      ],
    },
  });

function connectionOf(org: ReturnType<typeof textsOrg>) {
  return {
    ...org,
    limitInfo: {},
    sobject: (name: string) => ({
      update: (rows: Array<Record<string, unknown>>) => org.update(name, rows),
      destroy: (ids: string[]) => org.destroy(name, ids),
    }),
    destroy: (name: string, ids: string[]) => org.destroy(name, ids),
    tooling: {
      query: async (soql: string) => noFieldClassified(soql),
      queryMore: async () => ({ done: true, records: [] }),
    },
    soap: { getServerTimestamp: async () => ({ timestamp: new Date().toISOString() }) },
  };
}

interface EraseAnswer {
  texts?: SubjectTexts;
  written?: unknown;
  outcome?: { done: number; failed: number };
}

describe('DataOpsComplianceHandler, the texts that name the person', () => {
  let org: ReturnType<typeof textsOrg>;
  let deps: HandlerDeps;
  let handler: DataOpsComplianceHandler;

  beforeEach(() => {
    org = theirOrg();
    vi.mocked(getJsforceConnection).mockResolvedValue(connectionOf(org) as never);
    const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
    configStore.initialize();
    let id = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      orgManager: { getOrg: vi.fn(() => ({ orgType: 'Sandbox', alias: 'dev' })) },
      orgRegistry: {},
      configStore,
      nextId: () => String(++id),
      infraServices: { productionGuard: new ProductionGuard(), piiDetector: new PIIDetector() },
    } as unknown as HandlerDeps;
    handler = new DataOpsComplianceHandler(deps, { save: vi.fn() } as unknown as SaveDialogAdapter);
  });

  async function ask<T>(type: string, payload: object): Promise<T> {
    await handler.handle(inboundRequest({ id: type, type, timestamp: Date.now(), payload }));
    const said = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload?: unknown });
    const answered = said.filter((message) => message.correlationId === type).at(-1);
    expect(answered?.type).toBe(`${type}:response`);
    return answered?.payload as T;
  }

  async function eraseThem(payload: object): Promise<EraseAnswer> {
    const { requestId } = await ask<SubjectSearchResult>('dataops:dsr:search', {
      orgId: 'org-1',
      objects: ['Contact'],
      email: EMAIL,
    });
    return ask<EraseAnswer>('dataops:dsr:erase', {
      orgId: 'org-1',
      requestId,
      records: [{ objectApiName: 'Contact', ids: [CONTACT] }],
      ...payload,
    });
  }

  const lastErased = async () => {
    const { entries } = await ask<{ entries: SubjectRequestLogEntry[] }>('dataops:dsr:log', {});
    return entries[0].events.at(-1);
  };

  it('names in the review the texts it takes the person out of, and those it leaves', async () => {
    const { texts, written } = await eraseThem({ mode: 'anonymize', dryRun: true });
    expect(texts?.replaced.map((t) => `${t.objectApiName}.${t.fieldApiName}`)).toEqual([
      'Contact.Title',
      'Contact.Description',
      'Case.Subject',
    ]);
    expect(texts?.left).toMatchObject([
      { objectApiName: 'Case', fieldApiName: 'Description', records: 1, why: 'readOnly' },
    ]);
    // What the org runs is read on the case too.
    expect(written).toEqual([
      { objectApiName: 'Contact', records: 1 },
      { objectApiName: 'Case', records: 1 },
    ]);
    expect(org.updates).toEqual([]);
  });

  it('takes them out in place, and says so in its result and in the log of the request', async () => {
    const { texts, outcome } = await eraseThem({ mode: 'anonymize', dryRun: false });
    expect(org.rowsOf('Contact')[0]).toMatchObject({
      Title: expect.not.stringContaining('Kessler'),
      Description: expect.not.stringMatching(/Kessler|555-0199/),
    });
    expect(org.rowsOf('Case')[0]).toMatchObject({
      Subject: expect.not.stringContaining('Kessler'),
      Description: 'Mr Kessler wants a refund.',
    });
    expect(outcome).toMatchObject({
      done: 1,
      failed: 0,
      objects: [{ objectApiName: 'Contact', done: 1, failed: 0 }],
    });
    expect(texts).toMatchObject({ asked: true, wrote: { done: 1, failed: 0 } });
    expect(texts?.left).toMatchObject([{ fieldApiName: 'Description', why: 'readOnly' }]);
    expect(await lastErased()).toMatchObject({ texts: { replaced: 3, left: 1 } });
    // Neither the answer nor the log holds a value or an Id.
    expect(JSON.stringify([texts, await lastErased()])).not.toMatch(/Kessler|00300|50000/);
  });

  it('writes the number of their phone field in each text that holds it, in the layout found there', async () => {
    const [[contact], [subject]] = [org.rowsOf('Contact'), org.rowsOf('Case')];
    contact.Phone = '01 98 76 54 32';
    contact.Description = 'Robert Kessler: +33 1 98 76 54 32, before 0198765433.';
    subject.Subject = 'Tel 01.98.76.54.32';
    await eraseThem({ mode: 'anonymize', dryRun: false });

    const [last] = /\d\d \d\d$/.exec(String(org.rowsOf('Contact')[0].Phone)) ?? [];
    expect(org.rowsOf('Contact')[0]).toMatchObject({
      Phone: `06 39 98 ${last}`,
      Description: expect.stringMatching(
        new RegExp(`: \\+33 6 39 98 ${last}, before 063998(?!${last?.replace(' ', '')})\\d{4}\\.$`),
      ),
    });
    expect(org.rowsOf('Case')[0].Subject).toBe(`Tel 06.39.98.${last?.replace(' ', '.')}`);
  });

  it('says what a delete leaves in the texts of the records that stay', async () => {
    const { texts } = await eraseThem({ mode: 'delete', dryRun: false });
    expect(texts).toMatchObject({
      asked: false,
      replaced: [{ objectApiName: 'Case', fieldApiName: 'Subject', records: 1 }],
    });
    expect(org.rowsOf('Case')[0].Subject).toBe('RE: Robert Kessler - refund');
    expect(read.on).toEqual(['Contact']);
    expect(await lastErased()).toMatchObject({ texts: { replaced: 0, left: 2 } });
  });

  it('takes the person out of them before the delete, when asked', async () => {
    const { texts, outcome } = await eraseThem({
      mode: 'delete',
      dryRun: false,
      replaceTexts: true,
    });
    expect(org.rowsOf('Case')[0].Subject).toBe('RE: [REDACTED] - refund');
    expect(org.rowsOf('Contact')).toEqual([]);
    expect(texts).toMatchObject({ asked: true, wrote: { done: 1, failed: 0 } });
    expect(outcome).toMatchObject({
      done: 1,
      failed: 0,
      objects: [{ objectApiName: 'Contact', done: 1, failed: 0 }],
    });
    // Read on both, and told apart in the audit trail.
    expect(read.on).toEqual(['Contact', 'Case']);
    const [entry] = new AuditTrailStore(deps.configStore).list().entries;
    expect(entry.objects).toMatchObject([
      { objectApiName: 'Case', updated: 1, deleted: 0 },
      { objectApiName: 'Contact', updated: 0, deleted: 1 },
    ]);
  });
});
