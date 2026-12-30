/**
 * "Copy records from another org" between two orgs of several currencies,
 * into one that does not hold a currency of the source active: the real
 * reader, order and writer between two fake orgs, the target answering what
 * Salesforce answers of a currency, a price and a line.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  BaseMessage,
  CloneExecutionResult,
  CloneObjectResult,
  ClonePreviewResult,
} from '@sandforge/shared';
import { SeedCloneHandler } from './SeedCloneHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
vi.mock('../../core/common/sforceLimitParser.js', () => ({ checkApiLimits: vi.fn() }));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { CURRENCY_REQUESTS_MOST } from '../../core/common/recordCurrencies.js';
import { answerContactRoles, MADE_BY_THE_RUN } from '../../test/contactRoleReads.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { realDescribe, writeAsTheOrg } from '../../test/realDescribes.js';
import { readAsTheOrg } from '../../test/realReads.js';

type Row = Record<string, unknown>;

interface SaveResult {
  id?: string;
  success: boolean;
  errors: Array<{ statusCode: string; message: string; fields: string[] }>;
}

/** A currency as `CurrencyType` holds it. */
interface Currency {
  IsoCode: string;
  ConversionRate: number;
  DecimalPlaces: number;
  IsActive: boolean;
  IsCorporate: boolean;
}

const currency = (IsoCode: string, ConversionRate: number, said: Partial<Currency> = {}) => ({
  IsoCode,
  ConversionRate,
  DecimalPlaces: 2,
  IsActive: true,
  IsCorporate: false,
  ...said,
});

interface Org {
  /** What it holds of currencies; absent, an org of one. */
  currencies?: Currency[];
  rows: Record<string, Row[]>;
  /** The object whose records it will not count per currency, in its words. */
  refusesTheCount?: string;
  /** Whether it keeps the name of a product unique, and names the one it holds. */
  uniqueProducts?: boolean;
  /** The API requests it says it has left today. */
  requestsLeft?: number;
}

/** The fields the clone meets, of those a real org's describes hold. */
const FIELDS: Readonly<Record<string, readonly string[]>> = {
  Account: ['Name', 'AnnualRevenue', 'CurrencyIsoCode'],
  Contact: ['LastName', 'AccountId', 'CurrencyIsoCode'],
  Product2: ['Name', 'CurrencyIsoCode'],
  Pricebook2: ['Name', 'IsStandard', 'CurrencyIsoCode'],
  PricebookEntry: [
    'Pricebook2Id',
    'Product2Id',
    'UnitPrice',
    'UseStandardPrice',
    'CurrencyIsoCode',
  ],
  Opportunity: [
    'Name',
    'AccountId',
    'ContactId',
    'Pricebook2Id',
    'Amount',
    'CloseDate',
    'CurrencyIsoCode',
  ],
  OpportunityContactRole: ['OpportunityId', 'ContactId', 'Role', 'IsPrimary', 'CurrencyIsoCode'],
  OpportunityLineItem: [
    'OpportunityId',
    'PricebookEntryId',
    'Quantity',
    'UnitPrice',
    'TotalPrice',
    'CurrencyIsoCode',
  ],
  Order: ['AccountId', 'EffectiveDate', 'Status', 'Pricebook2Id'],
  OrderItem: ['OrderId', 'PricebookEntryId', 'Quantity', 'UnitPrice', 'ListPrice'],
};

const POINTS_AT: Readonly<Record<string, string>> = {
  AccountId: 'Account',
  ContactId: 'Contact',
  Pricebook2Id: 'Pricebook2',
  Product2Id: 'Product2',
  OpportunityId: 'Opportunity',
  PricebookEntryId: 'PricebookEntry',
  OrderId: 'Order',
};

const KEY_PREFIX: Readonly<Record<string, string>> = {
  Account: '001',
  Contact: '003',
  Product2: '01t',
  Pricebook2: '01s',
  PricebookEntry: '01u',
  Opportunity: '006',
  OpportunityContactRole: '00K',
  OpportunityLineItem: '00k',
  Order: '801',
  OrderItem: '802',
};

const refusal = (statusCode: string, message: string, fields: string[] = []): SaveResult => ({
  success: false,
  errors: [{ statusCode, message, fields }],
});

