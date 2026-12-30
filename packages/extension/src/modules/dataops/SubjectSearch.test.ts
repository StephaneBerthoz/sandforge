import { describe, it, expect, vi } from 'vitest';
import type { SubjectSearchObjectResult } from '@sandforge/shared';

import { MAX_STATEMENT_URI_CHARS, uriLength } from '../../core/common/wideRead.js';
import { archivingOrg } from '../../test/archivingOrg.js';
import { VERSION_FILTER_REFUSAL } from '../../test/memoryKnowledgeOrg.js';
import { orgError } from '../../test/memoryRemovalOrg.js';
import { phoneLikePattern, phoneTail, searchSubject } from './SubjectSearch.js';

/** A contact describe with one email, two phones and its name. */
const contactDescribe = {
  name: 'Contact',
  label: 'Contact',
  queryable: true,
  fields: [
    { name: 'Id', label: 'Contact ID', type: 'id', filterable: true },
    { name: 'Name', label: 'Full Name', type: 'string', nameField: true, filterable: true },
    { name: 'Email', label: 'Email', type: 'email', filterable: true },
    { name: 'Phone', label: 'Business Phone', type: 'phone', filterable: true },
    { name: 'MobilePhone', label: 'Mobile', type: 'phone', filterable: true },
  ],
};

/** An object that holds nothing a person is found by. */
const productDescribe = {
  name: 'Product2',
  label: 'Product',
  queryable: true,
  fields: [{ name: 'ProductCode', label: 'Product Code', type: 'string', filterable: true }],
};

function org(records: unknown[], counted = records.length) {
  const query = vi.fn(async (soql: string) => {
    if (soql.startsWith('SELECT COUNT()')) return { totalSize: counted, records: [] };
    return { totalSize: records.length, records };
  });
  const describe = vi.fn(async (name: string) =>
    name === 'Product2' ? productDescribe : contactDescribe,
  );
  return { describe, query };
}

