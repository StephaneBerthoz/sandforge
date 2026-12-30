import { describe, expect, it } from 'vitest';

import { peopleNotLookedForWords } from './people-not-looked-for.js';

describe('peopleNotLookedForWords', () => {
  it('says how many, of which object, which records point at them, why, and what to do', () => {
    expect(
      peopleNotLookedForWords({
        peopleNotRead: [
          { objectApiName: 'Contact', code: 'INVALID_FIELD', people: 2, from: ['Case', 'Task'] },
          { objectApiName: 'Lead', code: 'RECORD_NOT_VISIBLE', people: 1, from: ['Case'] },
          { objectApiName: 'CaseContactRole', code: 'INSUFFICIENT_ACCESS', from: ['Case'] },
        ],
      }),
    ).toEqual([
      'the names of 2 Contact records the Case, Task records point at, which could not be read ' +
        '(INVALID_FIELD)',
      'the name of 1 Lead record the Case records point at, which could not be read ' +
        '(RECORD_NOT_VISIBLE)',
      'the people the Case records lead to through CaseContactRole, which could not be read ' +
        '(INSUFFICIENT_ACCESS). A text may still hold one of these names: give the user who reads ' +
        'them access to these records and to the fields that hold their names, then verify again',
    ]);
  });

  it('says the users of a run that kept the same owners, and nothing of one that looked for everyone', () => {
    expect(peopleNotLookedForWords({ ownersKept: true })).toEqual([
      'the names of users: the run kept the same owners',
    ]);
    expect(peopleNotLookedForWords({})).toEqual([]);
  });
});
