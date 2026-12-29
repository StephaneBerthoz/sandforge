import { describe, it, expect, vi } from 'vitest';
import {
  INSERTED_OR_UPDATED,
  updatedNote,
  upsertKeyAtTheRead,
  wouldBeWritten,
  wouldBeWrittenAtTheRead,
  wouldBeWrittenRows,
} from './upsertWords.js';

const UPSERTS = { upserts: true };
const FIELDS = [
  { name: 'Id', createable: false },
  { name: 'LastName', createable: true },
  { name: 'Ext__c', createable: true, externalId: true },
  { name: 'Alt__c', createable: true, externalId: true },
];
const CREATABLE = new Set(['LastName', 'Ext__c', 'Alt__c']);

describe('wouldBeWritten', () => {
  it('says rows an upsert matches by a key would be upserted on it, inserted or updated, and other rows inserted', () => {
    expect(wouldBeWritten('Ext__c')).toBe(
      'would be upserted on Ext__c (inserted, or updated where the target holds the value)',
    );
    expect(wouldBeWritten(undefined)).toBe('would be inserted');
    expect(wouldBeWritten([])).toBe('would be inserted');
    expect(INSERTED_OR_UPDATED).toBe('(inserted, or updated where the target holds the value)');
  });

  it('names each key the pages of an object would match by, once', () => {
    expect(wouldBeWritten(new Set(['Ext__c']))).toBe(wouldBeWritten('Ext__c'));
    expect(wouldBeWritten(['Ext__c', 'Alt__c', 'Ext__c'])).toBe(
      `would be upserted on Ext__c or Alt__c ${INSERTED_OR_UPDATED}`,
    );
  });
});

describe('updatedNote', () => {
  it('counts the rows written over and says which values their records keep, and nothing of none', () => {
    expect(updatedNote(3)).toBe(
      ', 3 updated through their external id (a field empty in the source, or that only an ' +
        "insert sets, keeps the target's value)",
    );
    expect(updatedNote(0)).toBe('');
  });
});

