import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChangesAhead } from '../../core/removal/changesAhead.js';
import {
  changesOneByOne,
  OthersMeanwhile,
  othersUnreadWords,
  type ChangesRead,
  type MeanwhileOptions,
  type SigningWrite,
} from './changedMeanwhile.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const OWN = id('005', 1);
const COLLEAGUE = id('005', 2);
const PLATFORM = id('005', 3);

const BEGAN = Date.parse('2026-10-05T10:00:00.000Z');
const at = (seconds: number): string => new Date(BEGAN + seconds * 1_000).toISOString();

const lookup = (name: string, to: string | string[], more: Record<string, unknown> = {}) => ({
  name,
  type: 'reference',
  referenceTo: Array.isArray(to) ? to : [to],
  ...more,
});
const WHO = lookup('LastModifiedById', 'User');
const under = (childSObject: string, field: string, cascadeDelete = true) => ({
  childSObject,
  field,
  cascadeDelete,
});

/** What the org's describes say of the objects these tests write to. */
const DESCRIBES: Record<string, unknown> = {
  Account: {
    fields: [WHO, lookup('OwnerId', 'User'), lookup('ParentId', 'Account')],
    childRelationships: [
      under('Contact', 'AccountId'),
      under('Opportunity', 'AccountId'),
      under('Visit__c', 'Account__c'),
      under('Case', 'AccountId', false),
    ],
  },
  Contact: { fields: [WHO, lookup('AccountId', 'Account')] },
  Case: { fields: [WHO, lookup('AccountId', 'Account')] },
  Opportunity: {
    fields: [WHO, lookup('AccountId', 'Account'), lookup('CampaignId', 'Campaign')],
    childRelationships: [under('Quote', 'OpportunityId')],
  },
  Quote: { fields: [WHO, lookup('OpportunityId', 'Opportunity')] },
  QuoteLineItem: { fields: [WHO, lookup('QuoteId', 'Quote')] },
  Campaign: { fields: [WHO] },
  Region__c: { fields: [WHO], childRelationships: [under('Visit__c', 'Region__c')] },
  Task: {
    fields: [
      WHO,
      lookup('WhatId', ['Account', 'Opportunity', 'Campaign', 'Quote', 'Case', 'Region__c']),
    ],
  },
  Visit__c: { fields: [WHO, lookup('Account__c', 'Account'), lookup('Region__c', 'Region__c')] },
  Note__c: { fields: [WHO, lookup('Account__c', 'Account'), lookup('Contact__c', 'Contact')] },
};
const ALL = Object.keys(DESCRIBES);

type Row = Record<string, unknown>;

/** A watch over `objects`, what it is answered, and what it asked. */
function watching(options: Partial<MeanwhileOptions> = {}) {
  const rows: Record<string, Row[]> = {
    User: [
      { Id: COLLEAGUE, UserType: 'Standard' },
      { Id: PLATFORM, UserType: 'AutomatedProcess' },
    ],
  };
  const asked: ChangesRead[][] = [];
  const refused = new Map<string, number>();
  const others = new OthersMeanwhile({
    reads: async (reads) => {
      asked.push([...reads]);
      return reads.map(({ objectApiName }) => {
        const left = refused.get(objectApiName) ?? 0;
        if (left === 0) return { rows: rows[objectApiName] ?? [] };
        refused.set(objectApiName, left - 1);
        return { unread: 'QUERY_TIMEOUT: too long' };
      });
    },
    describe: async (name) => DESCRIBES[name],
    own: [OWN],
    objects: () => ALL,
    since: BEGAN,
    now: () => BEGAN + 60_000,
    ...options,
  });
  const names = (): string[][] =>
    asked.map((reads) => reads.map(({ objectApiName }) => objectApiName).sort());
  /** A record of `objectApiName` is deleted: what is above it is read before. */
  const deleted = (objectApiName: string): Promise<void> =>
    others.around({ objectApiName, does: 'delete' }, async () => undefined);
  return { others, rows, asked, names, refused, deleted };
}

const change = (n: number, by: string, seconds = 1): Row => ({
  Id: id('001', n),
  LastModifiedDate: at(seconds),
  LastModifiedById: by,
});

