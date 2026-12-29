import { describe, expect, it } from 'vitest';

import { undeleteStamps } from './undeleteStamps.js';

const [ONE, TWO, CHILD] = ['0CZ000000000001AAA', '0CZ000000000002AAA', '00T000000000001AAA'];
const AT = '2026-10-22T15:00:00.000Z';

/** The stamps read of `records`, and what was asked and said. */
async function read(objectApiName: string, answer: () => Promise<{ records: unknown[] }>) {
  const asked: string[] = [];
  const notes: string[] = [];
  const org = {
    query: (soql: string) => {
      asked.push(soql);
      return answer();
    },
  };
  const children = new Map([[ONE.slice(0, 15), [CHILD]]]);
  const stamps = await undeleteStamps({ org, notes }, objectApiName, [ONE, TWO], children);
  return { stamps, notes, asked };
}

describe('undeleteStamps', () => {
  it('dates what came back, and what came back with it', async () => {
    const { stamps, notes } = await read('Contact', () =>
      Promise.resolve({ records: [{ Id: ONE, LastModifiedDate: AT }, { Id: TWO }] }),
    );
    expect(stamps).toEqual({ [ONE]: AT, [CHILD]: AT });
    expect(notes).toEqual([]);
  });

  it('dates the relation of an email, which keeps no date of its last change, by its system stamp', async () => {
    const { stamps, asked } = await read('EmailMessageRelation', () =>
      Promise.resolve({ records: [{ Id: TWO, SystemModstamp: AT }] }),
    );
    expect(asked[0]).toContain('SELECT Id, SystemModstamp FROM EmailMessageRelation');
    expect(stamps).toEqual({ [TWO]: AT });
  });

  it('says what could not be read', async () => {
    const { stamps, notes } = await read('Contact', () => Promise.reject(new Error('No answer')));
    expect(stamps).toEqual({});
    expect(notes).toEqual([
      'What bringing back Contact records left on them could not be read (No answer): ' +
        'the second pass may read them as changed by someone else.',
    ]);
  });
});
