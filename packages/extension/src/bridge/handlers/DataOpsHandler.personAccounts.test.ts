import * as path from 'node:path';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseMessage, MaskingVerification } from '@sandforge/shared';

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
import { ANONYMIZATION_TEMPLATES } from '../templates/anonymizationTemplates.js';
import { noFieldClassified, unclassifiedRow } from '../../test/noFieldClassified.js';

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
 * A masking run on the accounts of an org with person accounts, against an
 * org that refuses what Salesforce refuses: a field only a person account
 * holds sent with a business account, and a person account's name, which the
 * platform computes.
 *
 * Run for real with the GDPR template, a masking of accounts changed the
 * billing street and the phone of each, and left every person account's first
 * and last names, email, phones, birthdate and mailing address in clear.
 */

/** A field of the account as the describe gives it. */
interface FakeField {
  name: string;
  label: string;
  type: string;
  updateable: boolean;
  nillable?: boolean;
  personOnly?: true;
}

const CREATED_DATE: FakeField = {
  name: 'CreatedDate',
  label: 'Created Date',
  type: 'datetime',
  updateable: false,
};

const DESCRIBED: FakeField[] = [
  { name: 'Id', label: 'Account ID', type: 'id', updateable: false },
  { name: 'IsPersonAccount', label: 'Is Person Account', type: 'boolean', updateable: false },
  CREATED_DATE,
  { name: 'Name', label: 'Account Name', type: 'string', updateable: true, nillable: false },
  { name: 'Phone', label: 'Account Phone', type: 'phone', updateable: true, nillable: true },
  { name: 'Fax', label: 'Account Fax', type: 'phone', updateable: true, nillable: true },
  { name: 'Website', label: 'Website', type: 'url', updateable: true, nillable: true },
  {
    name: 'BillingStreet',
    label: 'Billing Street',
    type: 'textarea',
    updateable: true,
    nillable: true,
  },
  {
    name: 'Description',
    label: 'Account Description',
    type: 'textarea',
    updateable: true,
    nillable: true,
  },
  ...(
    [
      ['FirstName', 'First Name', 'string'],
      ['LastName', 'Last Name', 'string'],
      ['Salutation', 'Salutation', 'picklist'],
      ['PersonEmail', 'Email', 'email'],
      ['PersonMobilePhone', 'Mobile', 'phone'],
      ['PersonHomePhone', 'Home Phone', 'phone'],
      ['PersonBirthdate', 'Birthdate', 'date'],
      ['PersonMailingStreet', 'Mailing Street', 'textarea'],
      ['PersonMailingCity', 'Mailing City', 'string'],
      ['PersonMailingState', 'Mailing State/Province', 'string'],
      ['PersonMailingPostalCode', 'Mailing Zip/Postal Code', 'string'],
      ['PersonMailingLatitude', 'Mailing Latitude', 'double'],
      ['PersonMailingLongitude', 'Mailing Longitude', 'double'],
      ['PersonOtherLatitude', 'Other Latitude', 'double'],
      ['PersonOtherLongitude', 'Other Longitude', 'double'],
      ['PersonOtherPhone', 'Other Phone', 'phone'],
      ['PersonOtherStreet', 'Other Street', 'textarea'],
      ['PersonOtherCity', 'Other City', 'string'],
      ['PersonOtherPostalCode', 'Other Zip/Postal Code', 'string'],
      ['PersonAssistantName', 'Assistant', 'string'],
      ['PersonAssistantPhone', 'Asst. Phone', 'phone'],
    ] as const
  ).map(([name, label, type]): FakeField => ({
    name,
    label,
    type,
    updateable: true,
    nillable: true,
    personOnly: true,
  })),
];

/** The fields only a person account holds. */
const PERSON_FIELDS = DESCRIBED.filter((f) => f.personOnly).map((f) => f.name);

/** A person account's other address and assistant: GDPR Complete names them on Contact, GDPR Standard does not. */
const OTHER_ADDRESS_AND_ASSISTANT = [
  'PersonOtherPhone',
  'PersonOtherStreet',
  'PersonOtherCity',
  'PersonOtherPostalCode',
  'PersonMailingLatitude',
  'PersonMailingLongitude',
  'PersonOtherLatitude',
  'PersonOtherLongitude',
  'PersonAssistantName',
  'PersonAssistantPhone',
];

/** A contact's own address, `Home__c`, as the account of a person holds its parts. */
const HOME: FakeField[] = (
  [
    ['Home__Street__ps', 'Home (Street)', 'textarea'],
    ['Home__City__ps', 'Home (City)', 'string'],
    ['Home__PostalCode__ps', 'Home (Zip/Postal Code)', 'string'],
    ['Home__StateCode__ps', 'Home (State/Province Code)', 'picklist'],
    ['Home__CountryCode__ps', 'Home (Country Code)', 'picklist'],
    ['Home__Latitude__ps', 'Home (Latitude)', 'double'],
    ['Home__Longitude__ps', 'Home (Longitude)', 'double'],
  ] as const
).map(([name, label, type]) => ({
  name,
  label,
  type,
  updateable: true,
  nillable: true,
  personOnly: true,
}));

