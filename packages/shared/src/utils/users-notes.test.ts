import { describe, expect, it } from 'vitest';

import { actNote } from './act-notes.js';

const LEFT = 'jane.qa@maple.com.uat: QA_Tools: run 3 was stopped as it';

describe('the notes of a run of users', () => {
  it.each([
    [
      "runs 1 and 2 never read the answer of a call that had 12 change(s) to make: 4 of them read in the org, and taken as the run's",
      'unanswered',
      { sentBy: '1 and 2', count: 12, made: 4 },
    ],
    [
      `${LEFT} gave it, and the org would not say whether the user has it (QUERY_TIMEOUT: too long): a removal reads it again`,
      'accessUnread',
      {
        user: 'jane.qa@maple.com.uat',
        thing: 'QA_Tools',
        run: '3',
        why: 'QUERY_TIMEOUT: too long',
      },
    ],
    [
      `${LEFT} gave it, and the org dates it from no time it says, not from that call: take it back in Setup if nobody else gave it`,
      'undated',
      { user: 'jane.qa@maple.com.uat', thing: 'QA_Tools', run: '3' },
    ],
    [
      `${LEFT} gave it, and the org dates it 2026-11-20T07:00:00.000+0000, not from that call: take it back in Setup if nobody else gave it`,
      'datedElsewhere',
      {
        user: 'jane.qa@maple.com.uat',
        thing: 'QA_Tools',
        run: '3',
        since: '2026-11-20T07:00:00.000+0000',
      },
    ],
    ['and 6 more', 'more', { count: 6 }],
  ])('knows "%s"', (said, key, params) => {
    expect(actNote(said)).toEqual({ code: `actNotes.users.${key}`, params, message: said });
  });
});
