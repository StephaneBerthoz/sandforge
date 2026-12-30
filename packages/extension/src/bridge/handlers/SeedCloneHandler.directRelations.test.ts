/**
 * "Copy records from another org" of contacts and of their relations with
 * accounts, into an org with Contacts to Multiple Accounts: it makes the
 * relation of a contact with its own account as it takes the contact, active
 * and with no role, and refuses the source's sent beside it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage, CloneExecutionResult } from '@sandforge/shared';
import { SeedCloneHandler } from './SeedCloneHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
vi.mock('../../core/common/sforceLimitParser.js', () => ({ checkApiLimits: vi.fn() }));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { to18 } from '../../core/common/salesforceId.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';

type Row = Record<string, unknown>;

const RELATION = 'AccountContactRelation';
const PREFIX: Readonly<Record<string, string>> = {
  Account: '001',
  Contact: '003',
  [RELATION]: '07k',
};

/** A field of an object, written and updated by the user unless said otherwise. */
const field = (name: string, more: Record<string, unknown> = {}) => ({
  name,
  type: 'string',
  createable: true,
  updateable: true,
  nillable: true,
  ...more,
});
const lookup = (name: string, at: string) => field(name, { type: 'reference', referenceTo: [at] });

const FIELDS: Readonly<Record<string, ReturnType<typeof field>[]>> = {
  Account: [field('Name')],
  Contact: [field('LastName'), lookup('AccountId', 'Account')],
  [RELATION]: [
    lookup('AccountId', 'Account'),
    lookup('ContactId', 'Contact'),
    field('Roles'),
    field('IsActive', { type: 'boolean' }),
    field('WorkEmail__c', { type: 'email' }),
    lookup('Replaces__c', RELATION),
    field('Standing__c', {
      type: 'picklist',
      restrictedPicklist: true,
      picklistValues: [{ value: 'Key', active: true }],
    }),
    field('IsDirect', { type: 'boolean', createable: false, updateable: false }),
  ],
};

/** What an org of several currencies gives a relation besides. */
const CURRENCY_FIELDS = [
  field('CurrencyIsoCode', { type: 'picklist' }),
  field('Budget__c', { type: 'currency', scale: 2 }),
];
const currency = (IsoCode: string, ConversionRate: number): Row => ({
  IsoCode,
  ConversionRate,
  DecimalPlaces: 2,
  IsActive: true,
  IsCorporate: ConversionRate === 1,
});

interface SaveResult {
  id?: string;
  success: boolean;
  errors: Array<{ statusCode: string; message: string; fields: string[] }>;
}

const refusal = (statusCode: string, message: string, fields: string[] = []): SaveResult => ({
  success: false,
  errors: [{ statusCode, message, fields }],
});

/** An org that holds these records, and makes the relation of each contact it takes. */
class Org {
  readonly rows: Record<string, Row[]>;
  readonly sent: Array<{ call: 'create' | 'update'; objectApiName: string; rows: Row[] }> = [];
  /** What it answers the update of a relation, when it refuses it. */
  refusesUpdate: (row: Row) => SaveResult | undefined = () => undefined;
  /** Told each update of relations it takes. */
  onUpdate: () => void = () => undefined;
  private last = 0;

  constructor(rows: Record<string, Row[]> = {}) {
    this.rows = rows;
  }

  private of(name: string): Row[] {
    return (this.rows[name] ??= []);
  }

  private add(name: string, row: Row): string {
    const id = `${PREFIX[name]}T${String(++this.last).padStart(11, '0')}AAA`;
    this.of(name).push({ Id: id, ...row });
    if (name === 'Contact' && row['AccountId']) {
      this.add(RELATION, {
        AccountId: row['AccountId'],
        ContactId: id,
        IsDirect: true,
        IsActive: true,
        Roles: null,
      });
    }
    return id;
  }

