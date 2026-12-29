import { describe, it, expect, vi } from 'vitest';
import { ORPHAN_FILL_THRESHOLD } from '@sandforge/shared';
import type { CleanupObjectScan } from '@sandforge/shared';

import { VERSION_FILTER_REFUSAL } from '../../test/memoryKnowledgeOrg.js';
import { orgError } from '../../test/memoryRemovalOrg.js';
import {
  isOrphanLookup,
  isReliedOn,
  resolveRecommendation,
  scanCleanup,
  soqlLiteral,
} from './CleanupScanner.js';
import type { DescribedField } from './DataQualityScanner.js';

/** A lookup a person fills, that may be empty. */
function lookup(
  name: string,
  referenceTo: string[],
  extra: Partial<DescribedField> = {},
): DescribedField {
  return {
    name,
    label: name,
    type: 'reference',
    createable: true,
    updateable: true,
    nillable: true,
    filterable: true,
    aggregatable: true,
    referenceTo,
    ...extra,
  };
}

/** Contacts: an account nearly all fill, a manager few fill, an owner, and an email to group by. */
const contactDescribe = {
  name: 'Contact',
  label: 'Contact',
  queryable: true,
  deletable: true,
  fields: [
    { name: 'Id', label: 'Contact ID', type: 'id', filterable: true },
    lookup('AccountId', ['Account'], { label: 'Account ID' }),
    lookup('ReportsToId', ['Contact'], { label: 'Reports To ID' }),
    lookup('OwnerId', ['User'], { label: 'Owner ID', nillable: false }),
    {
      name: 'Email',
      label: 'Email',
      type: 'email',
      createable: true,
      updateable: true,
      groupable: true,
      filterable: true,
    },
    { name: 'LastModifiedDate', label: 'Last Modified Date', type: 'datetime', filterable: true },
  ],
};

/**
 * 100 contacts: 95 under an account, 10 with a manager, each with an owner,
 * 60 with an email, 30 untouched for a year.
 */
function contactOrg() {
  const query = vi.fn(async (soql: string) => {
    if (soql === 'SELECT COUNT() FROM Contact') return { totalSize: 100, records: [] };
    if (soql === 'SELECT COUNT(AccountId), COUNT(ReportsToId), COUNT(OwnerId) FROM Contact') {
      return { totalSize: 1, records: [{ expr0: 95, expr1: 10, expr2: 100 }] };
    }
    if (soql === 'SELECT COUNT() FROM Contact WHERE Email != null') {
      return { totalSize: 60, records: [] };
    }
    if (soql.includes('GROUP BY Email')) {
      return { totalSize: 1, records: [{ k: 'shared@example.com', n: 3 }] };
    }
    if (soql.includes('LAST_N_DAYS:365')) return { totalSize: 30, records: [] };
    throw new Error(`unexpected query: ${soql}`);
  });
  return { describe: vi.fn(async () => contactDescribe), query };
}

/**
 * An event that invites two users, its copies made after it, and the row of a
 * series beside one of its occurrences, as rows of one subject: read through
 * the conditions a statement names.
 */