const answer = (records: Row[]) => ({ records, totalSize: records.length, done: true });

/** The connection of an org: its describes, its reads and what it takes, as Salesforce does. */
function connectionTo(org: Org) {
  const functions = { multiCurrency: org.currencies !== undefined };
  const active = new Set((org.currencies ?? []).filter((c) => c.IsActive).map((c) => c.IsoCode));
  const asked: string[] = [];
  let last = 0;
  const rowsOf = (name: string): Row[] => (org.rows[name] ??= []);
  const heldAs = (name: string, id: unknown): Row | undefined =>
    rowsOf(name).find((row) => row['Id'] === id);
  const idOf = (name: string): string =>
    `${KEY_PREFIX[name]}T${String(++last).padStart(11, '0')}AAA`;

  /** What it refuses of a row whatever its object: a field nobody writes, a currency it has not. */
  const refusedBefore = (name: string, kind: 'create' | 'update', row: Row): SaveResult | null => {
    const fields = { ...row };
    delete fields.Id;
    const refused = writeAsTheOrg(name, kind, fields, { functions }, { fake: 'currencies' });
    if (refused) return refusal(refused.statusCode, refused.message, refused.fields);
    const code = row['CurrencyIsoCode'];
    if (typeof code === 'string' && !active.has(code)) {
      return refusal(
        'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
        `${name} Currency: invalid currency code: ${code}`,
        ['CurrencyIsoCode'],
      );
    }
    return null;
  };

  /** What it refuses of a price or a line it is asked to create, from what it held before the call. */
  const refusedPrice = (name: string, row: Row): SaveResult | null => {
    if (name === 'Product2' && org.uniqueProducts) {
      const same = rowsOf(name).find((product) => product['Name'] === row['Name']);
      if (same) {
        return refusal(
          'DUPLICATE_VALUE',
          `duplicate value found: Name duplicates value on record with id: ${String(same['Id'])}`,
        );
      }
    }
    if (name === 'OrderItem') {
      const price = heldAs('PricebookEntry', row['PricebookEntryId']);
      if (!price) return refusal('INVALID_CROSS_REFERENCE_KEY', 'invalid cross reference id');
      if (row['ListPrice'] !== undefined && row['ListPrice'] !== price['UnitPrice']) {
        return refusal(
          'FIELD_INTEGRITY_EXCEPTION',
          'An Order Product must have the same List Price as the related Price Book Entry.: List Price',
          ['ListPrice'],
        );
      }
    }
    if (name === 'PricebookEntry') {
      const book = heldAs('Pricebook2', row['Pricebook2Id']);
      if (!book || !heldAs('Product2', row['Product2Id'])) {
        return refusal('INVALID_CROSS_REFERENCE_KEY', 'invalid cross reference id');
      }
      const priced = (standard: boolean): boolean =>
        rowsOf('PricebookEntry').some(
          (price) =>
            price['Product2Id'] === row['Product2Id'] &&
            price['CurrencyIsoCode'] === row['CurrencyIsoCode'] &&
            (standard
              ? heldAs('Pricebook2', price['Pricebook2Id'])?.['IsStandard'] === true
              : price['Pricebook2Id'] === row['Pricebook2Id']),
        );
      if (priced(false)) {
        return refusal(
          'DUPLICATE_VALUE',
          'This price definition already exists in this price book',
        );
      }
      if (book['IsStandard'] !== true && !priced(true)) {
        return refusal(
          'STANDARD_PRICE_NOT_DEFINED',
          'No standard price defined for this product, before creating a custom price.',
        );
      }
      const standard = rowsOf('PricebookEntry').find(
        (price) =>
          price['Product2Id'] === row['Product2Id'] &&
          price['CurrencyIsoCode'] === row['CurrencyIsoCode'] &&
          heldAs('Pricebook2', price['Pricebook2Id'])?.['IsStandard'] === true,
      );
      if (row['UseStandardPrice'] === true && row['UnitPrice'] !== standard?.['UnitPrice']) {
        return refusal('FIELD_INTEGRITY_EXCEPTION', 'field integrity exception');
      }
    }
    if (name === 'OpportunityLineItem') {
      const sold = heldAs('Opportunity', row['OpportunityId']);
      const price = heldAs('PricebookEntry', row['PricebookEntryId']);
      if (!sold || !price) {
        return refusal('INVALID_CROSS_REFERENCE_KEY', 'invalid cross reference id');
      }
      if (sold['CurrencyIsoCode'] !== price['CurrencyIsoCode']) {
        return refusal(
          'FIELD_INTEGRITY_EXCEPTION',
          'field integrity exception: PricebookEntryId (pricebook entry currency code does not ' +
            'match opportunity currency code)',
          ['PricebookEntryId'],
        );
      }
    }
    return null;
  };

  const query = async (soql: string) => {
    asked.push(soql);
    const refused = readAsTheOrg(soql, { functions }, { fake: 'currencies' });
    if (refused) throw refused;
    const roles = answerContactRoles(soql, rowsOf('OpportunityContactRole'), (id) =>
      heldAs('Opportunity', id),
    );
    if (roles) return answer(roles);
    const [, columns, from, rest = ''] = /^SELECT (.*?) FROM (\w+)(.*)$/.exec(soql) ?? [];
    if (from === 'CurrencyType') return answer((org.currencies ?? []).map((c) => ({ ...c })));
    const list = /(\w+) IN \(([^)]*)\)/.exec(rest);
    const matching = rowsOf(from)
      .filter((row) => !/IsStandard = true/.test(rest) || row['IsStandard'] === true)
      .filter((row) => list === null || list[2].includes(`'${String(row[list[1]])}'`));
    if (columns === 'COUNT()') return { ...answer([]), totalSize: matching.length };
    if (/GROUP BY/.test(rest)) {
      if (org.refusesTheCount === from) throw new Error('QUERY_TIMEOUT: the query timed out');
      const n = new Map<string, number>();
      for (const row of matching) {
        const code = String(row['CurrencyIsoCode']);
        n.set(code, (n.get(code) ?? 0) + 1);
      }
      return answer([...n].map(([CurrencyIsoCode, count]) => ({ CurrencyIsoCode, n: count })));
    }
    return answer(
      matching.map((row) =>
        Object.fromEntries(columns.split(', ').map((column) => [column, row[column] ?? null])),
      ),
    );
  };

  const conn = {
    describe: vi.fn(async (name: string) => ({
      name,
      keyPrefix: KEY_PREFIX[name],
      createable: true,
      fields: Object.entries(realDescribe(name)?.fields ?? {})
        .filter(([field]) => FIELDS[name]?.includes(field))
        .filter(([field]) => functions.multiCurrency || field !== 'CurrencyIsoCode')
        .map(([field, [type, ...flags]]) => ({
          name: field,
          type,
          createable: flags.includes('create'),
          updateable: flags.includes('update'),
          nillable: true,
          ...(type === 'currency' ? { scale: 2, precision: 18 } : {}),
          ...(type === 'reference' ? { referenceTo: [POINTS_AT[field]] } : {}),
        })),
      recordTypeInfos: [],
    })),
    query: vi.fn(query),
    tooling: {
      query: vi.fn(async (soql: string) => {
        asked.push(soql);
        return answer([{ Metadata: { enableCurrencyEffectiveDates: false } }]);
      }),
    },
    sobject: (name: string) => ({
      create: async (rows: Row[]): Promise<SaveResult[]> => {
        const refused = rows.map(
          (row) => refusedBefore(name, 'create', row) ?? refusedPrice(name, row),
        );
        return rows.map((row, i) => {
          const why = refused[i];
          if (why) return why;
          const id = idOf(name);
          const sold = heldAs('Opportunity', row['OpportunityId']);
          rowsOf(name).push({
            ...(functions.multiCurrency ? { CurrencyIsoCode: 'USD' } : {}),
            ...row,
            ...MADE_BY_THE_RUN,
            Id: id,
            ...(name === 'OpportunityLineItem'
              ? { CurrencyIsoCode: sold?.['CurrencyIsoCode'] }
              : {}),
          });
          if (name === 'Opportunity' && typeof row['ContactId'] === 'string') {
            rowsOf('OpportunityContactRole').push({
              Id: idOf('OpportunityContactRole'),
              OpportunityId: id,
              ContactId: row['ContactId'],
              IsPrimary: true,
              Role: null,
              CurrencyIsoCode: row['CurrencyIsoCode'],
              ...MADE_BY_THE_RUN,
            });
          }
          return { id, success: true, errors: [] };
        });
      },
      update: async (rows: Row[]): Promise<SaveResult[]> =>
        rows.map((row) => {
          const held = heldAs(name, row['Id']);
          if (!held) return refusal('INVALID_CROSS_REFERENCE_KEY', 'invalid cross reference id');
          const refused = refusedBefore(name, 'update', row);
          if (refused) return refused;
          Object.assign(held, row);
          return { id: String(row['Id']), success: true, errors: [] };
        }),
    }),
    identity: vi.fn(async () => ({ user_id: '005T00000000001AAA' })),
    ...(org.requestsLeft !== undefined
      ? {
          request: async () => ({
            DailyApiRequests: { Max: 15_000, Remaining: org.requestsLeft },
          }),
        }
      : {}),
    limitInfo: undefined,
  };
  return { conn, asked };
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

