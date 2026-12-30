/**
 * "Copy records from another org" against a target that refuses what
 * Salesforce refuses of a copy: the real reader, order and writer between two
 * fake orgs, on the standard fields a real org's describes hold.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseMessage, CloneExecutionResult, ClonePreviewResult } from '@sandforge/shared';
import { SeedCloneHandler } from './SeedCloneHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
vi.mock('../../core/common/sforceLimitParser.js', () => ({ checkApiLimits: vi.fn() }));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { realDescribe } from '../../test/realDescribes.js';

type Row = Record<string, unknown>;

interface Field {
  name: string;
  type: string;
  createable: boolean;
  updateable?: boolean;
  nillable?: boolean;
  referenceTo?: string[];
  custom?: boolean;
}

interface SaveResult {
  id?: string;
  success: boolean;
  errors: Array<{ statusCode: string; message: string; fields: string[] }>;
}

/** What each lookup of the objects below points at; the captured describes leave it out. */
const POINTS_AT: Readonly<Record<string, string>> = {
  AccountId: 'Account',
  ParentId: 'Account',
  PersonContactId: 'Contact',
  ContactId: 'Contact',
  ContractId: 'Contract',
  OpportunityId: 'Opportunity',
  OrderId: 'Order',
  RecordTypeId: 'RecordType',
};

/** An object's fields as a real org describes them, those of `names` only when given. */
function fieldsOf(objectApiName: string, names?: readonly string[]): Field[] {
  const described = realDescribe(objectApiName);
  if (!described) throw new Error(`no captured describe of ${objectApiName}`);
  return Object.entries(described.fields)
    .filter(([name]) => !names || names.includes(name))
    .map(([name, [type, ...flags]]) => ({
      name,
      type,
      createable: flags.includes('create'),
      updateable: flags.includes('update'),
      nillable: true,
      ...(type === 'reference' ? { referenceTo: [POINTS_AT[name] ?? 'User'] } : {}),
    }));
}

/** A custom text field. */
const custom = (name: string): Field => ({
  name,
  type: 'string',
  createable: true,
  updateable: true,
});

/** A record type as a describe lists it, open to the user and active unless said otherwise. */
const recordType = (
  recordTypeId: string,
  developerName: string,
  said: Record<string, unknown> = {},
) => ({
  recordTypeId,
  developerName,
  name: developerName,
  available: true,
  active: true,
  master: false,
  defaultRecordTypeMapping: false,
  ...said,
});

interface Org {
  fields: Record<string, Field[]>;
  rows: Record<string, Row[]>;
  recordTypes?: Record<string, Array<ReturnType<typeof recordType>>>;
  /** What it answers a count per record type with, when it refuses one. */
  refusesTheCountPerType?: string;
  /** The objects its user may not create the records of. */
  closedToCreation?: string[];
}

const KEY_PREFIX: Readonly<Record<string, string>> = {
  Account: '001',
  Contact: '003',
  Opportunity: '006',
  OpportunityLineItem: '00k',
  Order: '801',
  OrderItem: '802',
  Contract: '800',
  Case: '500',
};

/** The statuses of an order or a contract, as `OrderStatus` and `ContractStatus` list them. */
const STATUSES = [
  { ApiName: 'Draft', StatusCode: 'Draft' },
  { ApiName: 'Activated', StatusCode: 'Activated' },
];

const refusal = (statusCode: string, message: string, fields: string[] = []): SaveResult => ({
  success: false,
  errors: [{ statusCode, message, fields }],
});

