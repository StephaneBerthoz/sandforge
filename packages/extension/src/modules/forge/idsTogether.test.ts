import { describe, expect, it } from 'vitest';
import { createdTogether, idsTogether, unattributedTogether } from './idsTogether.js';

describe('the ids of a run its journal names, and those the run says itself', () => {
  it('adds the second after the first, an object the second alone names last', () => {
    expect(
      idsTogether(
        [['Account', ['a1']]],
        [
          ['Contact', ['c1']],
          ['Account', ['a2']],
          ['Case', []],
        ],
      ),
    ).toEqual([
      ['Account', ['a1', 'a2']],
      ['Contact', ['c1']],
    ]);
  });

  it('adds of what a run created the rows the journal does not name', () => {
    const inTheJournal = [{ objectApiName: 'Account', sourceIds: ['a1'] }];
    const said = [{ objectApiName: 'Account', sourceIds: ['a1', 'a2'] }];
    expect(createdTogether(inTheJournal, said, (id) => id !== 'a1')).toEqual([
      { objectApiName: 'Account', sourceIds: ['a1', 'a2'] },
    ]);
    expect(createdTogether(inTheJournal, [], () => true)).toEqual(inTheJournal);
  });

  it('adds of what jobs wrote for no row the records no row and no line names, by their fifteen characters', () => {
    const ids = ['500000000000001AAA', '500000000000002AAA', '500000000000003AAA'];
    expect(
      unattributedTogether(
        [{ objectApiName: 'Case', ids: [ids[0]] }],
        [{ objectApiName: 'Case', ids: ids.map((id) => id.slice(0, 15)) }],
        { s2: ids[1] },
      ),
    ).toEqual([{ objectApiName: 'Case', ids: [ids[0], ids[2].slice(0, 15)] }]);
  });
});
