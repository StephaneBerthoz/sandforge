import { describe, expect, it, vi } from 'vitest';
import type { FieldInfo } from './ForgeExecutor.js';
import { ForgeAnonymizer, type ForgeAnonymizeRequest } from './ForgeAnonymizer.js';
import {
  NO_FIELDS,
  NamesOfTheRun,
  anonymizedAs,
  nameFieldsOf,
  namesAheadOf,
  namesAheadRequests,
  namesOf,
  namesStatement,
  type AnonymizedAs,
  type NamesRead,
} from './namesOfTheRun.js';

const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  isReference: false,
  type: 'string',
  ...more,
});

/** `selected` of an object, all of its fields. */
function of(
  objectApiName: string,
  selected: string[],
  rename: Record<string, string> = {},
): AnonymizedAs {
  const described = selected.map((name) => field(name));
  return anonymizedAs(NO_FIELDS, objectApiName, selected, described, rename);
}

/** Writes each field of a record as its name and the record's id. */
const anonymize = (request: ForgeAnonymizeRequest): Record<string, unknown>[] =>
  request.records.map((record, row) =>
    Object.fromEntries(
      Object.keys(record).map((name) => [name, `${name}-${request.sourceIds[row]}`]),
    ),
  );

const MARIE = { Id: '003000000000001AAA', FirstName: 'Marie', LastName: 'Dupont' };

/** What a text naming Marie Dupont, and Acme, reads for the names held. */
function found(names: NamesOfTheRun, text: string, source: Record<string, unknown> = {}): string[] {
  const around = names.of(of('Task', []), [source])(0);
  return [
    ...(around?.foundIn(text, []) ?? []).map(({ replacement }) => replacement),
    ...(around?.companies ?? []).map(({ masked }) => String(masked)),
  ];
}

describe('nameFieldsOf', () => {
  it.each([
    [
      'Contact',
      ['LastName', 'FirstName', 'MiddleName', 'Suffix', 'AssistantName', 'Email'],
      {
        person: { first: 'FirstName', last: 'LastName', middle: 'MiddleName' },
        whole: ['AssistantName'],
      },
    ],
    [
      'Lead',
      ['FirstName', 'LastName', 'Company'],
      { person: { first: 'FirstName', last: 'LastName' }, company: 'Company', whole: [] },
    ],
    ['Account', ['Name', 'Phone'], { company: 'Name', whole: [] }],
    // A person account, whose contact's own fields end in __pc.
    [
      'Account',
      ['FirstName', 'LastName', 'Middle_Name__pc'],
      { person: { first: 'FirstName', last: 'LastName', middle: 'Middle_Name__pc' }, whole: [] },
    ],
    // How many letters it has is no middle name.
    [
      'Account',
      ['FirstName', 'LastName', 'Middle_Name_Length__pc'],
      { person: { first: 'FirstName', last: 'LastName' }, whole: [] },
    ],
    [
      'Case',
      ['SuppliedName', 'SuppliedCompany'],
      { company: 'SuppliedCompany', whole: ['SuppliedName'] },
    ],
    // The account's own name, not the one it trades under.
    ['Account', ['Tradestyle', 'Name'], { company: 'Name', whole: [] }],
    [
      'Contact',
      ['Spouse_Name__c', 'FirstName', 'LastName'],
      { person: { first: 'FirstName', last: 'LastName' }, whole: ['Spouse_Name__c'] },
    ],
    ['MessagingEndUser', ['Name'], { whole: ['Name'] }],
    // A quote's, a company's as often.
    ['Quote', ['QuoteToName'], { whole: [] }],
    // A custom pair, where one field says each.
    [
      'Member__c',
      ['First_Name__c', 'Last_Name__c'],
      { person: { first: 'First_Name__c', last: 'Last_Name__c' }, whole: [] },
    ],
    // The other first names of the same person, beside the plain one or for want of it.
    [
      'Contact',
      ['FirstName', 'LastName', 'Preferred_First_Name__c', 'Prenom_d_usage__c'],
      {
        person: {
          first: 'FirstName',
          last: 'LastName',
          others: ['Preferred_First_Name__c', 'Prenom_d_usage__c'],
        },
        whole: [],
      },
    ],
    [
      'Contact',
      ['LastName', 'Legal_First_Name__c'],
      {
        person: { first: 'FirstName', last: 'LastName', others: ['Legal_First_Name__c'] },
        whole: [],
      },
      ['FirstName'],
    ],
    [
      'Member__c',
      ['First_Name__c', 'Preferred_First_Name__c', 'Last_Name__c'],
      {
        person: {
          first: 'First_Name__c',
          last: 'Last_Name__c',
          others: ['Preferred_First_Name__c'],
        },
        whole: [],
      },
    ],
    [
      'Member__c',
      ['Usual_First_Name__c', 'Last_Name__c'],
      { person: { first: 'Usual_First_Name__c', last: 'Last_Name__c' }, whole: [] },
    ],
    // Two people on one record: which last name goes with which first name is unsaid.
    [
      'Couple__c',
      ['First_Name__c', 'Second_First_Name__c', 'Last_Name__c', 'Second_Last_Name__c'],
      { whole: [] },
    ],
    // One of the two is written as read, or both are.
    [
      'Contact',
      ['LastName'],
      { person: { first: 'FirstName', last: 'LastName', middle: 'MiddleName' }, whole: [] },
      ['FirstName', 'MiddleName', 'Spouse_First_Name__c'],
    ],
    [
      'Lead',
      ['FirstName'],
      { person: { first: 'FirstName', last: 'LastName' }, whole: [] },
      ['LastName', 'Status'],
    ],
    [
      'Member__c',
      ['Last_Name__c'],
      { person: { first: 'First_Name__c', last: 'Last_Name__c' }, whole: [] },
      ['Name', 'First_Name__c'],
    ],
    ['Contact', ['Email'], { whole: [] }, ['FirstName', 'LastName']],
    ['Contact', ['Partner_Last_Name__c'], { whole: [] }, ['FirstName', 'LastName']],
    ['Asset', ['Last_Name__c'], { whole: [] }, ['Name', 'SerialNumber']],
  ])('names the fields of %s that hold a name', (object, selected, expected, unselected = []) => {
    expect(nameFieldsOf({ ...of(object, selected), unselected })).toEqual(expected);
  });
});

