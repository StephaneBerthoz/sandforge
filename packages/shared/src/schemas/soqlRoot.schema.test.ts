import { describe, expect, it } from 'vitest';

import { SOQL_NEWEST_FIRST, isSoqlOrderBy, isSoqlWhereFragment } from '../utils/soqlRoot.js';
import { soqlOrderBySchema, soqlWhereFragmentSchema } from './soqlRoot.schema.js';

/*
 * The Forge page checks a query as it is typed with isSoqlWhereFragment and
 * isSoqlOrderBy, which hold no zod; the extension, the command line and
 * sandforge.yaml with these schemas. Both have to take the same text.
 */

const WHERES = [
  '',
  'x',
  "Industry = 'Energy'",
  "Name = 'x';",
  "Name = 'x' ;  ",
  "Name = 'a;b'",
  'Name = null --',
  "Name LIKE '%--%'",
  'Name /* x */ = null',
  'Name = 1 */',
  'x'.repeat(511),
  'x'.repeat(512),
  'x'.repeat(513),
  // Two UTF-16 units each, and one character as zod counts a string's length.
  '😀'.repeat(256),
  '😀'.repeat(300),
  '😀'.repeat(512),
  '😀'.repeat(513),
  `${'x'.repeat(511)}😀`,
  `${'x'.repeat(512)}😀`,
  '\uD83D',
  '\uD83D'.repeat(513),
  '\n',
  ';',
];

const ORDER_BYS = [
  '',
  'Id',
  SOQL_NEWEST_FIRST,
  'Account.Owner.Name ASC NULLS FIRST, Id desc nulls last',
  'a.b.c.d.e.f',
  'a.b.c.d.e',
  'Name; DELETE',
  'CreatedDate DESC LIMIT 5',
  "Name = 'x'",
  `Name, ${'x'.repeat(200)}`,
  'x'.repeat(80),
  'x'.repeat(81),
  'Name😀',
  `Id, ${'😀'.repeat(150)}`,
  `${'A'.repeat(79)},${'B'.repeat(79)},${'C'.repeat(40)}`,
  `${'A'.repeat(79)},${'B'.repeat(79)},${'C'.repeat(41)}`,
  'Id DESC NULLS',
  'Id ,',
  ' Id ',
  'CALENDAR_YEAR(CreatedDate)',
];

describe('the schemas of a query’s clauses', () => {
  it.each(WHERES)('take a condition as isSoqlWhereFragment does: %j', (where) => {
    expect(soqlWhereFragmentSchema.safeParse(where).success).toBe(isSoqlWhereFragment(where));
  });

  it.each(ORDER_BYS)('take an ORDER BY as isSoqlOrderBy does: %j', (orderBy) => {
    expect(soqlOrderBySchema.safeParse(orderBy).success).toBe(isSoqlOrderBy(orderBy));
  });

  it('take both kinds of text, past and within their bounds', () => {
    const taken = [...WHERES.map(isSoqlWhereFragment), ...ORDER_BYS.map(isSoqlOrderBy)];
    expect(taken).toContain(true);
    expect(taken).toContain(false);
  });

  it('refuse what is no text', () => {
    for (const value of [undefined, null, 5, ['Id'], { where: 'x' }]) {
      expect(soqlWhereFragmentSchema.safeParse(value).success).toBe(false);
      expect(soqlOrderBySchema.safeParse(value).success).toBe(false);
    }
  });

  it('say what is wrong in the words they had', () => {
    expect(soqlWhereFragmentSchema.safeParse('Name = null --').error?.issues[0]?.message).toBe(
      'SOQL filter must not contain comment markers (--, /*, */) or trailing semicolon',
    );
    expect(soqlOrderBySchema.safeParse("Name = 'x'").error?.issues[0]?.message).toBe(
      'An ORDER BY takes field paths, each with ASC or DESC and NULLS FIRST or LAST, separated by commas',
    );
    // Too long, said as too long alone: the rule of the clause is not named.
    expect(soqlWhereFragmentSchema.safeParse('x'.repeat(513)).error?.issues).toHaveLength(1);
  });
});