describe('OthersMeanwhile: what others changed', () => {
  it('is asked of the org as the write is about to go, of every record but those its own user changed last, whatever their number', async () => {
    const { others, rows, asked } = watching();
    rows.Account = [change(1, COLLEAGUE)];
    const order: string[] = [];

    await others.around({ objectApiName: 'Contact', does: 'delete' }, async () => {
      order.push(`sent after ${asked.length} read(s)`);
    });

    expect(order).toEqual(['sent after 2 read(s)']);
    expect(asked[0]).toEqual([
      {
        objectApiName: 'Account',
        select: 'SELECT Id, LastModifiedDate, LastModifiedById FROM Account',
        where: `SystemModstamp >= ${at(-300)} AND LastModifiedById NOT IN ('005000000000001')`,
      },
    ]);
    expect(others.changeOf(id('001', 1))).toEqual({ at: BEGAN + 1_000, by: COLLEAGUE });
    // By its first fifteen characters, as the org compares ids.
    expect(others.changeOf(id('001', 1).slice(0, 15))).toBeDefined();
    expect(others.changeOf(id('001', 2))).toBeUndefined();
  });

  it('stays theirs once the org names the act for the record, and moves on when they change it again', async () => {
    const { others, rows, deleted } = watching();
    rows.Account = [change(1, COLLEAGUE)];
    await deleted('Contact');
    rows.Account = [];
    await deleted('Contact');
    expect(others.changeOf(id('001', 1))?.at).toBe(BEGAN + 1_000);

    rows.Account = [change(1, COLLEAGUE, 30)];
    await deleted('Contact');
    expect(others.changeOf(id('001', 1))?.at).toBe(BEGAN + 30_000);
  });

  it('is asked from five minutes before the last read: a change shows once its transaction ends', async () => {
    let now = BEGAN + 60_000;
    const { deleted, asked } = watching({ now: () => now });
    await deleted('Contact');
    now = BEGAN + 600_000;
    await deleted('Contact');
    await deleted('Contact');

    expect(asked.map(([{ where }]) => where.split(' AND ')[0])).toEqual([
      `SystemModstamp >= ${at(-300)}`,
      `SystemModstamp >= ${at(60 - 300)}`,
      `SystemModstamp >= ${at(600 - 300)}`,
    ]);
  });

  it('is asked from the day before when the org’s clock was not read, a date of the machine told of none', async () => {
    const { deleted, asked } = watching({ since: Number.NaN, now: () => Number.NaN });
    await deleted('Contact');
    expect(asked[0][0].where).toMatch(/^SystemModstamp >= YESTERDAY AND /);
  });

  it('leaves out what the platform’s own users did, each looked up once, and what the act knows of already', async () => {
    const told: string[] = [];
    const { others, rows, names, deleted } = watching({
      known: (record) => record === id('001', 3),
      onChange: (record) => void told.push(record),
    });
    rows.Account = [change(1, COLLEAGUE), change(2, PLATFORM), change(3, COLLEAGUE)];

    await deleted('Contact');
    await deleted('Contact');

    expect(told).toEqual([id('001', 1)]);
    expect(others.changeOf(id('001', 2))).toBeUndefined();
    expect(names()).toEqual([['Account'], ['User'], ['Account']]);
  });

  it('is none of a record stamped anew under the date of a change its first read had found, by the overlap of the reads', async () => {
    const { others, rows, deleted } = watching();
    rows.Account = [change(1, COLLEAGUE, -3 * 3_600), change(2, COLLEAGUE, -299)];

    await deleted('Contact');

    expect(others.changeOf(id('001', 1))).toBeUndefined();
    // A transaction still open as that read went dates its changes before it.
    expect(others.changeOf(id('001', 2))).toEqual({ at: BEGAN - 299_000, by: COLLEAGUE });
  });

  it('is not asked while no user of the act is known: every change would read as someone else’s', async () => {
    const { deleted, asked } = watching({ own: async () => [] });
    await deleted('Contact');
    expect(asked).toEqual([]);
  });

  it('is asked again when the org does not answer, then given up for that object alone, once, with why', async () => {
    const unread: string[][] = [];
    const ahead = new ChangesAhead();
    const { others, names, refused, deleted } = watching({
      ahead,
      onUnread: (...of) => void unread.push(of),
    });
    refused.set('Account', 1);
    await deleted('Note__c');
    expect(others.unreadOf('Account')).toBeUndefined();

    refused.set('Account', 2);
    await deleted('Note__c');
    await deleted('Note__c');

    expect(others.unreadOf('Account')).toBe('QUERY_TIMEOUT: too long');
    expect(others.unreadOf('Contact')).toBeUndefined();
    // Told to the deletes that follow: they take none of its records.
    expect(ahead.unreadOf('Account')).toBe('QUERY_TIMEOUT: too long');
    expect(unread).toEqual([['Account', 'QUERY_TIMEOUT: too long']]);
    expect(names()).toEqual([
      ['Account', 'Contact'],
      ['Account'],
      ['Account', 'Contact'],
      ['Account'],
      ['Contact'],
    ]);
    expect(othersUnreadWords('Account', 'QUERY_TIMEOUT: too long')).toMatch(
      /none of these records was written over or deleted: .*\. Run the same again to have them read again\.$/,
    );
  });

  it('is asked of the objects the act has yet to take for its own as each write goes, and told to its deletes', async () => {
    let objects = ['Account', 'Contact'];
    const ahead = new ChangesAhead();
    const { rows, names, deleted } = watching({ objects: () => objects, ahead });
    rows.Account = [change(1, COLLEAGUE)];
    await deleted('Note__c');
    objects = ['Contact'];
    await deleted('Note__c');
    objects = [];
    await deleted('Note__c');

    expect(names()).toEqual([['Account', 'Contact'], ['User'], ['Contact']]);
    expect(ahead.of(id('001', 1).slice(0, 15))).toEqual([{ at: BEGAN + 1_000, by: COLLEAGUE }]);
  });
});

