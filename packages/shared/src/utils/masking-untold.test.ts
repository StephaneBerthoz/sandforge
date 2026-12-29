import { describe, expect, it } from 'vitest';
import { MASKING_UNTOLD, maskingUntoldWords } from './masking-untold.js';

const KEY = 'common.stoppedMasking.refused';

describe('maskingUntoldWords', () => {
  it('says such a refusal sentence by sentence, with the object, the folder and the reason it names', () => {
    expect(
      maskingUntoldWords(
        'No more Contact records were put back: a masking left stopped on this org would leave ' +
          'them unmasked once resumed. Its journal, /srv/a.jsonl, could not be opened (EACCES: ' +
          'no; way): close what holds it, or give yourself the right to read it. Then start this ' +
          'again.',
      ),
    ).toEqual([
      { key: `${KEY}.maskingNotTold`, params: { apiName: 'Contact' } },
      { key: `${KEY}.journalUnopened`, params: { path: '/srv/a.jsonl', why: 'EACCES: no; way' } },
      { key: `${KEY}.startAgain`, params: {} },
    ]);
  });

  it('says nothing of a refusal it does not know, whole or in part', () => {
    expect(maskingUntoldWords('UNABLE_TO_LOCK_ROW: unable to obtain access')).toBeUndefined();
    expect(maskingUntoldWords('Then start this again. Or not.')).toBeUndefined();
  });

  it('holds each sentence under a key of its own', () => {
    const keys = MASKING_UNTOLD.flatMap((each) => each.keys);
    expect(new Set(keys).size).toBe(MASKING_UNTOLD.length);
  });
});
