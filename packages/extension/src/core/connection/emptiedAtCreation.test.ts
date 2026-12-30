import { describe, expect, it, vi } from 'vitest';

import { RunFileLineError } from '../engine/callLines.js';
import { tellingSendsAgain } from '../engine/sameSentTwice.js';
import { restAndSoapOrg, type RestAndSoapOptions } from '../../test/restAndSoapOrg.js';
import { emptiedInVain, heldByKey, refusedEmpty, without } from './emptiedAtCreation.js';
import { soapFieldsOf } from './soapValues.js';
import { UpdatesWithoutPost } from './updateWithoutPost.js';

type Row = Record<string, unknown>;

const HELD = '006000000000901AAA';
const CONTACT = '003000000000001AAA';

const ORG: RestAndSoapOptions = {
  objectApiName: 'Opportunity',
  fields: [
    { name: 'Name', nillable: false },
    { name: 'ContactId', type: 'reference', updateable: false },
    { name: 'OwnerId', type: 'reference', nillable: false, default: 'runner' },
    { name: 'RecordTypeId', type: 'reference', default: 'retail' },
    { name: 'CurrencyIsoCode', type: 'picklist', default: 'EUR' },
    { name: 'IsPrivate', type: 'boolean', nillable: false, default: false },
    { name: 'NextStep' },
    { name: 'Stage__c', type: 'picklist', default: 'New' },
  ],
  records: [{ Id: HELD, Name: 'Held', NextStep: 'Call', ContactId: CONTACT }],
};

/** Upserts `rows` by name with no post; `told`, what the run knows of the fields. */
async function upserted(
  rows: Row[],
  {
    org: more = {},
    described = true,
  }: { org?: Partial<RestAndSoapOptions>; described?: boolean } = {},
) {
  const org = await restAndSoapOrg({ ...ORG, ...more });
  const logged: string[] = [];
  const updates = new UpdatesWithoutPost(org.conn, {
    follows: async () => true,
    ...(described ? { fieldsOf: async (name) => soapFieldsOf(await org.describe(name)) } : {}),
    log: (line) => logged.push(line),
  });
  const answers = await updates.upsert('Opportunity', 'Name', rows);
  const named = (name: string): Row | undefined =>
    [...org.held.values()].find((record) => record.Name === name);
  return { ...org, answers, logged, named };
}

const NO_CONTACT = [
  { Name: 'First', ContactId: null, NextStep: null },
  { Name: 'Second', ContactId: CONTACT, NextStep: 'Meet' },
  { Name: 'Third', ContactId: null, NextStep: 'Write' },
];

