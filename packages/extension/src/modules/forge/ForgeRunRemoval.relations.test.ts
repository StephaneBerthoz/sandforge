import { describe, expect, it, vi } from 'vitest';

import {
  MemoryRemovalOrg,
  relatedElsewhereWords,
  type MemoryChild,
  type MemoryRow,
} from '../../test/memoryRemovalOrg.js';
import { removeRunRecords, type RunRemovalOptions } from './ForgeRunRemoval.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * An org with Contacts to Multiple Accounts refuses the delete of an account
 * while one of its own contacts is related to another one (live, 27/12). The
 * removal of a run sends the run's contacts before their accounts, and each
 * takes its relations along; a contact it takes along with an account without
 * sending it held that account.
 */

const RELATION = 'AccountContactRelation';
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const [MADE, OLDER] = [id('001', 1), id('001', 2)];
const [OWN, ADDED] = [id('003', 1), id('003', 2)];
const COLLEAGUE = id('005', 2);

const BEFORE = '2026-12-01T08:00:00.000Z';
const DURING = '2026-12-02T10:02:00.000Z';
const SINCE = '2026-12-02T11:00:00.000Z';

/**
 * An account a run made with its contact, and a contact a colleague added to
 * it since; each contact related to an account older than the run.
 *
 * @param under - What else hangs from an account.
 */
