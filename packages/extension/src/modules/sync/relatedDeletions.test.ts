import { describe, it, expect } from 'vitest';
import { RelatedDeletions } from './relatedDeletions.js';
import type { SearchedObject } from './relatedRecords.js';

type Row = Record<string, unknown>;

const SINCE = '2026-10-13T09:00:00Z';
const ACCOUNT = (n: number) => `001SR000000000${n}AAA`;
const CONTACT = (n: number) => `003SR000000000${n}AAA`;
const CASE = (n: number) => `500SR000000000${n}AAA`;
const keys = (...ids: string[]) => new Set(ids.map((id) => id.slice(0, 15)));

/** An object as the search left it: nothing found of it unless said. */
const object = (name: string, extra: Partial<SearchedObject> = {}): SearchedObject => ({
  name,
  related: true,
  lookups: [],
  above: new Set(),
  named: new Set(),
  records: 0,
  cut: false,
  keepsDeleted: true,
  ...extra,
});
const at = (field: string, ...referenceTo: string[]) => ({ field, referenceTo });

/** The accounts of one industry, with the first found; their contacts, and the cases of both. */
const accounts = object('Account', {
  related: false,
  where: "Industry = 'Energy'",
  lookups: [at('ParentId', 'Account')],
  above: keys(ACCOUNT(1)),
});
const contacts = object('Contact', { lookups: [at('AccountId', 'Account')] });
const cases = object('Case', {
  lookups: [at('AccountId', 'Account'), at('ContactId', 'Contact')],
});

/** The deletions over a recycle bin, and what was asked of it. */
function over(
  searched: SearchedObject[],
  bin: Readonly<Record<string, Row[]>> = {},
  { truncated = false, raisable = true }: { truncated?: boolean; raisable?: boolean } = {},
) {
  const asked: Array<[string, readonly string[], string]> = [];
  const deletions = new RelatedDeletions({ searched, raisable }, async (name, fields, where) => {
    asked.push([name, fields, where]);
    return { records: bin[name] ?? [], truncated };
  });
  const among = async (name: string, rows: Row[], copied: string[] = [], since = SINCE) =>
    (await deletions.among(name, rows, since, (id) => copied.includes(id))).map((row) => row.Id);
  return { deletions, asked, among };
}

describe('RelatedDeletions', () => {
  it('names the lookups the deleted rows are read with, none of an object not searched', () => {
    const { deletions } = over([accounts, cases]);

    expect(deletions.fieldsOf('Case')).toEqual(['AccountId', 'ContactId']);
    expect(deletions.fieldsOf('Group')).toEqual([]);
  });

  it('takes a deleted record that names one the run reads, asking the recycle bin nothing more', async () => {
    const { among, asked } = over([accounts, contacts]);

    expect(await among('Contact', [{ Id: CONTACT(1), AccountId: ACCOUNT(1) }])).toEqual([
      CONTACT(1),
    ]);
    expect(asked).toEqual([]);
  });

  it('leaves one under a record of another filter, or under none, unless an earlier run copied it', async () => {
    const { among } = over([accounts, contacts]);
    const rows = [
      { Id: CONTACT(2), AccountId: ACCOUNT(2) },
      { Id: CONTACT(3), AccountId: null },
      { Id: CONTACT(4), AccountId: ACCOUNT(2) },
    ];

    expect(await among('Contact', rows, [CONTACT(4)])).toEqual([CONTACT(4)]);
  });

  it('takes what was deleted with the records it hung from, down to the last, each read within its filter once', async () => {
    const { among, asked } = over([accounts, contacts, cases], {
      Account: [{ Id: ACCOUNT(5), ParentId: null }],
      Contact: [
        { Id: CONTACT(5), AccountId: ACCOUNT(5) },
        { Id: CONTACT(6), AccountId: ACCOUNT(6) },
      ],
    });
    const rows = [
      { Id: CASE(5), AccountId: null, ContactId: CONTACT(5) },
      { Id: CASE(6), AccountId: null, ContactId: CONTACT(6) },
    ];

    expect(await among('Case', rows)).toEqual([CASE(5)]);
    expect(asked).toEqual([
      ['Account', ['ParentId'], `SystemModstamp > ${SINCE} AND (Industry = 'Energy')`],
      ['Contact', ['AccountId'], `SystemModstamp > ${SINCE}`],
    ]);
    // A later point is within what was read; an earlier one is not.
    await among('Case', rows, [], '2026-10-14T09:00:00Z');
    expect(asked).toHaveLength(2);
    await among('Case', rows, [], '2026-10-12T09:00:00Z');
    expect(asked).toHaveLength(4);
  });

  it('takes a record the ones deleted with it named, and what that one hung from in turn', async () => {
    const people = object('Contact', { related: false, lookups: [at('AccountId', 'Account')] });
    const parents = object('Account', { lookups: [at('ParentId', 'Account')] });
    const { among } = over([people, parents], {
      Contact: [{ Id: CONTACT(5), AccountId: ACCOUNT(5) }],
    });

    expect(
      await among('Account', [
        { Id: ACCOUNT(5), ParentId: ACCOUNT(7) },
        { Id: ACCOUNT(6), ParentId: null },
        { Id: ACCOUNT(7), ParentId: null },
      ]),
    ).toEqual([ACCOUNT(5), ACCOUNT(7)]);
  });

  it('never goes down again from a record a run finds on the way up', async () => {
    // The account a contact of the filter names is copied; its other contacts are not.
    const parents = object('Account', { named: keys(ACCOUNT(1)), records: 1 });
    const { among } = over([object('Contact', { related: false }), parents, cases]);

    expect(await among('Account', [{ Id: ACCOUNT(1) }])).toEqual([ACCOUNT(1)]);
    expect(await among('Case', [{ Id: CASE(1), AccountId: ACCOUNT(1) }])).toEqual([]);
  });

  it('asks no deleted record of an object the source keeps none of', async () => {
    const hours = object('BusinessHours', { related: false, keepsDeleted: false });
    const { among, asked } = over([hours, accounts, contacts]);

    await among('Contact', [{ Id: CONTACT(2), AccountId: ACCOUNT(2) }]);

    expect(asked.map(([name]) => name)).toEqual(['Account']);
  });

  it('tells nothing of those left when a bound stopped a read, and says what lets a run tell', async () => {
    const rows = [
      { Id: CONTACT(1), AccountId: ACCOUNT(1) },
      { Id: CONTACT(2), AccountId: ACCOUNT(2) },
    ];
    const cut = over([{ ...accounts, cut: true }, contacts]);
    await expect(cut.among('Contact', rows)).rejects.toThrow(
      'whether 1 deleted Contact record(s) are related to those the run reads cannot be told, ' +
        'the Account records not having been read whole. Narrow the filter of Account, or raise ' +
        'the bound of the run (sandforge.sync.maxRecordsPerObject, --max-records-per-object on ' +
        'the command line; 50000 at most).',
    );
    // The bin's own bound is not one the user sets, and the most a run reads is not raised.
    for (const short of [
      over([accounts, contacts], {}, { truncated: true }),
      over([{ ...accounts, cut: true }, contacts], {}, { raisable: false }),
    ]) {
      await expect(short.among('Contact', rows)).rejects.toThrow(/filter of Account\.$/);
    }
    // One whose tie is told already asks nothing of the rest.
    expect(await cut.among('Contact', rows.slice(0, 1))).toEqual([CONTACT(1)]);
  });
});