describe('searchSubject', () => {
  it('counts first, and reads nothing from an object that holds none of it', async () => {
    const conn = org([], 0);

    const [contact] = await searchSubject(conn, {
      objects: ['Contact'],
      identifiers: { email: 'jane@example.com' },
      limit: 200,
    });

    expect(conn.query).toHaveBeenCalledTimes(1);
    expect(conn.query.mock.calls[0][0]).toBe(
      "SELECT COUNT() FROM Contact WHERE Email = 'jane@example.com'",
    );
    expect(contact).toMatchObject({ status: 'searched', counted: 0, records: [] });
  });

  it('finds a person in the articles of an org that reads them by one status at a time', async () => {
    const held = [
      { Id: 'ka0000000000002AAA', Email: 'jane@example.com', PublishStatus: 'Online' },
      { Id: 'ka0000000000001AAA', Email: 'jane@example.com', PublishStatus: 'Draft' },
    ];
    const query = vi.fn(async (soql: string) => {
      const status = / WHERE PublishStatus = '(\w+)' AND \(Email = 'jane@example.com'\)/.exec(soql);
      if (!status) throw orgError(VERSION_FILTER_REFUSAL.errorCode, VERSION_FILTER_REFUSAL.message);
      const records = held.filter(({ PublishStatus }) => PublishStatus === status[1]);
      return soql.startsWith('SELECT COUNT()')
        ? { totalSize: records.length, records: [] }
        : { totalSize: records.length, records };
    });
    const describe = async () => ({ ...contactDescribe, name: 'Knowledge__kav', label: 'Article' });

    const [article] = await searchSubject(
      { describe, query },
      {
        objects: ['Knowledge__kav'],
        identifiers: { email: 'jane@example.com' },
        limit: 200,
      },
    );

    expect(article).toMatchObject({
      status: 'searched',
      counted: 2,
      records: [{ id: 'ka0000000000001AAA' }, { id: 'ka0000000000002AAA' }],
    });
  });

  it('finds the person in a task the org archived, and not in one of the recycle bin', async () => {
    const holding = { Subject: 'Call Jane', Reach_Email__c: 'jane@example.com' };
    const query = archivingOrg({
      Task: [
        { Id: '00T000000000001AAA', ...holding, IsArchived: true },
        { Id: '00T000000000002AAA', ...holding },
        { Id: '00T000000000003AAA', ...holding, IsArchived: true, IsDeleted: true },
      ],
    });
    const describe = async () => ({
      name: 'Task',
      label: 'Task',
      queryable: true,
      fields: [
        { name: 'Id', label: 'Activity ID', type: 'id', filterable: true },
        { name: 'Subject', label: 'Subject', type: 'combobox', nameField: true, filterable: true },
        { name: 'Reach_Email__c', label: 'Reach Email', type: 'email', filterable: true },
      ],
    });

    const [task] = await searchSubject(
      { describe, query },
      { objects: ['Task'], identifiers: { email: 'jane@example.com' }, limit: 200 },
    );

    expect(task).toMatchObject({
      status: 'searched',
      counted: 2,
      truncated: false,
      records: [{ id: '00T000000000001AAA' }, { id: '00T000000000002AAA' }],
    });
  });

  it('lists what it found, with the fields each record matched on', async () => {
    const conn = org([
      { Id: '003000000000001AAA', Name: 'Jane Doe', Email: 'JANE@example.com', Phone: null },
      { Id: '003000000000002AAA', Name: 'Jane Doe', Email: 'other@example.com', Phone: null },
    ]);

    const [contact] = (await searchSubject(conn, {
      objects: ['Contact'],
      identifiers: { email: 'jane@example.com', name: 'jane doe' },
      limit: 200,
    })) as SubjectSearchObjectResult[];

    expect(conn.query.mock.calls[1][0]).toBe(
      "SELECT Id, Name, Email FROM Contact WHERE Email = 'jane@example.com' OR Name = 'jane doe' " +
        'ORDER BY Id LIMIT 200',
    );
    expect(contact.records).toEqual([
      { id: '003000000000001AAA', name: 'Jane Doe', matchedBy: ['Email', 'Name'] },
      { id: '003000000000002AAA', name: 'Jane Doe', matchedBy: ['Name'] },
    ]);
    expect(contact.searched.map((s) => `${s.fieldApiName}:${s.kind}`)).toEqual([
      'Email:email',
      'Name:name',
    ]);
  });

  it('finds a number however it was typed, and leaves out what only holds its digits apart', async () => {
    const conn = org([
      { Id: '003000000000001AAA', Name: 'A', Phone: '+33 1 23 45 67 89', MobilePhone: null },
      { Id: '003000000000002AAA', Name: 'B', Phone: null, MobilePhone: '01.23.45.67.89' },
      // Every digit, in order, with others between: what the pattern lets through.
      { Id: '003000000000003AAA', Name: 'C', Phone: '2 0 3 4 5 6 7 8 9 9', MobilePhone: null },
    ]);

    const [contact] = (await searchSubject(conn, {
      objects: ['Contact'],
      identifiers: { phone: '0123456789' },
      limit: 200,
    })) as SubjectSearchObjectResult[];

    const [, asked] = conn.query.mock.calls[0][0].split(' WHERE ');
    expect(asked.split(' OR ')).toEqual(
      ['Phone', 'MobilePhone'].flatMap((field) =>
        ['23456789', '٢٣٤٥٦٧٨٩', '۲۳۴۵۶۷۸۹', '२३४५६७८९', '２３４５６７８９'].map(
          (digits) => `${field} LIKE '%${[...digits].join('%')}%'`,
        ),
      ),
    );
    expect(contact.counted).toBe(3);
    expect(contact.records.map((r) => r.id)).toEqual(['003000000000001AAA', '003000000000002AAA']);
  });

  it('finds a number typed in the digits of another script, whichever of the two is', async () => {
    const rows = [
      { Id: '003000000000001AAA', Name: 'A', Phone: '٠١ ٢٣ ٤٥ ٦٧ ٨٩', MobilePhone: null },
      { Id: '003000000000002AAA', Name: 'B', Phone: null, MobilePhone: '01.23.45.67.89' },
      { Id: '003000000000003AAA', Name: 'C', Phone: '٠١ ٢٣ ٤٥ ٦٧ ٨٠', MobilePhone: null },
    ];
    for (const phone of ['0123456789', '٠١٢٣٤٥٦٧٨٩']) {
      const [contact] = (await searchSubject(org(rows), {
        objects: ['Contact'],
        identifiers: { phone },
        limit: 200,
      })) as SubjectSearchObjectResult[];

      expect(contact.records.map((r) => r.id)).toEqual([
        '003000000000001AAA',
        '003000000000002AAA',
      ]);
    }
  });

  describe('on an object of forty phone fields', () => {
    const PHONES = Array.from({ length: 40 }, (_, i) => `Extension_Line_${i + 1}__c`);
    const wide = {
      ...contactDescribe,
      fields: [
        ...contactDescribe.fields.slice(0, 3),
        ...PHONES.map((name) => ({ name, label: name, type: 'phone', filterable: true })),
      ],
    };

    /** The org of `rows`: a statement past the longest URI it takes is refused, as Salesforce refuses one. */
    function wideOrg(rows: Array<Record<string, unknown>>) {
      const query = vi.fn(async (soql: string) => {
        if (uriLength(soql) > MAX_STATEMENT_URI_CHARS) {
          throw orgError('ERROR_HTTP_431', 'Request Header Fields Too Large');
        }
        const after = / AND Id > '(\w+)'/.exec(soql)?.[1];
        const asked = [...soql.matchAll(/(\w+) LIKE '%([^']+)%'/g)].map(
          ([, field, digits]) => [field, new RegExp(digits.split('%').join('.*'))] as const,
        );
        const found = rows
          .filter((row) => asked.some(([field, digits]) => digits.test(String(row[field] ?? ''))))
          .filter((row) => after === undefined || String(row.Id) > after)
          .sort((a, b) => (String(a.Id) < String(b.Id) ? -1 : 1));
        if (soql.startsWith('SELECT COUNT()')) return { totalSize: found.length, records: [] };
        const columns = /^SELECT (.+?) FROM /.exec(soql)?.[1].split(', ') ?? [];
        const records = found
          .slice(0, Number(/ LIMIT (\d+)$/.exec(soql)?.[1]))
          .map((row) => Object.fromEntries(columns.map((column) => [column, row[column] ?? null])));
        return { totalSize: records.length, records };
      });
      return { query, describe: async () => wide };
    }

    const idOf = (n: number) => `003${String(n).padStart(12, '0')}AAA`;
    const first = PHONES[0];
    const last = PHONES[39];

    it('finds the person in statements the org takes, and counts them once', async () => {
      const conn = wideOrg([
        { Id: idOf(3), Name: 'Jane Doe', [first]: '+33 6 12 34 56 78', [last]: '06.12.34.56.78' },
        { Id: idOf(1), Name: 'Jane Doe', [last]: '0612345678' },
        { Id: idOf(2), Name: 'Someone Else', [first]: '01 99 99 99 99' },
      ]);

      const [contact] = await searchSubject(conn, {
        objects: ['Contact'],
        identifiers: { phone: '06 12 34 56 78' },
        limit: 200,
      });

      expect(contact).toMatchObject({
        status: 'searched',
        counted: 2,
        truncated: false,
        records: [
          { id: idOf(1), name: 'Jane Doe', matchedBy: [last] },
          { id: idOf(3), name: 'Jane Doe', matchedBy: [first, last] },
        ],
      });
      expect(contact).toHaveProperty('searched.length', 40);
      const asked = conn.query.mock.calls.map(([soql]) => soql);
      expect(Math.max(...asked.map(uriLength))).toBeLessThanOrEqual(MAX_STATEMENT_URI_CHARS);
    });

    it('counts each record once past the records it lists, and lists the first of them all', async () => {
      const people = Array.from({ length: 4500 }, (_, i) => ({
        Id: idOf(i + 1),
        Name: `Person ${i + 1}`,
        // Two in three in the first field, two in three in the last, one in three in both.
        ...(i % 3 === 2 ? {} : { [first]: '0612345678' }),
        ...(i % 3 === 0 ? {} : { [last]: '0612345678' }),
      }));
      const conn = wideOrg(people);

      const [contact] = await searchSubject(conn, {
        objects: ['Contact'],
        identifiers: { phone: '0612345678' },
        limit: 4,
      });

      expect(contact).toMatchObject({
        counted: 4500,
        truncated: true,
        records: [
          { id: idOf(1), matchedBy: [first] },
          { id: idOf(2), matchedBy: [first, last] },
          { id: idOf(3), matchedBy: [last] },
          { id: idOf(4), matchedBy: [first] },
        ],
      });
    });
  });

  it('writes a quote in a name so the query stays one condition', async () => {
    const conn = org([], 0);

    await searchSubject(conn, {
      objects: ['Contact'],
      identifiers: { name: "Jane O'Hara' OR Name != '" },
      limit: 200,
    });

    expect(conn.query.mock.calls[0][0]).toBe(
      "SELECT COUNT() FROM Contact WHERE Name = 'Jane O\\'Hara\\' OR Name != \\''",
    );
  });

  it('says when more records matched than it lists', async () => {
    const conn = org([{ Id: '003000000000001AAA', Name: 'A', Email: 'jane@example.com' }], 350);

    const [contact] = (await searchSubject(conn, {
      objects: ['Contact'],
      identifiers: { email: 'jane@example.com' },
      limit: 1,
    })) as SubjectSearchObjectResult[];

    expect(contact).toMatchObject({ counted: 350, truncated: true });
  });

  it('skips an object that has no field to look in for what it was given', async () => {
    const conn = org([]);

    const [product] = await searchSubject(conn, {
      objects: ['Product2'],
      identifiers: { email: 'jane@example.com' },
      limit: 200,
    });

    expect(product).toEqual({ status: 'skipped', objectApiName: 'Product2', label: 'Product' });
    expect(conn.query).not.toHaveBeenCalled();
  });

  it('fails one object the org refuses, and searches the others', async () => {
    const conn = org([], 0);
    conn.describe.mockImplementationOnce(async () => {
      throw new Error('INVALID_TYPE: sObject type is not supported.');
    });

    const results = await searchSubject(conn, {
      objects: ['Nope__c', 'Contact'],
      identifiers: { email: 'jane@example.com' },
      limit: 200,
    });

    expect(results.map((r) => r.status)).toEqual(['failed', 'searched']);
  });

  it('takes what was searched for out of a refusal that quotes the query', async () => {
    const conn = org([]);
    conn.query.mockImplementationOnce(async () => {
      throw new Error(
        "INVALID_FIELD: FROM Contact WHERE Email = 'Jane@Example.com' ^ ERROR at Row:1:Column:30",
      );
    });

    const [contact] = await searchSubject(conn, {
      objects: ['Contact'],
      identifiers: { email: 'jane@example.com' },
      limit: 200,
    });

    expect(contact).toMatchObject({ status: 'failed' });
    expect(JSON.stringify(contact)).not.toMatch(/jane@example\.com/i);
  });

  it('compares the last digits of a number, with anything between them', () => {
    expect(phoneTail('+33 (0)1 23 45 67 89')).toBe('23456789');
    expect(phoneTail('123-4567')).toBe('1234567');
    expect(phoneLikePattern('123')).toBe('%1%2%3%');
  });
});
