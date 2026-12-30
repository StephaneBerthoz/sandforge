import { describe, expect, it } from 'vitest';
import {
  asItWritesWords,
  DELETES_ALONE,
  previewUnreadOf,
  removalDoesWords,
  writesOfSteps,
} from './removalWrites.js';

const NOTHING = { bringsBack: false, givesBack: false, deletes: false };
const GIVES_BACK = { ...NOTHING, givesBack: true };

describe('the words of what a removal writes', () => {
  it('speaks of deletes for a run that only created records', () => {
    expect(asItWritesWords(DELETES_ALONE)).toBe('deletes the records');
    expect(previewUnreadOf(DELETES_ALONE)).toBe(
      "not read by a preview: what the target's automation does as the records are deleted — a " +
        'trigger or a flow that deletes, keeps or creates other records — and what the org then ' +
        'refuses to delete for a reason of its own',
    );
    expect(removalDoesWords(DELETES_ALONE)).toBe(
      'deletes the records the run created, into the recycle bin',
    );
  });

  it('speaks of none for a run that only wrote over records', () => {
    expect(asItWritesWords(GIVES_BACK)).toBe('gives back the values from before the run');
    expect(previewUnreadOf(GIVES_BACK)).toBe(
      "not read by a preview: what the target's automation does as values are given back — a " +
        'trigger or a flow that changes, deletes or creates other records — and what the org ' +
        'then refuses to write for a reason of its own',
    );
    expect(removalDoesWords(GIVES_BACK)).toBe(
      'gives the records the run wrote over their values from before back, and deletes none',
    );
  });

  it('says each of what a removal does more of than one, in the order it writes', () => {
    const both = { ...GIVES_BACK, deletes: true };
    expect(asItWritesWords(both)).toBe(
      'gives back the values from before the run and deletes records',
    );
    expect(previewUnreadOf(both)).toMatch(
      /as values are given back and records are deleted — .* refuses to write or delete for /,
    );
    expect(removalDoesWords({ ...both, bringsBack: true })).toBe(
      'brings back from the recycle bin the records the run deleted, gives the records the run ' +
        'wrote over their values from before back and deletes the records the run created, into ' +
        'the recycle bin',
    );
  });

  it('says there is nothing left to do of a run whose removals took it all', () => {
    expect(removalDoesWords(NOTHING)).toBe('has nothing left of the run to delete or to give back');
    expect(asItWritesWords(NOTHING)).toBe('writes');
  });

  it('reads them from the steps of the removal, an activated order set back to Draft among the deletes', () => {
    expect(writesOfSteps({ giveBack: ['Lead'], delete: [] })).toEqual(GIVES_BACK);
    expect(writesOfSteps({ setToDraft: ['Order'], bringBack: ['Case'] })).toEqual({
      bringsBack: true,
      givesBack: false,
      deletes: true,
    });
  });
});