describe('an upsert of records that empty a field set as they are created', () => {
  it('creates an opportunity without a primary contact', async () => {
    const { answers, calls, named, posts } = await upserted(NO_CONTACT);
    expect(answers).toMatchObject(NO_CONTACT.map(() => ({ success: true, created: true })));
    expect(calls).toEqual(['query', 'soap upsert 3']);
    expect(named('Second')).toMatchObject({ ContactId: CONTACT });
    expect(named('First')?.ContactId ?? null).toBeNull();
    expect(posts).toEqual([]);
  });

  it('still empties the field of a record the org holds, in the same call', async () => {
    const rows = [NO_CONTACT[0], { Name: 'HELD', ContactId: null, NextStep: null }];
    const { answers, calls, held } = await upserted(rows);
    expect(answers).toMatchObject([{ created: true }, { id: HELD, created: false }]);
    expect(calls).toEqual(['query', 'soap upsert 2']);
    expect(held.get(HELD)).toMatchObject({ ContactId: null, NextStep: null });
  });

  it('gives a record what the org gives it of its own, and leaves empty a field with a default', async () => {
    const empty = { OwnerId: null, RecordTypeId: '', CurrencyIsoCode: null, IsPrivate: null };
    const { answers, named } = await upserted([{ Name: 'First', ...empty, Stage__c: null }]);
    expect(answers).toMatchObject([{ success: true, created: true }]);
    expect(named('First')).toMatchObject({
      ...{ OwnerId: 'runner', RecordTypeId: 'retail', CurrencyIsoCode: 'EUR', IsPrivate: false },
      Stage__c: null,
    });
  });

  it('asks nothing of the org for rows that empty no such field', async () => {
    const { calls } = await upserted([{ Name: 'First', NextStep: null, Stage__c: null }]);
    expect(calls).toEqual(['soap upsert 1']);
  });

  it.each([
    ['refuses to say which records it holds', { org: { queriesRefused: true } }, ['query']],
    ['describes no field', { described: false }, []],
  ])('sends again the rows refused alone where the org %s', async (_, told, asked) => {
    const { answers, calls, logged, posts } = await upserted(NO_CONTACT, told);
    expect(answers).toMatchObject(NO_CONTACT.map(() => ({ success: true, created: true })));
    // Not asked before the call, it is asked of the rows refused.
    const then = asked.length === 0 ? ['query'] : [];
    expect(calls).toEqual([...asked, 'soap upsert 3', ...then, 'soap upsert 2']);
    expect(logged).toEqual([]);
    expect(posts).toEqual([]);
  });

  it('asks nothing of keys too long for one statement, and sends the refused rows again', async () => {
    const rows = Array.from({ length: 60 }, (_, n) => ({
      ...{ Name: `${'long name '.repeat(20)}${n}`, ContactId: null },
    }));
    const { answers, calls } = await upserted(rows);
    expect(answers.every(({ created }) => created)).toBe(true);
    expect(calls).toEqual(['soap upsert 60', 'soap upsert 60']);
  });

  describe('of a record found after all, looked for under a key the org writes another way', () => {
    /** An org that says it holds none, and finds it as it saves; `told`, what it answers a SOAP call past the first. */
    const finding = async (refusesNext?: string) => {
      const org = await restAndSoapOrg({ ...ORG, refusesAfterOne: refusesNext });
      const conn = Object.assign(org.conn, { query: async () => ({ done: true, records: [] }) });
      const logged: string[] = [];
      const updates = new UpdatesWithoutPost(conn as never, {
        follows: async () => true,
        fieldsOf: async (name) => soapFieldsOf(await org.describe(name)),
        log: (line) => logged.push(line),
      });
      const row = { Name: 'Held', ContactId: null, NextStep: 'Meet' };
      return { ...org, logged, upsert: () => updates.upsert('Opportunity', 'Name', [row]) };
    };
    const written = [{ id: HELD, success: true, created: false }];

    it('sends it whole again', async () => {
      const { upsert, calls, held, logged } = await finding();
      expect(await upsert()).toMatchObject(written);
      expect(calls).toEqual(['soap upsert 1', 'soap upsert 1']);
      expect(held.get(HELD)).toMatchObject({ ContactId: null, NextStep: 'Meet' });
      expect(logged).toEqual([]);
    });

    it('says which field kept its value when that second send is refused whole', async () => {
      const { upsert, held, logged } = await finding('REQUEST_LIMIT_EXCEEDED');
      expect(await upsert()).toMatchObject(written);
      expect(held.get(HELD)).toMatchObject({ ContactId: CONTACT, NextStep: 'Meet' });
      expect(logged).toEqual([
        '[WARN] 1 record(s) of Opportunity updated but for ContactId, which a second call was ' +
          'to empty and did not (REQUEST_LIMIT_EXCEEDED): they keep the value they had there.',
      ]);
    });

    it('says it too when that second send could not go', async () => {
      const { upsert, calls, held, logged } = await finding();
      const full = () => Promise.reject(new RunFileLineError('no space left'));
      expect(await tellingSendsAgain(full, upsert)).toMatchObject(written);
      expect(calls).toEqual(['soap upsert 1']);
      expect(held.get(HELD)).toMatchObject({ ContactId: CONTACT });
      expect(logged).toEqual([
        expect.stringMatching(/1 record\(s\) .* but for ContactId, .*NOT_SENT/),
      ]);
    });
  });

  it('leaves refused a record the org holds and does not let be without the field', async () => {
    const missing = {
      statusCode: 'REQUIRED_FIELD_MISSING',
      message: 'Required fields are missing: [NextStep]',
      fields: ['NextStep'],
    };
    const invalid = (row: Row) => (row.NextStep === null ? missing : undefined);
    const row = { Name: 'Held', NextStep: null };
    const { answers, calls, held } = await upserted([row], { org: { invalid } });
    expect(answers).toMatchObject([{ success: false }]);
    expect(calls).toEqual(['soap upsert 1', 'query']);
    expect(held.get(HELD)).toMatchObject({ NextStep: 'Call' });
  });

  it('keeps the first answer of a row refused for something else, or refused again', async () => {
    const invalid = ({ Name }: Row): string | undefined =>
      Name === 'First' ? 'ContactId is needed here' : undefined;
    const ruled = await upserted(NO_CONTACT.slice(0, 1), { org: { invalid } });
    expect(ruled.answers).toMatchObject([
      { success: false, errors: [{ message: 'ContactId is needed here' }] },
    ]);
    expect(ruled.calls).toEqual(['query', 'soap upsert 1']);
  });
});

