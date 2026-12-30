import { describe, expect, it } from 'vitest';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { MOST_WIRE_CHARS, wireLength } from '../../test/sampleSourceOrg.js';
import {
  findByKeys,
  keysSharedOf,
  leftToAsk,
  uncomparableKey,
  uncomparableKeyMessage,
  type KeyAsHeld,
  type KeyedLookupBy,
  type KeyedLookupReads,
  type KeysShared,
} from './keyedLookup.js';
import type { TargetObjectDescribe } from './loadTypes.js';

type Row = Record<string, unknown>;

/** A target holding `rows` of one object, read as an org reads SOQL. */
function holding(rows: Row[]): KeyedLookupReads & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    query: async (soql) => {
      asked.push(soql);
      const statement = parseSoql(soql);
      return selectFrom(rows, statement).map((row) =>
        Object.fromEntries((statement.columns ?? []).map((c) => [c, row[c] ?? null])),
      );
    },
  };
}

const ATLAS_1 = '001000000000001AAA';
const ATLAS_2 = '001000000000002AAA';
const atlas = (referenceId: string) => ({ referenceId, fields: { Name: 'Atlas' } });

describe('findByKeys', () => {
  it('gives each record under one key a target record of its own, in referenceId and Id order', async () => {
    const target = holding([
      { Id: ATLAS_2, Name: 'Atlas' },
      { Id: ATLAS_1, Name: 'Atlas' },
    ]);

    const found = await findByKeys(
      target,
      undefined,
      'Account',
      ['Name'],
      [atlas('Account-000002'), atlas('Account-000001'), atlas('Account-000003')],
      new Map(),
    );

    expect([...found]).toEqual([
      ['Account-000001', ATLAS_1],
      ['Account-000002', ATLAS_2],
    ]);
  });

  it('counts the records sharing a key the target holds fewer of, and those it inserts', async () => {
    // Linked to the one record before, the records sharing a key are now
    // inserted past it: the load writes more, which it counts and says.
    const shared: KeysShared[] = [];

    await findByKeys(
      holding([{ Id: ATLAS_1, Name: 'Atlas' }]),
      undefined,
      'Account',
      ['Name'],
      [atlas('Account-000001'), atlas('Account-000002'), atlas('Account-000003')],
      new Map(),
      { shared },
    );
    await findByKeys(
      holding([
        { Id: ATLAS_1, Name: 'Atlas' },
        { Id: ATLAS_2, Name: 'Atlas' },
      ]),
      undefined,
      'Account',
      ['Name'],
      [atlas('Account-000001'), atlas('Account-000002')],
      new Map(),
      { shared },
    );

    expect(shared).toEqual([{ objectApiName: 'Account', count: 3, inserted: 2 }]);
    expect(keysSharedOf(shared, true)).toEqual({
      keysShared: [
        {
          objectApiName: 'Account',
          count: 3,
          inserted: 2,
          note: '3 records share an identity key the target holds fewer records of: 2 would be inserted',
        },
      ],
    });
    expect(keysSharedOf(shared).keysShared?.[0]?.note).toBe(
      '3 records share an identity key the target holds fewer records of: 2 inserted',
    );
    expect(keysSharedOf([])).toEqual({});
  });

  it('gives back first the record an earlier load wrote for each', async () => {
    const found = await findByKeys(
      holding([
        { Id: ATLAS_1, Name: 'Atlas' },
        { Id: ATLAS_2, Name: 'Atlas' },
      ]),
      undefined,
      'Account',
      ['Name'],
      [atlas('Account-000001'), atlas('Account-000002')],
      new Map(),
      { earlier: new Map([['Account-000001', ATLAS_2.slice(0, 15)]]) },
    );

    expect(found.get('Account-000001')).toBe(ATLAS_2);
    expect(found.get('Account-000002')).toBe(ATLAS_1);
  });

  it('gives no record another record of the load holds already, and asks nothing of an empty key', async () => {
    const target = holding([{ Id: ATLAS_1, Name: 'Atlas' }]);

    const found = await findByKeys(
      target,
      undefined,
      'Account',
      ['Name'],
      [atlas('Account-000002'), { referenceId: 'Account-000003', fields: { Name: '' } }],
      new Map([['Account-000001', ATLAS_1]]),
    );

    expect(found.size).toBe(0);
    expect(target.asked).toEqual(["SELECT Id, Name FROM Account WHERE (Name = 'Atlas')"]);
  });
});

const CONTACT: TargetObjectDescribe = {
  name: 'Contact',
  fields: [
    {
      name: 'LastName',
      type: 'string',
      createable: true,
      nillable: false,
      defaultedOnCreate: false,
    },
    { name: 'Birthdate', type: 'date', createable: true, nillable: true, defaultedOnCreate: false },
    {
      name: 'LastSeen__c',
      type: 'datetime',
      createable: true,
      nillable: true,
      defaultedOnCreate: false,
    },
    {
      name: 'AccountId',
      type: 'reference',
      referenceTo: ['Account'],
      createable: true,
      nillable: true,
      defaultedOnCreate: false,
    },
  ],
};