describe('upsertKeyAtTheRead', () => {
  it('picks, as the writer does, the first external id by name whose value every row holds, none twice', () => {
    const rows = [
      { Ext__c: 'a', Alt__c: 'x' },
      { Ext__c: 'b', Alt__c: 'y' },
    ];
    expect(upsertKeyAtTheRead(UPSERTS, FIELDS, CREATABLE, rows)).toBe('Alt__c');
    expect(
      upsertKeyAtTheRead(UPSERTS, FIELDS, CREATABLE, [
        { Ext__c: 'a', Alt__c: 'x' },
        { Ext__c: 'b', Alt__c: 'x' },
      ]),
    ).toBe('Ext__c');
  });

  it('gives no key when a value is missing or repeated on every candidate, so the rows are inserted', () => {
    expect(
      upsertKeyAtTheRead(UPSERTS, FIELDS, CREATABLE, [
        { Ext__c: 'a', Alt__c: '' },
        { Ext__c: 'a', Alt__c: 'y' },
      ]),
    ).toBeUndefined();
  });

  it('gives none of a run that does not upsert, of no row, nor by a field the run cannot set or renames', () => {
    const rows = [{ Ext__c: 'a', Alt__c: 'x' }];
    expect(upsertKeyAtTheRead({ upserts: false }, FIELDS, CREATABLE, rows)).toBeUndefined();
    expect(upsertKeyAtTheRead(UPSERTS, FIELDS, CREATABLE, [])).toBeUndefined();
    expect(upsertKeyAtTheRead(UPSERTS, FIELDS, new Set(['Ext__c']), rows)).toBe('Ext__c');
    expect(
      upsertKeyAtTheRead(
        { upserts: true, renamed: { Alt__c: 'Other__c' } },
        FIELDS,
        CREATABLE,
        rows,
      ),
    ).toBe('Ext__c');
  });

  it.each([
    [
      'swapped, each by the value the other holds',
      { Alt__c: 'Ext__c', Ext__c: 'Alt__c' },
      'Alt__c',
    ],
    ['put under another, by the value it holds', { Alt__c: 'Ext__c' }, undefined],
    ['put under by a field that is none', { Text__c: 'Alt__c' }, 'Alt__c'],
    [
      'put under by two fields, by the last read that holds one',
      { Text__c: 'Alt__c', Other__c: 'Alt__c' },
      'Alt__c',
    ],
  ] as Array<[string, Record<string, string>, string | undefined]>)(
    'judges a key on the values the rows go with under its name: one %s',
    (_case, renamed, key) => {
      // Alt__c repeats a value and Ext__c does not; the text is unique, as the writer finds them.
      const rows = [
        { Ext__c: 'a', Alt__c: 'x', Text__c: '1', Other__c: null },
        { Ext__c: 'b', Alt__c: 'x', Text__c: '2', Other__c: '3' },
      ];
      const fields = [...FIELDS, { name: 'Text__c' }, { name: 'Other__c' }];
      expect(upsertKeyAtTheRead({ upserts: true, renamed }, fields, CREATABLE, rows)).toBe(key);
    },
  );

  it.each([
    ['as read', undefined],
    ['where a field is mapped onto one of them', { Alt__c: 'Ext__c' }],
  ] as Array<[string, Record<string, string> | undefined]>)(
    'takes a text key before a number whose name comes first, as the writer does, %s',
    (_case, renamed) => {
      const fields = [
        { name: 'A_Number__c', type: 'double', createable: true, externalId: true },
        ...FIELDS,
      ];
      const creatable = new Set([...CREATABLE, 'A_Number__c']);
      const rows = [
        { A_Number__c: 1, Ext__c: 'a', Alt__c: 'x' },
        { A_Number__c: 2, Ext__c: 'a', Alt__c: 'y' },
      ];
      expect(upsertKeyAtTheRead({ upserts: true, renamed }, fields, creatable, rows)).toBe(
        renamed ? 'Ext__c' : 'Alt__c',
      );
    },
  );

  it('takes a key the run anonymizes after every other, and as read when it alone matches the rows', () => {
    const personal = new Set(['Alt__c']);
    const run = { ...UPSERTS, personal };
    const rows = [
      { Ext__c: 'a', Alt__c: 'x' },
      { Ext__c: 'b', Alt__c: 'y' },
    ];
    // By name alone, Alt__c came first.
    expect(upsertKeyAtTheRead(run, FIELDS, CREATABLE, rows)).toBe('Ext__c');
    const repeated = rows.map((row) => ({ ...row, Ext__c: 'a' }));
    expect(upsertKeyAtTheRead(run, FIELDS, CREATABLE, repeated)).toBe('Alt__c');
    // Its value goes under another name, anonymized: no key under either.
    const renamed = { Alt__c: 'Ext__c' };
    expect(upsertKeyAtTheRead({ ...run, renamed }, FIELDS, CREATABLE, rows)).toBeUndefined();
    // Cut by the user, a personal key is none, whatever its values.
    const cut = new Set(['Alt__c']);
    expect(upsertKeyAtTheRead({ ...run, cut }, FIELDS, CREATABLE, repeated)).toBeUndefined();
  });

  it('takes no key a value of which the run cuts to the length of the target', () => {
    const rows = [
      { Ext__c: 'a', Alt__c: 'four' },
      { Ext__c: 'b', Alt__c: 'fives' },
    ];
    const cutTo = (length: number) =>
      upsertKeyAtTheRead(
        { ...UPSERTS, cut: new Set(['Alt__c']), lengths: new Map([['Alt__c', length]]) },
        FIELDS,
        CREATABLE,
        rows,
      );
    expect(cutTo(4)).toBe('Ext__c');
    expect(cutTo(5)).toBe('Alt__c');
    // Not one the user has cut: sent whole, for the target to judge.
    const lengths = new Map([['Alt__c', 4]]);
    expect(upsertKeyAtTheRead({ ...UPSERTS, lengths }, FIELDS, CREATABLE, rows)).toBe('Alt__c');
  });

  it('takes nothing of a field left out of the run, whatever it is renamed to', () => {
    const rows = [{ Ext__c: 'a', Alt__c: null }];
    const run = { upserts: true, renamed: { Alt__c: 'Ext__c' }, excluded: ['Alt__c'] };
    expect(upsertKeyAtTheRead(run, FIELDS, CREATABLE, rows)).toBe('Ext__c');
  });
});