/** Preview then run the clone of `objects` from `source` into `target`, and what each said. */
async function clone(source: Org, target: Org, objects: string[]) {
  const from = connectionTo(source);
  const to = connectionTo(target);
  vi.mocked(getJsforceConnection).mockImplementation((async (id: string) =>
    id === 'src-org' ? from.conn : to.conn) as unknown as typeof getJsforceConnection);
  const handlerDeps = deps();
  const handler = new SeedCloneHandler(handlerDeps);
  const payload = {
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    objects: objects.map((objectApiName) => ({ objectApiName })),
    previewId: 'msg-seed:clone:preview',
    keepContactPoints: true,
  };
  for (const type of ['seed:clone:preview', 'seed:clone:execute']) {
    await handler.handle(
      inboundRequest({ id: `msg-${type}`, type, timestamp: 1, payload } as BaseMessage),
    );
  }
  const answers = vi
    .mocked(handlerDeps.broker.postToWebview)
    .mock.calls.map(([posted]) => posted as unknown as { type: string; payload: unknown });
  const said = <T>(type: string): T => {
    const found = answers.find((posted) => posted.type === type);
    if (!found) throw new Error(`no ${type}: ${JSON.stringify(answers.at(-1))}`);
    return found.payload as T;
  };
  const refused = answers.find((posted) => posted.type === 'operation:failed');
  const preview = said<ClonePreviewResult>('seed:clone:preview:response');
  const result = refused
    ? ({ status: 'failure', objectResults: [] as CloneObjectResult[] } as CloneExecutionResult)
    : said<CloneExecutionResult>('seed:clone:execute:response');
  return {
    result,
    /** Why it was refused before it wrote anything, when it was. */
    refusal: (refused?.payload as { error?: string } | undefined)?.error,
    previewOf: (name: string) => preview.objects.find((o) => o.objectApiName === name),
    of: (name: string) => result.objectResults.find((o) => o.objectApiName === name),
    askedOfTheSource: from.asked,
    askedOfTheTarget: to.asked,
  };
}