  private take(name: string, row: Row): SaveResult {
    if (name === 'Contact') {
      const held = this.of('Contact').find((contact) => contact['LastName'] === row['LastName']);
      if (held) {
        return refusal(
          'DUPLICATE_VALUE',
          `duplicate value found: LastName duplicates value on record with id: ${String(held['Id'])}`,
          ['LastName'],
        );
      }
    }
    const beside =
      name === RELATION &&
      this.of(RELATION).some(
        (held) => held['AccountId'] === row['AccountId'] && held['ContactId'] === row['ContactId'],
      );
    if (beside) {
      return refusal(
        'DUPLICATE_VALUE',
        'This contact already has a relationship with this account.',
      );
    }
    return { id: this.add(name, row), success: true, errors: [] };
  }

  readonly conn = {
    describe: vi.fn(async (name: string) => ({
      name,
      keyPrefix: PREFIX[name],
      createable: true,
      fields: [
        field('Id', { type: 'id', createable: false, updateable: false }),
        ...FIELDS[name],
        ...(name === RELATION && this.rows['CurrencyType'] ? CURRENCY_FIELDS : []),
      ],
      recordTypeInfos: [],
    })),
    query: vi.fn(async (soql: string) => {
      const [, asked, from] = /^SELECT (.*?) FROM (\w+)/.exec(soql) ?? [];
      const [, by, ids] = /\b(\w+) IN \(([^)]*)\)/.exec(soql) ?? [];
      const matching = this.of(from).filter(
        (row) =>
          (!by || ids.includes(`'${String(row[by])}'`)) &&
          (!soql.includes('IsDirect = true') || row['IsDirect'] === true),
      );
      return {
        records:
          asked === 'COUNT()'
            ? []
            : matching.map((row) =>
                Object.fromEntries(
                  asked.split(', ').map((column) => [column, row[column] ?? null]),
                ),
              ),
        totalSize: matching.length,
        done: true,
      };
    }),
    sobject: (objectApiName: string) => ({
      create: async (rows: Row[]): Promise<SaveResult[]> => {
        this.sent.push({ call: 'create', objectApiName, rows: rows.map((row) => ({ ...row })) });
        return rows.map((row) => this.take(objectApiName, row));
      },
      update: async (rows: Row[]): Promise<SaveResult[]> => {
        this.sent.push({ call: 'update', objectApiName, rows: rows.map((row) => ({ ...row })) });
        this.onUpdate();
        return rows.map((row) => {
          const refused = this.refusesUpdate(row);
          if (refused) return refused;
          const kept = this.of(objectApiName).find((held) => held['Id'] === row['Id']);
          Object.assign(kept ?? {}, row);
          return { id: String(row['Id']), success: true, errors: [] };
        });
      },
    }),
    identity: vi.fn(async () => ({ user_id: '005T00000000001AAA' })),
    limitInfo: undefined,
  };

  /** What it holds of the relations it made, by their contact's name. */
  relations(): Record<string, Row> {
    return Object.fromEntries(
      this.of(RELATION)
        .filter((relation) => relation['IsDirect'] === true)
        .map((relation) => {
          const contact = this.of('Contact').find((c) => c['Id'] === relation['ContactId']);
          return [
            String(contact?.['LastName']),
            { IsActive: relation['IsActive'], Roles: relation['Roles'] },
          ];
        }),
    );
  }

  sentOfRelations(call: 'create' | 'update'): Row[] {
    return this.sent
      .filter((sent) => sent.call === call && sent.objectApiName === RELATION)
      .flatMap((sent) => sent.rows);
  }
}

const A1 = '001S00000000001AAA';
const A2 = '001S00000000002AAA';
const C1 = '003S00000000001AAA';
const C2 = '003S00000000002AAA';

