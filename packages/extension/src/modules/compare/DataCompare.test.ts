import { describe, expect, it, vi } from 'vitest';

import { COMPARE_DATA_BOUNDS, COMPARE_DATA_MAX_REQUESTS } from '@sandforge/shared';
import { compareData, dataCompareOrgOf, type DataCompareOrg } from './DataCompare.js';
import type { GlobalObject } from '../checkpoint/checkpointScope.js';

const RECOUNT_BOUND = COMPARE_DATA_BOUNDS.recounted;

/** An object of a global describe that a clone of the whole org writes. */
function data(name: string, extra: Partial<GlobalObject> = {}): GlobalObject {
  return {
    name,
    queryable: true,
    createable: true,
    updateable: true,
    deletable: true,
    undeletable: true,
    layoutable: true,
    customSetting: false,
    ...extra,
  };
}

/** A custom setting of a global describe. */
function setting(name: string): GlobalObject {
  return data(name, { customSetting: true, layoutable: false });
}

/** What a fake org holds, as its API answers it. */
interface FakeOrg {
  objects: GlobalObject[];
  /** The org's own figures, by object. */
  figures: Record<string, number>;
  /** What a COUNT() answers, by object; the figure when absent. */
  counts?: Record<string, number>;
  /** The fields of Account's describe. */
  accountFields?: string[];
  /** Rows of RecordType. */
  recordTypes?: Array<Record<string, unknown>>;
  /** Rows of a GROUP BY RecordTypeId, by object. */
  byRecordType?: Record<string, Array<Record<string, unknown>>>;
  /** Rows of CurrencyType. */
  currencies?: Array<Record<string, unknown>>;
  /** Statements the org refuses. */
  refuses?: RegExp;
}

/** A {@link DataCompareOrg} over a fake org, keeping every statement it is sent. */
function fakeOrg(org: FakeOrg): DataCompareOrg & { sent: string[] } {
  const sent: string[] = [];
  const refuse = (soql: string): void => {
    if (org.refuses?.test(soql)) throw new Error('INVALID_TYPE: refused');
  };
  return {
    sent,
    describeGlobal: () => Promise.resolve(org.objects),
    recordCounts: () =>
      Promise.resolve({
        sObjects: Object.entries(org.figures).map(([name, count]) => ({ name, count })),
      }),
    fieldsOf: (objectApiName) => {
      sent.push(`describe ${objectApiName}`);
      return Promise.resolve(org.accountFields ?? ['Id', 'Name']);
    },
    query: (soql) => {
      sent.push(soql);
      refuse(soql);
      if (soql.includes('FROM RecordType')) return Promise.resolve(org.recordTypes ?? []);
      if (soql.includes('FROM CurrencyType')) {
        if (!org.currencies) return Promise.reject(new Error('INVALID_TYPE: CurrencyType'));
        return Promise.resolve(org.currencies);
      }
      const grouped = /FROM (\w+) GROUP BY RecordTypeId/.exec(soql)?.[1];
      if (grouped !== undefined) return Promise.resolve(org.byRecordType?.[grouped] ?? []);
      return Promise.reject(new Error(`unexpected ${soql}`));
    },
    count: (soql) => {
      sent.push(soql);
      refuse(soql);
      const object = /FROM (\w+)/.exec(soql)?.[1] ?? '';
      return Promise.resolve(org.counts?.[object] ?? org.figures[object] ?? 0);
    },
  };
}