describe('the Name of an object whose own fields say its records are people', () => {
  const PATIENT = [field('Name'), field('DOB__c', { type: 'date' })];
  const asPatient = (object: string, everything: boolean): AnonymizedAs =>
    anonymizedAs(
      { ...NO_FIELDS, ...(everything ? { everything } : {}) },
      object,
      ['Name', 'DOB__c'],
      PATIENT,
      {},
    );

  it('is the one of the person, everything asked for, and of nobody otherwise', () => {
    expect(nameFieldsOf(asPatient('Patient__c', true))).toEqual({ whole: ['Name'], own: 'Name' });
    expect(nameFieldsOf(asPatient('Patient__c', false))).toEqual({ whole: [] });
    expect(nameFieldsOf(asPatient('Pet__c', true))).toEqual({ whole: [] });
  });

  it('is read before the first write, and written in a text as on the record', async () => {
    const row = { Id: 'a01000000000001AAA', Name: 'Marie Durand', DOB__c: '1984-02-09' };
    const pages = vi.fn(async function* pages(object: string) {
      yield object === 'Patient__c'
        ? [row]
        : [{ ...row, Id: 'a02000000000001AAA', Name: 'Rex Roy' }];
    });
    const names = new NamesOfTheRun(anonymize);
    await names.readAhead([{ objectApiName: 'Patient__c' }, { objectApiName: 'Pet__c' }], {
      copied: () => true,
      describe: async () => [field('Id'), ...PATIENT],
      as: (object) => asPatient(object, true),
      pages,
      query: async () => [],
      prefixOf: async () => undefined,
      perRequest: () => 2_000,
      stopped: () => false,
    });

    expect(pages.mock.calls.map(([object]) => object)).toEqual(['Patient__c']);
    expect(found(names, 'Vu avec Marie Durand et Rex Roy')).toEqual([`Name-${row.Id}`]);
  });
});

