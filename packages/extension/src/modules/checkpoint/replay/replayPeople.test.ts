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

  it('counts those past the most it names', async () => {
    const cases = [1, 2, 3].map((n) => ({ Id: id('500', n), ContactId: id('003', n) }));
    const { read } = reading({ Case: cases, Contact: [1, 2, 3].map((n) => person('003', n)) });
    const people = await peopleOfAReplay(read, 2);
    expect(namesOf(people)).toHaveLength(2);
    expect(people.notRead).toEqual([{ object: 'Contact', people: 1 }]);
  });
});