/** The connection of an org: its describes, the reads the clone makes and what it takes. */
function connectionTo(org: Org, takes?: (objectApiName: string, row: Row) => SaveResult | null) {
  let last = 0;
  const written: Array<{ call: 'create' | 'update'; objectApiName: string; rows: Row[] }> = [];
  const rowsOf = (name: string): Row[] => (org.rows[name] ??= []);
  const conn = {
    describe: vi.fn(async (name: string) => ({
      name,
      keyPrefix: KEY_PREFIX[name],
      createable: !(org.closedToCreation ?? []).includes(name),
      fields: org.fields[name] ?? [],
      recordTypeInfos: org.recordTypes?.[name] ?? [],
    })),
    query: vi.fn(async (soql: string) => {
      const [, asked, from] = /^SELECT (.*?) FROM (\w+)/.exec(soql) ?? [];
      if (from === 'OrderStatus' || from === 'ContractStatus') {
        return { records: STATUSES, totalSize: STATUSES.length, done: true };
      }
      const ids = /\bId IN \(([^)]*)\)/.exec(soql)?.[1];
      const matching = rowsOf(from).filter(
        (row) => ids === undefined || ids.includes(`'${String(row['Id'])}'`),
      );
      if (asked === 'COUNT()') return { records: [], totalSize: matching.length, done: true };
      if (asked === 'RecordTypeId, COUNT(Id) n') {
        if (org.refusesTheCountPerType) throw new Error(org.refusesTheCountPerType);
        const n = new Map<unknown, number>();
        for (const row of matching) {
          n.set(row['RecordTypeId'] ?? null, (n.get(row['RecordTypeId'] ?? null) ?? 0) + 1);
        }
        const records = [...n].map(([RecordTypeId, count]) => ({ RecordTypeId, n: count }));
        return { records, totalSize: records.length, done: true };
      }
      return {
        records: matching.map((row) =>
          Object.fromEntries(asked.split(', ').map((column) => [column, row[column] ?? null])),
        ),
        totalSize: matching.length,
        done: true,
      };
    }),
    sobject: (objectApiName: string) => ({
      create: async (rows: Row[]): Promise<SaveResult[]> => {
        written.push({ call: 'create', objectApiName, rows: rows.map((row) => ({ ...row })) });
        return rows.map((row) => {
          const refused = takes?.(objectApiName, row);
          if (refused) return refused;
          const id = `${KEY_PREFIX[objectApiName]}T${String(++last).padStart(11, '0')}AAA`;
          const kept: Row = { Id: id, ...row };
          rowsOf(objectApiName).push(kept);
          const personType = org.recordTypes?.['Account']?.find(
            (type) => type.recordTypeId === row['RecordTypeId'],
          );
          if (objectApiName === 'Account' && personType?.developerName === 'PersonAccount') {
            const contact = `003P${String(++last).padStart(11, '0')}AAA`;
            kept['PersonContactId'] = contact;
            rowsOf('Contact').push({ Id: contact, AccountId: id, IsPersonAccount: true });
          }
          return { id, success: true, errors: [] };
        });
      },
      update: async (rows: Row[]): Promise<SaveResult[]> => {
        written.push({ call: 'update', objectApiName, rows: rows.map((row) => ({ ...row })) });
        return rows.map((row) => {
          const kept = rowsOf(objectApiName).find((held) => held['Id'] === row['Id']);
          if (!kept) return refusal('INVALID_CROSS_REFERENCE_KEY', 'invalid cross reference id');
          if (
            objectApiName === 'Order' &&
            row['Status'] === 'Activated' &&
            !rowsOf('OrderItem').some((item) => item['OrderId'] === row['Id'])
          ) {
            return refusal('FAILED_ACTIVATION', 'An order must have at least one product.');
          }
          Object.assign(kept, row);
          return { id: String(row['Id']), success: true, errors: [] };
        });
      },
    }),
    identity: vi.fn(async () => ({ user_id: '005T00000000001AAA' })),
    limitInfo: undefined,
  };
  return { conn, written };
}

/** What a target answers of a record it does not take, as Salesforce words it; null when it takes it. */
function salesforceTakes(org: Org): (objectApiName: string, row: Row) => SaveResult | null {
  return (objectApiName, row) => {
    const typeId = row['RecordTypeId'];
    const types = org.recordTypes?.[objectApiName] ?? [];
    const type = types.find((known) => known.recordTypeId === typeId);
    if ('RecordTypeId' in row && !type) {
      return refusal(
        'INVALID_CROSS_REFERENCE_KEY',
        "Record Type ID: this ID value isn't valid for the user: ",
        ['RecordTypeId'],
      );
    }
    if (objectApiName === 'Account') {
      if (type?.developerName === 'PersonAccount') {
        if ('Name' in row) {
          return refusal('INVALID_FIELD_FOR_INSERT_UPDATE', 'Unable to create/update fields: Name');
        }
      } else {
        const person = Object.keys(row).filter((name) =>
          /^(FirstName|LastName|Salutation|Person.*|.*__pc)$/.test(name),
        );
        if (person.length > 0) {
          return refusal(
            'INVALID_FIELD_FOR_INSERT_UPDATE',
            `bad field names on insert/update call: ${person.join(', ')}`,
          );
        }
      }
    }
    if (objectApiName === 'OpportunityLineItem' && row['UnitPrice'] && row['TotalPrice']) {
      return refusal(
        'FIELD_INTEGRITY_EXCEPTION',
        'field integrity exception: unknown (only one of unit price or total price may be specified)',
      );
    }
    if (['Order', 'Contract'].includes(objectApiName) && row['Status'] !== 'Draft') {
      return refusal(
        'FAILED_ACTIVATION',
        `Choose a valid ${objectApiName.toLowerCase()} status and save your changes. For a new order, choose Draft.`,
        ['Status'],
      );
    }
    if (objectApiName === 'OrderItem') {
      const order = org.rows['Order']?.find((held) => held['Id'] === row['OrderId']);
      if (order?.['Status'] !== 'Draft') {
        return refusal('FAILED_ACTIVATION', 'unable to modify activated order');
      }
    }
    if (objectApiName === 'Contact') {
      const account = org.rows['Account']?.find((held) => held['Id'] === row['AccountId']);
      if (account?.['PersonContactId']) {
        return refusal(
          'INVALID_CROSS_REFERENCE_KEY',
          'You can’t associate a contact with a person account',
        );
      }
    }
    return null;
  };
}

