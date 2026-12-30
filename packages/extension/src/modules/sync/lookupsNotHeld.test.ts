import { describe, expect, it } from 'vitest';
import {
  askedOfTheUnchecked,
  lookupStatementsAllowed,
  lookupsCounted,
  lookupsNotHeld,
  type LookupsDescribed,
} from './lookupsNotHeld.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const lookup = (name: string, ...referenceTo: string[]) => ({
  name,
  createable: true,
  type: 'reference',
  referenceTo,
});

function targetOf(...fields: Array<ReturnType<typeof lookup>>): LookupsDescribed {
  return { fields, references: new Set(fields.map(({ name }) => name)) };
}

const CASE = targetOf(
  lookup('AccountId', 'Account'),
  lookup('ContactId', 'Contact'),
  lookup('OwnerId', 'Group', 'User'),
);

/** A target holding `held`, which says each statement it is sent; `failing`, the objects it refuses to read. */
function targetOrg(held: readonly string[], failing: readonly string[] = []) {
  const statements: string[] = [];
  return {
    statements,
    asked: () => statements.map((soql) => /FROM (\w+)/.exec(soql)?.[1]),
    query: async (soql: string) => {
      statements.push(soql);
      const object = /FROM (\w+)/.exec(soql)?.[1] ?? '';
      if (failing.includes(object)) throw new Error(`INVALID_TYPE: ${object}`);
      const named = [...soql.matchAll(/'([^']*)'/g)].map(([, id]) => id);
      return named.filter((id) => held.includes(id)).map((Id) => ({ Id }));
    },
  };
}

const none = (rows: number): Array<ReadonlySet<string>> =>
  Array.from({ length: rows }, () => new Set<string>());
const places = (rows: number): number[] => Array.from({ length: rows }, (_, at) => at);

