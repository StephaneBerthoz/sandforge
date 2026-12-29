import { describe, expect, it } from 'vitest';

import type { GivenWithout } from '../sync/SyncRunRestore.js';

import { RefusedValues, WORDS_KEPT } from './refusedValues.js';

const RELATION = 'AccountContactRelation';
const id = (n: number): string => `07k${String(n).padStart(12, '0')}`;
const without = (...said: Array<[n: number, fields: string[], ...words: string[]]>) =>
  new Map<string, GivenWithout>(said.map(([n, fields, ...words]) => [id(n), { fields, words }]));

describe('RefusedValues', () => {
  it('says each record in the words of its own refusals, not in those of the first of its object', () => {
    const values = new RefusedValues((words) => words.toUpperCase());
    values.add(
      RELATION,
      without(
        [1, ['Roles'], 'roles: no'],
        [2, ['Level__c'], 'level: no'],
        [3, ['Roles', 'Level__c'], 'roles: no', 'level: no'],
      ),
    );
    values.add('Contact', without([4, ['Title'], 'title: no']));
    values.add(RELATION, undefined);

    expect([1, 2, 3, 4].map((n) => values.wordsOf(RELATION, `${id(n)}AAA`))).toEqual([
      'ROLES: NO',
      'LEVEL: NO',
      'ROLES: NO; LEVEL: NO',
      undefined,
    ]);
    expect(values.wordsOf('Contact', id(4))).toBe('TITLE: NO');
    expect(values.wordsOf('Case', id(4))).toBeUndefined();
  });

  it('keeps a record in the words of the first refused on its own fields, once the org has said it in many', () => {
    const values = new RefusedValues((words) => words);
    const many = Array.from({ length: WORDS_KEPT + 2 }, (_, n) => n);
    values.add(
      RELATION,
      without(
        ...many.map((n): [number, string[], string] => [n, ['Roles'], `roles: no for ${n}`]),
        [100, ['Level__c'], 'level: no'],
        [101, ['Level__c'], 'level: no for 101'],
      ),
    );

    expect(values.wordsOf(RELATION, id(WORDS_KEPT - 1))).toBe(`roles: no for ${WORDS_KEPT - 1}`);
    expect(values.wordsOf(RELATION, id(WORDS_KEPT))).toBe('roles: no for 0');
    expect(values.wordsOf(RELATION, id(WORDS_KEPT + 1))).toBe('roles: no for 0');
    // Never in those of another field, however many there were before it.
    expect(values.wordsOf(RELATION, id(100))).toBe('level: no');
    expect(values.wordsOf(RELATION, id(101))).toBe('level: no');
  });

  it('leaves of the reasons of an object those a record refused whole may have been refused for', () => {
    const values = new RefusedValues((words) => words);
    values.add(RELATION, without([1, ['Roles', 'Level__c'], 'roles: no', 'level: no']));

    expect(values.ofWholeRecords(RELATION, ['roles: no', 'level: no', 'locked'])).toEqual([
      'locked',
    ]);
    expect(values.ofWholeRecords(RELATION, ['roles: no'])).toEqual(['roles: no']);
    expect(values.ofWholeRecords('Contact', ['roles: no'])).toEqual(['roles: no']);
  });
});