function deps(): HandlerDeps {
  let n = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() },
    stateSync: {},
    orgManager: { getOrg: vi.fn() },
    orgRegistry: {},
    configStore: { get: vi.fn().mockReturnValue(undefined), set: vi.fn() },
    secretVault: {},
    authProvider: {},
    sfdxBridge: {},
    infraServices: {
      productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
    },
    nextId: () => String(++n),
  } as unknown as HandlerDeps;
}

const message = (type: string, payload: unknown) =>
  inboundRequest({ id: `msg-${type}`, type, timestamp: 1, payload } as BaseMessage);

/**
 * Preview then run the clone of `objects` from `source` into `target`, and what it said and sent.
 *
 * @param rule - What the target's own rules refuse, before Salesforce's: a validation rule.
 * @param keepContactPoints - Whether the copy keeps the emails and phone numbers as read.
 */
async function clone(
  source: Org,
  target: Org,
  objects: string[],
  rule?: (objectApiName: string, row: Row) => SaveResult | null,
  keepContactPoints = true,
) {
  const from = connectionTo(source);
  const takes = salesforceTakes(target);
  const to = connectionTo(target, (name, row) => rule?.(name, row) ?? takes(name, row));
  vi.mocked(getJsforceConnection).mockImplementation((async (id: string) =>
    id === 'src-org' ? from.conn : to.conn) as unknown as typeof getJsforceConnection);
  const handlerDeps = deps();
  const handler = new SeedCloneHandler(handlerDeps);
  const payload = {
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    objects: objects.map((objectApiName) => ({ objectApiName })),
    previewId: 'msg-seed:clone:preview',
    keepContactPoints,
  };
  await handler.handle(message('seed:clone:preview', payload));
  await handler.handle(message('seed:clone:execute', payload));
  const answers = vi
    .mocked(handlerDeps.broker.postToWebview)
    .mock.calls.map(([posted]) => posted as unknown as { type: string; payload: unknown });
  const answered = answers.find((posted) => posted.type === 'seed:clone:execute:response');
  if (!answered) throw new Error(`the clone gave no result: ${JSON.stringify(answers.at(-1))}`);
  const result = answered.payload as CloneExecutionResult;
  return {
    result,
    preview: answers.find((posted) => posted.type === 'seed:clone:preview:response')
      ?.payload as ClonePreviewResult,
    of: (name: string) => result.objectResults.find((object) => object.objectApiName === name),
    created: (name: string): Row[] =>
      to.written
        .filter((call) => call.call === 'create' && call.objectApiName === name)
        .flatMap((call) => call.rows),
    updated: (name: string): Row[] =>
      to.written
        .filter((call) => call.call === 'update' && call.objectApiName === name)
        .flatMap((call) => call.rows),
  };
}

