import { createHash } from 'node:crypto';

import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseMessage } from '@sandforge/shared';

import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { ANONYMIZATION_TEMPLATES } from '../templates/anonymizationTemplates.js';
import {
  MaskingCheckpointStore,
  maskingFingerprint,
} from '../../modules/dataops/MaskingCheckpointStore.js';
import { noFieldClassified } from '../../test/noFieldClassified.js';

// What the org runs as a masking or a restore writes its records: nothing,
// as an org without flows or triggers on them answers. The gate reads it
// before every write; a test of what it refuses gives a reader of its own.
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
 * The masking templates that ship, run the way the DataOps page runs them:
 * `dataops:anonymize` with a template id and no object list, against an org
 * that reads and refuses the way Salesforce does.
 *
 * Every test before these handed the handler a two-field describe and a mock
 * that took whatever it was sent, so none of them could see what a real org
 * does with a masking run: the CCPA and HIPAA templates threw before writing
 * anything, Sandbox Data Scrub emptied the websites it was meant to replace,
 * HIPAA emptied the postal codes it was meant to shorten, and every record of
 * every template went back with the system and compound fields it was read
 * with, which Salesforce refuses whole.
 */

/** A field as a describe lists it. */
interface FakeField {
  name: string;
  type: string;
  length?: number;
  updateable: boolean;
  nillable?: boolean;
}

/** What every record of every object carries, and nobody may write. */
const SYSTEM_FIELDS: FakeField[] = [
  { name: 'Id', type: 'id', length: 18, updateable: false, nillable: false },
  { name: 'IsDeleted', type: 'boolean', updateable: false, nillable: false },
  { name: 'CreatedDate', type: 'datetime', updateable: false, nillable: false },
  { name: 'LastModifiedDate', type: 'datetime', updateable: false, nillable: false },
  { name: 'SystemModstamp', type: 'datetime', updateable: false, nillable: false },
];

/**
 * The objects the templates address, cut down to the fields they name and to
 * the read-only ones a full read brings back with them: the compound name and
 * address, a flag, the audit dates. Types and lengths are a standard org's.
 */
const DESCRIBED: Record<string, FakeField[]> = {
  Contact: [
    ...SYSTEM_FIELDS,
    { name: 'Name', type: 'string', length: 121, updateable: false },
    { name: 'FirstName', type: 'string', length: 40, updateable: true, nillable: true },
    { name: 'LastName', type: 'string', length: 80, updateable: true, nillable: false },
    { name: 'Email', type: 'email', length: 80, updateable: true, nillable: true },
    { name: 'Phone', type: 'phone', length: 40, updateable: true, nillable: true },
    { name: 'Birthdate', type: 'date', updateable: true, nillable: true },
    { name: 'MailingStreet', type: 'textarea', length: 255, updateable: true, nillable: true },
    { name: 'MailingCity', type: 'string', length: 40, updateable: true, nillable: true },
    { name: 'MailingState', type: 'string', length: 80, updateable: true, nillable: true },
    { name: 'MailingPostalCode', type: 'string', length: 20, updateable: true, nillable: true },
    { name: 'MailingLatitude', type: 'double', updateable: true, nillable: true },
    { name: 'MailingLongitude', type: 'double', updateable: true, nillable: true },
    { name: 'MailingAddress', type: 'address', updateable: false, nillable: true },
    { name: 'Fax', type: 'phone', length: 40, updateable: true, nillable: true },
    { name: 'MobilePhone', type: 'phone', length: 40, updateable: true, nillable: true },
    { name: 'HomePhone', type: 'phone', length: 40, updateable: true, nillable: true },
    { name: 'OtherPhone', type: 'phone', length: 40, updateable: true, nillable: true },
    { name: 'OtherStreet', type: 'textarea', length: 255, updateable: true, nillable: true },
    { name: 'OtherCity', type: 'string', length: 40, updateable: true, nillable: true },
    { name: 'OtherPostalCode', type: 'string', length: 20, updateable: true, nillable: true },
    { name: 'OtherLatitude', type: 'double', updateable: true, nillable: true },
    { name: 'OtherLongitude', type: 'double', updateable: true, nillable: true },
    { name: 'OtherAddress', type: 'address', updateable: false, nillable: true },
    { name: 'AssistantName', type: 'string', length: 40, updateable: true, nillable: true },
    { name: 'AssistantPhone', type: 'phone', length: 40, updateable: true, nillable: true },
    { name: 'Description', type: 'textarea', length: 32000, updateable: true, nillable: true },
  ],
  Lead: [
    ...SYSTEM_FIELDS,
    { name: 'Name', type: 'string', length: 121, updateable: false },
    { name: 'FirstName', type: 'string', length: 40, updateable: true, nillable: true },
    { name: 'LastName', type: 'string', length: 80, updateable: true, nillable: false },
    { name: 'Email', type: 'email', length: 80, updateable: true, nillable: true },
    { name: 'Phone', type: 'phone', length: 40, updateable: true, nillable: true },
    { name: 'Street', type: 'textarea', length: 255, updateable: true, nillable: true },
    { name: 'City', type: 'string', length: 40, updateable: true, nillable: true },
    { name: 'PostalCode', type: 'string', length: 20, updateable: true, nillable: true },
    { name: 'MobilePhone', type: 'phone', length: 40, updateable: true, nillable: true },
    { name: 'Description', type: 'textarea', length: 32000, updateable: true, nillable: true },
    { name: 'Company', type: 'string', length: 255, updateable: true, nillable: false },
    { name: 'Latitude', type: 'double', updateable: true, nillable: true },
    { name: 'Longitude', type: 'double', updateable: true, nillable: true },
    { name: 'Address', type: 'address', updateable: false, nillable: true },
    { name: 'Fax', type: 'phone', length: 40, updateable: true, nillable: true },
    { name: 'IsConverted', type: 'boolean', updateable: false, nillable: false },
  ],
  Account: [
    ...SYSTEM_FIELDS,
    { name: 'Name', type: 'string', length: 255, updateable: true, nillable: false },
    { name: 'Phone', type: 'phone', length: 40, updateable: true, nillable: true },
    { name: 'Website', type: 'url', length: 255, updateable: true, nillable: true },
    { name: 'BillingStreet', type: 'textarea', length: 255, updateable: true, nillable: true },
    { name: 'BillingAddress', type: 'address', updateable: false, nillable: true },
    { name: 'Description', type: 'textarea', length: 32000, updateable: true, nillable: true },
  ],
  Case: [
    ...SYSTEM_FIELDS,
    { name: 'CaseNumber', type: 'string', length: 30, updateable: false, nillable: false },
    { name: 'SuppliedName', type: 'string', length: 80, updateable: true, nillable: true },
    { name: 'SuppliedEmail', type: 'email', length: 80, updateable: true, nillable: true },
    { name: 'SuppliedPhone', type: 'string', length: 40, updateable: true, nillable: true },
    { name: 'Description', type: 'textarea', length: 32000, updateable: true, nillable: true },
  ],
  Opportunity: [
    ...SYSTEM_FIELDS,
    { name: 'Name', type: 'string', length: 120, updateable: true, nillable: false },
    { name: 'StageName', type: 'picklist', length: 255, updateable: true, nillable: false },
    { name: 'CloseDate', type: 'date', updateable: true, nillable: false },
    { name: 'IsClosed', type: 'boolean', updateable: false, nillable: false },
  ],
};