describe('wouldBeWrittenAtTheRead', () => {
  const run = (upsertMode: 'auto' | 'off', preread = new Map()) => ({
    targetOrgId: 'TGT',
    anonymize: null,
    config: {
      upsertMode,
      fieldMappings: {},
      fieldExclusions: {},
      decisions: { truncatedFieldsOf: () => new Set<string>() },
    },
    preread,
  });
  /** A writer that upserts into a target that describes `fields`, or will not say them. */
  const writer = (
    fields: readonly { name: string; createable: boolean }[] | 'unread' = FIELDS,
  ) => ({
    upsertRecords: () => undefined,
    describeFields: vi.fn(async () => {
      if (fields === 'unread') throw new Error('INVALID_SESSION_ID');
      return fields;
    }),
  });

  it('says the rows read would be upserted only of a run that upserts with a writer that can', async () => {
    const rows = [{ Ext__c: 'a' }];
    const said = (mode: 'auto' | 'off', by: Parameters<typeof wouldBeWrittenAtTheRead>[1]) =>
      wouldBeWrittenAtTheRead(run(mode), by, 'Contact', FIELDS, CREATABLE, rows);
    const inserts = { describeFields: writer().describeFields };

    expect(await said('auto', writer())).toBe(wouldBeWritten('Ext__c'));
    expect(await said('auto', inserts)).toBe('would be inserted');
    expect(await said('off', inserts)).toBe('would be inserted');
    expect(inserts.describeFields).not.toHaveBeenCalled();
  });

  it('names no key the target does not let the run set, and the source’s when the target will not say', async () => {
    const rows = [{ Ext__c: 'a', Alt__c: 'x' }];
    const said = (by: ReturnType<typeof writer>) =>
      wouldBeWrittenAtTheRead(run('auto'), by, 'Contact', FIELDS, CREATABLE, rows);
    const closed = FIELDS.map((f) => (f.name === 'Alt__c' ? { ...f, createable: false } : f));

    expect(await said(writer())).toBe(wouldBeWritten('Alt__c'));
    expect(await said(writer(closed))).toBe(wouldBeWritten('Ext__c'));
    expect(await said(writer([]))).toBe('would be inserted');
    expect(await said(writer('unread'))).toBe(wouldBeWritten('Alt__c'));
  });

  it('picks the key on every row read of the object, those read before with them', async () => {
    // Read again, a contact whose key repeats one read before: the write
    // picks its key on all of them, and upserts by another.
    const before = new Map([
      [
        'Contact',
        {
          records: [
            { Ext__c: 'a', Alt__c: 'x' },
            { Ext__c: 'b', Alt__c: 'x' },
          ],
        },
      ],
    ]);
    expect(
      await wouldBeWrittenAtTheRead(run('auto', before), writer(), 'Contact', FIELDS, CREATABLE, [
        { Ext__c: 'b', Alt__c: 'x' },
      ]),
    ).toBe(wouldBeWritten('Ext__c'));
  });

  it('keeps for the last a key the write anonymizes, named by no node of its graph', async () => {
    const rows = [{ Ext__c: 'a', Alt__c: 'x' }];
    const anonymizing = (shown?: Record<string, ReadonlySet<string>>) => {
      const { config, ...rest } = run('auto');
      const anonymization = {
        fields: { Contact: ['LastName'] },
        ...(shown ? { shown } : {}),
        personalFieldsOf: () => ['LastName', 'Alt__c'],
      };
      return { ...rest, anonymize: {}, config: { ...config, anonymization } };
    };
    const said = (of: ReturnType<typeof anonymizing>) =>
      wouldBeWrittenAtTheRead(of, writer(), 'Contact', FIELDS, CREATABLE, rows);

    // The node named LastName alone: everything asked for, Alt__c is anonymized too.
    expect(await said(anonymizing({ Contact: new Set(['LastName']) }))).toBe(
      wouldBeWritten('Ext__c'),
    );
    // The mode standard takes the selection as it stands, and so does its dry run.
    expect(await said(anonymizing())).toBe(wouldBeWritten('Alt__c'));
  });
});

describe('wouldBeWrittenRows', () => {
  it('says upserted the rows of the pages that have a key, and inserted the others', () => {
    expect(wouldBeWrittenRows(3, new Map())).toBe('3 would be inserted');
    expect(wouldBeWrittenRows(3, new Map([['Ext__c', 0]]))).toBe('3 would be inserted');
    expect(wouldBeWrittenRows(3, new Map([['Ext__c', 3]]))).toBe(`3 ${wouldBeWritten('Ext__c')}`);
    expect(wouldBeWrittenRows(3, new Map([['Ext__c', 2]]))).toBe(
      `2 ${wouldBeWritten('Ext__c')}, 1 would be inserted`,
    );
    expect(
      wouldBeWrittenRows(
        4,
        new Map([
          ['Ext__c', 1],
          ['Alt__c', 1],
        ]),
      ),
    ).toBe(`2 ${wouldBeWritten(['Ext__c', 'Alt__c'])}, 2 would be inserted`);
  });
});

describe('upsertKeyAtTheRead, of a table read page by page', () => {
  it('takes the key judged on the whole table, never one unique on the page alone', () => {
    const page = [{ Ext__c: 'a', Alt__c: 'x' }];
    // Alt__c is unique on the page, not on the table.
    const table = { unique: new Set(['Ext__c']), sent: new Set<string>() };
    expect(upsertKeyAtTheRead(UPSERTS, FIELDS, CREATABLE, page, table)).toBe('Ext__c');
    expect(
      upsertKeyAtTheRead(UPSERTS, FIELDS, CREATABLE, page, {
        unique: new Set<string>(),
        sent: new Set<string>(),
      }),
    ).toBeUndefined();
  });
});