/** A business account and a person account, as the org holds them. */
function accounts(): Array<Record<string, unknown>> {
  return [
    {
      Id: '001000000000001AAA',
      IsPersonAccount: false,
      Name: 'Birchwood Dental',
      Phone: '(555) 010-9000',
      Website: 'https://birchwood-dental.test',
      BillingStreet: '1 Birch Lane',
      Description: 'Key account since 2019; renewal reviewed every spring.',
      ...Object.fromEntries(PERSON_FIELDS.map((f) => [f, null])),
    },
    {
      Id: '001000000000002AAA',
      IsPersonAccount: true,
      Name: 'Ottoline Quenneville',
      Phone: '(555) 010-4477',
      Website: null,
      BillingStreet: null,
      Description: 'Ottoline Quenneville: write to ottoline.q@mail.test or call (555) 010-4477.',
      FirstName: 'Ottoline',
      LastName: 'Quenneville',
      Salutation: 'Ms.',
      PersonEmail: 'ottoline.q@mail.test',
      PersonMobilePhone: '(555) 010-1234',
      PersonHomePhone: '(555) 010-5678',
      PersonBirthdate: '1984-03-09',
      PersonMailingStreet: '12 Harbour Row',
      PersonMailingCity: 'Portwick',
      PersonMailingState: 'ME',
      PersonMailingPostalCode: '04101-2231',
      PersonOtherPhone: '(555) 010-2468',
      PersonOtherStreet: '3 Quay Lane',
      PersonOtherCity: 'Saltmere',
      PersonOtherPostalCode: '04102',
      PersonMailingLatitude: 43.6591,
      PersonMailingLongitude: -70.2568,
      PersonOtherLatitude: 43.6615,
      PersonOtherLongitude: -70.2553,
      PersonAssistantName: 'Perpetua Vane',
      PersonAssistantPhone: '(555) 010-1357',
    },
  ];
}

/** What the org answers for one written record, or undefined when it takes it. */
function refusal(row: Record<string, unknown>, sent: Record<string, unknown>): string | undefined {
  const fields = Object.keys(sent).filter((k) => k !== 'Id' && k !== 'attributes');
  const person = row.IsPersonAccount === true;
  const bad = fields.filter(
    (f) => !person && (PERSON_FIELDS.includes(f) || HOME.some((d) => d.name === f)),
  );
  if (bad.length > 0) {
    return `INVALID_FIELD_FOR_INSERT_UPDATE: Account: bad field names on insert/update call: ${bad.join(', ')}`;
  }
  const fixed = fields.filter(
    (f) =>
      (person && f === 'Name') ||
      [...DESCRIBED, ...HOME].find((d) => d.name === f)?.updateable !== true,
  );
  if (fixed.length > 0) {
    return `INVALID_FIELD_FOR_INSERT_UPDATE: Unable to create/update fields: ${fixed.join(', ')}.`;
  }
  return undefined;
}

/**
 * The org: its accounts, read by the fields a statement names, and written as
 * Salesforce writes them.
 *
 * @param described - The fields of the account its describe gives.
 */
function orgOf(rows: Array<Record<string, unknown>>, described: readonly FakeField[] = DESCRIBED) {
  const query = vi.fn(async (soql: string) => {
    if (soql === 'SELECT Id FROM Organization') {
      return { records: [{ Id: '00D000000000001AAA' }], done: true, totalSize: 1 };
    }
    if (soql.includes('IsDeleted = true')) return { records: [], done: true, totalSize: 0 };
    // Every account was created long before any run.
    if (soql.includes('CreatedDate >= ')) return { records: [], done: true, totalSize: 0 };
    const after = /\bId > '(\w+)'/.exec(soql)?.[1];
    const kept = rows.filter((r) => after === undefined || String(r.Id) > after);
    if (soql.startsWith('SELECT COUNT() '))
      return { records: [], done: true, totalSize: kept.length };
    const fields = /^SELECT (.+?) FROM /.exec(soql)?.[1].split(', ') ?? [];
    const records = kept.map((r) => Object.fromEntries(fields.map((f) => [f, r[f]])));
    return { records, done: true, totalSize: records.length };
  });
  const write = (batch: Array<Record<string, unknown>>) =>
    batch.map((sent) => {
      const row = rows.find((r) => r.Id === sent.Id);
      if (!row) return { success: false, errors: [{ message: 'ENTITY_IS_DELETED' }] };
      const refused = refusal(row, sent);
      if (refused) return { success: false, errors: [{ message: refused }] };
      Object.assign(row, sent);
      return { success: true, id: sent.Id };
    });
  const update = vi.fn(async (batch: Array<Record<string, unknown>>) => write(batch));
  const upsert = vi.fn(async (batch: Array<Record<string, unknown>>) => write(batch));
  const conn = {
    query,
    queryMore: vi.fn(),
    describe: vi.fn(async () => ({
      name: 'Account',
      label: 'Account',
      createable: true,
      updateable: true,
      deletable: true,
      queryable: true,
      fields: described.map((f) => ({
        ...f,
        createable: f.updateable,
        permissionable: f.updateable,
      })),
      recordTypeInfos: [],
      childRelationships: [],
    })),
    sobject: vi.fn(() => ({ update, upsert })),
    soap: { undelete: vi.fn(async () => []) },
    // An org whose Setup classifies no field.
    tooling: { query: vi.fn(async (soql: string) => noFieldClassified(soql)) },
  };
  vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
  return { update, upsert };
}