/** The audit fields and the query attributes every record is read with. */
function system(type: string, id: string): Record<string, unknown> {
  return {
    attributes: { type, url: `/services/data/v62.0/sobjects/${type}/${id}` },
    Id: id,
    IsDeleted: false,
    CreatedDate: '2026-01-05T09:00:00.000+0000',
    LastModifiedDate: '2026-02-11T16:30:00.000+0000',
    SystemModstamp: '2026-02-11T16:30:00.000+0000',
  };
}

/**
 * The org before a run. One person is both a contact and a lead, with the
 * same address on each; a second contact and a second account hold almost
 * nothing, which is how a real org's records look.
 */
function seedRecords(): Record<string, Array<Record<string, unknown>>> {
  const street = { street: '12 Harbour Row', city: 'Portwick', postalCode: '04101-2231' };
  return {
    Contact: [
      {
        ...system('Contact', '003000000000001AAA'),
        Name: 'Ottoline Quenneville',
        FirstName: 'Ottoline',
        LastName: 'Quenneville',
        Email: 'ottoline.q@mail.test',
        Phone: '(555) 010-4477',
        Birthdate: '1984-03-09',
        MailingStreet: '12 Harbour Row',
        MailingCity: 'Portwick',
        MailingState: 'ME',
        MailingPostalCode: '04101-2231',
        MailingLatitude: 43.6591,
        MailingLongitude: -70.2568,
        MailingAddress: street,
        Fax: '(207) 555-0163',
        MobilePhone: '+1 207 555 0175',
        HomePhone: '(207) 555-0142',
        OtherPhone: null,
        OtherStreet: '3 Quay Lane',
        OtherCity: 'Saltmere',
        OtherPostalCode: '04102',
        OtherLatitude: 43.6615,
        OtherLongitude: -70.2553,
        OtherAddress: { street: '3 Quay Lane', city: 'Saltmere', postalCode: '04102' },
        AssistantName: 'Perpetua Vane',
        AssistantPhone: '(207) 555-0199',
        Description:
          'Met Ottoline Quenneville at the fair; write to ottoline.q@mail.test or call ' +
          '(555) 010-4477. Wants the premium plan.',
      },
      {
        ...system('Contact', '003000000000002AAA'),
        Name: 'Bartholomew Okafor',
        FirstName: 'Bartholomew',
        LastName: 'Okafor',
        Email: null,
        Phone: null,
        Birthdate: null,
        MailingStreet: null,
        MailingCity: null,
        MailingState: null,
        MailingPostalCode: '90210',
        MailingLatitude: null,
        MailingLongitude: null,
        MailingAddress: { postalCode: '90210' },
        Fax: null,
        MobilePhone: null,
        HomePhone: null,
        OtherPhone: null,
        OtherStreet: null,
        OtherCity: null,
        OtherPostalCode: null,
        OtherLatitude: null,
        OtherLongitude: null,
        OtherAddress: null,
        AssistantName: null,
        AssistantPhone: null,
        Description: 'Prefers the quarterly review in person.',
      },
    ],
    Lead: [
      {
        ...system('Lead', '00Q000000000001AAA'),
        Name: 'Ottoline Quenneville',
        FirstName: 'Ottoline',
        LastName: 'Quenneville',
        Email: 'ottoline.q@mail.test',
        Phone: '(555) 010-4477',
        Street: '12 Harbour Row',
        City: 'Portwick',
        PostalCode: '04101-2231',
        MobilePhone: '+1 207 555 0175',
        Description: 'Asked for a demo; reach her at ottoline.q@mail.test.',
        Company: 'Birchwood Dental',
        Latitude: 43.6591,
        Longitude: -70.2568,
        Address: street,
        Fax: '(207) 555-0163',
        IsConverted: false,
      },
    ],
    Account: [
      {
        ...system('Account', '001000000000001AAA'),
        Name: 'Birchwood Dental',
        Phone: '(555) 010-9000',
        Website: 'https://birchwood-dental.test',
        BillingStreet: '1 Birch Lane',
        BillingAddress: { street: '1 Birch Lane' },
        Description: 'Dental group; front desk on (555) 010-9000, invoices to 1 Birch Lane.',
      },
      {
        ...system('Account', '001000000000002AAA'),
        Name: 'Harbour Clinic',
        Phone: null,
        Website: null,
        BillingStreet: null,
        BillingAddress: null,
        Description: null,
      },
    ],
    Case: [
      {
        ...system('Case', '500000000000001AAA'),
        CaseNumber: '00001001',
        SuppliedName: 'Ottoline Quenneville',
        SuppliedEmail: 'ottoline.q@mail.test',
        SuppliedPhone: '(555) 010-4477',
        Description:
          'Ottoline Quenneville cannot log in. Card 4111 1111 1111 1111 was charged twice; ' +
          'see case 00000998.',
      },
    ],
    Opportunity: [
      {
        ...system('Opportunity', '006000000000001AAA'),
        Name: 'Birchwood Dental renewal',
        StageName: 'Prospecting',
        CloseDate: '2026-12-01',
        IsClosed: false,
      },
    ],
  };
}

