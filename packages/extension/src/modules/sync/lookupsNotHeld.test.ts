import { describe, expect, it } from 'vitest';
import {
  lookupStatementsAllowed,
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
  it('names, for a row one lookup of which the target does not hold, every lookup the run did not settle', async () => {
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

    expect([...lacking]).toEqual([[1, ['AccountId', 'ContactId', 'OwnerId']]]);
    expect([...notHeld]).toContain(fakeId('003', 2).slice(0, 15));
    expect(org.statements.join()).not.toContain(fakeId('001', 3));
  });

  it('asks a statement for two hundred ids, the lookups with the fewest first, and no more of a row once one is not held', async () => {
    const rows = 622;
    const org = targetOrg([]);
    const payloads = places(rows).map((n) => ({
      AccountId: fakeId('001', n),
      ContactId: fakeId('003', n),
      OwnerId: fakeId('005', 1),
    }));

    const { lacking, notHeld } = await lookupsNotHeld({
      writes: places(rows),
      payloads,
      settled: none(rows),
      target: CASE,
      query: org.query,
    });

    // One owner for them all: asked of both objects it may be, it settles it.
    expect(org.asked()).toEqual(['Group', 'User']);
    expect(lacking.size).toBe(rows);
    expect([...notHeld]).toEqual([fakeId('005', 1).slice(0, 15)]);
  });

  it('never says not held an id it could not ask about: a read the target refused, a lookup whose objects no describe names', async () => {
    const org = targetOrg([], ['Group', 'Account']);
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

  it('sends no more statements than it may, and leaves in the lookups it did not reach', async () => {
    const rows = 600;
    const accounts = places(rows).map((n) => fakeId('001', n));
    const org = targetOrg(accounts);
    const payloads = places(rows).map((n) => ({
      AccountId: accounts[n],
      ContactId: fakeId('003', n),
    }));

    const { lacking } = await lookupsNotHeld({
      writes: places(rows),
      payloads,
      settled: none(rows),
      target: CASE,
      query: org.query,
      statements: 4,
    });

    // Three for the accounts, all held, and one of the three for the contacts.
    expect(org.asked()).toEqual(['Account', 'Account', 'Account', 'Contact']);
    expect(lacking.size).toBe(200);
  });

  it('leaves to the refusals, in a run, a lookup that may name many objects', async () => {
    const many = ['Account', 'Opportunity', 'Case', 'Contract', 'Order', 'Campaign'];
    const input = {
      writes: [0],
      payloads: [{ WhatId: fakeId('001', 9) }],
      settled: none(1),
      target: targetOf(lookup('WhatId', ...many)),
    };
    const run = targetOrg([]);
    const simulation = targetOrg([]);

    expect(
      (await lookupsNotHeld({ ...input, query: run.query, statements: 50 })).lacking.size,
    ).toBe(0);
    expect(run.statements).toEqual([]);
    expect((await lookupsNotHeld({ ...input, query: simulation.query })).lacking.size).toBe(1);
    expect(simulation.asked()).toEqual(many);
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
  it('is what the rows would take in REST calls of two hundred', () => {
    expect([0, 1, 200, 201, 10_000].map(lookupStatementsAllowed)).toEqual([0, 1, 1, 2, 50]);
  });
});