/** Backup files kept in memory, behind the store the handler writes them through. */
function memoryBackups(): BackupRecordStore {
  const files = new Map<string, string>();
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

describe('DataOps masking of the accounts of an org with person accounts', () => {
  let deps: HandlerDeps;
  let handler: DataOpsHandler;

  beforeEach(() => {
    vi.clearAllMocks();
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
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
      services: { getSandforgeSetting: (_key: string, fallback: unknown) => fallback },
      infraServices: {
        productionGuard: new ProductionGuard({ requestConfirmation: async () => false }),
        backgroundRegistry: new BackgroundOperationRegistry(),
      },
      nextId: () => String(++ids),
    } as unknown as HandlerDeps;
    handler = new DataOpsHandler(deps);
    handler.setBackupRecordStore(memoryBackups());
  });

  /** Send what the page, or the command line, sends. */
  async function send(type: string, payload: Record<string, unknown>, id = `req-${type}`) {
    await handler.handle(
      inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage),
    );
  }

  /** The last message of a type the handler posted. */
  function last(type: string): (BaseMessage & { payload: Record<string, unknown> }) | undefined {
    return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0] as BaseMessage & { payload: Record<string, unknown> })
      .filter((m) => m.type === type)
      .at(-1);
  }

  it.each(ANONYMIZATION_TEMPLATES.map((t) => [t.name, t.id] as const))(
    "masks with %s every person account's own fields, the name the platform computes left to it, and none on a business account",
    async (_name, templateId) => {
      const rows = accounts();
      const before = accounts();
      const { update } = orgOf(rows);

      await send('dataops:anonymize', { orgId: 'org-1', templateId, objects: ['Account'] });

      expect(last('dataops:error')).toBeUndefined();
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'success',
        recordsFailed: 0,
      });
      const [business, person] = rows;
      // The person's name, email, phones, birthdate and salutation hold
      // something else, whichever template: what it masks on a contact, and
      // what the detector names.
      for (const field of [
        'FirstName',
        'LastName',
        'Salutation',
        'PersonEmail',
        'PersonMobilePhone',
        'PersonHomePhone',
        'PersonBirthdate',
        'PersonMailingStreet',
      ]) {
        expect(person[field], field).not.toEqual(before[1][field]);
      }
      // The business account never went with a field only a person holds,
      // nor the person account with its name.
      const sent = update.mock.calls.flatMap(([batch]) => batch);
      const sentOf = (id: unknown) => sent.find((s) => s.Id === id) ?? {};
      expect(Object.keys(sentOf(business.Id)).filter((k) => PERSON_FIELDS.includes(k))).toEqual([]);
      expect(sentOf(person.Id)).not.toHaveProperty('Name');
      expect(PERSON_FIELDS.every((f) => business[f] === null)).toBe(true);
    },
  );

  it("masks every field of a person account's with the GDPR template, the account's phone as on any account", async () => {
    const rows = accounts();
    const before = accounts();
    orgOf(rows);

    await send('dataops:anonymize', {
      orgId: 'org-1',
      templateId: 'tpl-gdpr-standard',
      objects: ['Account'],
    });

    const [business, person] = rows;
    // The template masks no contact's state, nor a person account's; nor
    // their other address and assistant, which GDPR Complete masks.
    for (const field of PERSON_FIELDS.filter(
      (f) => f !== 'PersonMailingState' && !OTHER_ADDRESS_AND_ASSISTANT.includes(f),
    )) {
      expect(person[field], field).not.toEqual(before[1][field]);
    }
    expect(person.PersonMailingState).toBe(before[1].PersonMailingState);
    expect(person.Phone).toBe('**************');
    expect(person.Name).toBe('Ottoline Quenneville');
    expect(business).toMatchObject({ Name: 'Birchwood Dental', Phone: '**************' });
    expect(business.BillingStreet).not.toBe('1 Birch Lane');
  });

  it("masks a person account's other address and assistant too with GDPR Complete, from its Contact rules", async () => {
    const rows = accounts();
    const before = accounts();
    const { update } = orgOf(rows);

    await send('dataops:anonymize', {
      orgId: 'org-1',
      templateId: 'tpl-gdpr-complete',
      objects: ['Account'],
    });

    const [, person] = rows;
    for (const field of PERSON_FIELDS.filter((f) => f !== 'PersonMailingState')) {
      expect(person[field], field).not.toEqual(before[1][field]);
    }
    expect(person.PersonAssistantName).toBeNull();
    // A contact's description has no field on a person account: no
    // PersonDescription is written.
    const sent = update.mock.calls.flatMap(([batch]) => batch);
    expect(sent.some((s) => 'PersonDescription' in s)).toBe(false);
  });

  it("redacts with GDPR Complete what a person account's description says of the person, and leaves a business account's that says nothing of one", async () => {
    // Read on a scratch org: the verification found a person account's email
    // and name in Account.Description, which no rule of GDPR Complete named.
    const rows = accounts();
    const { update } = orgOf(rows);

    await send('dataops:anonymize', {
      orgId: 'org-1',
      templateId: 'tpl-gdpr-complete',
      objects: ['Account'],
    });

    const [business, person] = rows;
    expect(person.Description).toBe(
      `${String(person.FirstName)} ${String(person.LastName)}: write to ` +
        `${String(person.PersonEmail)} or call ${String(person.Phone)}.`,
    );
    expect(business.Description).toBe('Key account since 2019; renewal reviewed every spring.');
    const sent = update.mock.calls.flatMap(([batch]) => batch);
    expect(sent.find((s) => s.Id === business.Id)).not.toHaveProperty('Description');
  });

  it('leaves every account’s description to GDPR Standard, which names no rule on it', async () => {
    const rows = accounts();
    const before = accounts();
    const { update } = orgOf(rows);

    await send('dataops:anonymize', {
      orgId: 'org-1',
      templateId: 'tpl-gdpr-standard',
      objects: ['Account'],
    });

    expect(rows.map((r) => r.Description)).toEqual(before.map((r) => r.Description));
    const sent = update.mock.calls.flatMap(([batch]) => batch);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.some((s) => 'Description' in s)).toBe(false);
  });

  it('masks an object asked for in another case than the template names it by the rules of its own too', async () => {
    // Asked for `account`, the run found the person accounts' rules and lost
    // the template's own: every account kept its billing street and phone,
    // and the run said success.
    const rows = accounts();
    const before = accounts();
    orgOf(rows);

    await send('dataops:anonymize', {
      orgId: 'org-1',
      templateId: 'tpl-gdpr-standard',
      objects: ['account'],
    });

    expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
    const [business, person] = rows;
    expect(business.BillingStreet).not.toBe(before[0].BillingStreet);
    expect(business.Phone).toBe('**************');
    expect(person.Phone).toBe('**************');
    expect(person.PersonEmail).not.toBe(before[1].PersonEmail);
  });

  describe("whose contacts hold an address of the org's own", () => {
    const HELD = {
      Home__Street__ps: '908 Juniper Bend',
      Home__City__ps: 'Missoula',
      Home__PostalCode__ps: '59801',
      Home__StateCode__ps: 'MT',
      Home__CountryCode__ps: 'US',
      Home__Latitude__ps: 46.87,
      Home__Longitude__ps: -113.99,
    };

    /** The two accounts, the person's with that address. */
    function homes(): Array<Record<string, unknown>> {
      const [business, person] = accounts();
      return [
        { ...business, ...Object.fromEntries(HOME.map((f) => [f.name, null])) },
        { ...person, ...HELD, Description: 'Can be found at 908 Juniper Bend, Missoula.' },
      ];
    }

    it('masks every part of it when everything is masked, and verifies it to no value left', async () => {
      const rows = homes();
      const { update } = orgOf(rows, [...DESCRIBED, ...HOME]);
      const backups = memoryBackups();
      handler.setBackupRecordStore(backups);
      const verifier = new DataOpsVerifyHandler(deps);
      verifier.setBackupRecordStore(backups);

      await send('dataops:anonymize', {
        orgId: 'org-1',
        templateId: 'tpl-auto-personal',
        objects: ['Account'],
        snapshot: true,
      });

      expect(last('dataops:error')).toBeUndefined();
      const [business, person] = rows;
      // The platform computes it from the names it was given.
      person.Name = [person.FirstName, person.LastName].filter(Boolean).join(' ');
      for (const [field, held] of Object.entries(HELD)) {
        expect(person[field], field).not.toEqual(held);
      }
      // The made-up address of the person, in its fields and in the text that gave it.
      expect(person.Home__Street__ps).toBe(person.PersonMailingStreet);
      expect(person.Description).toBe(
        `Can be found at ${String(person.Home__Street__ps)}, ${String(person.Home__City__ps)}.`,
      );
      // A list, a coordinate: nothing made up fits, and nothing is left.
      expect(person).toMatchObject({
        Home__PostalCode__ps: '59',
        Home__StateCode__ps: null,
        Home__CountryCode__ps: null,
        Home__Latitude__ps: null,
        Home__Longitude__ps: null,
      });
      // A business account has none of them: sent one, the org refuses it whole.
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'success',
        recordsFailed: 0,
      });
      const ofBusiness = update.mock.calls
        .flatMap(([batch]) => batch)
        .filter((s) => s.Id === business.Id);
      expect(ofBusiness.flatMap(Object.keys).filter((k) => k.endsWith('__ps'))).toEqual([]);

      const { operationId } = last('dataops:anonymize:response')?.payload.snapshot as {
        operationId: string;
      };
      await verifier.handle(
        inboundRequest({
          id: 'req-verify',
          type: 'dataops:anonymize:verify',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', backupId: operationId },
        } as BaseMessage),
      );
      const found = last('dataops:anonymize:verify:response')
        ?.payload as unknown as MaskingVerification;
      expect(found.verdict).toBe('clean');
      const verified = found.objects[0]?.fields.map((f) => f.fieldApiName) ?? [];
      expect(verified).toEqual(expect.arrayContaining(Object.keys(HELD)));
    });

    it('previews the made-up address Apply writes there', async () => {
      orgOf(homes(), [...DESCRIBED, ...HOME]);

      await send('dataops:anonymize:preview', {
        orgId: 'org-1',
        templateId: 'tpl-auto-personal',
        objects: ['Account'],
      });

      const [object] = last('dataops:anonymize:preview:response')?.payload.objects as Array<{
        rows: Array<{ after: Record<string, unknown> }>;
      }>;
      const { after } = object.rows[1];
      expect(after.Home__Street__ps).toBe(after.PersonMailingStreet);
      expect(after.Description).toContain(String(after.Home__Street__ps));
    });

    it('leaves it to a template that names no rule on it, as it leaves the address of a contact', async () => {
      const rows = homes();
      orgOf(rows, [...DESCRIBED, ...HOME]);

      await send('dataops:anonymize', {
        orgId: 'org-1',
        templateId: 'tpl-gdpr-complete',
        objects: ['Account'],
      });

      expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
      expect(rows[1]).toMatchObject(HELD);
    });
  });

  it('writes nothing while the org refuses what it classifies of a contact, whose fields a person account holds, until Account is accepted', async () => {
    const rows = accounts();
    const { update } = orgOf(rows);
    const conn = await getJsforceConnection('org-1', {} as never, {} as never);
    Object.assign(conn, {
      tooling: {
        query: async (soql: string) => {
          if (soql.includes("'Contact'")) throw new Error('INSUFFICIENT_ACCESS: no access');
          const answer = noFieldClassified(soql);
          return {
            ...answer,
            records: [...answer.records, unclassifiedRow('Account', 'PersonEmail')],
          };
        },
      },
    });
    const asked = { orgId: 'org-1', templateId: 'tpl-auto-personal', objects: ['Account'] };

    await send('dataops:anonymize', asked);

    const refused = last('dataops:error')?.payload;
    expect(refused?.code).toBe('CLASSIFICATION_UNREAD');
    expect(refused?.message).toContain('the fields of Account (INSUFFICIENT_ACCESS: no access)');
    expect(refused?.message).toContain('--accept-unread-classification Account.');
    expect(update).not.toHaveBeenCalled();
    expect(rows).toEqual(accounts());

    await send('dataops:anonymize', { ...asked, acceptUnreadClassification: ['Account'] }, 'again');
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
    expect(rows[1].LastName).not.toBe(accounts()[1].LastName);
  });

  it("previews a person account's fields as Apply masks them, and a business account's as they stay", async () => {
    orgOf(accounts());

    await send('dataops:anonymize:preview', {
      orgId: 'org-1',
      templateId: 'tpl-gdpr-standard',
      objects: ['Account'],
    });

    const [object] = last('dataops:anonymize:preview:response')?.payload.objects as Array<{
      fields: string[];
      methods?: Record<string, string>;
      rows: Array<{
        id: string;
        before: Record<string, unknown>;
        after: Record<string, unknown>;
      }>;
    }>;
    expect(object.fields).toEqual(expect.arrayContaining(['FirstName', 'PersonEmail']));
    expect(object.fields).not.toContain('IsPersonAccount');
    // How each is masked: a contact's rule, or an erasure's method.
    expect(object.methods).toMatchObject({
      Phone: 'mask',
      PersonEmail: 'fake',
      PersonMailingPostalCode: 'mask',
      PersonBirthdate: 'nullify',
    });
    const [business, person] = object.rows;
    expect(person.after.PersonEmail).not.toEqual(person.before.PersonEmail);
    expect(business.after.FirstName).toEqual(business.before.FirstName);
  });

  it('says a masking run and a restore write to the org while they write, and no longer once they ended: a checkpoint of the org is refused meanwhile', async () => {
    const rows = accounts();
    const { update, upsert } = orgOf(rows);
    /** Per write sent, whether the handler said it writes to the org, and to another. */
    const during: Array<[boolean, boolean]> = [];
    for (const call of [update, upsert]) {
      const write = call.getMockImplementation();
      if (!write) throw new Error('the org writes nothing');
      call.mockImplementation(async (batch) => {
        during.push([handler.isWritingTo('org-1'), handler.isWritingTo('org-2')]);
        return write(batch);
      });
    }
    expect(handler.isWritingTo('org-1')).toBe(false);

    await send('dataops:anonymize', {
      orgId: 'org-1',
      templateId: 'tpl-hipaa-health',
      objects: ['Account'],
      snapshot: true,
    });
    expect(during.length).toBeGreaterThan(0);
    expect(new Set(during.map((pair) => pair.join()))).toEqual(new Set(['true,false']));
    expect(handler.isWritingTo('org-1')).toBe(false);
    const snapshot = last('dataops:anonymize:response')?.payload.snapshot as {
      operationId: string;
    };

    during.length = 0;
    await send('dataops:rollback', { orgId: 'org-1', operationId: snapshot.operationId }, 'rb-1');
    expect(last('dataops:rollback:response')?.payload).toMatchObject({ status: 'success' });
    expect(during.length).toBeGreaterThan(0);
    expect(new Set(during.map((pair) => pair.join()))).toEqual(new Set(['true,false']));
    expect(handler.isWritingTo('org-1')).toBe(false);
  });

  it('puts every account back as it was from the snapshot, each without what its kind cannot hold', async () => {
    const rows = accounts();
    const before = accounts();
    const { upsert } = orgOf(rows);

    await send('dataops:anonymize', {
      orgId: 'org-1',
      templateId: 'tpl-hipaa-health',
      objects: ['Account'],
      snapshot: true,
    });
    const snapshot = last('dataops:anonymize:response')?.payload.snapshot as {
      operationId: string;
    };
    expect(rows[1].FirstName).not.toBe('Ottoline');

    await send('dataops:rollback', { orgId: 'org-1', operationId: snapshot.operationId }, 'rb-1');

    expect(last('dataops:rollback:response')?.payload).toMatchObject({
      status: 'success',
      totalRestored: 2,
      totalFailed: 0,
    });
    expect(rows).toEqual(before);
    const sent = upsert.mock.calls.flatMap(([batch]) => batch);
    expect(Object.keys(sent[0]).filter((k) => PERSON_FIELDS.includes(k))).toEqual([]);
    expect(sent[1]).not.toHaveProperty('Name');
  });
});