const ACME = '001S00000000001AAA';
const BYTE = '001S00000000002AAA';
const JANE = '003S00000000001AAA';
const DEAL = '006S00000000001AAA';
const EURO_DEAL = '006S00000000002AAA';

/** The source: USD, its corporate currency, EUR at 0.92 and GBP at 0.79. */
const sourceOf = (rows: Record<string, Row[]>): Org => ({
  currencies: [
    currency('USD', 1, { IsCorporate: true }),
    currency('EUR', 0.92),
    currency('GBP', 0.79),
  ],
  rows,
});

/** The target: USD and EUR, and GBP there but not active, as an admin leaves one. */
const targetOf = (rows: Record<string, Row[]> = {}): Org => ({
  currencies: [
    currency('USD', 1, { IsCorporate: true }),
    currency('EUR', 0.9),
    currency('GBP', 0.8, { IsActive: false }),
  ],
  rows,
});

const accounts = (): Row[] => [
  { Id: ACME, Name: 'Acme', AnnualRevenue: 790, CurrencyIsoCode: 'GBP' },
  { Id: BYTE, Name: 'Byte', AnnualRevenue: 920, CurrencyIsoCode: 'EUR' },
];

const named = (org: Org, object: string, name: string): Row | undefined =>
  org.rows[object]?.find((row) => row['Name'] === name);