describe('compareData', () => {
  it('lists the records of each object both orgs hold, as the orgs figure them', async () => {
    const source = fakeOrg({
      objects: [data('Account'), data('Contact'), data('Lead')],
      figures: { Account: 117, Contact: 3542, Lead: 0 },
    });
    const target = fakeOrg({
      objects: [data('Account'), data('Contact'), data('Lead')],
      figures: { Account: 20, Contact: 3600 },
    });
    const compared = await compareData(source, target);
    expect(compared.objects).toEqual([
      { objectApiName: 'Contact', source: 3542, target: 3600, counted: false },
      { objectApiName: 'Account', source: 117, target: 20, counted: false },
    ]);
    // Nothing looked empty in the target: no object was counted again.
    expect(source.sent.filter((soql) => soql.startsWith('SELECT COUNT()'))).toEqual([]);
  });

  it('puts first, counted again in both orgs, an object the source holds records of and the target none', async () => {
    const source = fakeOrg({
      objects: [data('Account'), data('Invoice__c'), data('Case')],
      figures: { Account: 117, Invoice__c: 40, Case: 600 },
      counts: { Invoice__c: 41 },
    });
    // Its own figure of Case lags behind a write: counted, it holds 12.
    const target = fakeOrg({
      objects: [data('Account'), data('Invoice__c'), data('Case')],
      figures: { Account: 117 },
      counts: { Invoice__c: 0, Case: 12 },
    });
    const compared = await compareData(source, target);
    expect(compared.objects).toEqual([
      { objectApiName: 'Invoice__c', source: 41, target: 0, counted: true },
      { objectApiName: 'Case', source: 600, target: 12, counted: true },
      { objectApiName: 'Account', source: 117, target: 117, counted: false },
    ]);
    expect(target.sent).toContain('SELECT COUNT() FROM Invoice__c');
    expect(source.sent).toContain('SELECT COUNT() FROM Invoice__c');
    expect(compared.notRecounted).toBe(0);
  });

  it('leaves out what a clone of the whole org leaves out: setup, history, sharing, an object only one org holds', async () => {
    const objects = [
      data('Account'),
      data('AccountHistory'),
      data('AccountShare'),
      data('User'),
      data('PermissionSet'),
    ];
    const source = fakeOrg({
      objects: [...objects, data('Legacy__c')],
      figures: { Account: 5, AccountHistory: 90, AccountShare: 40, User: 3, Legacy__c: 7 },
    });
    const target = fakeOrg({
      objects,
      figures: { Account: 5, AccountHistory: 1, User: 2 },
    });
    const compared = await compareData(source, target);
    expect(compared.objects.map((o) => o.objectApiName)).toEqual(['Account']);
  });

  it('counts again no more objects than its bound, and says how many it left approximate', async () => {
    const names = Array.from({ length: RECOUNT_BOUND + 3 }, (_, i) => `T${i}__c`);
    const figures = Object.fromEntries(names.map((name, i) => [name, 1000 - i]));
    const source = fakeOrg({ objects: names.map((name) => data(name)), figures });
    const target = fakeOrg({ objects: names.map((name) => data(name)), figures: {} });
    const compared = await compareData(source, target);
    expect(target.sent.filter((soql) => soql.startsWith('SELECT COUNT()'))).toHaveLength(
      RECOUNT_BOUND,
    );
    expect(compared.notRecounted).toBe(3);
    // The most records first: the three left are the smallest.
    expect(compared.objects.slice(-3).every((o) => !o.counted)).toBe(true);
  });

  it('keeps the orgs figures of an object either org would not count, and says it was not counted', async () => {
    const source = fakeOrg({
      objects: [data('Invoice__c')],
      figures: { Invoice__c: 40 },
    });
    const target = fakeOrg({
      objects: [data('Invoice__c')],
      figures: {},
      refuses: /COUNT\(\) FROM Invoice__c/,
    });
    const compared = await compareData(source, target);
    expect(compared.objects).toEqual([
      { objectApiName: 'Invoice__c', source: 40, target: 0, counted: false },
    ]);
    expect(compared.notRecounted).toBe(1);
  });

  it('refuses an answer of the record counts it cannot read, rather than call every object empty', async () => {
    const source = fakeOrg({ objects: [data('Account')], figures: { Account: 1 } });
    const target = fakeOrg({ objects: [data('Account')], figures: {} });
    target.recordCounts = () => Promise.resolve({ error: 'nope' });
    await expect(compareData(source, target)).rejects.toThrow(
      'The target org answered its record counts in no form known',
    );
  });

  it('reads person accounts, several currencies and state and country picklists from the fields of Account', async () => {
    const source = fakeOrg({
      objects: [data('Account')],
      figures: {},
      accountFields: ['Id', 'IsPersonAccount', 'CurrencyIsoCode', 'BillingCountryCode'],
      currencies: [
        { IsoCode: 'USD', IsActive: true, IsCorporate: true },
        { IsoCode: 'EUR', IsActive: true },
        { IsoCode: 'GBP', IsActive: true },
        { IsoCode: 'JPY', IsActive: false },
      ],
    });
    const target = fakeOrg({
      objects: [data('Account')],
      figures: {},
      accountFields: ['Id', 'CurrencyIsoCode'],
      currencies: [
        { IsoCode: 'USD', IsActive: true, IsCorporate: true },
        { IsoCode: 'EUR', IsActive: true },
        { IsoCode: 'GBP', IsActive: false },
      ],
    });
    const { traits } = await compareData(source, target);
    expect(traits).toEqual({
      personAccounts: { source: 'on', target: 'off' },
      multiCurrency: { source: 'on', target: 'on' },
      stateCountryPicklists: { source: 'on', target: 'off' },
      currenciesInactiveInTarget: ['GBP'],
    });
  });

  it('asks an org of one currency for none, and says a feature an org would not describe unread', async () => {
    const source = fakeOrg({ objects: [data('Account')], figures: {} });
    const target = fakeOrg({ objects: [data('Account')], figures: {} });
    target.fieldsOf = () => Promise.reject(new Error('INSUFFICIENT_ACCESS'));
    const { traits } = await compareData(source, target);
    expect(traits.personAccounts).toEqual({ source: 'off', target: 'unread' });
    expect(traits.currenciesInactiveInTarget).toBeNull();
    expect(source.sent.some((soql) => soql.includes('CurrencyType'))).toBe(false);
  });

  it('names a record type the source records use that the target lacks or holds inactive, by its name alone', async () => {
    const source = fakeOrg({
      objects: [data('Account'), data('Case')],
      figures: { Account: 30, Case: 4 },
      recordTypes: [
        {
          Id: '012000000000001AAA',
          SobjectType: 'Account',
          DeveloperName: 'Partner',
          NamespacePrefix: null,
          IsActive: true,
        },
        {
          Id: '012000000000002AAA',
          SobjectType: 'Account',
          DeveloperName: 'Customer',
          NamespacePrefix: null,
          IsActive: true,
        },
        {
          Id: '012000000000003AAA',
          SobjectType: 'Case',
          DeveloperName: 'Claim',
          NamespacePrefix: 'ins',
          IsActive: true,
        },
        {
          Id: '012000000000004AAA',
          SobjectType: 'Account',
          DeveloperName: 'Unused',
          NamespacePrefix: null,
          IsActive: true,
        },
      ],
      byRecordType: {
        Account: [
          { RecordTypeId: '012000000000001AAA', n: 12 },
          { RecordTypeId: '012000000000002AAA', n: 15 },
          { RecordTypeId: null, n: 3 },
        ],
        Case: [{ RecordTypeId: '012000000000003AAA', n: 4 }],
      },
    });
    const target = fakeOrg({
      objects: [data('Account'), data('Case')],
      figures: { Account: 1, Case: 1 },
      recordTypes: [
        {
          Id: '012000000000009AAA',
          SobjectType: 'Account',
          DeveloperName: 'customer',
          NamespacePrefix: null,
          IsActive: true,
        },
        {
          Id: '012000000000008AAA',
          SobjectType: 'Case',
          DeveloperName: 'Claim',
          NamespacePrefix: 'ins',
          IsActive: false,
        },
      ],
    });
    const compared = await compareData(source, target);
    expect(compared.recordTypes).toEqual([
      { objectApiName: 'Account', recordType: 'Partner', sourceRecords: 12, inTarget: 'absent' },
      { objectApiName: 'Case', recordType: 'ins__Claim', sourceRecords: 4, inTarget: 'inactive' },
    ]);
    expect(compared.recordTypesUnread).toEqual([]);
    expect(JSON.stringify(compared)).not.toMatch(/012000/);
    // An object with no record type is not grouped.
    expect(source.sent.filter((soql) => soql.includes('GROUP BY'))).toHaveLength(2);
  });

  it('says which objects it could not group by record type, and none when the record types are unread', async () => {
    const rt = (id: string, object: string): Record<string, unknown> => ({
      Id: id,
      SobjectType: object,
      DeveloperName: 'Main',
      NamespacePrefix: null,
      IsActive: true,
    });
    const source = fakeOrg({
      objects: [data('Account')],
      figures: { Account: 30 },
      recordTypes: [rt('012000000000001AAA', 'Account')],
      refuses: /GROUP BY/,
    });
    const target = fakeOrg({ objects: [data('Account')], figures: { Account: 1 } });
    const grouped = await compareData(source, target);
    expect(grouped.recordTypes).toEqual([]);
    expect(grouped.recordTypesUnread).toEqual(['Account']);

    const unread = fakeOrg({
      objects: [data('Account')],
      figures: { Account: 1 },
      refuses: /FROM RecordType/,
    });
    const compared = await compareData(source, unread);
    expect(compared.recordTypes).toBeNull();
  });

  it('counts the rows of each custom setting the source holds rows of, in both orgs, by a count alone', async () => {
    const source = fakeOrg({
      objects: [data('Account'), setting('Endpoints__c'), setting('Flags__c'), setting('Empty__c')],
      figures: {},
      counts: { Endpoints__c: 3, Flags__c: 1, Empty__c: 0 },
    });
    const target = fakeOrg({
      objects: [data('Account'), setting('Flags__c'), setting('Empty__c')],
      figures: {},
      counts: { Flags__c: 0 },
    });
    const compared = await compareData(source, target);
    expect(compared.customSettings).toEqual([
      { objectApiName: 'Endpoints__c', source: 3, target: 'absent' },
      { objectApiName: 'Flags__c', source: 1, target: 0 },
    ]);
    expect(compared.customSettingsUncounted).toBe(0);
    // A custom setting is configuration, never an object of the volumes.
    expect(compared.objects.map((o) => o.objectApiName)).not.toContain('Flags__c');
    expect(target.sent).not.toContain('SELECT COUNT() FROM Empty__c');
  });

  it('says how many custom settings it could not count', async () => {
    const source = fakeOrg({
      objects: [setting('Endpoints__c'), setting('Flags__c')],
      figures: {},
      counts: { Endpoints__c: 3, Flags__c: 1 },
      refuses: /FROM Flags__c/,
    });
    const target = fakeOrg({
      objects: [setting('Endpoints__c'), setting('Flags__c')],
      figures: {},
      refuses: /FROM Endpoints__c/,
    });
    const compared = await compareData(source, target);
    expect(compared.customSettings).toEqual([
      { objectApiName: 'Endpoints__c', source: 3, target: 'unread' },
    ]);
    expect(compared.customSettingsUncounted).toBe(1);
  });

  it('says when it read the two orgs', async () => {
    const org = (): DataCompareOrg => fakeOrg({ objects: [data('Account')], figures: {} });
    const compared = await compareData(org(), org(), () => new Date('2026-12-03T10:00:00.000Z'));
    expect(compared.readAt).toBe('2026-12-03T10:00:00.000Z');
  });

  it('sends no more requests to the two orgs than the bound it says, whatever they hold', async () => {
    // Past every bound: objects the target holds none of, each with record
    // types, and custom settings the source holds rows of.
    const tables = Array.from({ length: 40 }, (_, i) => `T${i}__c`);
    const settings = Array.from({ length: 70 }, (_, i) => `S${i}__c`);
    const orgOf = (inSource: boolean): FakeOrg => ({
      objects: [...tables.map((name) => data(name)), ...settings.map((name) => setting(name))],
      figures: inSource ? Object.fromEntries(tables.map((name) => [name, 5])) : {},
      counts: Object.fromEntries(settings.map((name) => [name, inSource ? 1 : 0])),
      accountFields: ['Id', 'CurrencyIsoCode'],
      currencies: [{ IsoCode: 'USD', IsActive: true, IsCorporate: true }],
      recordTypes: tables.map((name, i) => ({
        Id: `012${String(i).padStart(15, '0')}`,
        SobjectType: name,
        DeveloperName: 'Main',
        NamespacePrefix: null,
        IsActive: true,
      })),
    });
    let requests = 0;
    const counted = (org: DataCompareOrg): DataCompareOrg => ({
      describeGlobal: () => (requests++, org.describeGlobal()),
      recordCounts: () => (requests++, org.recordCounts()),
      fieldsOf: (name) => (requests++, org.fieldsOf(name)),
      query: (soql) => (requests++, org.query(soql)),
      count: (soql) => (requests++, org.count(soql)),
    });
    const compared = await compareData(
      counted(fakeOrg(orgOf(true))),
      counted(fakeOrg(orgOf(false))),
    );
    expect(requests).toBe(COMPARE_DATA_MAX_REQUESTS);
    expect(compared.notRecounted).toBe(40 - COMPARE_DATA_BOUNDS.recounted);
    expect(compared.recordTypesUnread).toHaveLength(40 - COMPARE_DATA_BOUNDS.groupedByRecordType);
    expect(compared.customSettingsUncounted).toBe(70 - COMPARE_DATA_BOUNDS.customSettings);
  });
});

describe('dataCompareOrgOf', () => {
  it('reads an org through its connection: counts by COUNT(), the record counts of its limits', async () => {
    const request = vi.fn().mockResolvedValue({ sObjects: [] });
    const query = vi.fn().mockResolvedValue({ totalSize: 7, done: true, records: [] });
    const conn = {
      version: '62.0',
      describeGlobal: vi.fn().mockResolvedValue({ sobjects: [{ name: 'Account' }, { bad: 1 }] }),
      describe: vi
        .fn()
        .mockResolvedValue({ fields: [{ name: 'Id' }, { name: 'IsPersonAccount' }] }),
      request,
      query,
      queryMore: vi.fn(),
    };
    const org = dataCompareOrgOf(conn as never);
    expect(await org.describeGlobal()).toEqual([{ name: 'Account' }]);
    await org.recordCounts();
    expect(request).toHaveBeenCalledWith('/services/data/v62.0/limits/recordCount');
    expect(await org.fieldsOf('Account')).toEqual(['Id', 'IsPersonAccount']);
    expect(await org.count('SELECT COUNT() FROM Account')).toBe(7);
  });
});
