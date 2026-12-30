import { describe, it, expect } from 'vitest';
import type { SeedRow } from '../types/seed.types.js';
import {
  seedEntriesByObject,
  seedLeftToWrite,
  seedObjectNames,
  seedObjectRecords,
  seedObjectsAtCounts,
  seedSharesOf,
} from './seed-objects.js';

const entry = (objectApiName: string, recordCount: number, rows?: number) => ({
  objectApiName,
  recordCount,
  ...(rows !== undefined
    ? { rows: Array.from({ length: rows }, (_, i): SeedRow => ({ key: `r${i}`, values: {} })) }
    : {}),
});

const counts = (objects: Array<{ objectApiName: string; recordCount: number }>) =>
  objects.map((object) => [object.objectApiName, object.recordCount]);

describe('the records of a template, by object', () => {
  it('adds the entries of an object given more than once, where it is first named', () => {
    const objects = [entry('Account', 3), entry('Contact', 4), entry('Account', 5)];

    expect(counts(seedObjectRecords(objects))).toEqual([
      ['Account', 8],
      ['Contact', 4],
    ]);
    expect(seedObjectNames(objects)).toEqual(['Account', 'Contact']);
  });
});

describe('a template at the counts of its objects', () => {
  const at = (objects: ReturnType<typeof entry>[], wanted: Record<string, number>) =>
    counts(seedObjectsAtCounts(objects, (name) => wanted[name]));

  it('gives an object named once its count, and leaves one without a count as it is', () => {
    const objects = [entry('Account', 10), entry('Contact', 20)];

    expect(at(objects, { Account: 4 })).toEqual([
      ['Account', 4],
      ['Contact', 20],
    ]);
    expect(seedObjectsAtCounts(objects, () => undefined)).toEqual(objects);
  });

  it.each([
    [8, [3, 5]],
    [16, [6, 10]],
    [4, [2, 2]],
    [2, [1, 1]],
  ])('shares %i records between entries of 3 and 5 as they share theirs', (total, shares) => {
    expect(
      at([entry('Account', 3), entry('Account', 5)], { Account: total }).map(([, n]) => n),
    ).toEqual(shares);
  });

  it('writes what it is asked, to the record, whatever the shares', () => {
    const objects = [entry('A', 7), entry('A', 1), entry('A', 13), entry('A', 13)];
    for (let total = 1; total <= 60; total++) {
      const given = at(objects, { A: total }).map(([, n]) => Number(n));
      expect(given.reduce((a, b) => a + b, 0)).toBe(total);
      expect(Math.min(...given)).toBeGreaterThan(0);
    }
  });

  it('leaves out an object set to 0, and the last entries of one with fewer records than entries', () => {
    const objects = [entry('Account', 3), entry('Account', 5), entry('Contact', 2)];

    expect(at(objects, { Account: 1, Contact: 0 })).toEqual([['Account', 1]]);
  });

  it('keeps one record per row for an entry of rows, the others taking what remains', () => {
    const objects = [entry('Account', 2, 2), entry('Account', 6)];

    expect(at(objects, { Account: 5 })).toEqual([
      ['Account', 2],
      ['Account', 3],
    ]);
    expect(at(objects, { Account: 1 })).toEqual([['Account', 2]]);
  });
});

describe('the entries of a template, by object', () => {
  it('keeps the order given, of the objects and of their entries', () => {
    const accounts = [
      { objectApiName: 'Account', recordCount: 3 },
      { objectApiName: 'Account', recordCount: 5 },
    ];
    const contact = { objectApiName: 'Contact', recordCount: 1 };
    expect([...seedEntriesByObject([accounts[0], contact, accounts[1]])]).toEqual([
      ['Account', accounts],
      ['Contact', [contact]],
    ]);
  });
});

describe('a number shared out', () => {
  it('gives each its part, one at least while there are enough', () => {
    expect(seedSharesOf(10, [6, 4])).toEqual([6, 4]);
    expect(seedSharesOf(4, [4, 3])).toEqual([2, 2]);
    expect(seedSharesOf(20, [3, 1])).toEqual([15, 5]);
    expect(seedSharesOf(11, [500, 1])).toEqual([10, 1]);
    expect(seedSharesOf(5, [100, 1, 1])).toEqual([3, 1, 1]);
    expect(seedSharesOf(1, [4, 3])).toEqual([1, 0]);
    expect(seedSharesOf(0, [4, 3])).toEqual([0, 0]);
  });
});

describe('what a seed stopped before its end still had to write', () => {
  const template = [entry('Account', 30), entry('Contact', 60), entry('Case', 12)];
  const reached = (objectApiName: string, created: number, failed = 0, errors: string[] = []) => ({
    objectApiName,
    recordsCreated: created,
    recordsFailed: failed,
    errors,
  });

  it('is what is left of the last object it wrote, and every object it never reached', () => {
    // The accounts went in whole but for two refused: nothing of them is left.
    const results = [reached('Account', 28, 2, ['REFUSED']), reached('Contact', 20)];

    expect(counts(seedLeftToWrite(template, results))).toEqual([
      ['Contact', 40],
      ['Case', 12],
    ]);
  });

  it('is the whole template of a seed stopped before its first record', () => {
    expect(counts(seedLeftToWrite(template, []))).toEqual(counts(seedObjectRecords(template)));
  });

  it('is nothing of an object it skipped, nor of roles linked to the ones the platform wrote', () => {
    expect(
      counts(
        seedLeftToWrite(template, [
          reached('Account', 0, 0, ['Skipped: this org has no Account for the user.']),
        ]),
      ),
    ).toEqual([
      ['Contact', 60],
      ['Case', 12],
    ]);
    const roles = {
      ...reached('OpportunityContactRole', 1),
      writtenByThePlatform: { records: 4, given: 4 },
    };
    expect(seedLeftToWrite([entry('OpportunityContactRole', 5)], [roles])).toEqual([]);
  });

  it('is the whole of an object its first call was stopped before, whatever stopped it', () => {
    const results = [
      reached('Account', 30),
      reached('Contact', 0, 0, ['The run file took no line']),
    ];

    expect(counts(seedLeftToWrite(template, results))).toEqual([
      ['Contact', 60],
      ['Case', 12],
    ]);
  });
});
