/**
 * What a run writes with no post, through the SOAP API, against what the same
 * rows leave through REST: one table of rows, sent both ways to two orgs that
 * hold the same records.
 */
import { describe, expect, it } from 'vitest';

import { restAndSoapOrg, type RestAndSoapOptions } from '../../test/restAndSoapOrg.js';
import { updatesOutOfFeed } from './maskingFeed.js';

type Row = Record<string, unknown>;

const HELD = '006000000000901AAA';
const OTHER = '006000000000902AAA';
const CONTACT = '003000000000001AAA';
const HEADERS = { 'Sforce-Auto-Assign': 'FALSE' };

/** An opportunity as an org has it, two of them held: `Held`, and `Other` with no key of its own. */
const ORG: RestAndSoapOptions = {
  objectApiName: 'Opportunity',
  fields: [
    { name: 'Name', nillable: false },
    { name: 'Key__c' },
    { name: 'Number__c', type: 'double' },
    { name: 'ContactId', type: 'reference', updateable: false },
    { name: 'AccountId', type: 'reference' },
    { name: 'OwnerId', type: 'reference', nillable: false, default: 'runner' },
    { name: 'RecordTypeId', type: 'reference', default: 'retail' },
    { name: 'CurrencyIsoCode', type: 'picklist', default: 'EUR' },
    { name: 'IsPrivate', type: 'boolean', nillable: false, default: false },
    { name: 'Stage__c', type: 'picklist', default: 'New' },
    { name: 'Topics__c', type: 'multipicklist' },
    { name: 'NextStep' },
    { name: 'Description', type: 'textarea' },
    { name: 'CloseDate', type: 'date' },
    { name: 'Seen__c', type: 'datetime' },
    { name: 'Opens__c', type: 'time' },
    { name: 'Amount', type: 'currency' },
    { name: 'Probability', type: 'percent' },
    { name: 'Rooms__c', type: 'int' },
    { name: 'Place__Latitude__s', type: 'double' },
    { name: 'Body__c', type: 'base64' },
  ],
  records: [
    { Id: HELD, Name: 'Held', Key__c: 'K-1', Number__c: 7, NextStep: 'Call', ContactId: CONTACT },
    { Id: OTHER, Name: 'Other', Key__c: 'K-2', NextStep: 'Write' },
  ],
  relations: { Account: { lookup: 'AccountId', ids: { 'A-1': '001000000000001AAA' } } },
};

/** What one path leaves: the records but for their Ids, what each row was answered, and how it went. */
async function sentBy(
  path: 'rest' | 'soap',
  rows: readonly Row[],
  { key, org: told = {}, headers = HEADERS }: Sent = {},
) {
  const org = await restAndSoapOrg({ ...ORG, ...told });
  const logged: string[] = [];
  const described = async (name: string): Promise<unknown> => ({
    ...(await org.describe(name)),
    feedEnabled: path === 'soap',
  });
  const updates = updatesOutOfFeed(
    org.conn,
    described,
    (l) => logged.push(l),
    () => headers,
  );
  const answers = await (key === undefined
    ? updates.update('Opportunity', rows)
    : updates.upsert('Opportunity', key, rows));
  return { ...org, answers, logged, records: [...org.held.values()] };
}

interface Sent {
  key?: string;
  org?: Partial<RestAndSoapOptions>;
  headers?: Record<string, string>;
  /** Whether its record goes through REST all the same, and makes a post: none of the others does. */
  posts?: true;
}

/** A row to create, under a key of its own. */
const made = (row: Row): Row => ({ Name: 'Made', Key__c: 'K-9', ...row });

const LONG = `<p class="a">${'é & "b" '.repeat(4_000)}</p>`;