/** An address as the org checks one on an Email field. */
const ORG_EMAIL_FORMAT = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/**
 * What Salesforce answers for one record of an update, or undefined when it
 * takes it: a field nobody may write refuses the whole record, and so do an
 * Email field that holds no address, a required field emptied and a value
 * longer than its field.
 */
function refusal(objectApiName: string, payload: Record<string, unknown>): string | undefined {
  const fields = new Map(DESCRIBED[objectApiName].map((f) => [f.name, f]));
  const sent = Object.keys(payload).filter((k) => k !== 'Id' && k !== 'attributes');
  const readOnly = sent.filter((k) => fields.get(k)?.updateable !== true);
  if (readOnly.length > 0) {
    return `INVALID_FIELD_FOR_INSERT_UPDATE: Unable to create/update fields: ${readOnly.join(', ')}.`;
  }
  for (const name of sent) {
    const field = fields.get(name) as FakeField;
    const value = payload[name];
    if (value === null || value === '') {
      if (field.nillable === false)
        return `REQUIRED_FIELD_MISSING: Required fields are missing: [${name}]`;
      continue;
    }
    if (field.type === 'email' && !ORG_EMAIL_FORMAT.test(String(value))) {
      return `INVALID_EMAIL_ADDRESS: ${name}: invalid email address: ${String(value)}`;
    }
    if (field.length !== undefined && String(value).length > field.length) {
      return `STRING_TOO_LONG: ${name}: data value too large`;
    }
  }
  return undefined;
}

/** The org: its records, a connection onto them, and what each update was sent. */
function fakeOrg() {
  const records = seedRecords();
  const sent: Array<{ objectApiName: string; payload: Record<string, unknown> }> = [];
  /** The records it lets no one change, by their Id, each with its refusal. */
  const locked = new Map<unknown, { statusCode: string; message: string }>();
  const connection = {
    describe: vi.fn(async (objectApiName: string) => ({
      name: objectApiName,
      label: objectApiName,
      createable: true,
      updateable: true,
      deletable: true,
      queryable: true,
      fields: DESCRIBED[objectApiName].map((f) => ({
        ...f,
        label: f.name,
        length: f.length ?? 0,
        createable: f.updateable,
        permissionable: f.updateable,
      })),
      recordTypeInfos: [],
      childRelationships: [],
    })),
    query: vi.fn(async (soql: string) => {
      const objectApiName = /\bFROM\s+(\w+)/.exec(soql)?.[1] ?? '';
      const rows = records[objectApiName] ?? [];
      // Every record was created long before any run.
      if (soql.includes('CreatedDate >= ')) return { totalSize: 0, records: [], done: true };
      // A count answers with the number of rows and none of them.
      if (soql.startsWith('SELECT COUNT() ')) {
        return { totalSize: rows.length, records: [], done: true };
      }
      return { totalSize: rows.length, records: structuredClone(rows), done: true };
    }),
    sobject: vi.fn((objectApiName: string) => ({
      update: vi.fn(async (batch: Array<Record<string, unknown>>) =>
        batch.map((payload) => {
          sent.push({ objectApiName, payload });
          const held = locked.get(payload.Id);
          if (held) return { success: false, errors: [held] };
          const refused = refusal(objectApiName, payload);
          if (refused) return { success: false, errors: [{ message: refused }] };
          const record = records[objectApiName].find((r) => r.Id === payload.Id);
          if (!record) return { success: false, errors: [{ message: 'ENTITY_IS_DELETED' }] };
          for (const [name, value] of Object.entries(payload)) {
            if (name !== 'attributes') record[name] = value;
          }
          return { success: true, id: payload.Id };
        }),
      ),
    })),
    // An org whose Setup classifies no field.
    describeGlobal: vi.fn(async () => ({ sobjects: [] })),
    tooling: { query: vi.fn(async (soql: string) => noFieldClassified(soql)) },
  };
  return { records, sent, locked, connection };
}