describe('SeedCloneHandler, a currency the target does not hold active', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('writes the records in the target’s corporate currency, their amounts converted at the source’s rates, as its preview said', async () => {
    const target = targetOf();

    const run = await clone(
      sourceOf({
        Account: accounts(),
        Contact: [{ Id: JANE, LastName: 'Doe', AccountId: ACME, CurrencyIsoCode: 'GBP' }],
      }),
      target,
      ['Account', 'Contact'],
    );

    // On a scratch org: 2 accounts and 4 contacts refused, "Account Currency:
    // invalid currency code: GBP".
    expect(run.result).toMatchObject({ status: 'success', totalInserted: 3, totalFailed: 0 });
    expect(named(target, 'Account', 'Acme')).toMatchObject({
      CurrencyIsoCode: 'USD',
      AnnualRevenue: 1000,
    });
    // One it holds goes as read, its amounts with it.
    expect(named(target, 'Account', 'Byte')).toMatchObject({
      CurrencyIsoCode: 'EUR',
      AnnualRevenue: 920,
    });
    const ofAccounts = {
      objectApiName: 'Account',
      from: 'GBP',
      to: 'USD',
      chosenBy: 'corporate',
      rows: 1,
      fields: ['AnnualRevenue'],
    };
    expect(run.of('Account')?.currenciesReplaced).toEqual([ofAccounts]);
    expect(run.previewOf('Account')?.currenciesReplaced).toEqual([ofAccounts]);
    // A contact holds no amount.
    expect(run.of('Contact')?.currenciesReplaced).toEqual([
      {
        objectApiName: 'Contact',
        from: 'GBP',
        to: 'USD',
        chosenBy: 'corporate',
        rows: 1,
        fields: [],
      },
    ]);
    expect(run.previewOf('Contact')?.currenciesReplaced).toEqual(
      run.of('Contact')?.currenciesReplaced,
    );
  });

  it('converts the products of an opportunity as the opportunity was, on the source’s own price in the currency written', async () => {
    const STANDARD = '01sS00000000001AAA';
    const RETAIL = '01sS00000000002AAA';
    const LAMP = '01tS00000000001AAA';
    const price = (n: number, book: string, code: string, UnitPrice: number): Row => ({
      Id: `01uS0000000000${n}AAA`,
      Pricebook2Id: book,
      Product2Id: LAMP,
      CurrencyIsoCode: code,
      UnitPrice,
    });
    const deal = (Id: string, Name: string, code: string, Amount: number): Row => ({
      Id,
      Name,
      Pricebook2Id: RETAIL,
      Amount,
      CloseDate: '2026-03-31',
      CurrencyIsoCode: code,
    });
    const target = targetOf({
      Pricebook2: [{ Id: '01sT0000000000XAAA', Name: 'Standard Price Book', IsStandard: true }],
    });
    const source = sourceOf({
      Product2: [{ Id: LAMP, Name: 'Lamp', CurrencyIsoCode: 'USD' }],
      Pricebook2: [
        { Id: STANDARD, Name: 'Standard Price Book', IsStandard: true, CurrencyIsoCode: 'USD' },
        { Id: RETAIL, Name: 'Retail', IsStandard: false, CurrencyIsoCode: 'USD' },
      ],
      // The price in GBP comes first, and the custom ones before the standard.
      PricebookEntry: [
        price(11, RETAIL, 'GBP', 79),
        price(12, RETAIL, 'USD', 120),
        price(13, STANDARD, 'GBP', 71.1),
        price(14, STANDARD, 'USD', 110),
      ],
      Opportunity: [deal(DEAL, 'Lamps', 'GBP', 158), deal(EURO_DEAL, 'No lamps', 'EUR', 92)],
      OpportunityLineItem: [
        {
          Id: '00kS00000000001AAA',
          OpportunityId: DEAL,
          PricebookEntryId: '01uS000000000011AAA',
          Quantity: 2,
          UnitPrice: 79,
          TotalPrice: 158,
          CurrencyIsoCode: 'GBP',
        },
      ],
    });

    const run = await clone(source, target, [
      'Product2',
      'Pricebook2',
      'PricebookEntry',
      'Opportunity',
      'OpportunityLineItem',
    ]);

    expect(run.result.objectResults.flatMap((object) => object.errors)).toEqual([]);
    expect(run.result.status).toBe('success');
    // The standard price book is the target's own, and no copy of it is made.
    expect(target.rows['Pricebook2'].map((book) => book['Name'])).toEqual([
      'Standard Price Book',
      'Retail',
    ]);
    // The source's own USD prices, not the GBP ones converted into USD.
    expect(target.rows['PricebookEntry'].map((held) => held['UnitPrice'])).toEqual([110, 120]);
    expect(named(target, 'Opportunity', 'Lamps')).toMatchObject({
      CurrencyIsoCode: 'USD',
      Amount: 200,
    });
    const [line] = target.rows['OpportunityLineItem'];
    expect(line).toMatchObject({
      UnitPrice: 100,
      PricebookEntryId: target.rows['PricebookEntry'].find((held) => held['UnitPrice'] === 120)?.[
        'Id'
      ],
    });
    const settled = [{ from: 'GBP', to: 'USD', how: 'replaced', forLines: false, prices: 2 }];
    expect(run.of('PricebookEntry')).toMatchObject({
      insertedCount: 2,
      linkedCount: 2,
      pricesSettled: settled,
    });
    expect(run.of('PricebookEntry')).not.toHaveProperty('currenciesReplaced');
    expect(run.previewOf('PricebookEntry')?.pricesSettled).toEqual(settled);
    expect(run.previewOf('PricebookEntry')).not.toHaveProperty('currenciesReplaced');
    const ofTheLine = {
      objectApiName: 'OpportunityLineItem',
      from: 'GBP',
      to: 'USD',
      chosenBy: 'parent',
      rows: 1,
      fields: ['UnitPrice'],
    };
    expect(run.of('OpportunityLineItem')?.currenciesReplaced).toEqual([ofTheLine]);
    expect(run.previewOf('OpportunityLineItem')?.currenciesReplaced).toEqual([ofTheLine]);
    // Read to be followed, never one of the fields the target is said to lack.
    expect(run.of('OpportunityLineItem')).not.toHaveProperty('fieldsNotInTarget');
  });

  it('writes a price the source holds in no other currency at its amount converted, and says so in the preview', async () => {
    const LAMP = '01tS00000000001AAA';
    const target = targetOf({
      Pricebook2: [{ Id: '01sT0000000000XAAA', Name: 'Standard Price Book', IsStandard: true }],
    });

    const run = await clone(
      sourceOf({
        Product2: [{ Id: LAMP, Name: 'Lamp', CurrencyIsoCode: 'USD' }],
        Pricebook2: [{ Id: '01sS00000000001AAA', Name: 'Standard', IsStandard: true }],
        PricebookEntry: [
          {
            Id: '01uS00000000001AAA',
            Pricebook2Id: '01sS00000000001AAA',
            Product2Id: LAMP,
            CurrencyIsoCode: 'GBP',
            UnitPrice: 79,
          },
        ],
      }),
      target,
      // The price books are not copied: the prices find the target's standard one.
      ['Product2', 'PricebookEntry'],
    );

    expect(run.result).toMatchObject({ status: 'success', totalInserted: 2 });
    expect(target.rows['PricebookEntry']).toEqual([
      expect.objectContaining({
        Pricebook2Id: '01sT0000000000XAAA',
        CurrencyIsoCode: 'USD',
        UnitPrice: 100,
      }),
    ]);
    const settled = [{ from: 'GBP', to: 'USD', how: 'converted', forLines: false, prices: 1 }];
    const replaced = [expect.objectContaining({ from: 'GBP', rows: 1, fields: ['UnitPrice'] })];
    for (const said of [run.of('PricebookEntry'), run.previewOf('PricebookEntry')]) {
      expect(said).toMatchObject({ pricesSettled: settled, currenciesReplaced: replaced });
    }
  });

  it('gives a contact role linked to the one the platform wrote its role, not the currency the target refuses', async () => {
    const target = targetOf();

    const run = await clone(
      sourceOf({
        Contact: [{ Id: JANE, LastName: 'Doe', CurrencyIsoCode: 'USD' }],
        Opportunity: [
          { Id: DEAL, Name: 'Lamps', ContactId: JANE, Amount: 79, CurrencyIsoCode: 'GBP' },
        ],
        OpportunityContactRole: [
          {
            Id: '00KS00000000001AAA',
            OpportunityId: DEAL,
            ContactId: JANE,
            Role: 'Decision Maker',
            IsPrimary: true,
            CurrencyIsoCode: 'GBP',
          },
        ],
      }),
      target,
      ['Contact', 'Opportunity', 'OpportunityContactRole'],
    );

    expect(run.of('OpportunityContactRole')).toMatchObject({ writtenByThePlatform: 1 });
    expect(target.rows['OpportunityContactRole']).toEqual([
      expect.objectContaining({ Role: 'Decision Maker', CurrencyIsoCode: 'USD' }),
    ]);
  });

  it('asks neither org of its currencies when one of them holds a single one, and writes the amounts as read', async () => {
    const target: Org = { rows: {} };

    const run = await clone(sourceOf({ Account: accounts() }), target, ['Account']);

    expect(named(target, 'Account', 'Acme')).toMatchObject({ AnnualRevenue: 790 });
    expect(run.of('Account')).not.toHaveProperty('currenciesReplaced');
    expect(run.previewOf('Account')).not.toHaveProperty('currenciesReplaced');
    expect([...run.askedOfTheSource, ...run.askedOfTheTarget].join('\n')).not.toMatch(
      /Currency(Type|Settings)/,
    );
  });

  it('counts nothing per currency into a target that holds them all active', async () => {
    const run = await clone(sourceOf({ Account: accounts() }), sourceOf({}), ['Account']);

    expect(run.result.status).toBe('success');
    expect(run.previewOf('Account')).not.toHaveProperty('currenciesReplaced');
    expect(run.askedOfTheSource.join('\n')).not.toContain('GROUP BY');
  });

  it('counts the reads of the target’s currencies among the requests it is held to', async () => {
    const short = (org: Org): Org => ({ ...org, requestsLeft: 1 });
    const announced = async (target: Org): Promise<number> => {
      const { refusal: why } = await clone(sourceOf({ Account: accounts() }), short(target), [
        'Account',
      ]);
      return Number(/about (\d+) API requests/.exec(why ?? '')?.[1]);
    };

    expect(await announced(targetOf())).toBe(
      (await announced({ rows: {} })) + CURRENCY_REQUESTS_MOST,
    );
  });

  it('says in the preview that the records could not be counted per currency, and converts them all the same', async () => {
    const target = targetOf();

    const run = await clone(
      { ...sourceOf({ Account: accounts() }), refusesTheCount: 'Account' },
      target,
      ['Account'],
    );

    expect(run.previewOf('Account')).toMatchObject({
      recordCount: 2,
      currenciesUnread: 'QUERY_TIMEOUT: the query timed out',
    });
    expect(named(target, 'Account', 'Acme')).toMatchObject({
      CurrencyIsoCode: 'USD',
      AnnualRevenue: 1000,
    });
  });
});