/**
 * A masking run asked for no object, as the panel's Apply asks it: the
 * objects come from the template. Run with the CCPA template on an org with
 * person accounts, whose rules name Contact and Lead, it masked every contact
 * and left every person account in clear: Account was never planned.
 */
describe('DataOps masking asked for no object, on an org with person accounts or without', () => {
  let deps: HandlerDeps;
  let handler: DataOpsHandler;

  /** The fields of a contact the CCPA template masks, and its own. */
  const CONTACT_FIELDS: FakeField[] = [
    { name: 'Id', label: 'Contact ID', type: 'id', updateable: false },
    CREATED_DATE,
    ...(
      [
        ['FirstName', 'First Name', 'string'],
        ['LastName', 'Last Name', 'string'],
        ['Email', 'Email', 'email'],
        ['Phone', 'Phone', 'phone'],
        ['MailingStreet', 'Mailing Street', 'textarea'],
        ['MailingCity', 'Mailing City', 'string'],
        ['MailingPostalCode', 'Mailing Zip/Postal Code', 'string'],
        ['Birthdate', 'Birthdate', 'date'],
      ] as const
    ).map(([name, label, type]): FakeField => ({ name, label, type, updateable: true })),
  ];
  const LEAD_FIELDS: FakeField[] = [
    { name: 'Id', label: 'Lead ID', type: 'id', updateable: false },
    CREATED_DATE,
    { name: 'Email', label: 'Email', type: 'email', updateable: true },
    { name: 'Phone', label: 'Phone', type: 'phone', updateable: true },
  ];

  /**
   * An org of accounts, contacts and leads, read per object by the fields and
   * the conditions a statement names, and written as Salesforce writes them.
   */
  function orgWith(personAccounts: boolean) {
    const rows: Record<string, Array<Record<string, unknown>>> = {
      Account: personAccounts
        ? accounts()
        : [{ Id: '001000000000001AAA', Name: 'Birchwood Dental', Phone: '(555) 010-9000' }],
      Contact: [
        {
          Id: '003000000000001AAA',
          FirstName: 'Wendeline',
          LastName: 'Ashgrove',
          Email: 'wendeline@mail.test',
          Phone: '(555) 010-2020',
          MailingStreet: '3 Elm Court',
          MailingCity: 'Portwick',
          MailingPostalCode: '04101',
          Birthdate: '1979-11-02',
        },
      ],
      Lead: [{ Id: '00Q000000000001AAA', Email: 'lead@mail.test', Phone: '(555) 010-3030' }],
    };
    /** Whether Account shows its person accounts: turned on, or hidden, as a test goes. */
    const shows = { personAccounts };
    /** Ids whose write the org refuses. */
    const refused = new Set<string>();
    const accountFields = (): FakeField[] =>
      shows.personAccounts
        ? DESCRIBED
        : DESCRIBED.filter((f) => !f.personOnly && f.name !== 'IsPersonAccount');
    const fieldsOf = (object: string): FakeField[] =>
      object === 'Account' ? accountFields() : object === 'Contact' ? CONTACT_FIELDS : LEAD_FIELDS;
    const statements: string[] = [];
    const query = vi.fn(async (soql: string) => {
      statements.push(soql);
      if (soql === 'SELECT Id FROM Organization') {
        return { records: [{ Id: '00D000000000001AAA' }], done: true, totalSize: 1 };
      }
      if (soql.includes('IsDeleted = true')) return { records: [], done: true, totalSize: 0 };
      // Every record was created long before any run.
      if (soql.includes('CreatedDate >= ')) return { records: [], done: true, totalSize: 0 };
      const object = /\bFROM (\w+)/.exec(soql)?.[1] ?? '';
      const after = /\bId > '(\w+)'/.exec(soql)?.[1];
      const persons = soql.includes('(IsPersonAccount = true)');
      const kept = (rows[object] ?? []).filter(
        (r) =>
          (after === undefined || String(r.Id) > after) && (!persons || r.IsPersonAccount === true),
      );
      if (soql.startsWith('SELECT COUNT() ')) {
        return { records: [], done: true, totalSize: kept.length };
      }
      const fields = /^SELECT (.+?) FROM /.exec(soql)?.[1].split(', ') ?? [];
      const records = kept.map((r) => Object.fromEntries(fields.map((f) => [f, r[f]])));
      return { records, done: true, totalSize: records.length };
    });
    const sent: Array<{ object: string; record: Record<string, unknown> }> = [];
    const conn = {
      query,
      queryMore: vi.fn(),
      describe: vi.fn(async (object: string) => ({
        name: object,
        label: object,
        createable: true,
        updateable: true,
        deletable: true,
        queryable: true,
        fields: fieldsOf(object).map((f) => ({
          ...f,
          nillable: f.nillable ?? true,
          createable: f.updateable,
          permissionable: f.updateable,
        })),
        recordTypeInfos: [],
        childRelationships: [],
      })),
      sobject: vi.fn((object: string) => ({
        update: vi.fn(async (batch: Array<Record<string, unknown>>) =>
          batch.map((record) => {
            sent.push({ object, record });
            const row = rows[object]?.find((r) => r.Id === record.Id);
            if (!row) return { success: false, errors: [{ message: 'ENTITY_IS_DELETED' }] };
            const why = refused.has(String(record.Id))
              ? 'FIELD_CUSTOM_VALIDATION_EXCEPTION'
              : object === 'Account'
                ? refusal(row, record)
                : undefined;
            if (why) return { success: false, errors: [{ message: why }] };
            Object.assign(row, record);
            return { success: true, id: record.Id };
          }),
        ),
      })),
      soap: { undelete: vi.fn(async () => []) },
    };
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    return { rows, sent, statements, refused, shows };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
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
      services: { getSandforgeSetting: (_key: string, fallback: unknown) => fallback },
      infraServices: {
        productionGuard: new ProductionGuard({ requestConfirmation: async () => false }),
        backgroundRegistry: new BackgroundOperationRegistry(),
      },
      nextId: () => String(++ids),
    } as unknown as HandlerDeps;
    handler = new DataOpsHandler(deps);
    handler.setBackupRecordStore(memoryBackups());
  });

  async function send(type: string, payload: Record<string, unknown>, id = `req-${type}`) {
    await handler.handle(
      inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage),
    );
  }

  function last(type: string): (BaseMessage & { payload: Record<string, unknown> }) | undefined {
    return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0] as BaseMessage & { payload: Record<string, unknown> })
      .filter((m) => m.type === type)
      .at(-1);
  }

  it('plans Account with the CCPA template, its person accounts alone counted, previewed and masked', async () => {
    const { rows, sent, statements } = orgWith(true);
    const before = accounts();
    const scope = { orgId: 'org-1', templateId: 'tpl-ccpa-california' };

    await send('dataops:anonymize:coverage', scope);
    const counted = last('dataops:anonymize:coverage:response')?.payload.objects as Array<{
      objectApiName: string;
      count: number | null;
    }>;
    expect(counted.map((o) => [o.objectApiName, o.count])).toEqual([
      ['Contact', 1],
      ['Lead', 1],
      ['Account', 1],
    ]);

    await send('dataops:anonymize:preview', scope);
    const previewed = last('dataops:anonymize:preview:response')?.payload.objects as Array<{
      objectApiName: string;
      rows: Array<{ id: string }>;
    }>;
    expect(previewed.find((o) => o.objectApiName === 'Account')?.rows.map((r) => r.id)).toEqual([
      '001000000000002AAA',
    ]);

    await send('dataops:anonymize', { ...scope, snapshot: true });

    expect(last('dataops:error')).toBeUndefined();
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({
      status: 'success',
      recordsFailed: 0,
    });
    const [business, person] = rows.Account;
    for (const field of ['FirstName', 'LastName', 'PersonEmail', 'PersonMailingStreet']) {
      expect(person[field], field).not.toEqual(before[1][field]);
    }
    expect(person.PersonBirthdate).toBeNull();
    expect(rows.Contact[0].Email).not.toBe('wendeline@mail.test');
    // The business account was neither read nor written: it holds none of it.
    expect(business).toEqual(before[0]);
    expect(sent.some((s) => s.record.Id === business.Id)).toBe(false);
    const accountReads = statements.filter((q) => /\bFROM Account\b/.test(q));
    expect(accountReads.length).toBeGreaterThan(0);
    expect(accountReads.every((q) => q.includes('(IsPersonAccount = true)'))).toBe(true);
  });

  it('leaves Account out with the CCPA template on an org without person accounts', async () => {
    const { rows, sent } = orgWith(false);

    await send('dataops:anonymize:coverage', { orgId: 'org-1', templateId: 'tpl-ccpa-california' });
    const counted = last('dataops:anonymize:coverage:response')?.payload.objects as Array<{
      objectApiName: string;
    }>;
    expect(counted.map((o) => o.objectApiName)).toEqual(['Contact', 'Lead']);

    await send('dataops:anonymize', { orgId: 'org-1', templateId: 'tpl-ccpa-california' });
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
    expect(sent.some((s) => s.object === 'Account')).toBe(false);
    expect(rows.Account[0]).toMatchObject({ Name: 'Birchwood Dental' });
  });

  describe('a run that stopped, and what the org shows of its person accounts since', () => {
    const scope = { orgId: 'org-1', templateId: 'tpl-ccpa-california' };
    const LEAD = '00Q000000000001AAA';

    /** A run whose one lead the org refused, which its checkpoint keeps to resume. */
    async function stoppedRun(personAccounts: boolean) {
      const org = orgWith(personAccounts);
      org.refused.add(LEAD);
      await send('dataops:anonymize', { ...scope, snapshot: true });
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({ recordsFailed: 1 });
      org.refused.clear();
      vi.mocked(deps.broker.postToWebview).mockClear();
      return org;
    }

    it('goes on with the objects it began with once person accounts are turned on, and names what it leaves of them', async () => {
      const { rows, shows, sent } = await stoppedRun(false);
      const contact = { ...rows.Contact[0] };
      shows.personAccounts = true;
      rows.Account.push(accounts()[1]);
      const person = { ...rows.Account[1] };
      sent.length = 0;

      await send('dataops:anonymize:coverage', { ...scope, resume: true });
      const covered = last('dataops:anonymize:coverage:response')?.payload ?? {};
      expect(covered).not.toHaveProperty('stoppedRun');
      const checkpoint = covered.checkpoint as { id: string; recognizedSince: string[] };
      expect(checkpoint.recognizedSince).toEqual(
        expect.arrayContaining(['Account.LastName', 'Account.PersonEmail']),
      );

      await send('dataops:anonymize', { ...scope, resumeFrom: checkpoint.id }, 'req-resume');

      expect(last('dataops:error')).toBeUndefined();
      const done = last('dataops:anonymize:response')?.payload ?? {};
      expect(done).toMatchObject({ status: 'success', recordsProcessed: 1 });
      expect(done.recognizedSince).toEqual(checkpoint.recognizedSince);
      expect(done.message).toContain('Account.PersonEmail');
      expect(rows.Lead[0].Email).not.toBe('lead@mail.test');
      expect(rows.Contact[0]).toEqual(contact);
      expect(rows.Account[1]).toEqual(person);

      // The way out it names: a run asked for whole masks them.
      await send('dataops:anonymize', { ...scope, snapshot: true }, 'req-whole');
      expect(rows.Account[1].PersonEmail).not.toBe(person.PersonEmail);
    });

    it('is refused for what it is when the org no longer shows the person accounts it masks, and resumes once it does', async () => {
      const { rows, shows } = await stoppedRun(true);
      shows.personAccounts = false;

      await send('dataops:anonymize:coverage', { ...scope, resume: true });
      const covered = last('dataops:anonymize:coverage:response')?.payload ?? {};
      const why = expect.stringMatching(
        /it masks the person accounts of Account too, which the org does not show this user now/,
      );
      expect(covered).toMatchObject({
        resumeRefused: why,
        resumeRefusedCode: 'NOTHING_TO_RESUME',
      });
      expect(covered).not.toHaveProperty('stoppedRun');
      const resumeFrom = covered.resumeRefusedRun as string;

      await send('dataops:anonymize', { ...scope, resumeFrom });
      expect(last('dataops:error')?.payload).toMatchObject({
        code: 'NOTHING_TO_RESUME',
        message: why,
      });
      expect(rows.Lead[0].Email).toBe('lead@mail.test');

      shows.personAccounts = true;
      await send('dataops:anonymize', { ...scope, resumeFrom }, 'req-again');
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
      expect(rows.Lead[0].Email).not.toBe('lead@mail.test');
    });
  });

  it('names Account among the objects the Backup tab reads for the CCPA template, as the masking run plans it', async () => {
    // The tab read the objects the rules name: Contact and Lead, and no
    // backup of the person accounts the run masks too.
    orgWith(true);
    await send('backup:objects', { orgId: 'org-1', templateId: 'tpl-ccpa-california' });
    expect(last('backup:objects:response')?.payload).toEqual({
      objects: ['Contact', 'Lead', 'Account'],
    });

    // Every template listed, with none picked: Account once.
    await send('backup:objects', { orgId: 'org-1' });
    const every = last('backup:objects:response')?.payload.objects as string[];
    expect(every.filter((o) => o === 'Account')).toEqual(['Account']);
    expect(every).toEqual(expect.arrayContaining(['Contact', 'Lead', 'Opportunity']));
    expect(every).not.toContain('*');
  });

  it('names among the objects the Backup tab reads for the automatic template those the org classifies a field of', async () => {
    orgWith(false);
    const conn = (await getJsforceConnection(
      'org-1',
      {} as never,
      {} as never,
    )) as unknown as Record<string, unknown>;
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...conn,
      describeGlobal: vi.fn(async () => ({
        sobjects: [
          { name: 'Contact', queryable: true, updateable: true, layoutable: true },
          { name: 'Patient__c', queryable: true, updateable: true, layoutable: true },
        ],
      })),
      tooling: {
        query: vi.fn(async (soql: string) => ({
          done: true,
          records: soql.endsWith('ComplianceGroup != null')
            ? [{ EntityDefinition: { QualifiedApiName: 'Patient__c' }, ComplianceGroup: 'HIPAA' }]
            : [],
        })),
        queryMore: vi.fn(),
      },
    } as never);

    await send('backup:objects', { orgId: 'org-1', templateId: 'tpl-auto-personal' });

    expect(last('backup:objects:response')?.payload.objects).toEqual([
      'Contact',
      'Lead',
      'Account',
      'Opportunity',
      'Case',
      'Task',
      'Event',
      'Patient__c',
    ]);
  });

  it('leaves Account out of the Backup tab for the CCPA template on an org without person accounts', async () => {
    orgWith(false);
    await send('backup:objects', { orgId: 'org-1', templateId: 'tpl-ccpa-california' });
    expect(last('backup:objects:response')?.payload).toEqual({ objects: ['Contact', 'Lead'] });

    await send('backup:objects', { orgId: 'org-1', templateId: 'tpl-none' });
    expect(last('dataops:error')?.payload).toMatchObject({ code: 'TEMPLATE_NOT_FOUND' });
  });

  it('counts every account under a template with rules of its own on Account, as before', async () => {
    orgWith(true);

    await send('dataops:anonymize:coverage', { orgId: 'org-1', templateId: 'tpl-gdpr-standard' });
    const counted = last('dataops:anonymize:coverage:response')?.payload.objects as Array<{
      objectApiName: string;
      count: number | null;
    }>;
    expect(counted.filter((o) => o.objectApiName === 'Account')).toEqual([
      expect.objectContaining({ count: 2 }),
    ]);
  });
});
