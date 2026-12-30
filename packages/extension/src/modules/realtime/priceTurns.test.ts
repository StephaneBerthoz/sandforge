import { describe, expect, it } from 'vitest';
import { priceTurns } from './priceTurns.js';

const written = (name: string, record: object, before?: object) => ({
  name,
  record: { UnitPrice: 12, ...record },
  ...(before ? { before: { ...before } } : {}),
});
const turns = (object: string, writes: Array<ReturnType<typeof written>>): string[][] =>
  priceTurns(object, writes).map((turn) => turn.map(({ name }) => name));

const follower = written('follower', { UseStandardPrice: true });
const standard = written('standard', { UseStandardPrice: false });
const custom = written('custom', {});

describe('priceTurns', () => {
  it('sends the prices that use the standard one after the others', () => {
    expect(turns('PricebookEntry', [follower, standard, custom])).toEqual([
      ['standard', 'custom'],
      ['follower'],
    ]);
  });

  it('is told by the record of the target of a change that does not say, and by the change of one that does', () => {
    const repriced = written('repriced', {}, { UseStandardPrice: true });
    const freed = written('freed', { UseStandardPrice: false }, { UseStandardPrice: true });
    const tied = written('tied', { UseStandardPrice: true }, { UseStandardPrice: false });
    const own = written('own', {}, { UseStandardPrice: false });

    expect(turns('PricebookEntry', [repriced, freed, tied, own])).toEqual([
      ['freed', 'own'],
      ['repriced', 'tied'],
    ]);
  });

  it('leaves in one turn what has none: prices of one kind, another object', () => {
    expect(turns('PricebookEntry', [standard, custom])).toEqual([['standard', 'custom']]);
    expect(turns('PricebookEntry', [follower])).toEqual([['follower']]);
    expect(turns('Product2', [follower, standard])).toEqual([['follower', 'standard']]);
    expect(turns('PricebookEntry', [])).toEqual([]);
  });
});