describe('findByKeys, as the target types its fields', () => {
  const contact = {
    Id: '003000000000001AAA',
    LastName: 'Perrin',
    Birthdate: '1980-03-01',
    AccountId: ATLAS_1,
  };
  const perrin = (fields: Record<string, unknown>) => [{ referenceId: 'Contact-000001', fields }];

  it('names a lookup by the id of the record it names, and a date unquoted', async () => {
    const target = holding([contact]);

    const found = await findByKeys(
      target,
      CONTACT,
      'Contact',
      ['AccountId', 'LastName', 'Birthdate'],
      perrin({ AccountId: 'Account-000001', LastName: 'Perrin', Birthdate: '1980-03-01' }),
      new Map([['Account-000001', ATLAS_1.slice(0, 15)]]),
    );

    expect(target.asked).toEqual([
      'SELECT Id, AccountId, LastName, Birthdate FROM Contact WHERE ' +
        `(AccountId = '${ATLAS_1.slice(0, 15)}' AND LastName = 'Perrin' AND Birthdate = 1980-03-01)`,
    ]);
    expect(found.get('Contact-000001')).toBe(contact.Id);
  });

  it.each([
    ['a number', 900000000001],
    ['text', '900000000001'],
  ])('finds a number key past 2,147,483,647 the dataset holds as %s', async (_case, value) => {
    const legacy = { ...CONTACT.fields[0], name: 'Legacy__c', type: 'double' };

    const found = await findByKeys(
      holding([{ Id: contact.Id, Legacy__c: 900000000001 }]),
      { ...CONTACT, fields: [legacy] },
      'Contact',
      ['Legacy__c'],
      perrin({ Legacy__c: value }),
      new Map(),
    );

    expect(found.get('Contact-000001')).toBe(contact.Id);
  });

  it('asks nothing of a record whose lookup names a record the load has not matched', async () => {
    const target = holding([contact]);

    const found = await findByKeys(
      target,
      CONTACT,
      'Contact',
      ['AccountId', 'LastName'],
      perrin({ AccountId: 'Account-000001', LastName: 'Perrin' }),
      new Map(),
    );

    expect(found.size).toBe(0);
    expect(target.asked).toEqual([]);
  });
});

describe('findByKeys, of a key the dataset holds otherwise than its source', () => {
  const ADA = '003000000000001AAA';
  const BOB = '003000000000002AAA';
  const written = { referenceId: 'Contact-1', fields: { Email: 'ada@acme.com.invalid' } };
  const other = { referenceId: 'Contact-2', fields: { Email: 'bob@acme.com' } };
  const asHeld: ReadonlyMap<string, KeyAsHeld> = new Map([
    ['Contact-1', { fields: { Email: 'ada@acme.com' } }],
  ]);
  const lookup = (rows: Row[], by: KeyedLookupBy): Promise<Map<string, string>> =>
    findByKeys(
      holding(rows),
      undefined,
      'Contact',
      ['Email'],
      [written, other],
      new Map<string, string>(),
      by,
    );
  /** The first contact looked up by one field, held as `held` and written as `made`. */
  const lookedUp = (field: string, held: string, made: string, inTarget: string) =>
    findByKeys(
      holding([{ Id: ADA, [field]: inTarget }]),
      undefined,
      'Contact',
      [field],
      [{ referenceId: 'Contact-1', fields: { [field]: made } }],
      new Map<string, string>(),
      { asHeld: new Map([['Contact-1', { fields: { [field]: held } }]]) },
    );

  it('finds the record by what its source held, and others by what they write', async () => {
    const found = await lookup(
      [
        { Id: ADA, Email: 'ada@acme.com' },
        { Id: BOB, Email: 'bob@acme.com' },
      ],
      { asHeld },
    );

    expect(Object.fromEntries(found)).toEqual({ 'Contact-1': ADA, 'Contact-2': BOB });
  });

  it('then by the address made unreachable that an earlier run wrote', async () => {
    // Under `.test` where the target refused `.invalid`: the load sent it again so.
    for (const Email of ['ada@acme.com.invalid', 'ada@acme.com.test']) {
      const found = await lookup([{ Id: ADA, Email }], { asHeld });
      expect(Object.fromEntries(found)).toEqual({ 'Contact-1': ADA });
    }
    // The other one is never looked up another way: the dataset holds it as its source does.
    expect((await lookup([{ Id: BOB, Email: 'bob@acme.com.test' }], { asHeld })).size).toBe(0);
  });

  it('never by a number or an address drawn for the run, nor by the value a masking made up', async () => {
    // Drawn with a salt of the run's own, it is another one's there: a fictional number, a pseudonym.
    for (const [field, held, made] of [
      ['Phone', '+33123456789', '+33639981234'],
      ['Email', `${'a'.repeat(70)}@acme.com`, 'user-0a1b2c@example.invalid'],
      ['Email', 'ada@acme.com', 'mira.stone@example.invalid'],
      ['LastName', 'Lovelace', 'Marsh'],
    ] as const) {
      expect((await lookedUp(field, held, made, made)).size).toBe(0);
    }
  });

  it('nor by a key of which one field alone is the same from one run to the next', async () => {
    const found = await findByKeys(
      holding([{ Id: ADA, Email: 'ada@acme.com.invalid', Phone: '+33639981234' }]),
      undefined,
      'Contact',
      ['Email', 'Phone'],
      [
        {
          referenceId: 'Contact-1',
          fields: { Email: 'ada@acme.com.invalid', Phone: '+33639981234' },
        },
      ],
      new Map<string, string>(),
      {
        asHeld: new Map([
          ['Contact-1', { fields: { Email: 'ada@acme.com', Phone: '+33123456789' } }],
        ]),
      },
    );

    expect(found.size).toBe(0);
  });

  it('asks once about records whose key nothing changed', async () => {
    const target = holding([]);
    await findByKeys(target, undefined, 'Contact', ['Email'], [written], new Map(), {
      asHeld: new Map(),
    });

    expect(target.asked).toHaveLength(1);
  });
});