function calendarOrg() {
  const at = (minute: number): string => `2026-01-05T09:0${minute}:00.000+0000`;
  const row = (n: number, more: Record<string, unknown> = {}) => ({
    Id: `00U${String(n).padStart(12, '0')}AAA`,
    Subject: 'Visit',
    LastModifiedDate: at(n),
    IsChild: false,
    IsRecurrence: false,
    ...more,
  });
  const rows = [
    row(1),
    row(2, { IsRecurrence: true }),
    row(3),
    row(4, { IsChild: true }),
    row(5, { IsChild: true }),
  ];
  const query = vi.fn(async (soql: string) => {
    const kept = rows.filter(
      (one) =>
        (one.IsChild === false || !soql.includes('IsChild = false')) &&
        (one.IsRecurrence === false || !soql.includes('IsRecurrence = false')),
    );
    if (soql.includes('GROUP BY')) {
      return { totalSize: 1, records: [{ k: 'Visit', n: kept.length }] };
    }
    return { totalSize: kept.length, records: soql.includes('COUNT()') ? [] : kept };
  });
  const field = (name: string, type: string, extra: Partial<DescribedField> = {}) => ({
    name,
    label: name,
    type,
    filterable: true,
    ...extra,
  });
  const describe = vi.fn(async () => ({
    name: 'Event',
    label: 'Event',
    queryable: true,
    deletable: true,
    fields: [
      field('Id', 'id'),
      field('Subject', 'combobox', { createable: true, groupable: true, nameField: true }),
      field('IsChild', 'boolean'),
      field('IsRecurrence', 'boolean'),
      field('LastModifiedDate', 'datetime'),
    ],
  }));
  return { describe, query };
}

describe('a cleanup of events', () => {
  it('counts neither the copies in invitees’ calendars nor the row of a series among them', async () => {
    const { objects } = await scanCleanup(calendarOrg(), {
      orgId: 'org-1',
      objects: [{ objectApiName: 'Event' }],
      staleDays: 365,
    });

    expect(objects).toMatchObject([
      { totalRecords: 2, stale: { records: 2 }, duplicates: { groupCount: 1, recordCount: 2 } },
    ]);
  });

  it('never names an event as a duplicate of its own copies, nor the series that would take the one kept along', async () => {
    const { ids, total } = await resolveRecommendation(
      calendarOrg(),
      'Event',
      { kind: 'duplicates', keyField: 'Subject' },
      50,
    );

    // Of the event and the occurrence, the one modified last is kept.
    expect(ids).toEqual(['00U000000000001AAA']);
    expect(total).toBe(1);
  });
});