describe('SeedCloneHandler, what a target takes of a copy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('copies a contact whose address, kept as read, the target takes for none, without it, and what hangs from it', async () => {
    const fields = (): Record<string, Field[]> => ({
      Contact: fieldsOf('Contact', ['LastName', 'Email']),
      Case: fieldsOf('Case', ['Subject', 'ContactId']),
    });
    const source: Org = {
      fields: fields(),
      rows: {
        Contact: [{ Id: '003S00000000001AAA', LastName: 'Doe', Email: 'someone@expressl&t.net' }],
        Case: [{ Id: '500S00000000001AAA', Subject: 'Late', ContactId: '003S00000000001AAA' }],
      },
    };

    const run = await clone(
      source,
      { fields: fields(), rows: {} },
      ['Contact', 'Case'],
      (_name, row) =>
        'Email' in row
          ? refusal('INVALID_EMAIL_ADDRESS', `Email: invalid email address: ${row['Email']}`, [
              'Email',
            ])
          : null,
    );

    expect(run.of('Contact')).toMatchObject({
      insertedCount: 1,
      failedCount: 0,
      writtenWithoutFields: {
        rows: 1,
        fields: [
          {
            field: 'Email',
            refusedBy: 'invalid-email',
            reason: 'INVALID_EMAIL_ADDRESS: Email: invalid email address: <value>',
          },
        ],
      },
    });
    expect(run.of('Case')).toMatchObject({ insertedCount: 1, failedCount: 0 });
    expect(run.created('Case')[0]?.['ContactId']).toBeDefined();
  });

  describe('accounts of an org with person accounts', () => {
    const BUSINESS_TYPE = '012S00000000001AAA';
    const PERSON_TYPE = '012S00000000002AAA';
    const ACME = '001S00000000001AAA';
    const ADA = '001S00000000002AAA';
    const ACME_CONTACT = '003S00000000001AAA';
    const ADA_CONTACT = '003S00000000002AAA';

    const accountFields = (): Field[] => [
      ...fieldsOf('Account', [
        'Name',
        'FirstName',
        'LastName',
        'PersonEmail',
        'PersonContactId',
        'IsPersonAccount',
        'RecordTypeId',
      ]),
      custom('Tier__pc'),
    ];
    const contactFields = (): Field[] =>
      fieldsOf('Contact', ['FirstName', 'LastName', 'AccountId', 'IsPersonAccount']);
    const types = () => ({
      Account: [recordType(BUSINESS_TYPE, 'Business'), recordType(PERSON_TYPE, 'PersonAccount')],
    });

    const source = (): Org => ({
      fields: { Account: accountFields(), Contact: contactFields() },
      rows: {
        Account: [
          { Id: ACME, Name: 'Acme', IsPersonAccount: false, RecordTypeId: BUSINESS_TYPE },
          {
            Id: ADA,
            Name: 'Ada Byron',
            FirstName: 'Ada',
            LastName: 'Byron',
            Tier__pc: 'Gold',
            IsPersonAccount: true,
            PersonContactId: ADA_CONTACT,
            RecordTypeId: PERSON_TYPE,
          },
        ],
        Contact: [
          { Id: ACME_CONTACT, LastName: 'Doe', AccountId: ACME, IsPersonAccount: false },
          {
            Id: ADA_CONTACT,
            FirstName: 'Ada',
            LastName: 'Byron',
            AccountId: ADA,
            IsPersonAccount: true,
          },
        ],
      },
      recordTypes: types(),
    });

    it('copies each account with the fields its kind takes', async () => {
      const target: Org = {
        fields: { Account: accountFields() },
        rows: {},
        recordTypes: types(),
      };

      const run = await clone(source(), target, ['Account']);

      expect(run.result).toMatchObject({ status: 'success', totalInserted: 2, totalFailed: 0 });
      const [business, person] = run.created('Account');
      expect(business).toEqual({ Name: 'Acme', RecordTypeId: BUSINESS_TYPE });
      expect(person).toEqual({
        FirstName: 'Ada',
        LastName: 'Byron',
        PersonEmail: null,
        Tier__pc: 'Gold',
        RecordTypeId: PERSON_TYPE,
      });
    });

    it('links the contact of a person account to the one the platform wrote with it', async () => {
      const target: Org = {
        fields: { Account: accountFields(), Contact: contactFields() },
        rows: {},
        recordTypes: types(),
      };

      // Picked before the accounts: the contacts wait for them all the same.
      const run = await clone(source(), target, ['Contact', 'Account']);

      expect(run.result).toMatchObject({ status: 'success', totalInserted: 3, totalLinked: 1 });
      expect(run.created('Contact').map((row) => row['LastName'])).toEqual(['Doe']);
      const ada = target.rows['Account'].find((row) => row['LastName'] === 'Byron');
      expect(run.of('Contact')).toMatchObject({ insertedCount: 1, writtenByThePlatform: 1 });
      expect(run.of('Contact')?.idMappings).toContainEqual({
        sourceId: ADA_CONTACT,
        targetId: ada?.['PersonContactId'],
      });
    });

    it('holds back the contact of a person account the clone does not write, and says to add the accounts', async () => {
      const target: Org = {
        fields: { Account: accountFields(), Contact: contactFields() },
        rows: {},
        recordTypes: types(),
      };
      const onlyContacts = source();
      onlyContacts.rows['Contact'][0]['AccountId'] = null;

      const run = await clone(onlyContacts, target, ['Contact']);

      expect(run.result).toMatchObject({ status: 'partial', totalInserted: 1, totalFailed: 1 });
      expect(run.of('Contact')?.errors).toEqual([
        {
          sourceId: ADA_CONTACT,
          message: expect.stringContaining('Add Account to the clone') as string,
        },
      ]);
    });

    it('holds back the contact of a person account the target refused, and says why rather than to add the accounts', async () => {
      const target: Org = {
        fields: { Account: accountFields(), Contact: contactFields() },
        rows: {},
        recordTypes: types(),
      };
      const validationRule = (name: string, row: Row): SaveResult | null =>
        name === 'Account' && row['LastName'] === 'Byron'
          ? refusal('FIELD_CUSTOM_VALIDATION_EXCEPTION', 'A person account needs an email.')
          : null;

      const run = await clone(source(), target, ['Account', 'Contact'], validationRule);

      expect(run.result).toMatchObject({ status: 'partial', totalInserted: 2, totalFailed: 2 });
      expect(run.of('Account')?.errors).toEqual([
        { sourceId: ADA, message: expect.stringContaining('A person account needs an email') },
      ]);
      const [held] = run.of('Contact')?.errors ?? [];
      expect(held?.sourceId).toBe(ADA_CONTACT);
      expect(held?.message).toMatch(/^PERSON_ACCOUNT_NOT_WRITTEN: /);
      expect(held?.message).not.toContain('Add Account to the clone');
      expect(held?.message).toContain('Under Account, these results say why');
      // Read, and refused: the filter on Account has nothing to do with it.
      expect(held?.message).not.toContain('filter');
      expect(run.created('Contact').map((row) => row['LastName'])).toEqual(['Doe']);
    });

    it('says the filter on Account left the account out when the clone never read it', async () => {
      const target: Org = {
        fields: { Account: accountFields(), Contact: contactFields() },
        rows: {},
        recordTypes: types(),
      };
      const filtered = source();
      filtered.rows['Account'] = filtered.rows['Account'].filter((row) => row['Id'] !== ADA);

      const run = await clone(filtered, target, ['Account', 'Contact']);

      expect(run.of('Account')?.errors).toEqual([]);
      expect(run.of('Contact')?.errors).toEqual([
        {
          sourceId: ADA_CONTACT,
          message: expect.stringContaining(
            'the filter on Account left out of this clone',
          ) as string,
        },
      ]);
    });

    it('says the same of a person account whose record type the target lacks', async () => {
      const target: Org = {
        fields: { Account: accountFields(), Contact: contactFields() },
        rows: {},
        recordTypes: { Account: [recordType(BUSINESS_TYPE, 'Business')] },
      };

      const run = await clone(source(), target, ['Account', 'Contact']);

      expect(run.of('Account')?.errors).toEqual([
        { sourceId: ADA, message: expect.stringMatching(/^RECORD_TYPE_UNMAPPED: /) },
      ]);
      expect(run.of('Contact')?.errors).toEqual([
        {
          sourceId: ADA_CONTACT,
          message: expect.stringContaining('Under Account, these results say why') as string,
        },
      ]);
    });

    it('writes a person account under its name where the target has no person accounts', async () => {
      const target: Org = {
        fields: { Account: fieldsOf('Account', ['Name']), Contact: contactFields() },
        rows: {},
      };

      const run = await clone(source(), target, ['Account', 'Contact']);

      expect(run.created('Account')).toEqual([{ Name: 'Acme' }, { Name: 'Ada Byron' }]);
      expect(run.created('Contact').map((row) => row['LastName'])).toEqual(['Doe', 'Byron']);
      expect(run.result).toMatchObject({ status: 'success', totalInserted: 4, totalFailed: 0 });
      // What it went without is named; the flag the clone read for itself is not one of them.
      expect(run.of('Account')?.fieldsNotInTarget).toContain('Tier__pc');
      expect(run.of('Account')?.fieldsNotInTarget).not.toContain('IsPersonAccount');
    });
  });

  it('copies the products of an opportunity with one of their two prices', async () => {
    const lineFields = (): Field[] =>
      fieldsOf('OpportunityLineItem', ['OpportunityId', 'Quantity', 'UnitPrice', 'TotalPrice']);
    const opportunityFields = (): Field[] => fieldsOf('Opportunity', ['Name', 'StageName']);
    const source: Org = {
      fields: { Opportunity: opportunityFields(), OpportunityLineItem: lineFields() },
      rows: {
        Opportunity: [{ Id: '006S00000000001AAA', Name: 'Renewal', StageName: 'Prospecting' }],
        OpportunityLineItem: [
          {
            Id: '00kS00000000001AAA',
            OpportunityId: '006S00000000001AAA',
            Quantity: 3,
            UnitPrice: 40,
            TotalPrice: 120,
          },
        ],
      },
    };
    const target: Org = {
      fields: { Opportunity: opportunityFields(), OpportunityLineItem: lineFields() },
      rows: {},
    };

    const run = await clone(source, target, ['Opportunity', 'OpportunityLineItem']);

    expect(run.result).toMatchObject({ status: 'success', totalInserted: 2, totalFailed: 0 });
    expect(run.created('OpportunityLineItem')).toEqual([
      { OpportunityId: target.rows['Opportunity'][0]['Id'], Quantity: 3, UnitPrice: 40 },
    ]);
  });

  describe('orders and contracts past Draft', () => {
    const CONTRACT = '800S00000000001AAA';
    const ACTIVE = '801S00000000001AAA';
    const DRAFT = '801S00000000002AAA';
    const orgFields = (): Org['fields'] => ({
      Contract: fieldsOf('Contract', ['Status', 'ContractTerm']),
      Order: fieldsOf('Order', ['ContractId', 'Status', 'EffectiveDate']),
      OrderItem: fieldsOf('OrderItem', ['OrderId', 'Quantity', 'UnitPrice']),
    });
    const source = (): Org => ({
      fields: orgFields(),
      rows: {
        Contract: [{ Id: CONTRACT, Status: 'Activated', ContractTerm: 12 }],
        Order: [
          { Id: ACTIVE, ContractId: CONTRACT, Status: 'Activated', EffectiveDate: '2026-01-05' },
          { Id: DRAFT, ContractId: CONTRACT, Status: 'Draft', EffectiveDate: '2026-02-05' },
        ],
        OrderItem: [{ Id: '802S00000000001AAA', OrderId: ACTIVE, Quantity: 1, UnitPrice: 9 }],
      },
    });

    it('go in as drafts, with their products, and get their status back once those are in', async () => {
      const target: Org = { fields: orgFields(), rows: {} };

      const run = await clone(source(), target, ['OrderItem', 'Order', 'Contract']);

      expect(run.result).toMatchObject({ status: 'success', totalInserted: 4, totalFailed: 0 });
      expect(run.created('Order').map((row) => row['Status'])).toEqual(['Draft', 'Draft']);
      // The one that was a draft in the source stays one, and is not written again.
      expect(run.updated('Order')).toHaveLength(1);
      expect(target.rows['Order'].map((row) => row['Status'])).toEqual(['Activated', 'Draft']);
      expect(target.rows['Contract'].map((row) => row['Status'])).toEqual(['Activated']);
      expect(run.of('Order')).not.toHaveProperty('statusesLeftDraft');
      expect(run.of('Order')).not.toHaveProperty('statusesGivenShort');
    });

    it('says which stay drafts, and why, when the target does not take their status back', async () => {
      const target: Org = { fields: orgFields(), rows: {} };

      // Without its products, an order cannot be activated.
      const run = await clone(source(), target, ['Contract', 'Order']);

      expect(run.result).toMatchObject({ status: 'partial', totalInserted: 3, totalFailed: 0 });
      expect(run.of('Order')?.statusesLeftDraft).toEqual({
        records: 1,
        reasons: ['FAILED_ACTIVATION: An order must have at least one product.'],
      });
      expect(run.of('Contract')).not.toHaveProperty('statusesLeftDraft');
    });

    it('names the order it activated without a product the target refused', async () => {
      const target: Org = { fields: orgFields(), rows: {} };
      const org = source();
      org.rows['OrderItem'].push({
        Id: '802S00000000002AAA',
        OrderId: ACTIVE,
        Quantity: 2,
        UnitPrice: 5,
      });

      const run = await clone(
        org,
        target,
        ['Contract', 'Order', 'OrderItem'],
        (objectApiName, row) =>
          objectApiName === 'OrderItem' && row['Quantity'] === 2
            ? refusal('FIELD_CUSTOM_VALIDATION_EXCEPTION', 'One a line')
            : null,
      );

      const [order] = target.rows['Order'];
      expect(order['Status']).toBe('Activated');
      expect(run.of('OrderItem')).toMatchObject({ insertedCount: 1, failedCount: 1 });
      expect(run.of('Order')?.statusesGivenShort).toEqual({
        lacking: 'OrderItem',
        records: 1,
        named: [{ id: order['Id'], lacks: 1 }],
      });
      expect(run.of('Contract')).not.toHaveProperty('statusesGivenShort');
    });

    it('is told by the preview, before anything is written', async () => {
      const run = await clone(source(), { fields: orgFields(), rows: {} }, ['Contract', 'Order']);

      expect(run.preview.draftsFirst).toEqual(['Contract', 'Order']);
    });
  });

  describe('record types, whose ids differ between two orgs', () => {
    // The captured describe is of an org with no record type on Case.
    const caseFields = (): Field[] => [
      ...fieldsOf('Case', ['Subject']),
      { ...custom('RecordTypeId'), type: 'reference', referenceTo: ['RecordType'] },
    ];
    const cases = (...types: Array<string | null>): Row[] =>
      types.map((RecordTypeId, i) => ({
        Id: `500S0000000000${i}AAA`,
        Subject: `Case ${i}`,
        RecordTypeId,
      }));

    it('go in under the one of the same API name in the target, and a case of no type without one', async () => {
      const source: Org = {
        fields: { Case: caseFields() },
        rows: { Case: cases('012S00000000001AAA', '012S00000000002AAA', null) },
        recordTypes: {
          Case: [
            recordType('012S00000000001AAA', 'Support'),
            recordType('012S00000000002AAA', 'Billing'),
          ],
        },
      };
      const target: Org = {
        fields: { Case: caseFields() },
        rows: {},
        recordTypes: {
          Case: [
            recordType('012T00000000008AAA', 'Billing'),
            recordType('012T00000000009AAA', 'Support'),
          ],
        },
      };

      const run = await clone(source, target, ['Case']);

      // Every type has its own there: none counted apart by the preview.
      expect(run.preview.objects[0]).toMatchObject({ recordCount: 3 });
      expect(run.preview.objects[0]).not.toHaveProperty('heldBack');
      expect(run.result).toMatchObject({ status: 'success', totalInserted: 3, totalFailed: 0 });
      expect(run.created('Case')).toEqual([
        { Subject: 'Case 0', RecordTypeId: '012T00000000009AAA' },
        { Subject: 'Case 1', RecordTypeId: '012T00000000008AAA' },
        { Subject: 'Case 2' },
      ]);
    });

    it('are said uncounted by the preview when the source refuses the count per type, never as all to clone', async () => {
      const source: Org = {
        fields: { Case: caseFields() },
        rows: { Case: cases('012S00000000001AAA') },
        recordTypes: { Case: [recordType('012S00000000001AAA', 'Billing')] },
        refusesTheCountPerType: 'QUERY_TIMEOUT: Your query request was running for too long.',
      };
      const target: Org = {
        fields: { Case: caseFields() },
        rows: {},
        recordTypes: { Case: [recordType('012T00000000009AAA', 'Support')] },
      };

      const run = await clone(source, target, ['Case']);

      expect(run.preview.objects[0]).toMatchObject({
        recordCount: 1,
        recordTypesUnread: 'QUERY_TIMEOUT: Your query request was running for too long.',
      });
      expect(run.preview.objects[0]).not.toHaveProperty('heldBack');
      expect(run.result).toMatchObject({ status: 'failure', totalInserted: 0, totalFailed: 1 });
    });

    it('are counted apart by the preview of a source whose user may read them and create none, as the run holds them back', async () => {
      const source: Org = {
        fields: {
          Case: caseFields().map((field) =>
            field.name === 'RecordTypeId' ? { ...field, createable: false } : field,
          ),
        },
        rows: { Case: cases('012S00000000001AAA', null) },
        recordTypes: { Case: [recordType('012S00000000001AAA', 'Billing')] },
      };
      const target: Org = {
        fields: { Case: caseFields() },
        rows: {},
        recordTypes: { Case: [recordType('012T00000000009AAA', 'Support')] },
      };

      const run = await clone(source, target, ['Case']);

      expect(run.preview.objects[0]).toMatchObject({ recordCount: 1, heldBack: { records: 1 } });
      expect(run.result).toMatchObject({ status: 'partial', totalInserted: 1, totalFailed: 1 });
    });

    it('hold back only the records of a type the target lacks, and say which to create', async () => {
      const source: Org = {
        fields: { Case: caseFields() },
        rows: { Case: cases('012S00000000001AAA', '012S00000000002AAA') },
        recordTypes: {
          Case: [
            recordType('012S00000000001AAA', 'Support'),
            recordType('012S00000000002AAA', 'Billing'),
          ],
        },
      };
      const target: Org = {
        fields: { Case: caseFields() },
        rows: {},
        recordTypes: { Case: [recordType('012T00000000009AAA', 'Support')] },
      };

      const run = await clone(source, target, ['Case']);

      // Announced by the preview, as the run ends: it counted both as records to clone.
      expect(run.preview.objects[0]).toMatchObject({
        recordCount: 1,
        heldBack: {
          records: 1,
          why: [
            '1 Case record uses record type Billing, which has no active Case record type of that ' +
              'API name in the target org. Create or activate record type Billing on Case in the ' +
              'target org.',
          ],
        },
      });
      expect(run.result).toMatchObject({ status: 'partial', totalInserted: 1, totalFailed: 1 });
      expect(run.created('Case')).toHaveLength(1);
      expect(run.of('Case')?.errors).toEqual([
        {
          sourceId: '500S00000000001AAA',
          message:
            'RECORD_TYPE_UNMAPPED: 1 Case record uses record type Billing, which has no active ' +
            'Case record type of that API name in the target org. Create or activate record type ' +
            'Billing on Case in the target org.',
        },
      ]);
    });
  });
});