describe('lookupsNotHeld', () => {
  it('names, of a row, the lookups that name an id the target does not hold, and those alone', async () => {
    const owner = fakeId('005', 1);
    const org = targetOrg([owner, fakeId('001', 1)]);
    const payloads = [
      { Subject: 'Held', AccountId: fakeId('001', 1), OwnerId: owner },
      { Subject: 'Lost', AccountId: fakeId('001', 2), ContactId: fakeId('003', 2), OwnerId: owner },
      // Settled at a copy the run wrote: neither asked of nor named.
      { Subject: 'Settled', AccountId: fakeId('001', 3), ContactId: fakeId('003', 3) },
      { Subject: 'None', AccountId: null },
    ];

    const { lacking, notHeld } = await lookupsNotHeld({
      writes: places(4),
      payloads,
      settled: [new Set(), new Set(), new Set(['AccountId', 'ContactId']), new Set()],
      target: CASE,
      query: org.query,
    });

    expect([...lacking]).toEqual([[1, ['AccountId', 'ContactId']]]);
    expect([...notHeld].sort()).toEqual(
      [fakeId('001', 2), fakeId('003', 2)].map((id) => id.slice(0, 15)),
    );
    expect(org.statements.join()).not.toContain(fakeId('001', 3));
  });

  it('asks a statement for two hundred ids, of the one object each is of, the lookups with the fewest first', async () => {
    const rows = 622;
    const org = targetOrg([]);
    const payloads = places(rows).map((n) => ({
      AccountId: fakeId('001', n),
      OwnerId: fakeId(n % 2 === 0 ? '005' : '00G', 1),
    }));

    const { lacking } = await lookupsNotHeld({
      writes: places(rows),
      payloads,
      settled: none(rows),
      target: CASE,
      query: org.query,
    });

    // A queue is asked of the groups and a user of the users, never both of both.
    expect(org.asked()).toEqual(['User', 'Group', 'Account', 'Account', 'Account', 'Account']);
    expect(lacking.size).toBe(rows);
  });

  it('never says not held an id it could not ask about: a read the target refused, a lookup whose objects no describe names', async () => {
    const org = targetOrg([], ['User', 'Account']);
    const { lacking } = await lookupsNotHeld({
      writes: [0],
      payloads: [
        { AccountId: fakeId('001', 1), OwnerId: fakeId('005', 1), Unnamed__c: fakeId('a00', 1) },
      ],
      settled: none(1),
      target: targetOf(
        lookup('AccountId', 'Account'),
        lookup('OwnerId', 'Group', 'User'),
        lookup('Unnamed__c'),
      ),
      query: org.query,
    });

    expect(lacking.size).toBe(0);
  });

  it('sends no more statements than the gate counted, and leaves in the lookups it did not reach', async () => {
    const rows = 600;
    const org = targetOrg(places(rows).map((n) => fakeId('001', n)));
    const payloads = places(rows).map((n) => ({
      AccountId: fakeId('001', n),
      ContactId: fakeId('003', n),
    }));

    const { lacking } = await lookupsNotHeld({
      objectApiName: 'Case',
      writes: places(rows),
      payloads,
      settled: none(rows),
      target: CASE,
      query: org.query,
      bounded: true,
    });

    // Three for the accounts, all held, and none left for the contacts.
    expect(org.asked()).toEqual(['Account', 'Account', 'Account']);
    expect(lacking.size).toBe(0);
  });

  it('asks of the one object of forty an id is of, and of the custom ones alone for an id of none it knows', async () => {
    const what = ['Account', 'Opportunity', 'Case', 'Order', 'Campaign', 'Visit__c', 'Site__c'];
    const org = targetOrg([fakeId('500', 1)]);

    const { lacking } = await lookupsNotHeld({
      writes: places(4),
      payloads: ['500', '001', '00Q', 'a0B'].map((prefix) => ({ WhatId: fakeId(prefix, 1) })),
      settled: none(4),
      target: targetOf(lookup('WhatId', ...what)),
      query: org.query,
      bounded: true,
    });

    // A lead is nothing a task is about: the target holds none under that lookup.
    expect(org.asked()).toEqual(['Case', 'Account', 'Visit__c', 'Site__c']);
    expect([...lacking.keys()]).toEqual([1, 2, 3]);
  });

  describe('of a lookup that may name sixty custom objects', () => {
    /** Each custom object, and the three characters its ids begin with in the target. */
    const CUSTOM = Array.from({ length: 60 }, (_, n) => ({
      name: `Object_${n}__c`,
      prefix: `a${String(n).padStart(2, '0')}`,
    }));
    const prefixes = new Map(CUSTOM.map(({ name, prefix }) => [name, prefix]));
    const RELATED = lookup('RelatedToId', 'Account', ...CUSTOM.map(({ name }) => name));
    const target = (keyPrefixes?: LookupsDescribed['keyPrefixes']): LookupsDescribed => ({
      ...targetOf(lookup('ParentId', 'Case'), RELATED),
      ...(keyPrefixes ? { keyPrefixes } : {}),
    });
    const rows = 1_000;
    /** Emails each related to a record of one of `objects` custom objects in turn. */
    const relatedTo = (objects: number) =>
      places(rows).map((n) => ({ RelatedToId: fakeId(CUSTOM[n % objects]?.prefix ?? '', n) }));
    const input = (payloads: Array<{ RelatedToId: string }>, over: LookupsDescribed) => ({
      objectApiName: 'EmailMessage',
      writes: places(payloads.length),
      payloads,
      settled: none(payloads.length),
      target: over,
      bounded: true as const,
    });

    it.each([1, 7, 60])(
      'asks each id of the one object it is of, of %i, in no more statements than the gate counted, and keeps those held',
      async (objects) => {
        const payloads = relatedTo(objects);
        const held = payloads.slice(1).map(({ RelatedToId }) => RelatedToId);
        const org = targetOrg(held);

        const { lacking } = await lookupsNotHeld({
          ...input(
            payloads,
            target(async () => prefixes),
          ),
          query: org.query,
        });

        const counted = lookupsCounted([{ referenceTo: ['Case'] }, RELATED]);
        expect(org.statements.length).toBeLessThanOrEqual(
          lookupStatementsAllowed(rows, counted, 'EmailMessage'),
        );
        expect(new Set(org.asked()).size).toBe(objects);
        expect([...lacking]).toEqual([[0, ['RelatedToId']]]);
      },
    );

    it('says not held, without asking, an id of no object of the target', async () => {
      const org = targetOrg([]);

      const { lacking, notHeld } = await lookupsNotHeld({
        ...input(
          [{ RelatedToId: fakeId('aZZ', 1) }],
          target(async () => prefixes),
        ),
        query: org.query,
      });

      expect(org.statements).toEqual([]);
      expect(notHeld.size).toBe(1);
      expect([...lacking.keys()]).toEqual([0]);
    });

    it('asks of none when the target would not list its objects: an email goes without it, another record as it is', async () => {
      const org = targetOrg([]);
      const asked = {
        ...input(
          relatedTo(1),
          target(async () => undefined),
        ),
        query: org.query,
      };

      const email = await lookupsNotHeld(asked);
      const task = await lookupsNotHeld({ ...asked, objectApiName: 'Task' });

      expect(org.statements).toEqual([]);
      expect([email.lacking.size, email.notHeld.size]).toEqual([rows, 0]);
      expect([task.lacking.size, task.notHeld.size]).toEqual([0, 0]);
    });
  });

  describe('of an email, which the target takes with a task it does not hold', () => {
    const EMAILS = targetOf(
      lookup('ParentId', 'Case'),
      lookup('ActivityId', 'Task'),
      lookup('ReplyToEmailMessageId', 'EmailMessage'),
    );
    const email = (n: number) => ({
      ParentId: fakeId('500', n),
      ActivityId: fakeId('00T', n),
      ReplyToEmailMessageId: fakeId('02s', n),
    });

    it('leaves out the task, and the email it answers, unless the target says it holds them', async () => {
      const input = {
        objectApiName: 'EmailMessage',
        writes: [0],
        payloads: [email(1)],
        settled: none(1),
        target: EMAILS,
      };
      const silent = targetOrg([], ['Task', 'EmailMessage', 'Case']);
      const holding = targetOrg([fakeId('00T', 1), fakeId('02s', 1), fakeId('500', 1)]);

      expect([...(await lookupsNotHeld(input)).lacking]).toEqual([
        [0, ['ActivityId', 'ReplyToEmailMessageId']],
      ]);
      expect([
        ...(await lookupsNotHeld({ ...input, query: silent.query })).lacking.values(),
      ]).toEqual([['ActivityId', 'ReplyToEmailMessageId']]);
      expect((await lookupsNotHeld({ ...input, query: holding.query })).lacking.size).toBe(0);
    });

    it('asks of the task of every email, whatever the statements a run may send', async () => {
      const rows = 600;
      const org = targetOrg(places(rows).map((n) => fakeId('00T', n)));

      const { lacking } = await lookupsNotHeld({
        objectApiName: 'EmailMessage',
        writes: places(rows),
        payloads: places(rows).map(email),
        settled: none(rows),
        target: EMAILS,
        query: org.query,
        bounded: true,
      });

      expect(org.asked().filter((object) => object === 'Task')).toHaveLength(3);
      expect(lacking.size).toBe(rows);
      expect(org.statements).toHaveLength(lookupStatementsAllowed(rows, [1, 1, 1], 'EmailMessage'));
      expect([...lacking.values()].flat()).not.toContain('ActivityId');
    });

    it('asks of a task the run settled at the copy of an earlier one, which may be gone', async () => {
      const input = {
        objectApiName: 'EmailMessage',
        writes: [0],
        payloads: [{ ActivityId: fakeId('00T', 1) }],
        settled: [new Set(['ActivityId'])],
        target: EMAILS,
      };

      expect((await lookupsNotHeld({ ...input, query: targetOrg([]).query })).lacking.size).toBe(0);
      const gone = await lookupsNotHeld({ ...input, query: targetOrg([]).query, copies: true });
      expect([...gone.lacking.values()]).toEqual([['ActivityId']]);
      // Not asked, it is the copy the run knows of.
      const unread = targetOrg([], ['Task']);
      const kept = await lookupsNotHeld({ ...input, query: unread.query, copies: true });
      expect(kept.lacking.size).toBe(0);
    });
  });

  it('asks nothing more once the run is cancelled', async () => {
    const stop = new AbortController();
    stop.abort();
    const org = targetOrg([]);

    const { lacking } = await lookupsNotHeld({
      writes: [0],
      payloads: [{ AccountId: fakeId('001', 1) }],
      settled: none(1),
      target: CASE,
      query: org.query,
      signal: stop.signal,
    });

    expect(org.statements).toEqual([]);
    expect(lacking.size).toBe(0);
  });
});

