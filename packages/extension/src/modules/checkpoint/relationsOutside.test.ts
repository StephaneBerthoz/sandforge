import { describe, expect, it } from 'vitest';

import type { CheckpointDescribe } from './checkpointFields.js';
import type { CompositeReader, OrgRow } from './compositeQueries.js';
import {
  deletedOutsideOf,
  outsideRelationsIn,
  relationsOutside,
  type RelationsOutsideInput,
} from './relationsOutside.js';

const RELATION = 'AccountContactRelation';
const account = (n: number): string => `001${String(n).padStart(12, '0')}AAA`;
const contact = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const relation = (n: number): string => `07k${String(n).padStart(12, '0')}AAA`;
const key = (id: string): string => id.slice(0, 15);

const MADE = '2027-01-10T09:00:00.000+0000';
const from = Date.parse('2027-01-10T08:00:00Z');
const by = Date.parse('2027-01-10T10:00:00Z');

/** An org that answers each statement with the rows its object holds, or the words it refuses it with. */
function readerOf(rows: Record<string, OrgRow[] | string>): {
  reader: CompositeReader;
  statements: string[];
} {
  const statements: string[] = [];
  const lane = {
    query: (soql: string) => {
      statements.push(soql);
      const held = rows[/FROM (\w+)/.exec(soql)?.[1] ?? ''] ?? [];
      if (typeof held === 'string') return Promise.reject(new Error(held));
      const named = held.filter((row) =>
        [row.AccountId, row.ContactId].some((id) => soql.includes(`'${String(id)}'`)),
      );
      return Promise.resolve({ totalSize: named.length, done: true, records: named });
    },
    queryMore: () => Promise.reject(new Error('One page holds them all.')),
    close: () => undefined,
  };
  return {
    reader: { lane: () => lane, calls: () => statements.length } as unknown as CompositeReader,
    statements,
  };
}

const describedAccount = (children: string[]): CheckpointDescribe =>
  ({
    name: 'Account',
    fields: [],
    childRelationships: children.map((childSObject) => ({ childSObject, field: 'AccountId' })),
  }) as unknown as CheckpointDescribe;

async function* chunks(...ids: string[][]): AsyncGenerator<string[]> {
  for (const chunk of ids) yield await Promise.resolve(chunk);
}

const input = (over: Partial<RelationsOutsideInput>): RelationsOutsideInput => ({
  reader: readerOf({}).reader,
  access: { unseenOf: () => Promise.resolve([]) },
  objects: [{ objectApiName: 'Account' }],
  account: describedAccount(['Contact', RELATION]),
  accounts: chunks([account(1)]),
  goesAlong: { createdFrom: from, changedBy: by },
  ...over,
});

const made = (n: number, under: number, dates: Partial<OrgRow> = {}): OrgRow => ({
  Id: contact(n),
  AccountId: account(under),
  CreatedDate: MADE,
  LastModifiedDate: MADE,
  ...dates,
});
const tie = (n: number, of: number, to: number): OrgRow => ({
  Id: relation(n),
  ContactId: contact(of),
  AccountId: account(to),
});

