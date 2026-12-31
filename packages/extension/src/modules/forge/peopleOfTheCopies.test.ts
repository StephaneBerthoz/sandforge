import { describe, expect, it, vi } from 'vitest';

import { RequestBoundError } from '../../core/connection/requestTally.js';
import { PeopleOfTheCopies } from './peopleOfTheCopies.js';
import { PeopleOfTheRun } from './peopleOfTheRun.js';

type Row = Record<string, unknown>;

const id = (prefix: string, at: number): string => `${prefix}S${String(at).padStart(11, '0')}AAA`;
const CASE = id('500', 1);
const ASTRID = id('003', 1);
const PAUL = id('003', 2);
const OWNER = id('005', 1);

const lookup = (name: string, ...referenceTo: string[]) => ({ name, referenceTo });
const FIELDS: Record<string, Array<{ name: string; referenceTo?: string[] }>> = {
  Case: [{ name: 'Id' }, lookup('ContactId', 'Contact'), lookup('OwnerId', 'Group', 'User')],
  Contact: [{ name: 'Id' }, { name: 'FirstName' }, { name: 'LastName' }],
  User: [{ name: 'Id' }, { name: 'FirstName' }, { name: 'LastName' }, { name: 'UserType' }],
  Pricebook2: [{ name: 'Id' }, { name: 'Name' }],
};

/** A source of `rows`, by object, that answers a statement by ids, 2,000 rows at most. */
function copiesOf(
  rows: Record<string, Row[]>,
  {
    refuse = () => undefined,
    users = true,
    most = Infinity,
    companies,
    tie,
    fields = {},
  }: {
    refuse?: (objectApiName: string) => string | undefined;
    users?: boolean;
    most?: number;
    companies?: (accounts: readonly Row[]) => void;
    tie?: (records: readonly Row[]) => void;
    fields?: Partial<typeof FIELDS>;
  } = {},
) {
  const soql: string[] = [];
  const describes: string[] = [];
  const onBound = vi.fn();
  const query = async (statement: string) => {
    soql.push(statement);
    const [, columns, object, by, list, after] =
      /^SELECT (.+) FROM (\w+) WHERE (\w+) IN \((.+?)\)(?: AND Id > '(\w+)')?/.exec(statement)!;
    const code = refuse(object!);
    if (code !== undefined) throw Object.assign(new Error(code), { errorCode: code });
    const ids = new Set(list!.split(',').map((each) => each.trim().replaceAll("'", '')));
    const found = (rows[object!] ?? [])
      .filter(
        (row) => ids.has(String(row[by!])) && (after === undefined || String(row['Id']) > after),
      )
      .sort((a, b) => (String(a['Id']) < String(b['Id']) ? -1 : 1));
    return {
      totalSize: Math.min(found.length, 2_000),
      records: found
        .slice(0, 2_000)
        .map((row) => Object.fromEntries(columns!.split(', ').map((c) => [c, row[c] ?? null]))),
    };
  };
  const names = new PeopleOfTheRun(true);
  const people = new PeopleOfTheCopies(names, {
    describe: async (objectApiName) => {
      describes.push(objectApiName);
      return fields[objectApiName] ?? FIELDS[objectApiName] ?? [{ name: 'Id' }];
    },
    query,
    byId: () => ({ query }) as never,
    users,
    ...(companies ? { companies } : {}),
    ...(tie ? { tie } : {}),
    hasRoom: () => soql.length < most,
    onBound,
    stopped: () => false,
  });
  return { people, names, soql, describes, onBound };
}

const PEOPLE = {
  Contact: [
    { Id: ASTRID, FirstName: 'Astrid', LastName: 'Lindqvist' },
    { Id: PAUL, FirstName: 'Paul', LastName: 'Durand' },
  ],
  User: [{ Id: OWNER, FirstName: 'Nadia', LastName: 'Ferrand', UserType: 'Standard' }],
};
const POINTING = { Id: CASE, ContactId: ASTRID, OwnerId: OWNER };