describe('OthersMeanwhile: what a write signs', () => {
  const signedBy = async (
    write: SigningWrite,
    options: Partial<MeanwhileOptions> = {},
  ): Promise<string[]> => [...(await watching(options).others.signedBy(write))].sort();

  it.each<[string, SigningWrite, string[]]>([
    [
      'the record above one deleted, and those above it that sum it',
      { objectApiName: 'QuoteLineItem', does: 'delete' },
      ['Account', 'Opportunity', 'Quote'],
    ],
    [
      'the record above one written, whose flows may write to it',
      { objectApiName: 'Contact', does: 'write', fields: ['LastName'] },
      ['Account'],
    ],
    [
      'those that lose a lookup to the one deleted, and the other masters of what goes along',
      { objectApiName: 'Account', does: 'delete' },
      ['Account', 'Case', 'Region__c'],
    ],
    [
      'those under an account given another owner',
      { objectApiName: 'Account', does: 'write', fields: ['OwnerId'] },
      ['Account', 'Contact', 'Opportunity', 'Visit__c'],
    ],
    [
      'nothing of what a task names: it may name any record',
      { objectApiName: 'Task', does: 'delete' },
      [],
    ],
    [
      'no record a set of duplicates lists',
      { objectApiName: 'DuplicateRecordSet', does: 'delete' },
      [],
    ],
  ])('is %s', async (_said, write, signed) => {
    expect(await signedBy(write)).toEqual(
      signed.filter((name) => name !== write.objectApiName || name === 'Account'),
    );
  });

  it('is what the delete of a record that comes back signed, those that come back with it included', async () => {
    for (const objectApiName of ['Account', 'QuoteLineItem', 'Visit__c']) {
      expect(await signedBy({ objectApiName, does: 'undelete' })).toEqual(
        await signedBy({ objectApiName, does: 'delete' }),
      );
    }
  });

  it('is its own record when no date of it holds the write back', async () => {
    const write: SigningWrite = { objectApiName: 'Quote', does: 'write', fields: ['Status'] };
    expect(await signedBy(write)).toEqual(['Account', 'Opportunity']);
    expect(await signedBy({ ...write, unheld: true })).toEqual(['Account', 'Opportunity', 'Quote']);
  });

  it.each([
    ['refused', async () => Promise.reject(new Error('INVALID_TYPE'))],
    ['never read', undefined],
  ])('may be any of them, of an object whose describe is %s', async (_said, describing) => {
    const objects = ['Account', 'Campaign'];
    expect(
      await signedBy(
        { objectApiName: 'Contact', does: 'write' },
        { objects: () => objects, describe: describing },
      ),
    ).toEqual(objects);
  });
});

