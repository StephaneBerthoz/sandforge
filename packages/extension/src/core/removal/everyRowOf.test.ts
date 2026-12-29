import { describe, expect, it } from 'vitest';

import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { everyRowOf } from './everyRowOf.js';

const id = (n: number): string => `0GL${String(n).padStart(12, '0')}AAA`;
const SET = `0GK${'0'.repeat(11)}1AAA`;
const STATEMENT = `SELECT Id, DuplicateRecordSetId FROM DuplicateRecordItem WHERE DuplicateRecordSetId IN ('${SET}')`;

/** An org holding `count` items of a set, last id first, that answers `page` rows at most. */
function orgOf(count: number, page = 2_000) {
  const rows = Array.from({ length: count }, (_, n) => ({
    Id: id(count - n),
    DuplicateRecordSetId: SET,
  }));
  const asked: string[] = [];
  return {
    asked,
    ask: async (soql: string) => {
      asked.push(soql);
      const told = selectFrom(rows, parseSoql(soql));
      return { totalSize: told.length, records: told.slice(0, page) };
    },
  };
}

describe('everyRowOf', () => {
  it('sends the statement as it is, once, when it answers all there is', async () => {
    const org = orgOf(1_999);

    expect(await everyRowOf(org.ask, `${STATEMENT} LIMIT 2000`)).toHaveLength(1_999);
    expect(org.asked).toEqual([`${STATEMENT} LIMIT 2000`]);
  });

  it('reads on by id past a read that filled its limit, telling each row once', async () => {
    const org = orgOf(4_500);

    const rows = await everyRowOf(org.ask, `${STATEMENT} LIMIT 2000`);

    expect(new Set(rows.map((row) => row.Id)).size).toBe(4_500);
    expect(rows).toHaveLength(4_500);
    expect(org.asked.slice(1)).toEqual([
      `${STATEMENT} ORDER BY Id LIMIT 2000`,
      `${STATEMENT} AND Id > '${id(2_000)}' ORDER BY Id LIMIT 2000`,
      `${STATEMENT} AND Id > '${id(4_000)}' ORDER BY Id LIMIT 2000`,
    ]);
  });

  it('reads on past the first page of a statement without a limit, and past a page shorter than asked', async () => {
    const org = orgOf(900, 400);

    expect(await everyRowOf(org.ask, STATEMENT)).toHaveLength(900);
    expect(org.asked).toHaveLength(4);
  });

  it('refuses as the org does, on any page', async () => {
    const org = orgOf(2_500);
    const ask = async (soql: string) => {
      if (soql.includes('Id >')) throw new Error('REQUEST_LIMIT_EXCEEDED');
      return org.ask(soql);
    };

    await expect(everyRowOf(ask, STATEMENT)).rejects.toThrow('REQUEST_LIMIT_EXCEEDED');
  });
});