describe('NamesOfTheRun', () => {
  it('writes in a text what the run writes on the record, under the name a mapping gives the field', () => {
    const names = new NamesOfTheRun(anonymize);
    names.take(of('Contact', ['FirstName', 'LastName'], { FirstName: 'Given__c' }), [MARIE]);

    expect(found(names, 'Marie Dupont')).toEqual([
      'Given__c-003000000000001AAA LastName-003000000000001AAA',
    ]);
  });

  it('finds a person by the first name they prefer as by their own, each as the run writes it', () => {
    const names = new NamesOfTheRun(anonymize);
    names.take(of('Contact', ['FirstName', 'LastName', 'Preferred_First_Name__c']), [
      { ...MARIE, Preferred_First_Name__c: 'Manon' },
    ]);

    const id = MARIE.Id;
    expect(found(names, 'Manon Dupont')).toEqual([`Preferred_First_Name__c-${id} LastName-${id}`]);
    expect(found(names, 'Call Manon', { Id: '00T000000000001AAA', WhoId: id })).toEqual([
      `Preferred_First_Name__c-${id}`,
    ]);
    expect(names.report().namesInTexts).toMatchObject({ people: 1 });
  });

  it('asks the anonymizer once for each person, however often their rows come', () => {
    const asked = vi.fn(anonymize);
    const names = new NamesOfTheRun(asked);
    for (let time = 0; time < 3; time++)
      names.take(of('Contact', ['FirstName', 'LastName']), [MARIE]);

    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('writes the persona the run draws for the record, asked before or after its rows', () => {
    const anonymizer = new ForgeAnonymizer();
    const run = (request: ForgeAnonymizeRequest) => anonymizer.anonymize(request);
    const names = new NamesOfTheRun(run);
    const contact = of('Contact', ['FirstName', 'LastName', 'Email']);
    names.take(contact, [MARIE]);

    const [written] = run({ ...contact, records: [MARIE], sourceIds: [MARIE.Id] });
    expect(found(names, 'Marie Dupont')).toEqual([
      `${String(written['FirstName'])} ${String(written['LastName'])}`,
    ]);
  });

  it.each([
    ['Contact', 'Spouse_Name__c'],
    ['MessagingEndUser', 'Name'],
    ['Case', 'SuppliedName'],
  ])(
    'writes a name held whole, of %s.%s, as the mode everything writes it there',
    (object, name) => {
      const anonymizer = new ForgeAnonymizer(undefined, 'a-salt-of-the-test');
      const run = (request: ForgeAnonymizeRequest) => anonymizer.anonymize(request);
      const names = new NamesOfTheRun(run);
      const row = { Id: '003000000000003AAA', [name]: 'Rosalie Marchand' };
      names.take(of(object, [name]), [row]);

      const [written] = run({
        ...of(object, [name]),
        everything: true,
        records: [{ [name]: 'Rosalie Marchand' }],
        sourceIds: [row.Id],
      });
      expect(written[name]).toEqual(expect.not.stringContaining('Marchand'));
      expect(found(names, 'Rosalie Marchand', { Id: row.Id })).toEqual([written[name]]);
    },
  );

  it('holds a person account as a person, and not the contact the platform makes of it', () => {
    const names = new NamesOfTheRun(anonymize);
    const person = { ...MARIE, Id: '001000000000001AAA', Name: 'Marie Dupont' };
    names.take(of('Account', ['Name', 'FirstName', 'LastName']), [person]);
    names.take(of('Contact', ['FirstName', 'LastName']), [{ ...MARIE, IsPersonAccount: true }]);

    expect(names.report()).toEqual({ namesInTexts: { people: 1, companies: 0 } });
    expect(found(names, 'Marie Dupont', { AccountId: person.Id })).toEqual([
      'FirstName-001000000000001AAA LastName-001000000000001AAA',
    ]);
  });

  it('says it met its bound', () => {
    const names = new NamesOfTheRun(anonymize, 1);
    names.take(of('Contact', ['FirstName', 'LastName']), [
      MARIE,
      { Id: '003000000000002AAA', FirstName: 'Paul', LastName: 'Durand' },
    ]);

    expect(names.report()).toEqual({
      namesInTexts: { people: 1, companies: 0, past: { most: 1, people: true } },
    });
  });

  it('says nothing when it held no name', () => {
    expect(new NamesOfTheRun(anonymize).report()).toEqual({});
  });
});

describe('the names read before the first write', () => {
  const FIELDS: Record<string, string[]> = {
    Account: ['Name'],
    Contact: ['FirstName', 'LastName'],
    Case: ['SuppliedName'],
  };

  function reading(more: Partial<NamesRead> = {}): NamesRead {
    return {
      copied: () => true,
      describe: async (object) => [
        field('Id'),
        field('IsPersonAccount', { type: 'boolean', createable: false }),
        ...FIELDS[object].map((name) => field(name)),
      ],
      as: (object) => of(object, FIELDS[object]),
      pages: async function* pages(object) {
        yield object === 'Contact' ? [MARIE] : [];
      },
      query: async () => [],
      prefixOf: async () => undefined,
      perRequest: () => 2_000,
      stopped: () => false,
      ...more,
    };
  }
  const NODES = Object.keys(FIELDS).map((objectApiName) => ({ objectApiName }));

  it('reads the people and the accounts, their name fields alone, one past its bound', async () => {
    const pages = vi.fn(reading().pages);
    const names = new NamesOfTheRun(anonymize, 10);
    await names.readAhead(NODES, reading({ pages }));

    expect(pages.mock.calls).toEqual([
      ['Account', ['Id', 'Name'], 11, undefined],
      ['Contact', ['Id', 'FirstName', 'LastName', 'IsPersonAccount'], 11, undefined],
    ]);
    expect(names.report()).toEqual({ namesInTexts: { people: 1, companies: 0 } });
  });

  it('reads what a contact names whole with it, and nothing of a case ahead of its rows', async () => {
    const pages = vi.fn(reading().pages);
    await new NamesOfTheRun(anonymize).readAhead(
      NODES,
      reading({
        pages,
        describe: async (object) => [
          field('Id'),
          ...FIELDS[object].map((name) => field(name)),
          field('AssistantName'),
        ],
        as: (object) => of(object, [...FIELDS[object], 'AssistantName']),
      }),
    );

    expect(pages.mock.calls.map(([object, select]) => [object, select])).toEqual([
      ['Account', ['Id', 'Name', 'AssistantName']],
      ['Contact', ['Id', 'FirstName', 'LastName', 'AssistantName']],
    ]);
  });

  it('reads whoever wrote in with the address they gave and what the message is about, where the source shows it', async () => {
    const SIGNED: Record<string, string[]> = {
      Case: ['SuppliedName', 'SuppliedEmail'],
      EmailMessage: ['FromName', 'FromAddress', 'ParentId'],
    };
    const nodes = ['Case', 'EmailMessage'].map((objectApiName) => ({ objectApiName }));
    const named = { Case: ['SuppliedName'], EmailMessage: ['FromName'] };
    const pages = vi.fn(async function* (object: string) {
      yield object === 'Case'
        ? [
            {
              Id: '500000000000001AAA',
              SuppliedName: 'Zoe Bell',
              SuppliedEmail: 'zoe.bell@mail.example',
            },
            {
              Id: '500000000000002AAA',
              SuppliedName: 'Microsoft Teams',
              SuppliedEmail: 'noreply@teams.example',
            },
          ]
        : [];
    });
    const from = reading({
      describe: async (object) => [field('Id'), ...SIGNED[object].map((name) => field(name))],
      as: (object) => of(object, named[object as keyof typeof named]),
      pages,
    });
    const names = new NamesOfTheRun(anonymize, 10);
    await names.readAhead(nodes, from);

    expect(pages.mock.calls).toEqual([
      ['Case', ['Id', 'SuppliedName', 'SuppliedEmail'], 11, undefined],
      ['EmailMessage', ['Id', 'FromName', 'FromAddress', 'ParentId'], 11, undefined],
    ]);
    expect(found(names, 'Zoe Bell on Microsoft Teams')).toEqual([
      'SuppliedName-500000000000001AAA',
    ]);
    expect(names.report()).toEqual({
      namesInTexts: { people: 2, companies: 0, sendersApart: 1 },
    });
    // A page of rows each, and the one past the bound, as the run's estimate counts them.
    const rows = new Map([
      ['Case', 5_000],
      ['EmailMessage', 900_000],
    ]);
    expect(await namesAheadRequests(rows, from)).toBe(3 + 101);
  });

  it('gives whoever wrote in, in a text, the name their message is given, which their address says', () => {
    const anonymizer = new ForgeAnonymizer(undefined, 'run-key');
    const as = of('EmailMessage', ['FromName', 'FromAddress']);
    const message = {
      Id: '02s000000000001AAA',
      FromName: 'Zoe Bell',
      FromAddress: 'zoe.bell@mail.example',
    };
    const names = new NamesOfTheRun((request) => anonymizer.anonymize(request));
    names.take(as, [message]);

    const [written] = anonymizer.anonymize({
      objectApiName: 'EmailMessage',
      records: [{ FromName: message.FromName, FromAddress: message.FromAddress }],
      sourceIds: ['02s000000000002AAA'],
      fields: as.fields,
      methods: {},
      everything: true,
    });
    expect(found(names, 'Zoe Bell called')).toEqual([written.FromName]);

    // Their address left out of what is anonymized says who they are all the same.
    const kept = new NamesOfTheRun((request) => anonymizer.anonymize(request));
    kept.take(of('EmailMessage', ['FromName']), [message]);
    expect(found(kept, 'Zoe Bell called')).toEqual([written.FromName]);
  });

  it('says it met its bound where an object holds more messages than it reads, no name of them read or not', async () => {
    const names = new NamesOfTheRun(anonymize, 1);
    await names.readAhead(
      [{ objectApiName: 'Case' }],
      reading({
        describe: async () => ['Id', 'SuppliedName', 'SuppliedEmail'].map((name) => field(name)),
        as: () => of('Case', ['SuppliedName']),
        pages: async function* pages() {
          yield [1, 2].map((n) => ({
            Id: `50000000000000${n}AAA`,
            SuppliedName: n === 1 ? 'Zoe Bell' : null,
            SuppliedEmail: n === 1 ? 'zoe.bell@mail.example' : null,
          }));
        },
      }),
    );

    expect(names.report()).toEqual({
      namesInTexts: { people: 1, companies: 0, past: { most: 1, people: true } },
    });
  });

  it('reads no more rows of an object than its bound, one past it, where no statement bounds them', async () => {
    const read: string[] = [];
    const names = new NamesOfTheRun(anonymize, 1);
    await names.readAhead(
      NODES,
      reading({
        pages: async function* pages(object) {
          for (const [n, FirstName] of ['Marie', 'Paul', 'Anne'].entries()) {
            read.push(object);
            yield object === 'Contact'
              ? [{ Id: `00300000000000${n}AAA`, FirstName, LastName: 'Dupont' }]
              : [];
          }
        },
      }),
    );

    expect(read.filter((object) => object === 'Contact')).toHaveLength(2);
    expect(names.report()).toEqual({
      namesInTexts: { people: 1, companies: 0, past: { most: 1, people: true } },
    });
  });

  it('reads the names of no other object once its bound is met, but those of the companies', async () => {
    const read: string[] = [];
    const names = new NamesOfTheRun(anonymize, 1);
    await names.readAhead(
      ['Contact', 'Lead', 'Account'].map((objectApiName) => ({ objectApiName })),
      reading({
        describe: async (object) => [
          field('Id'),
          ...(FIELDS[object] ?? FIELDS['Contact']).map((name) => field(name)),
        ],
        as: (object) => of(object, FIELDS[object] ?? FIELDS['Contact']),
        pages: async function* pages(object) {
          read.push(object);
          yield object === 'Account'
            ? [{ Id: '001000000000001AAA', Name: 'Lumiere Fictive' }]
            : [MARIE, { Id: '003000000000002AAA', FirstName: 'Paul', LastName: 'Durand' }];
        },
      }),
    );

    expect(read).toEqual(['Contact', 'Account']);
    expect(names.report()).toEqual({
      namesInTexts: { people: 1, companies: 1, past: { most: 1, people: true } },
    });
  });

  it('asks for no field the source does not let its user read', async () => {
    const pages = vi.fn(reading().pages);
    const names = new NamesOfTheRun(anonymize);
    await names.readAhead(
      [{ objectApiName: 'Contact' }],
      reading({
        pages,
        describe: async () => [
          field('Id'),
          field('FirstName', { queryable: false }),
          field('LastName'),
        ],
      }),
    );

    // One record, to know the run copies someone, then the names it sees.
    expect(pages.mock.calls.map(([, select, most]) => [select, most])).toEqual([
      [['Id'], 1],
      [['Id', 'LastName'], 200_001],
    ]);
    expect(names.report().namesInTexts?.unread).toEqual([
      { objectApiName: 'Contact', code: 'INVALID_FIELD' },
    ]);
  });

  it('says the object whose names the source refused, by a code, and reads the next', async () => {
    const names = new NamesOfTheRun(anonymize);
    await names.readAhead(
      NODES,
      reading({
        pages: async function* pages(object) {
          if (object === 'Account') throw new Error('INVALID_FIELD: No such column "Marie"');
          yield [MARIE];
        },
      }),
    );

    expect(names.report()).toEqual({
      namesInTexts: {
        people: 1,
        companies: 0,
        unread: [{ objectApiName: 'Account', code: 'INVALID_FIELD' }],
      },
    });
  });

  it('reads none of an object the run looks up in the target, nor once it is stopped', async () => {
    const names = new NamesOfTheRun(anonymize);
    await names.readAhead(NODES, reading({ copied: (object) => object !== 'Contact' }));
    await names.readAhead(NODES, reading({ stopped: () => true }));

    expect(names.report()).toEqual({});
  });

  it('counts its requests: a page of rows each, and the page that meets the bound', async () => {
    const rows = new Map([
      ['Account', 0],
      ['Contact', 900_000],
      ['Case', 50_000],
    ]);

    // The row past the names kept, which says there are more, is a request too.
    expect(await namesAheadRequests(rows, reading())).toBe(1 + 101);
    expect(
      await namesAheadRequests(rows, reading({ describe: () => Promise.reject(new Error('no')) })),
    ).toBe(0);
  });

  it('tells the bound its objects share, the people apart from the companies', async () => {
    const fields: Record<string, string[]> = {
      ...FIELDS,
      Lead: ['FirstName', 'LastName', 'Company'],
      Individual: ['FirstName', 'LastName'],
    };
    const run = reading({
      describe: async (object) => fields[object].map((name) => field(name)),
      as: (object) => of(object, fields[object]),
    });
    const ahead = (rows: Record<string, number>): ReturnType<typeof namesAheadOf> =>
      namesAheadOf(new Map(Object.entries(rows)), run);

    // As many as it keeps, and one more.
    expect(await ahead({ Contact: 200_000 })).toEqual({
      from: [{ objectApiName: 'Contact', records: 200_000 }],
      requests: 100,
    });
    expect(await ahead({ Contact: 200_001 })).toEqual({
      from: [{ objectApiName: 'Contact', records: 200_000 }],
      requests: 101,
      past: { most: 200_000, people: true },
    });
    // The leads are read to their end for their companies, and no person after them.
    expect(
      await ahead({ Contact: 150_000, Lead: 100_000, Individual: 10, Account: 6_000 }),
    ).toEqual({
      from: [
        { objectApiName: 'Contact', records: 150_000 },
        { objectApiName: 'Lead', records: 100_000 },
        { objectApiName: 'Account', records: 6_000 },
      ],
      requests: 75 + 50 + 3,
      past: { most: 200_000, people: true },
    });
    expect((await ahead({ Lead: 1, Account: 200_000 })).past).toEqual({
      most: 200_000,
      companies: true,
    });
  });

  it('counts a person account as a person, and the contact the platform makes of it as nobody', async () => {
    const fields: Record<string, string[]> = {
      Account: ['Name', 'FirstName', 'LastName'],
      Contact: FIELDS['Contact'],
    };
    const run = reading({
      describe: async (object) => fields[object].map((name) => field(name)),
      as: (object) => of(object, fields[object]),
    });
    const rows = new Map([
      ['Account', 180_000],
      ['Contact', 180_000],
    ]);
    const persons = new Map([
      ['Account', 90_000],
      ['Contact', 90_000],
    ]);

    // 90,000 companies, and 180,000 people: none left out.
    expect(await namesAheadOf(rows, run, persons)).toEqual({
      from: [
        { objectApiName: 'Account', records: 180_000 },
        { objectApiName: 'Contact', records: 180_000 },
      ],
      requests: 180,
    });
    expect((await namesAheadOf(rows, run, new Map([['Account', 90_000]]))).past).toEqual({
      most: 200_000,
      people: true,
    });
  });

  it('counts the whole of an object the run reads part of, whose names it reads all the same', async () => {
    const rows = new Map([
      ['Account', 3_000],
      ['Contact', 100],
      ['Case', 100],
    ]);
    const held = vi.fn(async (object: string) => (object === 'Contact' ? 9_004 : undefined));

    expect(await namesAheadRequests(rows, reading({ held }))).toBe(2 + 5);
    // Not of an object none of whose names is read ahead.
    expect(held.mock.calls).toEqual([
      ['Account', 3_000],
      ['Contact', 100],
    ]);
  });

  it('counts, of a run taken up, the records its rows left point at, those it reads no more', async () => {
    const rows = new Map([
      ['Account', 0],
      ['Contact', 0],
      ['Case', 1_000],
    ]);
    const contactsOf = (more: Partial<NamesRead>): NamesRead =>
      reading({
        describe: async (object) => [
          field('Id'),
          ...FIELDS[object].map((name) => field(name)),
          ...(object === 'Contact' ? [field('AccountId', { referenceTo: ['Account'] })] : []),
          ...(object === 'Case' ? [field('ContactId', { referenceTo: ['Contact'] })] : []),
        ],
        ...more,
      });
    const has = (): boolean => true;

    // A request each for the names of the accounts and the contacts.
    expect(await namesAheadRequests(rows, contactsOf({}))).toBe(2);
    // The contacts of the cases, 200 a request, no more of them than were written.
    const most = (written: number) => ({ writtenBefore: { has, most: () => written } });
    expect(await namesAheadRequests(rows, contactsOf(most(50_000)))).toBe(2 + 5);
    expect(await namesAheadRequests(rows, contactsOf(most(300)))).toBe(2 + 2);
    expect(await namesAheadRequests(rows, contactsOf(most(0)))).toBe(2);
  });

  it('reads them under the filter of the object', () => {
    expect(namesStatement('Contact', ['Id'], "LastName = 'X' OR Id = null", 3)).toBe(
      "SELECT Id FROM Contact WHERE (LastName = 'X' OR Id = null) ORDER BY Id LIMIT 3",
    );
  });
});

describe('the people the records of a sample point at', () => {
  const CASES = 450;
  const contactOf = (n: number): string => `003S${String(n).padStart(11, '0')}AAA`;
  const FIELDS: Record<string, FieldInfo[]> = {
    Case: [field('Id'), field('Subject'), field('ContactId', { referenceTo: ['Contact'] })],
    Contact: [field('Id'), field('FirstName'), field('LastName')],
  };

  /** A sample of cases without their contacts; every request it sends is kept. */
  function sampling(asked: string[], copied: readonly string[] = ['Case']): NamesRead {
    return {
      copied: (object) => copied.includes(object),
      describe: async (object) => FIELDS[object],
      as: (object) => of(object, object === 'Contact' ? ['FirstName', 'LastName'] : []),
      pages: async function* pages(object, select) {
        if (object === 'Contact') return;
        for (let at = 0; at < CASES; at += 200) {
          asked.push(`${select.join(', ')} of ${object}`);
          yield Array.from({ length: Math.min(200, CASES - at) }, (_, n) => ({
            Id: `500S${String(at + n).padStart(11, '0')}AAA`,
            ContactId: contactOf(at + n),
          }));
        }
      },
      query: async (soql) => {
        asked.push(soql);
        if (!soql.includes('FROM Contact')) return [];
        return [...soql.matchAll(/'(\w+)'/g)].map(([, Id]) => ({ ...MARIE, Id }));
      },
      prefixOf: async () => undefined,
      perRequest: () => 200,
      people: {
        users: false,
        whole: () => false,
        few: (object) => object === 'Case',
        as: (object, selected) => of(object, [...selected]),
      },
      stopped: () => false,
    };
  }

  it('reads them by the ids its records hold, before the first write, as many requests as announced', async () => {
    const asked: string[] = [];
    const names = new NamesOfTheRun(anonymize);
    const run = sampling(asked);
    const announced = await namesAheadRequests(new Map([['Case', CASES]]), run);
    expect(asked).toEqual([]);
    await names.readAhead([{ objectApiName: 'Case' }], run);

    // Three pages of the cases, and for each the roles and the contacts.
    expect(announced).toBe(9);
    expect(asked).toHaveLength(9);
    expect(asked[0]).toBe('Id, ContactId of Case');
    // Of the records it copies alone: no whole table was read.
    expect(names.report().namesInTexts).not.toHaveProperty('wholeTables');
    expect(names.report().namesInTexts?.people).toBeGreaterThan(0);
  });

  it('reads nothing ahead of its records when it copies the people they point at', async () => {
    const asked: string[] = [];
    const run = sampling(asked, ['Case', 'Contact']);
    const rows = new Map([
      ['Case', CASES],
      ['Contact', 0],
    ]);
    // The names of the contacts it draws: the cases are read once, as they are copied.
    expect(await namesAheadRequests(rows, run)).toBe(1);
    await new NamesOfTheRun(anonymize).readAhead(
      ['Case', 'Contact'].map((objectApiName) => ({ objectApiName })),
      run,
    );

    expect(asked).toEqual([]);
  });
});

describe('the companies the records point at and the run does not copy', () => {
  const OPPORTUNITIES = 450;
  const accountOf = (n: number): string => `001S${String(n).padStart(11, '0')}AAA`;
  const FIELDS: Record<string, FieldInfo[]> = {
    Opportunity: [field('Id'), field('Name'), field('AccountId', { referenceTo: ['Account'] })],
    Account: [field('Id'), field('Name')],
  };
  const rowsAt = (at: number) =>
    Array.from({ length: Math.min(200, OPPORTUNITIES - at) }, (_, n) => ({
      Id: `006S${String(at + n).padStart(11, '0')}AAA`,
      Name: `Company ${at + n} - 2027`,
      AccountId: accountOf(at + n),
    }));

  /** A clone of opportunities, of a sample or not; every request it sends is kept, counts aside. */
  function running(asked: string[], sampled: boolean, accounts = 10_000): NamesRead {
    return {
      copied: (object) => object === 'Opportunity',
      describe: async (object) => FIELDS[object],
      as: (object) => of(object, []),
      pages: async function* pages(object, select) {
        for (let at = 0; at < OPPORTUNITIES; at += 200) {
          asked.push(`${select.join(', ')} of ${object}`);
          yield rowsAt(at);
        }
      },
      query: async (soql) => {
        asked.push(soql);
        if (!soql.includes('FROM Account')) return [];
        return [...soql.matchAll(/'(\w+)'/g)].map(([, Id]) => ({
          Id,
          Name: `Company ${Number(Id.slice(4, 15))}`,
        }));
      },
      prefixOf: async () => undefined,
      perRequest: () => 200,
      people: {
        users: false,
        whole: () => false,
        held: (object) => object === 'OpportunityContactRole',
        few: () => sampled,
        count: async (soql) => (/ FROM Account$/.test(soql) ? accounts : 0),
        as: (object, selected) => of(object, [...selected]),
      },
      stopped: () => false,
    };
  }

  it.each([
    ['a sample, before the first write', true, 3 + 3],
    ['whole tables, with the rows that point at them', false, 3],
  ])(
    'are read by their ids, as many requests as announced: of %s',
    async (_of, sampled, requests) => {
      const asked: string[] = [];
      const names = new NamesOfTheRun(anonymize);
      const run = running(asked, sampled);

      expect(await namesAheadRequests(new Map([['Opportunity', OPPORTUNITIES]]), run)).toBe(
        requests,
      );
      expect(asked).toEqual([]);
      await names.readAhead([{ objectApiName: 'Opportunity' }], run);
      for (let at = 0; at < OPPORTUNITIES; at += 200) {
        await names.parentsOf('Opportunity', rowsAt(at), FIELDS.Opportunity);
      }

      expect(asked).toHaveLength(requests);
      expect(names.of(of('Opportunity', []), rowsAt(0))(7)?.companies).toEqual([
        { original: 'Company 7', masked: `Name-${accountOf(7)}` },
      ]);
      expect(names.report().namesInTexts).toMatchObject({ companies: OPPORTUNITIES });
    },
  );

  describe('of the cases its emails are on', () => {
    type Row = Readonly<Record<string, unknown>>;
    const EMAILS = 450;
    const caseOf = (n: number): string => `500S${String(n).padStart(11, '0')}AAA`;
    const DESCRIBED: Record<string, FieldInfo[]> = {
      Account: FIELDS.Account,
      Case: [field('Id'), field('AccountId', { referenceTo: ['Account'] })],
      EmailMessage: [field('Id'), field('Subject'), field('ParentId', { referenceTo: ['Case'] })],
    };
    const emailsAt = (at: number): Row[] =>
      Array.from({ length: Math.min(200, EMAILS - at) }, (_, n) => ({
        Id: `02sS${String(at + n).padStart(11, '0')}AAA`,
        Subject: null,
        ParentId: caseOf(at + n),
      }));
    const casesAt = (at: number): Row[] =>
      emailsAt(at).map(({ ParentId }, n) => ({ Id: ParentId, AccountId: accountOf(at + n) }));
    /** A run of the emails, of the cases too where it copies them, which tells what it asks. */
    const ofEmails = (
      asked: string[],
      people: Partial<NonNullable<NamesRead['people']>>,
      copied = ['EmailMessage'],
    ): NamesRead => {
      const run = running(asked, false);
      return {
        ...run,
        copied: (object) => copied.includes(object),
        describe: async (object) => DESCRIBED[object],
        pages: async function* pages(object, select) {
          for (let at = 0; at < EMAILS; at += 200) {
            asked.push(`${select.join(', ')} of ${object}`);
            yield emailsAt(at);
          }
        },
        query: async (soql, onCut) => {
          if (!soql.includes(' FROM Case ')) return run.query(soql, onCut);
          asked.push(soql);
          return [...soql.matchAll(/'(\w+)'/g)].map(([, Id]) => ({
            Id,
            AccountId: accountOf(Number(Id.slice(4, 15))),
          }));
        },
        people: {
          ...run.people!,
          count: async (soql) => (/ FROM (?:Account|Case)$/.test(soql) ? 10_000 : 0),
          held: (object) => object === 'EmailMessageRelation' || object === 'CaseContactRole',
          ...people,
        },
      };
    };
    const written = async (names: NamesOfTheRun, object: string, at: (n: number) => Row[]) => {
      for (let n = 0; n < EMAILS; n += 200) {
        await names.parentsOf(object, at(n), DESCRIBED[object]);
      }
    };

    const ALL = (): boolean => true;
    // Three requests for the cases, three for their accounts.
    const reads: Array<[string, Partial<NonNullable<NamesRead['people']>>, number]> = [
      ['whole tables, as they are written', {}, 6],
      ['a sample, as it is written', { few: ALL }, 6],
      ['records taken apart from one another, before the first', { few: ALL, apart: true }, 9],
    ];
    it.each(reads)(
      'are read as many requests as announced, of %s',
      async (_of, people, requests) => {
        const asked: string[] = [];
        const run = ofEmails(asked, people);
        expect(await namesAheadRequests(new Map([['EmailMessage', EMAILS]]), run)).toBe(requests);
        expect(asked).toEqual([]);

        const names = new NamesOfTheRun(anonymize);
        await names.readAhead([{ objectApiName: 'EmailMessage' }], run);
        if (requests === 9) expect(asked).toHaveLength(9);
        await written(names, 'EmailMessage', emailsAt);

        expect(asked).toHaveLength(requests);
        expect(names.of(of('EmailMessage', []), emailsAt(0))(7)?.companies).toEqual([
          { original: 'Company 7', masked: `Name-${accountOf(7)}` },
        ]);
        expect(names.report().namesInTexts).not.toHaveProperty('unread');
      },
    );

    it('are not read again where the run writes the cases before, an anonymized text in them or not', async () => {
      const asked: string[] = [];
      const run = ofEmails(asked, { whole: () => true }, ['Case', 'EmailMessage']);
      const rows = new Map([
        ['Case', EMAILS],
        ['EmailMessage', EMAILS],
      ]);
      // The accounts of the cases alone.
      expect(await namesAheadRequests(rows, run)).toBe(3);

      const names = new NamesOfTheRun(anonymize);
      await names.readAhead([{ objectApiName: 'Case' }, { objectApiName: 'EmailMessage' }], run);
      await written(names, 'Case', casesAt);
      await written(names, 'EmailMessage', emailsAt);

      expect(asked).toHaveLength(3);
      expect(names.of(of('EmailMessage', []), emailsAt(0))(7)?.companies).toHaveLength(1);
    });
  });

  it('are announced in no more requests than the accounts there are', async () => {
    const rows = new Map([['Opportunity', OPPORTUNITIES]]);
    expect(await namesAheadRequests(rows, running([], false, 1))).toBe(1);
    expect(await namesAheadRequests(rows, running([], false, 0))).toBe(0);
  });
});

describe('the people a record an earlier run wrote points at', () => {
  const CASE = '500000000000001AAA';
  const COMMENT = { Id: '00a000000000001AAA', ParentId: CASE, CommentBody: 'Marie Dupont' };
  const FIELDS: Record<string, FieldInfo[]> = {
    Case: [field('Id'), field('Subject'), field('ContactId', { referenceTo: ['Contact'] })],
    CaseComment: [field('Id'), field('CommentBody'), field('ParentId', { referenceTo: ['Case'] })],
    Contact: [field('Id'), field('FirstName'), field('LastName')],
  };

  /** A clone of the cases and their comments taken up, its cases written; the source holds `contacts`, and `roles` that tie some to cases. */
  function takenUp(asked: string[], contacts: number, roles = 0): NamesRead {
    return {
      copied: (object) => object !== 'Contact',
      describe: async (object) => FIELDS[object],
      as: (object) => of(object, []),
      pages: async function* pages() {
        yield [];
      },
      query: async (soql) => {
        asked.push(soql);
        if (soql.includes('FROM Contact')) return [MARIE];
        return soql.includes('FROM Case ') ? [{ Id: CASE, ContactId: MARIE.Id }] : [];
      },
      prefixOf: async (object) => (object === 'Case' ? '500' : undefined),
      perRequest: () => 2_000,
      writtenBefore: { has: (id) => id === CASE, most: () => 1 },
      people: {
        users: false,
        whole: () => false,
        count: async (soql) => (soql.includes('FROM Contact') ? contacts : roles),
        as: (object, selected) => of(object, [...selected]),
      },
      stopped: () => false,
    };
  }
  const NODES = ['Case', 'CaseComment'].map((objectApiName) => ({ objectApiName }));

  it('are read with it, where their whole table was too long to be', async () => {
    const asked: string[] = [];
    const names = new NamesOfTheRun(anonymize, 1);
    const run = takenUp(asked, 2);
    await names.readAhead(NODES, run);
    expect(asked).toEqual([]);
    await names.parentsOf('CaseComment', [COMMENT], FIELDS.CaseComment);

    expect(asked).toEqual([
      `SELECT Id, ContactId FROM Case WHERE Id IN ('${CASE}')`,
      `SELECT Id, ContactId FROM CaseContactRole WHERE CasesId IN ('${CASE}') ORDER BY Id LIMIT 2000`,
      `SELECT Id, FirstName, LastName FROM Contact WHERE Id IN ('${MARIE.Id}')`,
    ]);
    expect(found(names, COMMENT.CommentBody)).toEqual([
      `FirstName-${MARIE.Id} LastName-${MARIE.Id}`,
    ]);
  });

  it('ask for the record alone, for whom it is about, where the whole table was read', async () => {
    const asked: string[] = [];
    const names = new NamesOfTheRun(anonymize);
    await names.readAhead(NODES, takenUp(asked, 1));
    const ahead = asked.length;
    await names.parentsOf('CaseComment', [COMMENT], FIELDS.CaseComment);

    expect(ahead).toBe(1);
    expect(asked.slice(ahead)).toEqual([`SELECT Id, ContactId FROM Case WHERE Id IN ('${CASE}')`]);
    expect(found(names, COMMENT.CommentBody)).toHaveLength(1);
    expect(found(names, 'Call Marie', COMMENT)).toEqual([`FirstName-${MARIE.Id}`]);
  });

  it('are counted among the requests announced', async () => {
    const rows = new Map([
      ['Case', 0],
      ['CaseComment', 1],
    ]);

    // The table and the case, or the case, its roles and who both name.
    expect(await namesAheadRequests(rows, takenUp([], 1))).toBe(2);
    // And a case a comment is on that the run copied none of, with its contact.
    expect(await namesAheadRequests(rows, takenUp([], 200_001))).toBe(3 + 2);
    // A case that ties thousands: the pages of its roles, and their contacts by two hundred.
    expect(await namesAheadRequests(rows, takenUp([], 200_001, 4_500))).toBe(1 + 3 + 24 + 2);
  });
});

describe('namesOf', () => {
  it('holds the names of a run in the mode everything alone', () => {
    expect(namesOf({ everything: true }, { anonymize }).names).toBeInstanceOf(NamesOfTheRun);
    expect(namesOf({}, { anonymize })).toEqual({});
    expect(namesOf({ everything: true }, null)).toEqual({});
    expect(namesOf(undefined, { anonymize })).toEqual({});
  });
});