describe('relationsOutside', () => {
  it('reads the relations to other accounts of the contacts under the accounts deleted, each with the account its contact goes with', async () => {
    const { reader, statements } = readerOf({
      Contact: [made(1, 1), made(2, 2)],
      [RELATION]: [tie(1, 1, 9), tie(2, 2, 1)],
    });

    const read = await relationsOutside(
      input({ reader, accounts: chunks([account(1)], [account(2)]) }),
    );

    expect(read).toEqual([
      { id: relation(1), contact: key(contact(1)), account: key(account(9)), own: key(account(1)) },
      { id: relation(2), contact: key(contact(2)), account: key(account(1)), own: key(account(2)) },
    ]);
    expect(statements.filter((soql) => soql.includes(RELATION))).toEqual([
      expect.stringContaining('IsDirect = false'),
      expect.stringContaining('IsDirect = false'),
    ]);
  });

  it('leaves out every relation of an account that stays for a contact older than the checkpoint, or changed as the org was read', async () => {
    for (const dates of [
      { CreatedDate: '2027-01-09T09:00:00.000+0000' },
      { LastModifiedDate: '2027-01-10T10:00:01.000+0000' },
    ]) {
      const { reader } = readerOf({
        Contact: [made(1, 1), made(2, 1, dates), made(3, 2)],
        [RELATION]: [tie(1, 1, 9), tie(3, 3, 9)],
      });

      const read = await relationsOutside(
        input({ reader, accounts: chunks([account(1), account(2)]) }),
      );

      expect(read.map(({ id }) => id)).toEqual([relation(3)]);
    }
  });

  it('reads nothing when the checkpoint holds the contacts and their relations, nor in an org that keeps none', async () => {
    const { reader, statements } = readerOf({ Contact: [made(1, 1)] });

    expect(
      await relationsOutside(
        input({
          reader,
          objects: ['Account', 'Contact', RELATION].map((objectApiName) => ({ objectApiName })),
        }),
      ),
    ).toEqual([]);
    expect(
      await relationsOutside(input({ reader, account: describedAccount(['Contact']) })),
    ).toEqual([]);
    expect(statements).toEqual([]);
  });

  it('names no account of a contact the checkpoint holds, whose own changes tell whether it goes', async () => {
    const { reader } = readerOf({
      Contact: [made(1, 1, { CreatedDate: '2027-01-09T09:00:00.000+0000' })],
      [RELATION]: [tie(1, 1, 9)],
    });

    const read = await relationsOutside(
      input({
        reader,
        objects: [{ objectApiName: 'Account' }, { objectApiName: 'Contact' }],
      }),
    );

    expect(read).toEqual([{ id: relation(1), contact: key(contact(1)), account: key(account(9)) }]);
  });

  it('reads too, of a checkpoint that holds the contacts, the relations of contacts under other accounts to those deleted, each once', async () => {
    const { reader, statements } = readerOf({
      Contact: [made(1, 1)],
      [RELATION]: [tie(1, 1, 9), tie(2, 5, 1), tie(3, 1, 1)],
    });

    const read = await relationsOutside(
      input({
        reader,
        objects: [{ objectApiName: 'Account' }, { objectApiName: 'Contact' }],
      }),
    );

    expect(read).toEqual([
      { id: relation(1), contact: key(contact(1)), account: key(account(9)) },
      { id: relation(2), contact: key(contact(5)), account: key(account(1)) },
      { id: relation(3), contact: key(contact(1)), account: key(account(1)) },
    ]);
    expect(statements.at(-1)).toContain(`AccountId IN ('${account(1)}') AND IsDirect = false`);
  });

  it('fails when the org gives no relation, but of an object the user is not proven to see whole', async () => {
    const { reader } = readerOf({
      Contact: [made(1, 1)],
      [RELATION]: 'INVALID_TYPE: not supported',
    });

    await expect(relationsOutside(input({ reader }))).rejects.toThrow(
      /relations .* could not be read \(AccountContactRelation\): .*not supported/,
    );
    expect(
      await relationsOutside(
        input({ reader, access: { unseenOf: () => Promise.resolve([RELATION]) } }),
      ),
    ).toEqual([]);
  });
});

describe('outsideRelationsIn', () => {
  it('gives back the relations a preview’s folder holds, and skips a line that is none', async () => {
    const lines = async function* (): AsyncGenerator<OrgRow> {
      yield await Promise.resolve({ Id: relation(1), contact: 'c', account: 'a', own: 'o' });
      yield { Id: relation(2), contact: 'c', account: 'a' };
      yield { Id: relation(3) };
    };

    expect(await outsideRelationsIn(lines())).toEqual([
      { id: relation(1), contact: 'c', account: 'a', own: 'o' },
      { id: relation(2), contact: 'c', account: 'a' },
    ]);
  });
});

describe('deletedOutsideOf', () => {
  it('names the relations no object of the diff tells, and none the checkpoint holds', () => {
    const undoCannot = [
      { objectApiName: RELATION, count: 2, reason: 'deletedBeforeParent' as const },
    ];

    expect(deletedOutsideOf({ objects: [], undoCannot })).toEqual([
      { objectApiName: RELATION, count: 2 },
    ]);
    expect(
      deletedOutsideOf({ objects: [{ objectApiName: RELATION }] as never, undoCannot }),
    ).toEqual([]);
    expect(deletedOutsideOf({ objects: [] })).toEqual([]);
  });
});