describe('the people the copies of a clone point at', () => {
  it('are looked for by their names, and known from those the run copied', async () => {
    const { people, names, soql } = copiesOf(PEOPLE);
    people.copied('Contact', [PAUL], true);

    await people.readFor('Case', FIELDS['Case']!, [
      POINTING,
      { Id: id('500', 2), ContactId: PAUL, OwnerId: OWNER },
    ]);

    const [astrid] = names.foundIn('Colis de Astrid Lindqvist');
    expect(astrid).toBeDefined();
    expect(people.isOutside(astrid!)).toBe(true);
    expect(names.foundIn('Vu avec Ferrand, Nadia').size).toBe(1);
    // By their last name alone too, after a civility or on the record about them.
    for (const [text, record] of [
      ['Vu avec Mme Lindqvist', {}],
      ['Lindqvist a rappelé', POINTING],
      ['Rappeler Astrid', POINTING],
    ] as const) {
      const alone = [...names.foundIn(text, record)];
      expect(alone, text).toHaveLength(1);
      expect(people.isOutside(alone[0]!), text).toBe(true);
    }
    // Whom the run copied, its own names are read for.
    expect(names.foundIn('Vu avec Paul Durand').size).toBe(0);
    expect(soql.filter((each) => each.includes('FROM Contact'))).toEqual([
      expect.stringContaining(`WHERE Id IN ('${ASTRID}')`),
    ]);
    expect(people.notRead()).toEqual({});
  });

  it('are not looked for among those the run wrote under their own name, nor the owners it kept', async () => {
    const { people, soql } = copiesOf(PEOPLE, { users: false });
    people.copied('Contact', [], false);

    expect(people.lookupsOf(FIELDS['Case']!)).toEqual(['ContactId']);
    await people.readFor('Case', FIELDS['Case']!, [POINTING]);

    expect(soql.filter((each) => /FROM (Contact|User)/.test(each))).toEqual([]);
  });

  it('are read past the first page of an answer', async () => {
    const account = id('001', 1);
    const crowd = Array.from({ length: 2_001 }, (_, at) => ({
      Id: id('003', at + 1),
      AccountId: account,
      FirstName: 'Ines',
      LastName: at === 2_000 ? 'Marchetti' : 'Durand',
    }));
    const { people, names } = copiesOf({ Contact: crowd });

    await people.readFor('Account', [{ name: 'Id' }], [{ Id: account }]);

    expect(names.foundIn('Suivi par Ines Marchetti').size).toBe(1);
  });

  it('are read of an object with nothing else to compare, by the ids of its records, and of none that leads to nobody', async () => {
    const { people, names, soql, describes } = copiesOf({ ...PEOPLE, Case: [POINTING] });

    await people.readForObject('Case', [CASE]);
    await people.readForObject('Pricebook2', [id('01s', 1)]);
    await people.readForObject('Task', []);

    expect(soql[0]).toBe(`SELECT Id, ContactId, OwnerId FROM Case WHERE Id IN ('${CASE}')`);
    expect(names.foundIn('Colis de Astrid Lindqvist').size).toBe(1);
    expect(describes).toContain('Pricebook2');
    expect(describes).not.toContain('Task');
    expect(soql.some((each) => each.includes('Pricebook2'))).toBe(false);
  });

  it('are said, those whose names could not be read, by how many and from where, and those nothing counted apart', async () => {
    const { people } = copiesOf(PEOPLE, {
      refuse: (object) => (object === 'Contact' ? 'INVALID_FIELD' : undefined),
    });

    await people.readFor(
      'Task',
      [lookup('WhoId', 'Contact', 'Lead')],
      [{ Id: id('00T', 1), WhoId: PAUL }],
    );
    await people.readFor('Case', FIELDS['Case']!, [POINTING]);

    expect(people.notRead()).toEqual({
      peopleNotRead: [
        { objectApiName: 'Contact', code: 'INVALID_FIELD', people: 2, from: ['Case', 'Task'] },
        // Those the roles of the case would have named.
        { objectApiName: 'Contact', code: 'INVALID_FIELD', from: ['Case'] },
      ],
    });
  });

  it('are said unknown where the relation that ties them is refused', async () => {
    const { people } = copiesOf(PEOPLE, {
      refuse: (object) => (object === 'CaseContactRole' ? 'INSUFFICIENT_ACCESS' : undefined),
    });

    await people.readFor('Case', FIELDS['Case']!, [POINTING]);

    expect(people.notRead()).toEqual({
      peopleNotRead: [
        { objectApiName: 'CaseContactRole', code: 'INSUFFICIENT_ACCESS', from: ['Case'] },
      ],
    });
  });

  it('come with the companies of the accounts the run did not copy, and none where it wrote those names as read', async () => {
    const [QUORVATH, ELLIPSE] = [id('001', 1), id('001', 2)];
    const rows = { Account: [{ Id: QUORVATH, Name: 'Quorvath Reliures' }] };
    const fields = [{ name: 'Id' }, lookup('AccountId', 'Account')];
    const read = async (named?: boolean) => {
      const given: Row[] = [];
      const of = copiesOf(rows, { companies: (accounts) => given.push(...accounts) });
      if (named !== undefined) of.people.copied('Account', [ELLIPSE], false, named);
      await of.people.readFor(
        'Order',
        fields,
        [QUORVATH, ELLIPSE].map((AccountId, at) => ({ Id: id('801', at + 1), AccountId })),
      );
      return { given, ...of.people.notRead() };
    };

    expect(await read(true)).toEqual({ given: rows.Account });
    expect(await read(false)).toEqual({ given: [] });
    expect(await read()).toEqual({
      given: rows.Account,
      peopleNotRead: [
        { objectApiName: 'Account', code: 'RECORD_NOT_VISIBLE', people: 1, from: ['Order'] },
      ],
    });
  });

  it('come with the records the run did not copy that lead to those companies, an email to that of its case', async () => {
    const QUORVATH = id('001', 1);
    const fields = [{ name: 'Id' }, lookup('ParentId', 'Case')];
    const email = { Id: id('02s', 1), ParentId: CASE };
    const read = async (rows: Record<string, Row[]>, companies = true) => {
      const tied: Row[] = [];
      const of = copiesOf(
        { Account: [{ Id: QUORVATH, Name: 'Quorvath Reliures' }], ...rows },
        {
          ...(companies ? { companies: () => undefined } : {}),
          tie: (records: readonly Row[]) => tied.push(...records),
          fields: { Case: [{ name: 'Id' }, lookup('AccountId', 'Account')] },
        },
      );
      const lookups = of.people.lookupsOf(fields);
      const leads = of.people.leadsToSomeone('Note__c', fields);
      await of.people.readFor('Note__c', fields, [email]);
      return { tied, lookups, leads, ...of.people.notRead() };
    };
    const kase = { Id: CASE, AccountId: QUORVATH };

    expect(await read({ Case: [kase] })).toEqual({
      // The email with it: a file attached to the email leads to them too.
      tied: [kase, email],
      lookups: ['ParentId'],
      leads: true,
    });
    // Not given, or not visible: the names the records lead to through it are not known.
    expect(await read({ Case: [] })).toMatchObject({
      tied: [email],
      peopleNotRead: [{ objectApiName: 'Case', code: 'RECORD_NOT_VISIBLE', from: ['Note__c'] }],
    });
    expect(await read({ Case: [kase] }, false)).toEqual({
      tied: [email],
      lookups: [],
      leads: false,
    });
  });

  it('stop at the bound of the verification, which is told, and no failure', async () => {
    const { people, onBound, soql } = copiesOf(PEOPLE, { most: 1 });

    await people.readFor('Case', FIELDS['Case']!, [POINTING]);

    expect(soql).toHaveLength(1);
    expect(onBound).toHaveBeenCalled();
    expect(people.notRead()).toEqual({});
  });

  it('are looked for on what is on a record read as the bound came, where the run copied them', async () => {
    const { people, names, onBound, soql } = copiesOf(PEOPLE, { most: 0 });
    people.copied('Contact', [PAUL], true);
    names.addPerson(PAUL, 'Paul', 'Durand');

    await people.readFor('Case', FIELDS['Case']!, [
      { Id: CASE, ContactId: PAUL, OwnerId: OWNER },
      { Id: id('500', 2), ContactId: ASTRID, OwnerId: OWNER },
    ]);

    expect([soql, onBound.mock.calls.length]).toEqual([[], 1]);
    const on = (ParentId: string) => ({ Id: id('00a', 1), ParentId });
    expect(names.foundIn('Rappeler Paul', on(CASE)).size).toBe(1);
    expect(names.foundIn('Rappeler Paul', on(id('500', 2))).size).toBe(0);
  });

  it('say the bound too when the object itself could not be read within it', async () => {
    const { people, onBound } = copiesOf(PEOPLE, {
      refuse: () => {
        throw new RequestBoundError(1);
      },
    });

    await people.readForObject('Case', [CASE]);

    expect(onBound).toHaveBeenCalled();
    expect(people.notRead()).toEqual({});
  });
});