describe('SeedCloneHandler, the order products of a price the target holds at another amount', () => {
  const LAMP = '01tS00000000001AAA';
  const DESK = '01tS00000000002AAA';
  const BOOK = '01sS00000000001AAA';
  const ORDER = '801S00000000001AAA';
  const price = (n: number, product: string, UnitPrice: number): Row => ({
    Id: `01uS0000000000${n}AAA`,
    Pricebook2Id: BOOK,
    Product2Id: product,
    UnitPrice,
  });
  const line = (n: number, ListPrice: number): Row => ({
    Id: `802S0000000000${n}AAA`,
    OrderId: ORDER,
    PricebookEntryId: `01uS0000000000${n}AAA`,
    Quantity: 2,
    UnitPrice: 9,
    ListPrice,
  });
  const source = (): Org => ({
    rows: {
      Account: [{ Id: ACME, Name: 'Acme' }],
      Product2: [
        { Id: LAMP, Name: 'Lamp' },
        { Id: DESK, Name: 'Desk' },
      ],
      Pricebook2: [{ Id: BOOK, Name: 'Standard', IsStandard: true }],
      PricebookEntry: [price(1, LAMP, 10), price(2, DESK, 30)],
      Order: [
        {
          Id: ORDER,
          AccountId: ACME,
          EffectiveDate: '2026-01-01',
          Status: 'Draft',
          Pricebook2Id: BOOK,
        },
      ],
      OrderItem: [line(1, 10), line(2, 30)],
    },
  });
  const OBJECTS = ['Account', 'Product2', 'Pricebook2', 'PricebookEntry', 'Order', 'OrderItem'];

  it('copies them without the source’s list price, and says how many', async () => {
    const target: Org = {
      uniqueProducts: true,
      rows: {
        Product2: [{ Id: '01tT00000000091IAA', Name: 'Lamp' }],
        Pricebook2: [{ Id: '01sT00000000091IAA', Name: 'Standard', IsStandard: true }],
        PricebookEntry: [
          {
            Id: '01uT00000000091IAA',
            Pricebook2Id: '01sT00000000091IAA',
            Product2Id: '01tT00000000091IAA',
            UnitPrice: 12,
          },
        ],
      },
    };

    const run = await clone(source(), target, OBJECTS);

    expect(run.of('PricebookEntry')).toMatchObject({ insertedCount: 1, linkedCount: 1 });
    expect(run.of('OrderItem')).toMatchObject({
      insertedCount: 2,
      failedCount: 0,
      listPricesLeftOut: 1,
    });
    // The one on the price the copy wrote keeps the source's list price.
    const [lamp, desk] = target.rows['OrderItem'];
    expect(lamp).toMatchObject({ PricebookEntryId: '01uT00000000091IAA', UnitPrice: 9 });
    expect(lamp).not.toHaveProperty('ListPrice');
    expect(desk).toMatchObject({ UnitPrice: 9, ListPrice: 30 });
  });

  /** The source with a book of partners, whose prices use the standard one, the order sold at them. */
  const partnersOf = (): Org => {
    const org = source();
    const PARTNERS = '01sS00000000002AAA';
    org.rows['Pricebook2'].push({ Id: PARTNERS, Name: 'Partners', IsStandard: false });
    org.rows['PricebookEntry'].push(
      { ...price(3, LAMP, 10), Pricebook2Id: PARTNERS, UseStandardPrice: true },
      { ...price(4, DESK, 30), Pricebook2Id: PARTNERS, UseStandardPrice: true },
    );
    org.rows['Order'][0]['Pricebook2Id'] = PARTNERS;
    org.rows['OrderItem'] = [line(3, 10), line(4, 30)];
    return org;
  };
  const targetHoldingTheLamp = (): Org => ({
    uniqueProducts: true,
    rows: {
      Product2: [{ Id: '01tT00000000091IAA', Name: 'Lamp' }],
      Pricebook2: [{ Id: '01sT00000000091IAA', Name: 'Standard', IsStandard: true }],
      PricebookEntry: [
        {
          Id: '01uT00000000091IAA',
          Pricebook2Id: '01sT00000000091IAA',
          Product2Id: '01tT00000000091IAA',
          UnitPrice: 12,
        },
      ],
    },
  });

  it('writes a price that uses the standard one at the amount the target holds that one at', async () => {
    const target = targetHoldingTheLamp();

    const run = await clone(partnersOf(), target, OBJECTS);

    expect(run.of('PricebookEntry')).toMatchObject({
      insertedCount: 3,
      linkedCount: 1,
      failedCount: 0,
      pricesAtStandard: 1,
    });
    expect(
      target.rows['PricebookEntry']
        .filter((held) => held['UseStandardPrice'] === true)
        .map((held) => held['UnitPrice']),
    ).toEqual([12, 30]);
    // Each line at the price it was sold at.
    expect(target.rows['OrderItem'].map((sold) => sold['UnitPrice'])).toEqual([9, 9]);
  });
});