describe('emptiedInVain', () => {
  it('names what a record cannot be created with, of what the row empties', () => {
    const fields = soapFieldsOf({
      fields: [
        { name: 'ContactId', type: 'reference', updateable: false, nillable: true },
        { name: 'Vip__c', type: 'boolean' },
        { name: 'Phone', type: 'phone', updateable: true, nillable: true },
        { name: 'LastName', type: 'string', updateable: true, nillable: false },
      ],
    });
    const row = { ContactId: null, Vip__c: null, Phone: null, LastName: ' ', OwnerId: null };
    expect(emptiedInVain(row, fields)).toEqual(['ContactId', 'Vip__c', 'LastName', 'OwnerId']);
    expect(emptiedInVain({ ContactId: CONTACT, Vip__c: false, LastName: 'x' }, fields)).toEqual([]);
    expect(emptiedInVain(row)).toEqual(['OwnerId']);
    expect(without(row, ['ContactId', 'Vip__c'])).toEqual({
      ...{ Phone: null, LastName: ' ', OwnerId: null },
    });
  });
});

describe('heldByKey', () => {
  const asking = (records: Row[], done = true) => {
    const query = vi.fn(async (_soql: string) => ({ totalSize: records.length, done, records }));
    return { query, conn: { query } as never };
  };

  it('finds a text key in any case, unless its field tells them apart', async () => {
    const { conn, query } = asking([{ KEY__c: 'Ab' }]);
    const rows = [{ key__c: 'aB' }, { key__c: "O'Neil" }];
    expect(await heldByKey(conn, 'Contact', 'key__c', rows)).toEqual([true, false]);
    expect(query).toHaveBeenCalledWith(
      "SELECT key__c FROM Contact WHERE key__c IN ('aB', 'O\\'Neil')",
    );
    const apart = soapFieldsOf({
      fields: [{ name: 'Key__c', type: 'string', caseSensitive: true }],
    });
    expect(await heldByKey(conn, 'Contact', 'Key__c', [{ Key__c: 'aB' }], apart)).toEqual([false]);
  });

  it('compares a number as one, however it is written', async () => {
    const { conn, query } = asking([{ Key__c: 12 }]);
    const fields = soapFieldsOf({ fields: [{ name: 'Key__c', type: 'double' }] });
    const rows = [{ Key__c: '12.0' }, { Key__c: 13 }];
    expect(await heldByKey(conn, 'Contact', 'Key__c', rows, fields)).toEqual([true, false]);
    expect(query.mock.calls[0][0]).toContain('IN (12, 13)');
  });

  it('does not know of an answer cut short', async () => {
    const { conn } = asking([{ Key__c: 'a' }], false);
    expect(await heldByKey(conn, 'Contact', 'Key__c', [{ Key__c: 'a' }])).toBeUndefined();
  });
});

describe('refusedEmpty', () => {
  const missing = (
    message: string,
    fields: string[] = [],
    statusCode = 'REQUIRED_FIELD_MISSING',
  ) => [{ statusCode, message, fields }];
  const row = { Name: 'x', ContactId: null, NextStep: null };

  it('reads the fields beside a refusal, or in its words, and keeps those the row empties', () => {
    expect(refusedEmpty(row, missing('', ['ContactId', 'Name']))).toEqual(['ContactId']);
    const words = 'Required fields are missing: [ContactId, CloseDate]';
    expect(refusedEmpty(row, missing(words))).toEqual(['ContactId']);
    expect(refusedEmpty(row, missing('Required fields are missing: [Name]'))).toEqual([]);
  });

  it('leaves the refusal of a rule or of a match alone', () => {
    for (const code of ['FIELD_CUSTOM_VALIDATION_EXCEPTION', 'DUPLICATE_VALUE']) {
      expect(refusedEmpty(row, missing('', ['ContactId'], code))).toEqual([]);
    }
  });
});