describe('leftToAsk', () => {
  const asWritten = (referenceId: string, Name: string) => ({
    referenceId,
    fields: { Name, Rank: 1 },
  });
  const inDataset = (referenceId: string, Name: string | null) => ({
    referenceId,
    fields: { Name },
  });

  it('gives the records whose key the dataset leaves empty, as the load writes them', () => {
    expect(
      leftToAsk(
        [asWritten('Quote-1', 'Filled'), asWritten('Quote-2', 'Asked')],
        [inDataset('Quote-1', null), inDataset('Quote-2', 'Asked')],
        ['Name'],
        {},
      ),
    ).toEqual([asWritten('Quote-1', 'Filled')]);
  });

  it('gives those whose key named a record not matched yet, under what the source held of it', () => {
    expect(
      leftToAsk([asWritten('Quote-1', 'Made up')], [inDataset('Quote-1', 'Made up')], ['Name'], {
        unasked: new Set(['Quote-1']),
        asHeld: new Map([['Quote-1', { fields: { Name: 'Atlas' } }]]),
      }),
    ).toEqual([asWritten('Quote-1', 'Atlas')]);
  });
});

describe('uncomparableKey', () => {
  it('names the first key field of a type no statement compares, and the way out', () => {
    const key = uncomparableKey('Contact', ['LastName', 'LastSeen__c'], CONTACT);

    expect(key).toEqual({ objectApiName: 'Contact', field: 'LastSeen__c', type: 'datetime' });
    expect(uncomparableKeyMessage(key!)).toBe(
      'Contact.LastSeen__c cannot be an identity key: the target types it datetime, which a ' +
        'reload cannot look a record up by. Nothing was written. Key Contact on an external id ' +
        'or on text fields in identityKeys of the configuration, then load again.',
    );
  });

  it('lets text, dates, lookups and fields the describe does not name be keys', () => {
    expect(
      uncomparableKey('Contact', ['LastName', 'Birthdate', 'AccountId', 'Gone__c'], CONTACT),
    ).toBeUndefined();
    expect(uncomparableKey('Contact', ['LastSeen__c'], undefined)).toBeUndefined();
  });
});

describe('findByKeys, a hundred records at a time', () => {
  it.each([
    ['four fields of a person', ['FirstName', 'LastName', 'Email', 'MobilePhone']],
    ['a name a hundred letters long', ['Name']],
  ])('asks for %s in statements the org takes, and finds every one', async (_case, keys) => {
    // Cut by their count alone, the statement of a hundred records went to
    // 19 105 characters of four person fields, and 20 360 of one long name,
    // where an org answers 18 658 at most.
    const value = (field: string, i: number): string =>
      field === 'Name'
        ? `Société d'études et de réalisations électriques du Grand Est, agence ${i} — siège social`
        : field === 'Email'
          ? `prénom.nom.${i}@exemple-société.fr`
          : field === 'MobilePhone'
            ? `+3361234${String(i).padStart(4, '0')}`
            : `Émilie-Hélène ${i}`;
    const records = Array.from({ length: 100 }, (_, i) => ({
      referenceId: `Contact-${String(i + 1).padStart(6, '0')}`,
      fields: Object.fromEntries(keys.map((f) => [f, value(f, i)])),
    }));
    const rows = records.map((r, i) => ({
      Id: `003${String(i + 1).padStart(12, '0')}AAA`,
      ...r.fields,
    }));
    const target = holding(rows);

    const found = await findByKeys(target, undefined, 'Contact', keys, records, new Map());

    expect(Math.max(...target.asked.map((soql) => wireLength(soql)))).toBeLessThanOrEqual(
      MOST_WIRE_CHARS,
    );
    expect(target.asked.length).toBeGreaterThan(1);
    expect(found.size).toBe(100);
  });
});