describe('a target whose validation rule takes no address under .invalid', () => {
  beforeEach(() => vi.clearAllMocks());

  it('takes the contact under .test, and what hangs from it, and the results say so', async () => {
    const fields: Record<string, Field[]> = {
      Contact: [
        custom('LastName'),
        { name: 'Id', type: 'id', createable: false },
        { name: 'Email', type: 'email', createable: true },
      ],
      Case: [
        custom('Subject'),
        { name: 'Id', type: 'id', createable: false },
        { name: 'ContactId', type: 'reference', createable: true, referenceTo: ['Contact'] },
      ],
    };
    const source: Org = {
      fields,
      rows: {
        Contact: [{ Id: '003S00000000001AAA', LastName: 'Doe', Email: 'jane@acme.com' }],
        Case: [
          { Id: '500S00000000001AAA', Subject: 'Late order', ContactId: '003S00000000001AAA' },
        ],
      },
    };
    const refusesInvalid = (_name: string, row: Row): SaveResult | null =>
      String(row['Email'] ?? '').endsWith('.invalid')
        ? refusal('FIELD_CUSTOM_VALIDATION_EXCEPTION', 'Enter an address that ends in .com', [
            'Email',
          ])
        : null;

    const run = await clone(
      source,
      { fields, rows: {} },
      ['Contact', 'Case'],
      refusesInvalid,
      false,
    );

    expect(run.result).toMatchObject({ status: 'success', totalInserted: 2, totalFailed: 0 });
    expect(run.created('Contact').map((row) => row['Email'])).toEqual([
      'jane@acme.com.invalid',
      'jane@acme.com.test',
    ]);
    expect(run.created('Case')[0]?.['ContactId']).toMatch(/^003T/);
    expect(run.result.contactPoints?.refusedForms).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', field: 'Email', otherForm: 1 }),
    ]);
  });
});

