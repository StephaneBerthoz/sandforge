import { describe, expect, it, vi } from 'vitest';

import { parseSoql, selectFrom } from '../../../test/memorySoql.js';
import { peopleOfAReplay, type ReplayPeopleRead } from './replayPeople.js';

type Row = Record<string, unknown>;

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const person = (prefix: string, n: number, name = `Person${n}`): Row => ({
  Id: id(prefix, n),
  FirstName: name,
  LastName: 'Lindqvist',
});
const NAMED = ['Id', 'FirstName', 'LastName', 'IsPersonAccount'].map((name) => ({ name }));

/** A replay of the cases of `held`, and the other org's records. */
function reading(
  held: Record<string, Row[]>,
  there: Record<string, Row[]> = {},
  more: Partial<ReplayPeopleRead> = {},
) {
  const query = vi.fn(async (soql: string) => {
    const parsed = parseSoql(soql);
    return selectFrom(there[parsed.object] ?? [], parsed);
  });
  const read: ReplayPeopleRead = {
    records: async function* (name) {
      yield* held[name] ?? [];
    },
    held: Object.keys(held),
    replayed: ['Case'],
    users: false,
    userThere: () => undefined,
    describe: async () => NAMED,
    query,
    ...more,
  };
  return { read, query };
}

const idKey = ({ Id }: Row): string => String(Id).slice(0, 15);

const namesOf = ({ named }: Awaited<ReturnType<typeof peopleOfAReplay>>): string[] =>
  named.flatMap(({ objectApiName, rows }) =>
    rows.map((row) => `${objectApiName} ${String(row.Id)} ${String(row.FirstName ?? row.Name)}`),
  );