/** Two contacts of one account, a relation each with it, and one of the first with another account. */
const source = (): Org =>
  new Org({
    Account: [
      { Id: A1, Name: 'One' },
      { Id: A2, Name: 'Two' },
    ],
    Contact: [
      { Id: C1, LastName: 'Buyer', AccountId: A1 },
      { Id: C2, LastName: 'Former', AccountId: A1 },
    ],
    [RELATION]: [
      {
        Id: '07kS00000000001AAA',
        AccountId: A1,
        ContactId: C1,
        IsDirect: true,
        IsActive: true,
        Roles: 'Decision Maker',
        WorkEmail__c: 'buyer@example.com',
      },
      { Id: '07kS00000000002AAA', AccountId: A1, ContactId: C2, IsDirect: true, IsActive: false },
      {
        Id: '07kS00000000003AAA',
        AccountId: A2,
        ContactId: C1,
        IsDirect: false,
        IsActive: true,
        Roles: 'Influencer',
      },
    ],
  });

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

/** Run the clone of the source's accounts, contacts and relations into `target`, and its result. */
async function clone(
  target: Org,
  keepContactPoints = false,
  change?: (from: Org) => void,
): Promise<CloneExecutionResult> {
  const from = source();
  change?.(from);
  vi.mocked(getJsforceConnection).mockImplementation((async (id: string) =>
    id === 'src-org' ? from.conn : target.conn) as unknown as typeof getJsforceConnection);
  const handlerDeps = deps();
  const handler = new SeedCloneHandler(handlerDeps);
  const payload = {
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    objects: ['Account', 'Contact', RELATION].map((objectApiName) => ({ objectApiName })),
    previewId: 'msg-seed:clone:preview',
    keepContactPoints,
  };
  for (const type of ['seed:clone:preview', 'seed:clone:execute']) {
    await handler.handle(
      inboundRequest({ id: `msg-${type}`, type, timestamp: 1, payload } as BaseMessage),
    );
  }
  const answers = vi
    .mocked(handlerDeps.broker.postToWebview)
    .mock.calls.map(([posted]) => posted as unknown as { type: string; payload: unknown });
  const answered = answers.find((posted) => posted.type === 'seed:clone:execute:response');
  if (!answered) throw new Error(`the clone gave no result: ${JSON.stringify(answers.at(-1))}`);
  return answered.payload as CloneExecutionResult;
}

const ofRelations = (result: CloneExecutionResult) =>
  result.objectResults.find((object) => object.objectApiName === RELATION);