describe('a source whose user only reads it', () => {
  beforeEach(() => vi.clearAllMocks());

  /** The fields as described to a user who may write no record with them. */
  const readOnly = (fields: Record<string, Field[]>): Record<string, Field[]> =>
    Object.fromEntries(
      Object.entries(fields).map(([name, all]) => [
        name,
        all.map((field) => ({ ...field, createable: false, updateable: false })),
      ]),
    );
  const FIELDS: Record<string, Field[]> = {
    Contact: [{ name: 'Id', type: 'id', createable: false }, custom('LastName')],
    Case: [
      { name: 'Id', type: 'id', createable: false },
      custom('Subject'),
      { name: 'CaseNumber', type: 'string', createable: false },
      { name: 'ContactId', type: 'reference', createable: true, referenceTo: ['Contact'] },
    ],
  };
  const source = (): Org => ({
    fields: readOnly(FIELDS),
    rows: {
      Contact: [{ Id: '003S00000000001AAA', LastName: 'Doe' }],
      Case: [
        {
          Id: '500S00000000001AAA',
          Subject: 'Late order',
          CaseNumber: '00001026',
          ContactId: '003S00000000001AAA',
        },
      ],
    },
    closedToCreation: ['Contact', 'Case'],
  });

  it('copies the fields the target lets be written, and shows them on the preview', async () => {
    // Read by what the source lets be written, the records came with their
    // ids and lookups alone, and went in with nothing else.
    const run = await clone(source(), { fields: FIELDS, rows: {} }, ['Contact', 'Case']);

    expect(run.preview.objects.map((object) => object.sampleRecords)).toEqual([
      [{ Id: '003S00000000001AAA', LastName: 'Doe' }],
      [{ Id: '500S00000000001AAA', Subject: 'Late order', ContactId: '003S00000000001AAA' }],
    ]);
    expect(run.preview.notCreateableInTarget).toBeUndefined();
    expect(run.result).toMatchObject({ status: 'success', totalInserted: 2, totalFailed: 0 });
    expect(run.created('Contact')).toEqual([{ LastName: 'Doe' }]);
    expect(run.created('Case')).toEqual([
      { Subject: 'Late order', ContactId: expect.stringMatching(/^003T/) },
    ]);
  });

  it('names a custom field the target does not have, as for a source its user writes', async () => {
    const from = source();
    from.fields['Case'].push({ ...custom('Channel__c'), createable: false, custom: true });
    from.rows['Case'][0]['Channel__c'] = 'Web';

    const run = await clone(from, { fields: FIELDS, rows: {} }, ['Case']);

    expect(run.of('Case')?.fieldsNotInTarget).toEqual(['Channel__c']);
  });

  it('says on the preview the objects the target does not let its user create', async () => {
    const run = await clone(source(), { fields: FIELDS, rows: {}, closedToCreation: ['Case'] }, [
      'Contact',
      'Case',
    ]);

    expect(run.preview.notCreateableInTarget).toEqual(['Case']);
  });
});