describe('peopleOfAReplay', () => {
  const CASE = { Id: id('500', 1), ContactId: id('003', 1), OwnerId: id('005', 1) };

  it('names whom the records point at and whom a relation the checkpoint holds ties to them, and nobody else', async () => {
    const { read, query } = reading({
      Case: [CASE],
      CaseContactRole: [
        { Id: id('03j', 1), CasesId: CASE.Id, ContactId: id('003', 2) },
        { Id: id('03j', 2), CasesId: id('500', 9), ContactId: id('003', 3) },
      ],
      Contact: [1, 2, 3].map((n) => person('003', n)),
    });
    const people = await peopleOfAReplay(read);

    expect(namesOf(people)).toEqual([
      `Contact ${id('003', 1)} Person1`,
      `Contact ${id('003', 2)} Person2`,
    ]);
    expect(people.named[0]!.selected).toEqual(['FirstName', 'LastName']);
    expect(people.pointedAtBy).toEqual(new Map([[CASE.Id.slice(0, 15), [id('003', 1)]]]));
    expect(people).toMatchObject({ notRead: [], namedThere: [], requests: 0 });
    expect(query).not.toHaveBeenCalled();
  });

  it('takes the contact of a person account for that account, and a company for no one', async () => {
    const { read } = reading({
      Case: [CASE, { Id: id('500', 2), AccountId: id('001', 2) }],
      Contact: [{ ...person('003', 1), IsPersonAccount: true, AccountId: id('001', 1) }],
      Account: [
        { ...person('001', 1, 'Astrid'), IsPersonAccount: true },
        { Id: id('001', 2), Name: 'Atlas Partners', IsPersonAccount: false },
      ],
    });
    const people = await peopleOfAReplay(read);

    expect(namesOf(people)).toEqual([
      `Account ${id('001', 1)} Astrid`,
      `Account ${id('001', 2)} Atlas Partners`,
    ]);
    expect(people.named.map(({ selected }) => selected)).toEqual([
      ['FirstName', 'LastName'],
      ['Name'],
    ]);
    expect(people.notRead).toEqual([]);
  });

  it('asks the other org for the companies the checkpoint does not name, and counts those neither gives', async () => {
    const cases = [1, 2, 3].map((n) => ({ Id: id('500', n), AccountId: id('001', n) }));
    // The user the checkpoint was taken as did not see the name of the second.
    const held = {
      Case: cases,
      Account: [{ Id: id('001', 1), Name: 'Atlas Partners' }, { Id: id('001', 2) }],
    };
    const { read, query } = reading(
      held,
      { Account: [{ Id: id('001', 2), Name: 'Quorvath Reliures' }] },
      { describe: async () => [{ name: 'Id' }, { name: 'Name' }] },
    );
    const people = await peopleOfAReplay(read);

    expect(namesOf(people)).toEqual([
      `Account ${id('001', 1)} Atlas Partners`,
      `Account ${id('001', 2)} Quorvath Reliures`,
    ]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(people.namedThere).toEqual([{ object: 'Account', people: 1 }]);
    expect(people.notRead).toEqual([{ object: 'Account', people: 1 }]);
  });

  it('reads the account of a case it does not set up for the emails on it, in the checkpoint, then in the other org', async () => {
    const ON = { Case: [{ name: 'AccountId', referenceTo: ['Account'] }] };
    const EMAIL = [{ name: 'ParentId', referenceTo: ['Case'] }];
    const describe: ReplayPeopleRead['describe'] = async (name) =>
      name === 'EmailMessage' ? EMAIL : name === 'Case' ? ON.Case : [{ name: 'Name' }];
    const email = (n: number) => ({ Id: id('02s', n), ParentId: id('500', n) });
    const onAccount = (n: number) => ({ Id: id('500', n), AccountId: id('001', n) });
    const company = (n: number) => ({ Id: id('001', n), Name: `Quorvath ${n}` });
    const { read, query } = reading(
      {
        EmailMessage: [1, 2, 3].map(email),
        // Taken by a user who did not see the account of the third.
        Case: [onAccount(1), { Id: id('500', 3) }],
        Account: [company(1), company(2)],
      },
      { Case: [onAccount(2)] },
      { replayed: ['EmailMessage'], describe },
    );
    const people = await peopleOfAReplay(read);

    expect(people.between).toEqual([onAccount(1), onAccount(2)]);
    expect(namesOf(people)).toEqual([1, 2].map((n) => `Account ${id('001', n)} Quorvath ${n}`));
    expect(people.pointedAtBy.get(email(1).Id.slice(0, 15))).toEqual([id('500', 1)]);
    expect(query.mock.calls.map(([soql]) => soql)).toEqual([
      `SELECT Id, AccountId FROM Case WHERE Id IN ('${id('500', 2)}', '${id('500', 3)}')`,
    ]);
    // Whose the third is, neither says: its emails may name the company.
    expect(people).toMatchObject({ notRead: [{ object: 'Case', people: 1 }], requests: 1 });

    // One the replay sets up holds its own.
    const both = reading(
      { EmailMessage: [email(1)], Case: [onAccount(1)], Account: [company(1)] },
      {},
      { replayed: ['Case', 'EmailMessage'], describe },
    );
    expect(await peopleOfAReplay(both.read)).not.toHaveProperty('between');
    expect(both.query).not.toHaveBeenCalled();
  });

  it('asks the other org for those the checkpoint does not name, and for more than two hundred only where it holds some', async () => {
    const cases = Array.from({ length: 450 }, (_, n) => ({
      Id: id('500', n + 1),
      ContactId: id('003', n + 1),
    }));
    // The user the checkpoint was taken as did not see the name of the first.
    const held = { Case: cases, Contact: [{ Id: id('003', 1) }] };
    const elsewhere = reading(held);
    const none = await peopleOfAReplay(elsewhere.read);
    expect(elsewhere.query).toHaveBeenCalledTimes(1);
    expect(none.notRead).toEqual([{ object: 'Contact', people: 450 }]);

    const copy = reading(held, { Contact: cases.slice(1).map((_, n) => person('003', n + 1)) });
    const some = await peopleOfAReplay(copy.read);
    expect(copy.query).toHaveBeenCalledTimes(3);
    expect(namesOf(some)).toHaveLength(449);
    expect(some.notRead).toEqual([{ object: 'Contact', people: 1 }]);
    // Named by that org alone, which may hold a made-up name.
    expect(some.namedThere).toEqual([{ object: 'Contact', people: 449 }]);
    // Its describe among them.
    expect(some.requests).toBe(4);
  });

  it('names a user by the one found in the other org, under the Id the checkpoint gives them', async () => {
    const other = { Id: id('500', 2), OwnerId: id('005', 2) };
    const there = { User: [person('005', 71, 'Nadia')] };
    const { read, query } = reading({ Case: [CASE, other] }, there, {
      users: true,
      userThere: (user) => (user === CASE.OwnerId ? id('005', 71) : undefined),
    });
    const people = await peopleOfAReplay(read);
    expect(namesOf(people)).toEqual([`User ${CASE.OwnerId} Nadia`]);
    expect(people.namedThere).toEqual([{ object: 'User', people: 1 }]);
    expect(people.notRead).toEqual([
      { object: 'Contact', people: 1 },
      { object: 'User', people: 1 },
    ]);

    query.mockClear();
    await peopleOfAReplay({ ...read, users: false });
    expect(query.mock.calls.filter(([soql]) => / FROM User /.test(soql))).toEqual([]);
  });

  describe('someone who is a record of an object an admin added', () => {
    const text = (name: string) => ({ name, type: 'string' });
    const FIELDS: Record<string, Array<{ name: string; type?: string; referenceTo?: string[] }>> = {
      Case: [{ name: 'Patient__c', referenceTo: ['Patient__c'] }],
      Task: [{ name: 'WhatId', referenceTo: ['Case', 'Visit__c', 'Tenant__c', 'Patient__c'] }],
      Patient__c: [text('Name'), text('First_Name__c'), text('Last_Name__c')],
      Tenant__c: [text('Name'), { name: 'Birthdate__c', type: 'date' }],
    };
    const patient = (n: number): Row => ({
      Id: id('a0P', n),
      Name: `P-${n}`,
      First_Name__c: ['Octavia', 'Ottilie', 'Orla'][n - 1],
      Last_Name__c: 'Pemberwick',
    });
    const about = (n: number): Row => ({ Id: id('500', n), Patient__c: id('a0P', n) });
    const describe = async (name: string) => {
      if (!FIELDS[name]) throw new Error('NOT_FOUND');
      return FIELDS[name];
    };

    it('is named by the checkpoint, then by the other org, in the object the lookup names', async () => {
      const { read, query } = reading(
        { Case: [about(1), about(2)], Patient__c: [patient(1), patient(3)] },
        { Patient__c: [patient(2)] },
        { describe },
      );
      const people = await peopleOfAReplay(read);

      expect(namesOf(people)).toEqual([
        `Patient__c ${id('a0P', 1)} Octavia`,
        `Patient__c ${id('a0P', 2)} Ottilie`,
      ]);
      expect(people.pointedAtBy.get(idKey(about(1)))).toEqual([id('a0P', 1)]);
      expect(query.mock.calls.map(([soql]) => soql)).toEqual([
        'SELECT Id, First_Name__c, Last_Name__c, Name FROM Patient__c ' +
          `WHERE Id IN ('${id('a0P', 2)}')`,
      ]);
      expect(people).toMatchObject({
        notRead: [],
        namedThere: [{ object: 'Patient__c', people: 1 }],
      });
    });

    it('is named by what the checkpoint holds where the other org has no such object', async () => {
      const { read, query } = reading(
        { Case: [about(1)], Patient__c: [patient(1)] },
        {},
        {
          describe: async (name) => {
            if (name === 'Patient__c') throw new Error('NOT_FOUND');
            return describe(name);
          },
        },
      );
      const people = await peopleOfAReplay(read);
      expect(namesOf(people)).toEqual([`Patient__c ${id('a0P', 1)} Octavia`]);
      expect(query).not.toHaveBeenCalled();
    });

    it('is looked for in every object called a person that a lookup may name', async () => {
      const task = (n: number, WhatId: string): Row => ({ Id: id('00T', n), WhatId });
      const { read, query } = reading(
        { Task: [task(1, id('a0T', 1)), task(2, id('a0V', 1))] },
        { Tenant__c: [{ Id: id('a0T', 1), Name: 'Ottoline Fairweather', Birthdate__c: null }] },
        { replayed: ['Task'], describe },
      );
      const people = await peopleOfAReplay(read);
      expect(namesOf(people)).toEqual([`Tenant__c ${id('a0T', 1)} Ottoline`]);
      // No visit is asked for, and whose the other id is nothing says.
      expect(query.mock.calls.some(([soql]) => soql.includes('Visit__c'))).toBe(false);
      expect(people.notRead).toEqual([]);
    });
  });

  it('counts those past the most it names', async () => {
    const cases = [1, 2, 3].map((n) => ({ Id: id('500', n), ContactId: id('003', n) }));
    const { read } = reading({ Case: cases, Contact: [1, 2, 3].map((n) => person('003', n)) });
    const people = await peopleOfAReplay(read, 2);
    expect(namesOf(people)).toHaveLength(2);
    expect(people.notRead).toEqual([{ object: 'Contact', people: 1 }]);
  });
});