describe('SeedCloneHandler, the relation of a contact with its own account', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("links the source's to the one the target made, and gives it the role and the inactivity it lacks", async () => {
    // Sent beside it, each was refused — "This contact already has a
    // relationship with this account" — and its role never written.
    const target = new Org();

    const result = await clone(target);

    expect(target.sentOfRelations('create')).toHaveLength(1);
    expect(target.relations()).toEqual({
      Buyer: { IsActive: true, Roles: 'Decision Maker' },
      Former: { IsActive: false, Roles: null },
    });
    expect(result.status).toBe('success');
    expect(ofRelations(result)).toMatchObject({
      sourceCount: 3,
      insertedCount: 1,
      failedCount: 0,
      linkedCount: 2,
      errors: [],
      directRelations: { records: 2, given: 2 },
    });
    expect(ofRelations(result)?.idMappings).toHaveLength(3);
  });

  it('says the picklist values the target does not list, which the update leaves out of them', async () => {
    const target = new Org();

    const result = await clone(target, false, (from) => {
      from.rows[RELATION][0]['Standing__c'] = 'Dormant';
      from.rows[RELATION][1]['Standing__c'] = 'Key';
    });

    expect(target.sentOfRelations('update').map((row) => row['Standing__c'])).toEqual([
      undefined,
      'Key',
    ]);
    expect(ofRelations(result)).toMatchObject({
      picklistValuesChanged: [
        { field: 'Standing__c', reason: 'not-in-target', values: ['Dormant'], rows: 1 },
      ],
    });
  });

  it('gives them in a currency the target holds active, their amounts converted, as a record it writes', async () => {
    const target = new Org({ CurrencyType: [currency('USD', 1)] });

    const result = await clone(target, false, (from) => {
      from.rows['CurrencyType'] = [currency('USD', 1), currency('GBP', 0.79)];
      Object.assign(from.rows[RELATION][0], { CurrencyIsoCode: 'GBP', Budget__c: 79 });
    });

    expect(target.sentOfRelations('update')).toContainEqual(
      expect.objectContaining({
        Roles: 'Decision Maker',
        CurrencyIsoCode: 'USD',
        Budget__c: 100,
      }),
    );
    expect(result.status).toBe('success');
  });

  it('makes the emails it gives them unreachable, as those of a record it writes', async () => {
    const target = new Org();

    const result = await clone(target);

    const given = target.sentOfRelations('update').map((row) => row['WorkEmail__c']);
    expect(given.filter(Boolean)).toEqual([expect.stringMatching(/\.invalid$/)]);
    expect(JSON.stringify(result.contactPoints)).toContain('WorkEmail__c');

    const keeping = new Org();
    await clone(keeping, true);
    expect(keeping.sentOfRelations('update').map((row) => row['WorkEmail__c'])).toContain(
      'buyer@example.com',
    );
  });

  it('ends partial where the target refuses a field, naming it, and gives the others', async () => {
    const target = new Org();
    target.refusesUpdate = (row) =>
      'Roles' in row && row['Roles'] !== null
        ? refusal('INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST', 'bad value: Decision Maker', ['Roles'])
        : undefined;

    const result = await clone(target);

    expect(result.status).toBe('partial');
    expect(ofRelations(result)).toMatchObject({
      failedCount: 0,
      directRelations: { records: 2, given: 2, without: { records: 1, fields: ['Roles'] } },
    });
    expect(target.relations()['Former']).toMatchObject({ IsActive: false });
  });

  it('leaves the relation of a contact the target held as it is, and says what it keeps', async () => {
    // The clone writes nothing to a record the target already holds.
    const heldContact = to18('003H00000000001');
    /** The account the clone writes first, which the contact held is of. */
    const account = '001T00000000001AAA';
    const target = new Org({
      Contact: [{ Id: heldContact, LastName: 'Buyer', AccountId: account }],
      [RELATION]: [
        {
          Id: '07kH00000000001AAA',
          AccountId: account,
          ContactId: heldContact,
          IsDirect: true,
          IsActive: true,
          Roles: 'Evaluator',
        },
      ],
    });

    const result = await clone(target);

    expect(target.relations()).toEqual({
      Buyer: { IsActive: true, Roles: 'Evaluator' },
      Former: { IsActive: false, Roles: null },
    });
    expect(result.status).toBe('success');
    expect(ofRelations(result)?.directRelations).toMatchObject({
      records: 2,
      given: 1,
      kept: { records: 1, fields: ['Roles', 'WorkEmail__c'] },
    });
  });

  it('fills a lookup at a relation written after them in the second pass, as of a record it writes', async () => {
    const target = new Org();

    const result = await clone(target, false, (from) => {
      from.rows[RELATION][1]['Replaces__c'] = '07kS00000000003AAA';
    });

    const indirect = ofRelations(result)?.idMappings.find(
      ({ sourceId }) => sourceId === '07kS00000000003AAA',
    )?.targetId;
    expect(target.sentOfRelations('update').at(-1)).toMatchObject({ Replaces__c: indirect });
    expect(result.secondPass).toMatchObject({ owed: 1, filled: 1 });
    expect(result.status).toBe('success');
  });

  it('sends the relations as read when the target cannot be asked, each refused said', async () => {
    const target = new Org();
    const query = target.conn.query.getMockImplementation();
    target.conn.query.mockImplementation(async (soql: string) => {
      if (soql.includes('IsDirect = true')) throw new Error('QUERY_TIMEOUT: too long');
      if (!query) throw new Error('no answer');
      return query(soql);
    });

    const result = await clone(target);

    expect(result.status).toBe('partial');
    expect(ofRelations(result)).toMatchObject({ insertedCount: 1, failedCount: 2 });
    expect(ofRelations(result)).not.toHaveProperty('directRelations');
  });
});
