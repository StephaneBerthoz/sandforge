import { describe, expect, it } from 'vitest';

import { PostsMade, RECORDS_WITH_POSTS_KEPT } from './postsMade.js';

describe('PostsMade', () => {
  it('keeps of each record saved with a post its saves, the fields sent and why', () => {
    const made = new PostsMade();
    made.note('Contact', 'a', ['Id', 'Title'], 'held');
    made.note('Contact', 'a', ['Id', 'LastName'], 'character');
    made.note('Contact', 'b', ['LastName'], 'refused');

    expect([...made.of('Contact')]).toEqual([
      [
        'a',
        { saves: 2, fields: new Set(['Title', 'LastName']), why: new Set(['held', 'character']) },
      ],
      ['b', { saves: 1, fields: new Set(['LastName']), why: new Set(['refused']) }],
    ]);
    expect(made.of('Lead').size).toBe(0);
  });

  it('keeps the first records alone of a run of many', () => {
    const made = new PostsMade();
    for (let n = 0; n < RECORDS_WITH_POSTS_KEPT + 5; n++) {
      made.note('Contact', String(n), ['LastName'], 'refused');
    }
    made.note('Contact', '0', ['LastName'], 'refused');
    expect(made.of('Contact').size).toBe(RECORDS_WITH_POSTS_KEPT);
    expect(made.of('Contact').get('0')?.saves).toBe(2);
  });
});