describe('scanCleanup', () => {
  it('says of the articles of an org that would not count them what deletes one', async () => {
    const refusal = orgError(VERSION_FILTER_REFUSAL.errorCode, VERSION_FILTER_REFUSAL.message);
    const query = vi.fn(async () => Promise.reject(refusal));
    const describe = async () => ({ ...contactDescribe, name: 'Knowledge__kav', deletable: false });

    const { objects } = await scanCleanup(
      { describe, query },
      { orgId: 'org-1', objects: [{ objectApiName: 'Knowledge__kav' }], staleDays: 365 },
    );

    expect(objects).toEqual([
      {
        status: 'failed',
        objectApiName: 'Knowledge__kav',
        message: expect.stringContaining('only with its article'),
      },
    ]);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('lists the orphans of a lookup nearly every record fills, and not of one few fill', async () => {
    const result = await scanCleanup(contactOrg(), {
      orgId: 'org-1',
      objects: [{ objectApiName: 'Contact' }],
      staleDays: 365,
    });

    const contact = result.objects[0] as CleanupObjectScan;
    expect(contact.orphans).toEqual([
      {
        fieldApiName: 'AccountId',
        label: 'Account ID',
        referenceTo: 'Account',
        filled: 95,
        empty: 5,
      },
    ]);
    expect(contact.stale).toEqual({ days: 365, records: 30 });
    expect(contact.duplicates).toMatchObject({ keyField: 'Email', groupCount: 1, recordCount: 3 });
    expect(result.orphanThreshold).toBe(ORPHAN_FILL_THRESHOLD);
  });

  it('counts how often each field a person fills in is filled, as Quality counted it, beside what can be deleted', async () => {
    // Cleanup and Quality picked the same objects, read the same stale and
    // duplicate counts, and were two tabs: one scan now says both.
    const result = await scanCleanup(contactOrg(), {
      orgId: 'org-1',
      objects: [{ objectApiName: 'Contact' }],
      staleDays: 365,
    });

    const contact = result.objects[0] as CleanupObjectScan;
    expect(contact.fields).toEqual([
      { fieldApiName: 'ReportsToId', label: 'Reports To ID', filled: 10, required: false },
      { fieldApiName: 'Email', label: 'Email', filled: 60, required: false },
      { fieldApiName: 'AccountId', label: 'Account ID', filled: 95, required: false },
      { fieldApiName: 'OwnerId', label: 'Owner ID', filled: 100, required: true },
    ]);
    expect(contact.unmeasured).toEqual([]);
  });

  it('counts the lookups an orphan is found by before any other field a query of its own counts', async () => {
    // Past the budget of single-field counts, a field is named unmeasured: a
    // lookup the org filters but will not aggregate is counted first, or its
    // orphans would go unsaid for the sake of a fill rate.
    const many = Array.from({ length: 25 }, (_, i) => ({
      name: `Note${i}__c`,
      label: `Note ${i}`,
      type: 'string',
      createable: true,
      updateable: true,
      filterable: true,
    }));
    const conn = {
      describe: vi.fn(async () => ({
        ...contactDescribe,
        fields: [...many, lookup('AccountId', ['Account'], { aggregatable: false })],
      })),
      query: vi.fn(async (soql: string) => {
        if (soql === 'SELECT COUNT() FROM Contact') return { totalSize: 100, records: [] };
        if (soql === 'SELECT COUNT() FROM Contact WHERE AccountId != null') {
          return { totalSize: 95, records: [] };
        }
        if (soql.includes('!= null')) return { totalSize: 50, records: [] };
        return { totalSize: 0, records: [] };
      }),
    };

    const result = await scanCleanup(conn, {
      orgId: 'org-1',
      objects: [{ objectApiName: 'Contact' }],
      staleDays: 365,
    });

    const contact = result.objects[0] as CleanupObjectScan;
    expect(contact.orphans.map((o) => o.fieldApiName)).toEqual(['AccountId']);
    expect(contact.unmeasured?.map((f) => f.reason)).toEqual(
      Array.from({ length: 6 }, () => 'query-budget'),
    );
  });

  it('says whether the connected user may delete the records, so the page offers what it can do', async () => {
    // Delete was offered on every object, and refused once clicked.
    const conn = contactOrg();
    const scan = (deletable: boolean) => {
      conn.describe.mockResolvedValue({ ...contactDescribe, deletable });
      return scanCleanup(conn, {
        orgId: 'org-1',
        objects: [{ objectApiName: 'Contact' }],
        staleDays: 365,
      });
    };

    expect(((await scan(true)).objects[0] as CleanupObjectScan).deletable).toBe(true);
    expect(((await scan(false)).objects[0] as CleanupObjectScan).deletable).toBe(false);
  });

  it('counts, and reads no record', async () => {
    const conn = contactOrg();

    await scanCleanup(conn, {
      orgId: 'org-1',
      objects: [{ objectApiName: 'Contact' }],
      staleDays: 365,
    });

    expect(conn.query.mock.calls.every(([soql]) => /COUNT\(/.test(soql))).toBe(true);
  });

  it('never takes a record without an owner or a record type for an orphan', () => {
    expect(isOrphanLookup(lookup('AccountId', ['Account']))).toBe(true);
    expect(isOrphanLookup(lookup('Manager__c', ['User']))).toBe(false);
    expect(isOrphanLookup(lookup('RecordTypeId', ['RecordType']))).toBe(false);
    // Required, or pointing at several objects: says nothing of a missing parent.
    expect(isOrphanLookup(lookup('ParentId', ['Account'], { nillable: false }))).toBe(false);
    expect(isOrphanLookup(lookup('WhatId', ['Account', 'Opportunity']))).toBe(false);
  });

  it('relies on a lookup from the threshold up', () => {
    expect(isReliedOn(90, 100)).toBe(true);
    expect(isReliedOn(89, 100)).toBe(false);
    expect(isReliedOn(0, 0)).toBe(false);
  });
});

describe('resolveRecommendation', () => {
  it('takes the stale records oldest first, up to the limit, and says there are more', async () => {
    const query = vi.fn(async (soql: string) =>
      soql.startsWith('SELECT COUNT()')
        ? { totalSize: 30, records: [] }
        : { totalSize: 2, records: [{ Id: '003000000000001AAA' }, { Id: '003000000000002AAA' }] },
    );

    const resolved = await resolveRecommendation(
      { describe: async () => contactDescribe, query },
      'Contact',
      { kind: 'stale', days: 365 },
      2,
    );

    expect(query.mock.calls[1][0]).toBe(
      'SELECT Id, LastModifiedDate FROM Contact WHERE LastModifiedDate < LAST_N_DAYS:365 ' +
        'ORDER BY LastModifiedDate, Id LIMIT 2',
    );
    expect(resolved).toMatchObject({
      total: 30,
      ids: ['003000000000001AAA', '003000000000002AAA'],
      truncated: true,
    });
  });

  it('carries an export on past the records the one before it took, stale ones oldest first, none twice and none left out', async () => {
    // "Run it again for the rest" exported the same oldest records again.
    const stale = [
      { Id: '003000000000005AAA', LastModifiedDate: '2020-01-01T08:00:00.000+0000' },
      { Id: '003000000000002AAA', LastModifiedDate: '2020-01-01T08:00:00.000+0000' },
      { Id: '003000000000004AAA', LastModifiedDate: '2020-03-01T08:00:00.000+0000' },
      { Id: '003000000000001AAA', LastModifiedDate: '2021-06-01T08:00:00.000+0000' },
      { Id: '003000000000003AAA', LastModifiedDate: '2021-06-01T08:00:00.000+0000' },
    ];
    /** The rows a keyset WHERE keeps, as the org reads it, in its ORDER BY. */
    const query = vi.fn(async (soql: string) => {
      if (soql.startsWith('SELECT COUNT()')) return { totalSize: stale.length, records: [] };
      const past = /LastModifiedDate > (\S+) OR \(LastModifiedDate = \S+ AND Id > '(\w+)'\)/.exec(
        soql,
      );
      const at = (iso: string) => Date.parse(iso.replace(/\+0000$/, 'Z'));
      const rows = stale
        .filter(
          (r) =>
            !past ||
            at(r.LastModifiedDate) > at(past[1]) ||
            (at(r.LastModifiedDate) === at(past[1]) && r.Id > past[2]),
        )
        .sort(
          (a, b) => at(a.LastModifiedDate) - at(b.LastModifiedDate) || a.Id.localeCompare(b.Id),
        );
      const limit = Number(/LIMIT (\d+)/.exec(soql)?.[1]);
      return { totalSize: rows.length, records: rows.slice(0, limit) };
    });
    const conn = { describe: async () => contactDescribe, query };

    const taken: string[] = [];
    let after: Parameters<typeof resolveRecommendation>[4];
    for (let page = 0; page < 3; page++) {
      const resolved = await resolveRecommendation(
        conn,
        'Contact',
        { kind: 'stale', days: 365 },
        2,
        after,
      );
      taken.push(...resolved.ids);
      after = resolved.next;
      if (page < 2) expect(resolved.next).toMatchObject({ skip: taken.length });
      else {
        expect(resolved.truncated).toBe(false);
        expect(resolved.next).toBeUndefined();
      }
    }

    expect(taken).toEqual([
      '003000000000002AAA',
      '003000000000005AAA',
      '003000000000004AAA',
      '003000000000001AAA',
      '003000000000003AAA',
    ]);
    // A date as SOQL takes one, to the second.
    expect(query.mock.calls.at(-1)?.[0]).toContain(
      "(LastModifiedDate > 2021-06-01T08:00:00Z OR (LastModifiedDate = 2021-06-01T08:00:00Z AND Id > '003000000000001AAA'))",
    );
  });

  it('carries an export of orphans on past the last Id the one before it took', async () => {
    const query = vi.fn(async (soql: string) => {
      if (soql === 'SELECT COUNT() FROM Contact') return { totalSize: 100, records: [] };
      if (soql.startsWith('SELECT COUNT()')) return { totalSize: 3, records: [] };
      return soql.includes("Id > '003000000000002AAA'")
        ? { totalSize: 1, records: [{ Id: '003000000000009AAA' }] }
        : { totalSize: 2, records: [{ Id: '003000000000001AAA' }, { Id: '003000000000002AAA' }] };
    });
    const conn = { describe: async () => contactDescribe, query };
    const orphans = { kind: 'orphans', fieldApiName: 'ReportsToId' } as const;
    // ReportsToId is filled by few in contactOrg; here 97 of 100 fill it.
    const first = await resolveRecommendation(conn, 'Contact', orphans, 2);
    const second = await resolveRecommendation(conn, 'Contact', orphans, 2, first.next);

    expect(first.next).toEqual({ skip: 2, id: '003000000000002AAA' });
    expect(query.mock.calls.at(-1)?.[0]).toBe(
      "SELECT Id FROM Contact WHERE ReportsToId = null AND Id > '003000000000002AAA' ORDER BY Id LIMIT 2",
    );
    expect(second).toMatchObject({ ids: ['003000000000009AAA'], truncated: false });
  });

  it('checks the lookup is still one the business relies on before naming its orphans', async () => {
    const query = vi.fn(async (soql: string) => {
      if (soql === 'SELECT COUNT() FROM Contact') return { totalSize: 100, records: [] };
      if (soql.includes('= null') && soql.startsWith('SELECT COUNT()')) {
        return { totalSize: 40, records: [] };
      }
      return { totalSize: 0, records: [] };
    });

    await expect(
      resolveRecommendation(
        { describe: async () => contactDescribe, query },
        'Contact',
        { kind: 'orphans', fieldApiName: 'AccountId' },
        100,
      ),
    ).rejects.toThrow(/fewer than 90%/);
  });

  it('refuses a field that cannot leave a record an orphan', async () => {
    await expect(
      resolveRecommendation(
        { describe: async () => contactDescribe, query: vi.fn() },
        'Contact',
        { kind: 'orphans', fieldApiName: 'OwnerId' },
        100,
      ),
    ).rejects.toThrow(/not a lookup/);
  });

  it('keeps the copy of each repeated value modified last, and names the others', async () => {
    const query = vi.fn(async (soql: string) => {
      if (soql.includes('GROUP BY Email')) {
        return {
          totalSize: 2,
          records: [
            { k: 'a@example.com', n: 3 },
            { k: 'b@example.com', n: 2 },
          ],
        };
      }
      return {
        totalSize: 5,
        records: [
          {
            Id: '003000000000001AAA',
            Email: 'a@example.com',
            LastModifiedDate: '2026-01-01T00:00:00.000+0000',
          },
          {
            Id: '003000000000002AAA',
            Email: 'A@example.com',
            LastModifiedDate: '2026-03-01T00:00:00.000+0000',
          },
          {
            Id: '003000000000003AAA',
            Email: 'a@example.com',
            LastModifiedDate: '2026-02-01T00:00:00.000+0000',
          },
          {
            Id: '003000000000004AAA',
            Email: 'b@example.com',
            LastModifiedDate: '2026-01-01T00:00:00.000+0000',
          },
          {
            Id: '003000000000005AAA',
            Email: 'b@example.com',
            LastModifiedDate: '2026-01-02T00:00:00.000+0000',
          },
        ],
      };
    });

    const resolved = await resolveRecommendation(
      { describe: async () => contactDescribe, query },
      'Contact',
      { kind: 'duplicates', keyField: 'Email' },
      100,
    );

    expect(query.mock.calls[1][0]).toContain("WHERE Email IN ('a@example.com', 'b@example.com')");
    // a@: the March copy is kept, whatever the case it was typed in; b@: the second of January.
    expect(resolved.ids.sort()).toEqual([
      '003000000000001AAA',
      '003000000000003AAA',
      '003000000000004AAA',
    ]);
    expect(resolved).toMatchObject({ total: 3, truncated: false });
  });

  it('writes each value of a key as SOQL writes its type, and refuses a date and time', () => {
    expect(soqlLiteral('email', "o'hara@example.com")).toBe("'o\\'hara@example.com'");
    expect(soqlLiteral('double', 4.5)).toBe('4.5');
    // Bare, the org refuses an integer past 2,147,483,647.
    expect(soqlLiteral('double', 900000000001)).toBe('900000000001.0');
    expect(soqlLiteral('double', Number.NaN)).toBeUndefined();
    expect(soqlLiteral('boolean', true)).toBe('true');
    expect(soqlLiteral('date', '2026-01-02')).toBe('2026-01-02');
    expect(soqlLiteral('date', "2026-01-02' OR Id != '")).toBeUndefined();
    expect(soqlLiteral('datetime', '2026-01-02T00:00:00.000+0000')).toBeUndefined();
  });
});

describe('the orphans of a lookup only person accounts hold', () => {
  /** An org of persons and a few companies: 940 persons, 920 with an advisor, and 60 companies. */
  const accountDescribe = {
    name: 'Account',
    label: 'Account',
    queryable: true,
    deletable: true,
    fields: [
      { name: 'Id', label: 'Account ID', type: 'id', filterable: true },
      { name: 'IsPersonAccount', label: 'Is Person Account', type: 'boolean', filterable: true },
      lookup('Advisor__pc', ['Advisor__c'], { label: 'Advisor' }),
    ],
  };
  const accountOrg = () => {
    const query = vi.fn(async (soql: string) => {
      const persons = soql.includes('IsPersonAccount = true');
      if (soql.startsWith('SELECT COUNT(Advisor__pc)')) {
        return { totalSize: 1, records: [{ expr0: 920 }] };
      }
      if (soql.startsWith('SELECT Id FROM Account')) {
        // The companies come with the persons when nothing leaves them out.
        const rows = persons
          ? ['001000000000001AAA']
          : ['001000000000001AAA', '001000000000009AAA'];
        return { totalSize: rows.length, records: rows.map((Id) => ({ Id })) };
      }
      if (soql.includes('Advisor__pc = null')) return { totalSize: persons ? 20 : 80, records: [] };
      if (soql.startsWith('SELECT COUNT() FROM Account')) {
        return { totalSize: persons ? 940 : 1000, records: [] };
      }
      throw new Error(`unexpected query: ${soql}`);
    });
    return { describe: vi.fn(async () => accountDescribe), query };
  };

  it('counts the persons who leave it empty, never the companies', async () => {
    const result = await scanCleanup(accountOrg(), {
      orgId: 'org-1',
      objects: [{ objectApiName: 'Account' }],
      staleDays: 365,
    });

    const [account] = result.objects as CleanupObjectScan[];
    expect(account.orphans).toEqual([
      {
        fieldApiName: 'Advisor__pc',
        label: 'Advisor',
        referenceTo: 'Advisor__c',
        filled: 920,
        empty: 20,
        outOf: 940,
      },
    ]);
  });

  it('takes for an export or a delete person accounts alone: the companies went with them', async () => {
    const org = accountOrg();

    const resolved = await resolveRecommendation(
      org,
      'Account',
      { kind: 'orphans', fieldApiName: 'Advisor__pc' },
      200,
      { skip: 1, id: '001000000000000AAA' },
    );

    expect(resolved).toMatchObject({ total: 20, ids: ['001000000000001AAA'] });
    expect(org.query.mock.calls.at(-1)?.[0]).toBe(
      'SELECT Id FROM Account WHERE Advisor__pc = null AND IsPersonAccount = true ' +
        "AND Id > '001000000000000AAA' ORDER BY Id LIMIT 200",
    );
  });
});
