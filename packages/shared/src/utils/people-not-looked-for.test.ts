import { describe, expect, it } from 'vitest';

import { PAST_THE_NAMES_HELD } from '../types/maskingVerification.types.js';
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
      'the names the Case records lead to through CaseContactRole, which could not be read ' +
        '(INSUFFICIENT_ACCESS). A text may still hold one of these names: give the user who reads ' +
        'them access to these records and to the fields that hold their names, then verify again',
    ]);
  });

  it('says apart those past the names it holds, whose texts someone is to read', () => {
    const past = { objectApiName: 'Account', code: PAST_THE_NAMES_HELD, from: ['Contact', 'Case'] };
    const said =
      'the names of 3 Account records the Contact, Case records point at, past the most names a ' +
      'verification holds: read the texts of these records';
    expect(peopleNotLookedForWords({ peopleNotRead: [{ ...past, people: 3 }] })).toEqual([said]);

    const refused = { objectApiName: 'Lead', code: 'INVALID_FIELD', people: 1, from: ['Task'] };
    const lines = peopleNotLookedForWords({ peopleNotRead: [refused, { ...past, people: 3 }] });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(said);
    expect(lines[1]).toMatch(/^the name of 1 Lead record .+\. A text may still hold one of these/);
  });

  it('asks to verify again for those the org did not answer for, and access for those it refuses alone', () => {
    const cut = { objectApiName: 'User', code: 'ECONNRESET', people: 2, from: ['Task'] };
    const refused = { objectApiName: 'Lead', code: 'INVALID_FIELD', people: 1, from: ['Task'] };
    const answered = 'verify again once the org answers';
    expect(peopleNotLookedForWords({ peopleNotRead: [{ ...cut, mayPass: true }] })).toEqual([
      'the names of 2 User records the Task records point at, which could not be read ' +
        `(ECONNRESET). A text may still hold one of these names: ${answered}`,
    ]);
    const lines = peopleNotLookedForWords({ peopleNotRead: [refused, { ...cut, mayPass: true }] });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain(answered);
    expect(lines[1]).toMatch(/^the name of 1 Lead record .+: give the user who reads them access/);
  });

  it('says the users of a run that kept the same owners, and nothing of one that looked for everyone', () => {
    expect(peopleNotLookedForWords({ ownersKept: true })).toEqual([
      'the names of users: the run kept the same owners',
    ]);
    expect(peopleNotLookedForWords({})).toEqual([]);
  });
});