describe('what is written with no post holds what REST would have written', () => {
  it.each<[string, Row[], Partial<Row>, Sent?]>([
    [
      'a text with what XML escapes',
      [{ Id: HELD, NextStep: `A & B <c> ]]> "d" 'e'` }],
      { NextStep: `A & B <c> ]]> "d" 'e'` },
    ],
    [
      'the line endings of a text',
      [{ Id: HELD, Description: 'a\r\nb\nc\td' }],
      { Description: 'a\r\nb\nc\td' },
    ],
    ['a very long text', [{ Id: HELD, Description: LONG }], { Description: LONG }],
    ['a text with spaces around it', [{ Id: HELD, NextStep: '  Meet  ' }], { NextStep: 'Meet' }],
    ['a text of spaces alone', [{ Id: HELD, NextStep: '   ' }], { NextStep: null }],
    ['an empty text', [{ Id: HELD, NextStep: '' }], { NextStep: null }],
    ['a null', [{ Id: HELD, NextStep: null }], { NextStep: null }],
    ['a value not said', [{ Id: HELD, NextStep: undefined, Amount: 1 }], { NextStep: 'Call' }],
    ['a date', [{ Id: HELD, CloseDate: '2026-01-31' }], { CloseDate: '2026-01-31' }],
    [
      'a date and time as an org gives it',
      [{ Id: HELD, Seen__c: '2026-01-31T10:00:00.000+0000' }],
      { Seen__c: '2026-01-31T10:00:00.000Z' },
    ],
    [
      'one of another zone',
      [{ Id: HELD, Seen__c: '2026-01-31T10:00:00+0530' }],
      { Seen__c: '2026-01-31T04:30:00.000Z' },
    ],
    [
      'one with the colon of its offset',
      [{ Id: HELD, Seen__c: '2026-01-31T10:00:00-03:00' }],
      { Seen__c: '2026-01-31T13:00:00.000Z' },
    ],
    [
      'one of universal time',
      [{ Id: HELD, Seen__c: '2026-01-31T10:00:00Z' }],
      { Seen__c: '2026-01-31T10:00:00.000Z' },
    ],
    [
      'one with no seconds',
      [{ Id: HELD, Seen__c: '2026-01-31T10:00Z' }],
      { Seen__c: '2026-01-31T10:00:00.000Z' },
      // XML has no such form: whether to take it is left to REST, for its record alone.
      { posts: true },
    ],
    [
      'one held as a date of the program',
      [{ Id: HELD, Seen__c: new Date(0) }],
      { Seen__c: '1970-01-01T00:00:00.000Z' },
    ],
    ['a time', [{ Id: HELD, Opens__c: '09:30:00.000Z' }], { Opens__c: '09:30:00.000Z' }],
    ['an amount', [{ Id: HELD, Amount: 1234.5 }], { Amount: 1234.5 }],
    ['a very large one', [{ Id: HELD, Amount: 1e21 }], { Amount: 1e21 }],
    ['a zero', [{ Id: HELD, Amount: 0 }], { Amount: 0 }],
    ['a number that is none', [{ Id: HELD, Amount: Number.NaN }], { Amount: null }],
    ['a number as a text', [{ Id: HELD, Amount: '12.50' }], { Amount: 12.5 }],
    ['a percent', [{ Id: HELD, Probability: 12.5 }], { Probability: 12.5 }],
    ['a checkbox', [{ Id: HELD, IsPrivate: true }], { IsPrivate: true }],
    ['a checkbox cleared', [{ Id: HELD, IsPrivate: false }], { IsPrivate: false }],
    ['several values of a list', [{ Id: HELD, Topics__c: 'A;B & C' }], { Topics__c: 'A;B & C' }],
    ['a latitude', [{ Id: HELD, Place__Latitude__s: -48.8566 }], { Place__Latitude__s: -48.8566 }],
    ['a content in base 64', [{ Id: HELD, Body__c: 'YQ+/Yg==' }], { Body__c: 'YQ+/Yg==' }],
    [
      'a control character',
      [{ Id: HELD, NextStep: 'a\u0001b' }],
      { NextStep: 'a\u0001b' },
      { posts: true },
    ],
    [
      'a character of two halves',
      [{ Id: HELD, NextStep: 'Zoé 山田 🙂' }],
      { NextStep: 'Zoé 山田 🙂' },
    ],
    [
      'a record named by its key',
      [{ Id: HELD, Account: { Ext__c: 'A-1' } }],
      { AccountId: '001000000000001AAA' },
      { posts: true },
    ],
    [
      'a relation named empty',
      [{ Id: HELD, Account: null, NextStep: 'x' }],
      { NextStep: 'x' },
      { posts: true },
    ],
    [
      'a record as an org gives it',
      [
        {
          attributes: { type: 'Opportunity', url: '/x' },
          type: 'Opportunity',
          Id: HELD,
          NextStep: 'x',
        },
      ],
      { NextStep: 'x' },
    ],
    [
      'a record found by its key',
      [{ Key__c: 'k-1', NextStep: null, ContactId: null }],
      { NextStep: null, ContactId: null },
      { key: 'Key__c' },
    ],
    [
      'a record found by the number 0',
      [{ Number__c: 0, NextStep: 'x' }],
      { NextStep: 'x' },
      { key: 'Number__c', org: { records: [{ Id: HELD, Name: 'Held', Number__c: 0 }] } },
    ],
    [
      'the assignment rules left out',
      [{ Id: HELD, NextStep: 'x' }],
      { OwnerId: 'me' },
      { org: { assignsTo: 'queue', records: [{ Id: HELD, Name: 'Held', OwnerId: 'me' }] } },
    ],
    [
      'the assignment rules asked for',
      [{ Id: HELD, NextStep: 'x' }],
      { OwnerId: 'queue' },
      { org: { assignsTo: 'queue' }, headers: { 'Sforce-Auto-Assign': 'TRUE' } },
    ],
  ])('%s', async (_, rows, expected, sent) => {
    const rest = await sentBy('rest', rows, sent);
    const soap = await sentBy('soap', rows, sent);
    expect(soap.answers).toMatchObject([{ id: HELD, success: true }]);
    expect(soap.answers).toEqual(rest.answers);
    expect(soap.records).toEqual(rest.records);
    expect(soap.records[0]).toMatchObject(expected);
    expect(soap.posts).toEqual(sent?.posts ? [HELD] : []);
  });

  it('a relation named empty: its record alone makes a post, not the others of its call', async () => {
    const rows = [
      { Id: HELD, Account: null, NextStep: 'x' },
      { Id: OTHER, NextStep: 'y', AccountId: null },
    ];
    const rest = await sentBy('rest', rows);
    const soap = await sentBy('soap', rows);
    expect(soap.answers).toEqual(rest.answers);
    expect(soap.records).toEqual(rest.records);
    // The feed is read once after it: what the log says of the posts is what they say.
    expect(soap.calls).toEqual(['soap update 1', 'rest update 1', 'query']);
    expect(soap.posts).toEqual([HELD]);
  });

  it('a record created: what the row leaves empty is empty, a default of the org’s left aside', async () => {
    const row = made({ Stage__c: null, NextStep: null, ContactId: null, Amount: 3 });
    const rest = await sentBy('rest', [row], { key: 'Key__c' });
    const soap = await sentBy('soap', [row], { key: 'Key__c' });
    expect(soap.answers).toMatchObject([{ success: true, created: true }]);
    expect(soap.answers).toEqual(rest.answers);
    // Left out, the lookup is no more there than named empty.
    const lookup = { ContactId: null };
    expect(soap.records.map((record) => ({ ...lookup, ...record }))).toEqual(
      rest.records.map((record) => ({ ...lookup, ...record })),
    );
    expect(soap.records[2]).toMatchObject({ Stage__c: null, NextStep: null, OwnerId: 'runner' });
    expect(soap.posts).toEqual([]);
  });

  it('a value that is not of the type of its field: its record alone is refused, the others go with no post', async () => {
    const rows = [
      { Id: HELD, NextStep: 'x', CloseDate: '31/01/2026' },
      { Id: OTHER, NextStep: 'y', CloseDate: '2026-01-31' },
    ];
    const rest = await sentBy('rest', rows);
    const soap = await sentBy('soap', rows);
    expect(soap.answers).toMatchObject([
      { success: false, errors: [{ statusCode: 'INVALID_TYPE_ON_FIELD_IN_RECORD' }] },
      { id: OTHER, success: true },
    ]);
    expect(soap.answers).toEqual(rest.answers);
    expect(soap.records).toEqual(rest.records);
    expect(soap.calls).toEqual(['soap update 1', 'rest update 1']);
    expect(soap.posts).toEqual([]);
  });

  it('a row refused among others: the others are written, by a rule or by a match it names', async () => {
    const rows = [
      { Id: HELD, NextStep: 'refused' },
      { Id: OTHER, NextStep: 'y' },
    ];
    for (const org of [
      {
        invalid: ({ NextStep }: Row) =>
          NextStep === 'refused' ? 'Not "this" & <that>' : undefined,
      },
      { duplicateOf: ({ NextStep }: Row) => (NextStep === 'refused' ? OTHER : undefined) },
    ]) {
      const rest = await sentBy('rest', rows, { org });
      const soap = await sentBy('soap', rows, { org });
      expect(soap.answers).toMatchObject([{ success: false }, { id: OTHER, success: true }]);
      expect(soap.answers).toEqual(rest.answers);
      expect(soap.records).toEqual(rest.records);
      expect(soap.posts).toEqual([]);
    }
  });

  it('a call too large for the SOAP API goes in several, none through REST', async () => {
    const text = '<'.repeat(6_000_000);
    const third = { Id: '006000000000903AAA', Name: 'Third' };
    const org = { records: [...(ORG.records ?? []), third], soapMax: 50 * 1024 * 1024 };
    const rows = [HELD, OTHER, third.Id].map((Id) => ({ Id, Description: text }));
    const soap = await sentBy('soap', rows, { org });
    expect(soap.answers).toMatchObject(rows.map(({ Id: id }) => ({ id, success: true })));
    expect(soap.calls).toEqual(['soap update 2', 'soap update 1']);
    expect(soap.records.every(({ Description }) => Description === text)).toBe(true);
  });

  it('asks for what REST gives of itself: no email, no post, each row on its own', async () => {
    const { envelopes } = await sentBy('soap', [{ Id: HELD, NextStep: 'x' }]);
    expect(envelopes.join()).toContain('<m:disableFeedTracking>true<');
    expect(envelopes.join()).not.toMatch(/EmailHeader|AllOrNoneHeader|AssignmentRuleHeader/);
  });
});