describe('lookupStatementsAllowed', () => {
  it('is what the rows would take in REST calls of two hundred, one an object of each lookup at the least', () => {
    const allowed = (lookups: number[], objectApiName = 'Case') =>
      [0, 1, 200, 201, 10_000].map((rows) => lookupStatementsAllowed(rows, lookups, objectApiName));

    expect(allowed([1])).toEqual([0, 1, 1, 2, 50]);
    expect(allowed([1, 1, 2])).toEqual([0, 4, 4, 4, 50]);
    expect(allowed([])).toEqual([0, 0, 0, 0, 0]);
    // Of an email, each lookup is asked of every record, and one record names one object.
    expect(allowed([1, 1, 2], 'EmailMessage')).toEqual([0, 3, 4, 7, 151]);
  });

  it('counts a lookup that may name forty objects as the few one write is of, and of an email as one a record at most', () => {
    const what = Array.from({ length: 40 }, (_, n) => `Object_${n}__c`);
    const lookups = lookupsCounted([{ referenceTo: ['Account'] }, { referenceTo: what }]);
    expect(lookups).toEqual([1, 40]);
    expect(lookupsCounted()).toEqual([]);

    expect(lookupStatementsAllowed(1, lookups, 'Task')).toBe(6);
    expect(
      [1, 200, 201].map((rows) => lookupStatementsAllowed(rows, lookups, 'EmailMessage')),
    ).toEqual([2, 41, 43]);
  });
});

describe('askedOfTheUnchecked', () => {
  it('asks of emails, and leaves the lookups of any other object to the refusals', async () => {
    const org = targetOrg([]);
    const asks = askedOfTheUnchecked(org.query);
    const row = { writes: [0], settled: none(1) };

    const tasks = await asks({
      ...row,
      objectApiName: 'Case',
      payloads: [{ AccountId: fakeId('001', 1) }],
      target: CASE,
    });
    expect([tasks.lacking.size, org.statements.length]).toEqual([0, 0]);
    const emails = await asks({
      ...row,
      objectApiName: 'EmailMessage',
      payloads: [{ ActivityId: fakeId('00T', 1) }],
      target: targetOf(lookup('ActivityId', 'Task')),
    });
    expect([...emails.lacking.values()]).toEqual([['ActivityId']]);
  });
});