describe('OthersMeanwhile: over the org an act writes through', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads before each update, insert and delete, and passes the rest on as it is', async () => {
    const { others, names } = watching();
    const sent: unknown[][] = [];
    const org = {
      name: 'the org',
      query: async (soql: string) => soql,
      update: async (...call: unknown[]) => void sent.push(['update', ...call, names().length]),
      create: async (...call: unknown[]) => void sent.push(['create', ...call, names().length]),
      destroy: async (...call: unknown[]) => void sent.push(['destroy', ...call, names().length]),
    };
    const over = others.over(org);

    expect(over.name).toBe('the org');
    expect(await over.query('SELECT Id FROM Account')).toBe('SELECT Id FROM Account');
    expect(names()).toEqual([]);
    const held = { unmodifiedSince: BEGAN };
    await over.update('Quote', [{ Id: id('0Q0', 1), Status: 'Draft' }], held);
    await over.update('Quote', [{ Id: id('0Q0', 1), Status: 'Draft' }]);
    await over.create('Contact', [{ LastName: 'New' }]);
    await over.destroy('Contact', [id('003', 1)]);

    // Held to a date, its own record is not one it may sign unawares.
    expect(names()).toEqual([
      ['Account', 'Opportunity'],
      ['Account', 'Opportunity', 'Quote'],
      ['Account'],
      ['Account'],
    ]);
    expect(sent).toEqual([
      ['update', 'Quote', [{ Id: id('0Q0', 1), Status: 'Draft' }], held, 1],
      ['update', 'Quote', [{ Id: id('0Q0', 1), Status: 'Draft' }], 2],
      ['create', 'Contact', [{ LastName: 'New' }], 3],
      ['destroy', 'Contact', [id('003', 1)], 4],
    ]);
  });

  it('reads again every half minute a write lasts, a Bulk API job’s minutes, and no more once it ended', async () => {
    const { others, rows, names } = watching();
    let end: (answer: string) => void = () => undefined;
    const job = others.around(
      { objectApiName: 'Contact', does: 'delete' },
      () => new Promise<string>((resolve) => (end = resolve)),
    );
    await vi.advanceTimersByTimeAsync(29_000);
    expect(names()).toHaveLength(1);

    rows.Account = [change(1, COLLEAGUE, 40)];
    await vi.advanceTimersByTimeAsync(1_000);
    expect(others.changeOf(id('001', 1))?.by).toBe(COLLEAGUE);
    await vi.advanceTimersByTimeAsync(30_000);
    end('done');
    expect(await job).toBe('done');
    const asked = names().filter(([name]) => name === 'Account').length;
    expect(asked).toBe(3);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(names().filter(([name]) => name === 'Account')).toHaveLength(asked);
  });

  it('passes a write’s own refusal on', async () => {
    const { others } = watching();
    await expect(
      others.around({ objectApiName: 'Contact', does: 'delete' }, async () => {
        throw new Error('ECONNRESET');
      }),
    ).rejects.toThrow('ECONNRESET');
  });
});

describe('changesOneByOne', () => {
  const read: ChangesRead = {
    objectApiName: 'Account',
    select: 'SELECT Id FROM Account',
    where: 'SystemModstamp >= YESTERDAY',
  };

  it('reads each statement to its end, two thousand a page by Id, and says why of one that fails', async () => {
    const pages = [
      Array.from({ length: 2_000 }, (_, n) => ({ Id: id('001', n + 1) })),
      [{ Id: id('001', 2_001) }],
    ];
    const asked: string[] = [];
    const reads = changesOneByOne({
      query: async (soql) => {
        asked.push(soql);
        if (soql.includes('FROM Case')) throw new Error('INVALID_FIELD: no');
        const records = pages[asked.filter((one) => one.includes('FROM Account')).length - 1];
        return { totalSize: records.length, records };
      },
    });

    const [accounts, cases] = await reads([
      read,
      { ...read, objectApiName: 'Case', select: 'SELECT Id FROM Case' },
    ]);

    expect('rows' in accounts && accounts.rows).toHaveLength(2_001);
    expect(cases).toEqual({ unread: 'INVALID_FIELD: no' });
    expect(asked.filter((soql) => soql.includes('FROM Account'))).toEqual([
      'SELECT Id FROM Account WHERE SystemModstamp >= YESTERDAY ORDER BY Id LIMIT 2000',
      `SELECT Id FROM Account WHERE SystemModstamp >= YESTERDAY AND Id > '${id('001', 2_000)}' ` +
        'ORDER BY Id LIMIT 2000',
    ]);
  });
});