function related(
  more: (org: MemoryRemovalOrg) => void = () => undefined,
  under: readonly MemoryChild[] = [],
): MemoryRemovalOrg {
  const org = new MemoryRemovalOrg(
    {
      Account: [
        { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
        { childSObject: RELATION, field: 'AccountId', cascadeDelete: true },
        ...under,
      ],
      Contact: [{ childSObject: RELATION, field: 'ContactId', cascadeDelete: true }],
    },
    { now: () => Date.parse('2026-12-03T09:00:00.000Z') },
  );
  const add = (object: string, row: MemoryRow, when: string, by?: string): void =>
    void org.add(
      object,
      { ...(by ? { CreatedById: by, LastModifiedById: by } : {}), ...row },
      when,
    );
  add('Account', { Id: OLDER, Name: 'Older' }, BEFORE);
  add('Account', { Id: MADE, Name: 'Made' }, DURING);
  add('Contact', { Id: OWN, LastName: 'Own', AccountId: MADE }, DURING);
  add(RELATION, relation(1, MADE, OWN, true), DURING);
  add(RELATION, relation(2, OLDER, OWN, false), DURING);
  add('Contact', { Id: ADDED, LastName: 'Added', AccountId: MADE }, SINCE, COLLEAGUE);
  add(RELATION, relation(3, MADE, ADDED, true), SINCE, COLLEAGUE);
  add(RELATION, relation(4, OLDER, ADDED, false), SINCE, COLLEAGUE);
  more(org);
  return org;
}

const relation = (n: number, account: string, contact: string, direct: boolean): MemoryRow => ({
  Id: id('07k', n),
  AccountId: account,
  ContactId: contact,
  IsDirect: direct,
});

const options = (more: Partial<RunRemovalOptions> = {}): RunRemovalOptions => ({
  runStartedAt: new Date('2026-12-02T10:00:00.000Z'),
  runEndedAt: new Date('2026-12-02T10:05:00.000Z'),
  includeChanged: false,
  ...more,
});

const PLAN = [
  { objectApiName: 'Contact', ids: [OWN] },
  { objectApiName: 'Account', ids: [MADE] },
];

describe('removing accounts whose contacts are related to other accounts', () => {
  it('keeps the account for the contact added since, unless what was added since goes too', async () => {
    const org = related();

    const outcome = await removeRunRecords(org, PLAN, options());

    expect(org.deletes.map(({ ids }) => ids)).toEqual([[OWN]]);
    expect(outcome.objects[1]).toMatchObject({ deleted: 0, keptDependents: 1 });
    expect(org.all(RELATION).map((row) => row.Id)).toContain(id('07k', 4));
  });

  /** What a removal says of the relations it deleted for accounts to go. */
  const deletedFirst = (count: number): string =>
    `${count} relation(s) of its contacts to other accounts were deleted first: Salesforce ` +
    'refuses an account while one is there, and never brings one back from the recycle bin.';

  it('deletes the relation to another account of a contact it takes along once the org refused the account for it, sending nothing for the run’s own contacts, whose relations went with them', async () => {
    const org = related();

    const outcome = await removeRunRecords(org, PLAN, options({ includeChanged: true }));

    expect(org.deletes.map(({ ids }) => ids)).toEqual([[OWN], [MADE], [id('07k', 4)], [MADE]]);
    expect(outcome.objects[1]).toMatchObject({ deleted: 1, refused: 0 });
    expect(outcome.objects[1].reasons).toEqual([
      deletedFirst(1),
      'Refused at first, sent again once the rest had gone: 1 deleted.',
    ]);
    expect(org.all('Account').map((row) => row.Id)).toEqual([OLDER]);
    expect(org.all('Contact')).toEqual([]);
    // Named once each, as what goes along with an account is.
    expect(outcome.objects[1].tookAlong).toEqual({
      count: 3,
      objects: expect.arrayContaining(['Contact', RELATION]),
    });
  });

  it('leaves to go with its account a relation to another account of the run, and deletes in a second try those of two accounts that wait for each other', async () => {
    const OTHER = id('001', 3);
    const THEIRS = id('003', 3);
    const plan = [
      { objectApiName: 'Contact', ids: [OWN] },
      { objectApiName: 'Account', ids: [MADE, OTHER] },
    ];
    const withOther = (org: MemoryRemovalOrg): void => {
      org.add('Account', { Id: OTHER, Name: 'Made too' }, DURING);
      org.add(RELATION, relation(5, OTHER, ADDED, false), SINCE);
    };
    const oneWay = related(withOther);
    const bothWays = related((org) => {
      withOther(org);
      org.add('Contact', { Id: THEIRS, LastName: 'Theirs', AccountId: OTHER }, SINCE);
      org.add(RELATION, relation(6, OTHER, THEIRS, true), SINCE);
      org.add(RELATION, relation(7, MADE, THEIRS, false), SINCE);
    });

    const one = await removeRunRecords(oneWay, plan, options({ includeChanged: true }));
    const both = await removeRunRecords(bothWays, plan, options({ includeChanged: true }));

    // The relation to the other account went with it: one alone was deleted.
    expect(oneWay.deletes.map(({ ids }) => ids)).toEqual([
      [OWN],
      [MADE, OTHER],
      [id('07k', 4)],
      [MADE],
    ]);
    expect(one.objects[1]).toMatchObject({ deleted: 2, refused: 0 });
    expect(one.objects[1].reasons[0]).toBe(deletedFirst(1));
    expect(bothWays.deletes.map(({ ids }) => ids)).toEqual([
      [OWN],
      [MADE, OTHER],
      [id('07k', 4)],
      [MADE, OTHER],
      [id('07k', 5), id('07k', 7)],
      [MADE, OTHER],
    ]);
    expect(both.objects[1]).toMatchObject({ deleted: 2, refused: 0 });
    // Counted over every round, not the last one's alone.
    expect(both.objects[1].reasons[0]).toBe(deletedFirst(3));
  });

  it('frees an account first sent once what held it had gone, and refused then for a relation', async () => {
    const CASE = id('500', 1);
    const org = related(
      (made) => {
        made.add('Case', { Id: CASE, AccountId: MADE }, DURING);
        made.refuse.set(CASE, 'Not yet.');
        made.beforeDelete = () => {
          // The case the org refused at its turn goes at its second try.
          if (made.deletes.length >= 2) made.refuse.delete(CASE);
        };
      },
      [{ childSObject: 'Case', field: 'AccountId', cascadeDelete: true }],
    );

    const outcome = await removeRunRecords(
      org,
      [{ objectApiName: 'Case', ids: [CASE] }, ...PLAN],
      options({ includeChanged: true }),
    );

    expect(org.deletes.map(({ ids }) => ids).slice(-3)).toEqual([[MADE], [id('07k', 4)], [MADE]]);
    expect(outcome.objects.at(-1)).toMatchObject({ deleted: 1, refused: 0, keptDependents: 0 });
  });

  it('leaves every relation of an account the org refuses for another reason', async () => {
    for (const reason of [
      'Not this one.',
      'Your attempt to delete Made could not be completed because some opportunities of this account were closed won.',
    ]) {
      const org = related((made) => {
        made.refuse.set(MADE, reason);
      });

      const outcome = await removeRunRecords(org, PLAN, options({ includeChanged: true }));

      expect(outcome.objects[1]).toMatchObject({ deleted: 0, refused: 1 });
      expect(outcome.objects[1].reasons.join(' ')).not.toContain('relation');
      expect(org.all(RELATION).map((row) => row.Id)).toContain(id('07k', 4));
      expect(org.deletes.filter(({ objectApiName }) => objectApiName === RELATION)).toEqual([]);
    }
  });

  it('names the relations it deleted of an account that stays all the same, to make again', async () => {
    const org = related((made) => {
      made.refuse.set(MADE, relatedElsewhereWords([{ Id: ADDED, LastName: 'Added' }]));
    });

    const outcome = await removeRunRecords(org, PLAN, options({ includeChanged: true }));

    expect(outcome.objects[1]).toMatchObject({ deleted: 0, refused: 1 });
    expect(outcome.objects[1].reasons.slice(0, 2)).toEqual([
      deletedFirst(1),
      `1 of them are of accounts that stay. Make them again in the org: contact ${ADDED} to ` +
        `account ${OLDER}.`,
    ]);
  });

  it('names them too when it is stopped before the account goes', async () => {
    const stop = new AbortController();
    const org = related();
    const destroy = org.destroy.bind(org);
    vi.spyOn(org, 'destroy').mockImplementation(async (objectApiName, ids) => {
      const answer = await destroy(objectApiName, ids);
      if (objectApiName === RELATION) stop.abort();
      return answer;
    });

    const outcome = await removeRunRecords(
      org,
      PLAN,
      options({ includeChanged: true, signal: stop.signal }),
    );

    expect(outcome.cancelled).toBe(true);
    expect(org.deletes.map(({ ids }) => ids)).toEqual([[OWN], [MADE], [id('07k', 4)]]);
    expect(outcome.objects[1].reasons).toContainEqual(
      expect.stringContaining(`Make them again in the org: contact ${ADDED} to account ${OLDER}.`),
    );
  });

  it('says why such a relation could not be deleted, or read, and the org’s words for the account it then refuses', async () => {
    const undeleted = related((made) => {
      made.refuse.set(id('07k', 4), 'No.');
    });
    const unread = related();
    const query = unread.query.bind(unread);
    vi.spyOn(unread, 'query').mockImplementation((soql: string) =>
      soql.includes(`FROM ${RELATION}`) && soql.includes('IsDirect')
        ? Promise.reject(new Error('REQUEST_TIMEOUT: Your request timed out.'))
        : query(soql),
    );

    for (const [org, said] of [
      [undeleted, 'could not be deleted: DELETE_FAILED: No.'],
      [unread, 'could not be read: REQUEST_TIMEOUT: Your request timed out.'],
    ] as const) {
      const outcome = await removeRunRecords(org, PLAN, options({ includeChanged: true }));

      expect(outcome.objects[1]).toMatchObject({ deleted: 0, refused: 1 });
      expect(outcome.objects[1].reasons).toEqual([
        `Relations of its contacts to other accounts ${said}`,
        'Refused at first, sent again once the rest had gone: 1 refused again.',
        expect.stringContaining('Remove the indirect relationships'),
      ]);
      expect(org.all(RELATION).map((row) => row.Id)).toContain(id('07k', 4));
    }
  });

  it('says in its preview the relations it may delete for good, those of contacts that go along to accounts that stay alone', async () => {
    const OTHER = id('001', 3);
    const org = related((made) => {
      made.add('Account', { Id: OTHER, Name: 'Made too' }, DURING);
      made.add(RELATION, relation(5, OTHER, ADDED, false), SINCE);
    });
    const plan = [
      { objectApiName: 'Contact', ids: [OWN] },
      { objectApiName: 'Account', ids: [MADE, OTHER] },
    ];
    const previewed = async (includeChanged: boolean) => {
      const outcome = await removeRunRecords(
        org,
        plan,
        options({ includeChanged, previewOnly: true, previewHeld: true }),
      );
      return outcome.preview?.objects.find((object) => object.objectApiName === 'Account')?.reasons;
    };

    expect(await previewed(true)).toEqual([
      '1 relation(s) to accounts that stay, of contacts that go with them: where Salesforce ' +
        'refuses an account for one, they are deleted first, and it never brings one back from ' +
        'the recycle bin.',
    ]);
    // Kept for the contact added since, the account loses none.
    expect(await previewed(false)).toEqual([]);
    expect(org.deletes).toEqual([]);
  });

  it('asks the org nothing about relations where an account’s describe lists none', async () => {
    const org = new MemoryRemovalOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
    });
    org.add('Account', { Id: MADE, Name: 'Made' }, DURING);
    org.add('Contact', { Id: ADDED, LastName: 'Added', AccountId: MADE }, SINCE);
    const query = vi.spyOn(org, 'query');

    const outcome = await removeRunRecords(
      org,
      [{ objectApiName: 'Account', ids: [MADE] }],
      options({ includeChanged: true }),
    );

    expect(outcome.objects[0]).toMatchObject({ deleted: 1 });
    expect(query.mock.calls.filter(([soql]) => soql.includes(RELATION))).toEqual([]);
  });

  it('deletes the others of an object first, then each round of those asked last in a call of its own', async () => {
    const org = new MemoryRemovalOrg({});
    const [third, fourth] = [id('001', 3), id('001', 4)];
    const accounts = [MADE, OLDER, third, fourth];
    for (const of of accounts) org.add('Account', { Id: of }, DURING);
    const progress: number[] = [];

    const outcome = await removeRunRecords(
      org,
      [{ objectApiName: 'Account', ids: accounts }],
      options({
        sentLast: new Map([
          [MADE.slice(0, 15), 2],
          [third.slice(0, 15), 1],
        ]),
        onProgress: (settled) => progress.push(settled),
      }),
    );

    expect(org.deletes.map(({ ids }) => ids)).toEqual([[OLDER, fourth], [third], [MADE]]);
    expect(outcome.objects[0]).toMatchObject({ planned: 4, deleted: 4 });
    expect(outcome.gone).toEqual(accounts);
    expect(progress.at(-1)).toBe(4);
  });
});