function createDeps(): HandlerDeps {
  let idCounter = 0;
  const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
  configStore.initialize();
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() },
    stateSync: {},
    orgManager: { getOrg: vi.fn(() => ({ orgType: 'Sandbox' })) },
    orgRegistry: {},
    configStore,
    secretVault: {},
    authProvider: {},
    sfdxBridge: {},
    infraServices: { productionGuard: new ProductionGuard() },
    nextId: () => String(++idCounter),
  } as unknown as HandlerDeps;
}

/** A template that ships, by id. */
function shipped(templateId: string) {
  const template = ANONYMIZATION_TEMPLATES.find((t) => t.id === templateId);
  if (!template) throw new Error(`no template ${templateId}`);
  return template;
}

describe('DataOps masking with the templates that ship', () => {
  let deps: HandlerDeps;
  let org: ReturnType<typeof fakeOrg>;
  let requests = 0;

  beforeEach(() => {
    deps = createDeps();
    org = fakeOrg();
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
  });

  /** Everything the handler posted, in order. */
  function posted(): Array<BaseMessage & { payload: Record<string, unknown> }> {
    return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
  }

  /** Apply a template the way the page does: its id, and no object list. */
  async function apply(
    templateId: string,
    handler = new DataOpsHandler(deps),
  ): Promise<Record<string, unknown> | undefined> {
    requests += 1;
    await handler.handle(
      inboundRequest({
        id: `mask-${requests}`,
        type: 'dataops:anonymize',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', templateId },
      } as BaseMessage),
    );
    return posted()
      .filter((m) => m.type === 'dataops:anonymize:response')
      .at(-1)?.payload;
  }

  /** What the org answered on the error channel. */
  function errors(): unknown[] {
    return posted()
      .filter((m) => m.type === 'dataops:error')
      .map((m) => m.payload.message);
  }

  it.each(ANONYMIZATION_TEMPLATES.map((t) => [t.name, t.id] as const))(
    'runs %s to the end, and the org takes every record it writes',
    async (_name, templateId) => {
      const before = seedRecords();

      const response = await apply(templateId);

      expect(errors()).toEqual([]);
      expect(response).toMatchObject({ status: 'success', recordsFailed: 0, errors: [] });
      // Every value a rule of the template addresses is gone from the org.
      // Redact keeps the text around what it replaces: what it writes is
      // checked on its own, below.
      for (const rule of shipped(templateId).rules) {
        if (rule.ruleType === 'redact') continue;
        const [objectApiName, field] = rule.fieldPattern.split('.');
        before[objectApiName].forEach((original, index) => {
          if (original[field] === null) return;
          expect(org.records[objectApiName][index][field], rule.fieldPattern).not.toEqual(
            original[field],
          );
        });
      }
    },
  );

  it('hashes an email under the window’s key into an address the org takes, the same on a contact and on a lead', async () => {
    await apply('tpl-ccpa-california');

    const [contact] = org.records.Contact;
    const [lead] = org.records.Lead;
    expect(contact.Email).toMatch(/^sha256-[0-9a-f]{32}@example\.invalid$/);
    // The same person is one pseudonym across objects: that is what a hash
    // keeps and a made-up address would not.
    expect(lead.Email).toBe(contact.Email);
    // Keyed: not the bare digest anybody could compute from a list of addresses.
    const unkeyed = createHash('sha256').update('ottoline.q@mail.test').digest('hex');
    expect(String(contact.Email)).not.toContain(unkeyed.slice(0, 32));
  });

  it('hashes an address the same way on every run of a window, and another way in the next window', async () => {
    const window = new DataOpsHandler(deps);
    await apply('tpl-ccpa-california', window);
    const first = org.records.Contact[0].Email;

    org = fakeOrg();
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    await apply('tpl-ccpa-california', window);
    expect(org.records.Contact[0].Email).toBe(first);

    // No salt is written into a template or anywhere else: the next window
    // draws its own key, so its pseudonyms are not these.
    const elsewhere = new Set<unknown>();
    for (let k = 0; k < 4; k++) {
      org = fakeOrg();
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      await apply('tpl-ccpa-california', new DataOpsHandler(deps));
      elsewhere.add(org.records.Contact[0].Email);
    }
    expect(elsewhere.has(first)).toBe(false);
    expect(elsewhere.size).toBe(4);
  });

  it('makes up the GDPR template’s emails at a domain that receives no mail, as the hashed ones are', async () => {
    await apply('tpl-gdpr-standard');

    // `example.com` resolves, and the masked org's alerts and flows go on
    // sending to the addresses it holds.
    expect(org.records.Contact[0].Email).toMatch(/^[a-z]+\.[a-z]+\.[0-9a-f]{4}@example\.invalid$/);
    expect(org.records.Lead[0].Email).toMatch(/^[a-z]+\.[a-z]+\.[0-9a-f]{4}@example\.invalid$/);
  });

  it('masks all of a contact’s phone but its last four digits, as the GDPR template says', async () => {
    await apply('tpl-gdpr-standard');

    expect(org.records.Contact.map((c) => c.Phone)).toEqual(['**********4477', null]);
    // The rules that say nothing of the kind mask the whole number.
    expect(org.records.Lead[0].Phone).toBe('**************');
  });

  it('keeps the first three characters of a postal code, as the HIPAA template says', async () => {
    await apply('tpl-hipaa-health');

    expect(org.records.Contact.map((c) => c.MailingPostalCode)).toEqual(['041', '902']);
  });

  it('writes the placeholder URL Sandbox Data Scrub means into a website, and nothing into an account that had none', async () => {
    await apply('tpl-sandbox-scrub');

    expect(org.records.Account.map((a) => a.Website)).toEqual(['https://example.com', null]);
  });

  it('writes back only the Id and the fields a template names, never the system or compound fields it read', async () => {
    await apply('tpl-gdpr-standard');

    expect(org.sent.length).toBeGreaterThan(0);
    for (const { objectApiName, payload } of org.sent) {
      const named = shipped('tpl-gdpr-standard')
        .rules.map((r) => r.fieldPattern.split('.'))
        .filter(([object]) => object === objectApiName)
        .map(([, field]) => field);
      expect(Object.keys(payload).every((k) => k === 'Id' || named.includes(k))).toBe(true);
    }
  });

  it('leaves a field that held nothing empty, rather than inventing a value or a digest for it', async () => {
    await apply('tpl-ccpa-california');

    // A digest of nothing is not an address, and the org would have refused
    // the whole contact over it, leaving the name it holds unmasked.
    const [, emptyContact] = org.records.Contact;
    expect(emptyContact.Email).toBeNull();
    expect(emptyContact.LastName).not.toBe('Okafor');

    await apply('tpl-gdpr-standard');
    const [, emptyAccount] = org.records.Account;
    expect(emptyAccount).toMatchObject({ Phone: null, BillingStreet: null });
  });

  it('counts a record with nothing to mask as done, and records only what it wrote', async () => {
    const response = await apply('tpl-gdpr-standard');

    // Three objects, five records read; the second account holds nothing the
    // template masks, so it is not written, and nothing is left to mask on it.
    expect(org.sent.map((s) => s.payload.Id)).not.toContain('001000000000002AAA');
    expect(response).toMatchObject({ status: 'success', recordsProcessed: 5, recordsFailed: 0 });
    const { entries } = new AuditTrailStore(deps.configStore).list();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'anonymize_execute',
      outcome: 'success',
      objects: [
        { objectApiName: 'Contact', updated: 2, failed: 0 },
        { objectApiName: 'Lead', updated: 1, failed: 0 },
        { objectApiName: 'Account', updated: 1, failed: 0 },
      ],
    });
  });

  /** A row of a preview, as the page reads it. */
  interface PreviewRow {
    id: string;
    after: Record<string, unknown>;
  }

  /** Preview a template the way the page does, and what it showed. */
  async function preview(
    templateId: string,
    handler: DataOpsHandler,
  ): Promise<Array<{ objectApiName: string; rows: PreviewRow[] }>> {
    requests += 1;
    await handler.handle(
      inboundRequest({
        id: `preview-${requests}`,
        type: 'dataops:anonymize:preview',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', templateId },
      } as BaseMessage),
    );
    const shown = posted()
      .filter((m) => m.type === 'dataops:anonymize:preview:response')
      .at(-1)?.payload;
    return (shown?.objects ?? []) as Array<{ objectApiName: string; rows: PreviewRow[] }>;
  }

  it('redacts a contact’s description in Preview as Apply writes it: its name, email and phone replaced, the rest kept', async () => {
    const handler = new DataOpsHandler(deps);
    const shown = await preview('tpl-gdpr-complete', handler);
    await apply('tpl-gdpr-complete', handler);

    const [contact] = org.records.Contact;
    expect(contact.Description).toBe(
      `Met ${String(contact.FirstName)} ${String(contact.LastName)} at the fair; write to ` +
        `${String(contact.Email)} or call ${String(contact.Phone)}. Wants the premium plan.`,
    );
    const row = shown
      .find((o) => o.objectApiName === 'Contact')
      ?.rows.find((r) => r.id === contact.Id);
    expect(row?.after.Description).toBe(contact.Description);
    const [lead] = org.records.Lead;
    expect(lead.Description).toBe(`Asked for a demo; reach her at ${String(lead.Email)}.`);
  });

  it('masks with GDPR Complete the fax of a contact and of a lead, and empties the coordinates of their addresses', async () => {
    const response = await apply('tpl-gdpr-complete');

    expect(response).toMatchObject({ status: 'success' });
    const [contact] = org.records.Contact;
    const [lead] = org.records.Lead;
    expect([contact.Fax, lead.Fax]).toEqual(['**********0163', '**********0163']);
    expect([
      contact.MailingLatitude,
      contact.MailingLongitude,
      contact.OtherLatitude,
      contact.OtherLongitude,
      lead.Latitude,
      lead.Longitude,
    ]).toEqual([null, null, null, null, null, null]);
  });

  it('redacts in a business account’s description the phone and the street the run masks on it, and keeps the rest', async () => {
    await apply('tpl-gdpr-complete');

    const [account] = org.records.Account;
    expect(account.Description).toBe(
      `Dental group; front desk on ${String(account.Phone)}, invoices to ` +
        `${String(account.BillingStreet)}.`,
    );
    expect(account.Description).not.toMatch(/010-9000|Birch Lane/);
  });

  it('writes no description that holds nothing to redact', async () => {
    await apply('tpl-gdpr-complete');

    const second = org.sent.find((s) => s.payload.Id === '003000000000002AAA');
    // The contact is written for its names, and its description is left alone.
    expect(second?.payload).toHaveProperty('LastName');
    expect(second?.payload).not.toHaveProperty('Description');
    expect(org.records.Contact[1].Description).toBe('Prefers the quarterly review in person.');
  });

  it('masks the requester of a case, and what its description says of them, with GDPR Complete', async () => {
    const response = await apply('tpl-gdpr-complete');

    expect(response).toMatchObject({ status: 'success', recordsFailed: 0 });
    const [supportCase] = org.records.Case;
    expect(supportCase).toMatchObject({ SuppliedName: null, SuppliedPhone: '**********4477' });
    expect(supportCase.SuppliedEmail).toMatch(/^fake-[0-9a-f]{8}@example\.invalid$/);
    // A case number is not a phone: it stays, with the rest of the text.
    expect(supportCase.Description).toBe(
      '[REDACTED] cannot log in. Card [CARD NUMBER] was charged twice; see case 00000998.',
    );
  });

  it('takes the names of a case’s contact out of its description with GDPR Complete, as the run writes them on the contact, in Preview too', async () => {
    const lookup = { name: 'ContactId', type: 'reference', updateable: true, nillable: true };
    DESCRIBED.Case.push(Object.assign(lookup, { referenceTo: ['Contact'] }));
    try {
      Object.assign(org.records.Case[0], {
        ContactId: '003000000000001AAA',
        SuppliedName: null,
        Description: 'Ottoline called; call QUENNEVILLE Ottoline back, then ask Bartholomew.',
      });
      const handler = new DataOpsHandler(deps);
      const shown = await preview('tpl-gdpr-complete', handler);
      const response = await apply('tpl-gdpr-complete', handler);

      expect(response).toMatchObject({ status: 'success', recordsFailed: 0 });
      const { FirstName, LastName } = org.records.Contact[0];
      expect(FirstName).not.toBe('Ottoline');
      expect(org.records.Case[0].Description).toBe(
        `${String(FirstName)} called; call ${String(LastName)} ${String(FirstName)} back, ` +
          'then ask Bartholomew.',
      );
      expect(shown.find((o) => o.objectApiName === 'Case')?.rows[0]?.after.Description).toBe(
        org.records.Case[0].Description,
      );
      // The texts before the people, whose names the org still holds as they are read.
      const written = org.sent.map(({ objectApiName }) => objectApiName);
      expect(written.lastIndexOf('Case')).toBeLessThan(written.indexOf('Contact'));
    } finally {
      DESCRIBED.Case.pop();
    }
  });

  it('holds a redacted description to the length its describe gives, in Preview and in the org, which takes the record', async () => {
    // A description at its field's limit naming a short address: the address
    // the run writes is longer, and the org refused the lead as too long.
    const field = DESCRIBED.Lead.find((f) => f.name === 'Description') as FakeField;
    const limit = field.length;
    field.length = String(org.records.Lead[0].Description).length;
    try {
      const handler = new DataOpsHandler(deps);
      const shown = await preview('tpl-gdpr-complete', handler);
      const response = await apply('tpl-gdpr-complete', handler);

      expect(response).toMatchObject({ status: 'success', recordsFailed: 0 });
      const [lead] = org.records.Lead;
      expect(lead.Description).toBe('Asked for a demo; reach her at');
      const row = shown.find((o) => o.objectApiName === 'Lead')?.rows.find((r) => r.id === lead.Id);
      expect(row?.after.Description).toBe(lead.Description);
    } finally {
      field.length = limit;
    }
  });

  describe('the automatic template, Every personal field', () => {
    it('is listed among the templates, with no rule of its own', async () => {
      await new DataOpsHandler(deps).handle(
        inboundRequest({
          id: 'list-1',
          type: 'dataops:anonymization-templates',
          timestamp: Date.now(),
          payload: {},
        } as BaseMessage),
      );
      const listed = posted().find((m) => m.type === 'dataops:anonymization-templates:response')
        ?.payload.templates as Array<{ id: string; automatic?: true; rules: unknown[] }>;
      expect(listed.find((t) => t.id === 'tpl-auto-personal')).toMatchObject({
        automatic: true,
        rules: [],
      });
    });

    it('masks the names, the addresses, the birthdate, the contact points and the long text of a contact, and a company name, in everything', async () => {
      const before = seedRecords();
      const response = await apply('tpl-auto-personal');

      expect(errors()).toEqual([]);
      expect(response).toMatchObject({
        status: 'success',
        recordsFailed: 0,
        anonymizationMode: 'everything',
        automatic: { defaultObjects: true },
      });
      const [contact] = org.records.Contact;
      const [original] = before.Contact;
      for (const field of [
        'FirstName',
        'LastName',
        'Email',
        'Phone',
        'MailingStreet',
        'MailingCity',
        'MobilePhone',
        'HomePhone',
        'OtherStreet',
        'OtherCity',
        'AssistantName',
        'AssistantPhone',
      ]) {
        expect(contact[field], field).not.toEqual(original[field]);
      }
      expect(contact.Birthdate).toBeNull();
      // The region kept, nothing finer.
      expect(contact.MailingPostalCode).toBe('04');
      // Redacted: the text kept, the person taken out of it.
      expect(contact.Description).toBe(
        `Met ${String(contact.FirstName)} ${String(contact.LastName)} at the fair; write to ` +
          `${String(contact.Email)} or call ${String(contact.Phone)}. Wants the premium plan.`,
      );
      // A customer's name is confidential as well.
      expect(org.records.Account[0].Name).not.toBe('Birchwood Dental');
      expect(org.records.Lead[0].Company).not.toBe('Birchwood Dental');
      expect(org.records.Case[0].SuppliedName).not.toBe('Ottoline Quenneville');
      // An opportunity's name and stage are no one's.
      expect(org.records.Opportunity[0]).toMatchObject({
        Name: 'Birchwood Dental renewal',
        StageName: 'Prospecting',
      });
    });

    describe('on the tasks and the events of these people', () => {
      const WHO = { name: 'WhoId', type: 'reference', updateable: true, nillable: true };
      const ACTIVITY: FakeField[] = [
        ...SYSTEM_FIELDS,
        Object.assign({ ...WHO }, { referenceTo: ['Contact', 'Lead'] }),
        { name: 'Subject', type: 'combobox', length: 255, updateable: true, nillable: true },
        { name: 'Description', type: 'textarea', length: 32000, updateable: true, nillable: true },
        { name: 'Status', type: 'picklist', length: 255, updateable: true, nillable: false },
        { name: 'IsArchived', type: 'boolean', updateable: false, nillable: false },
      ];
      const about = {
        WhoId: '003000000000001AAA',
        Subject: 'Call Ottoline Quenneville back',
        Description: 'Ottoline Quenneville, ottoline.q@mail.test, wants the premium plan.',
        Status: 'Completed',
        IsArchived: false,
      };
      const FIRST = '00T000000000001AAA';
      const LOCKED = '00T000000000002AAA';

      beforeEach(() => {
        DESCRIBED.Task = ACTIVITY;
        DESCRIBED.Event = ACTIVITY.filter((field) => field.name !== 'Status');
        org.records.Task = [
          { ...system('Task', FIRST), ...about },
          { ...system('Task', LOCKED), ...about },
        ];
        const event = { ...system('Event', '00U000000000001AAA'), ...about, Subject: 'Lunch' };
        org.records.Event = [Object.assign(event, { Status: undefined })];
      });

      afterEach(() => {
        delete DESCRIBED.Task;
        delete DESCRIBED.Event;
      });

      it('finds in their subjects and their texts the names it gives, and leaves the rest', async () => {
        const handler = new DataOpsHandler(deps);
        const shown = await preview('tpl-auto-personal', handler);
        await handler.handle(
          inboundRequest({
            id: 'coverage-activities',
            type: 'dataops:anonymize:coverage',
            timestamp: Date.now(),
            payload: { orgId: 'org-1', templateId: 'tpl-auto-personal' },
          } as BaseMessage),
        );
        const counted = posted().find((m) => m.type === 'dataops:anonymize:coverage:response');
        expect(counted?.payload.objects).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ objectApiName: 'Task', count: 2 }),
            expect.objectContaining({ objectApiName: 'Event', count: 1 }),
          ]),
        );
        const response = await apply('tpl-auto-personal', handler);

        expect(errors()).toEqual([]);
        expect(response).toMatchObject({ status: 'success', recordsFailed: 0 });
        const { FirstName, LastName, Email } = org.records.Contact[0];
        const name = `${String(FirstName)} ${String(LastName)}`;
        const [task] = org.records.Task;
        expect(task).toMatchObject({
          Subject: `Call ${name} back`,
          Description: `${name}, ${String(Email)}, wants the premium plan.`,
          Status: 'Completed',
        });
        expect(org.records.Event[0]).toMatchObject({
          Subject: 'Lunch',
          Description: `${name}, ${String(Email)}, wants the premium plan.`,
        });
        // Shown before it as the others, and counted by the run beside them.
        const row = shown.find((o) => o.objectApiName === 'Task')?.rows[0];
        expect(row?.after.Subject).toBe(task.Subject);
        expect(response?.objects).toContainEqual(
          expect.objectContaining({ objectApiName: 'Task', total: 2, processed: 2 }),
        );
      });

      it('names the task the org lets no one change, and masks every other record', async () => {
        org.locked.set(LOCKED, {
          statusCode: 'INSUFFICIENT_ACCESS_OR_READONLY',
          message: 'insufficient access rights',
        });
        const response = await apply('tpl-auto-personal');

        expect(errors()).toEqual([]);
        expect(response).toMatchObject({ status: 'partial', recordsFailed: 1 });
        expect(response?.objects).toContainEqual(
          expect.objectContaining({ objectApiName: 'Task', failed: 1, failedIds: [LOCKED] }),
        );
        expect(org.records.Task.map((task) => task.Subject)).toEqual([
          expect.not.stringContaining('Quenneville'),
          'Call Ottoline Quenneville back',
        ]);
        expect(org.records.Contact[0].LastName).not.toBe('Quenneville');
      });

      it('says of the task the org refused any change of its Id and the code, and never to delete the tasks it masked', async () => {
        org.locked.set(LOCKED, {
          statusCode: 'INVALID_OPERATION',
          message: 'operation is not allowed',
        });
        const response = await apply('tpl-auto-personal');

        expect(errors()).toEqual([]);
        expect(response).toMatchObject({ status: 'partial', recordsFailed: 1 });
        const objects = response?.objects as Array<{ objectApiName: string }>;
        const task = objects.find((of) => of.objectApiName === 'Task');
        expect(task).toMatchObject({
          processed: 1,
          failed: 1,
          failedIds: [LOCKED],
          notAllowed: { records: 1, codes: ['INVALID_OPERATION'], ids: [LOCKED] },
        });
        expect(task).not.toHaveProperty('neverChanged');
        const said = String(response?.message);
        expect(said).toContain(`The org refused 1 Task under INVALID_OPERATION (${LOCKED})`);
        expect(said).toContain('edit or delete those records');
        expect(said.split(LOCKED)).toHaveLength(2);
        expect(said).not.toMatch(/no one may change|whoever asks|all of them/);
      });
    });

    it('masks with the rules Preview showed, and says them in Preview and in the run', async () => {
      const handler = new DataOpsHandler(deps);
      await preview('tpl-auto-personal', handler);
      const shown = posted()
        .filter((m) => m.type === 'dataops:anonymize:preview:response')
        .at(-1)?.payload.automatic as { rules: Array<{ fieldPattern: string; ruleType: string }> };
      expect(shown.rules).toContainEqual({ fieldPattern: 'Contact.LastName', ruleType: 'fake' });
      expect(shown.rules).toContainEqual({
        fieldPattern: 'Contact.Description',
        ruleType: 'redact',
      });

      const response = await apply('tpl-auto-personal', handler);
      expect((response?.automatic as { rules: unknown[] }).rules).toEqual(shown.rules);
    });

    it('offers to resume a stopped run with the rules it started with, kept with where it stopped', async () => {
      const rules = [
        { fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' },
        { fieldPattern: 'Contact.LastName', ruleType: 'fake', description: '' },
      ];
      new MaskingCheckpointStore(deps.configStore).save({
        id: 'run-stopped',
        orgId: 'org-1',
        templateId: 'tpl-auto-personal',
        fingerprint: maskingFingerprint(rules, ['Contact']),
        savedAt: '2026-12-01T10:00:00.000Z',
        snapshot: false,
        objects: [{ objectApiName: 'Contact', done: false, refused: [] }],
        rules,
      });

      await new DataOpsHandler(deps).handle(
        inboundRequest({
          id: 'coverage-1',
          type: 'dataops:anonymize:coverage',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', templateId: 'tpl-auto-personal' },
        } as BaseMessage),
      );
      const coverage = posted().find(
        (m) => m.type === 'dataops:anonymize:coverage:response',
      )?.payload;
      expect(coverage).toMatchObject({
        checkpoint: {
          id: 'run-stopped',
          automatic: {
            frozen: true,
            rules: rules.map(({ fieldPattern, ruleType }) => ({ fieldPattern, ruleType })),
          },
        },
      });
      // A run takes none of them: its rules are those the org gives now.
      expect(coverage?.automatic).not.toHaveProperty('frozen');
      expect((coverage?.automatic as { rules: unknown[] }).rules.length).toBeGreaterThan(2);
    });

    it('says a run with the rules of a template is in standard', async () => {
      const response = await apply('tpl-gdpr-standard');
      expect(response).toMatchObject({ anonymizationMode: 'standard' });
      expect(response).not.toHaveProperty('automatic');
    });
  });
});
