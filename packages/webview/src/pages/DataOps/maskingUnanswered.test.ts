import { describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import { mayMaskWords, unansweredWords } from './maskingUnanswered';

const t = i18n.getFixedT('en');

describe('the records of the call a masking stopped during', () => {
  it('may still be masked until the call is over, and may have been from then on', () => {
    const until = new Date(Date.now() + 5 * 60_000).toISOString();
    expect(mayMaskWords(t, { records: 2_000, until })).toMatch(
      /got no answer: until .+, the org may still mask the 2,000 records it was sent\.$/,
    );
    const over = 'the org may have masked the 1 record it was sent.';
    expect(mayMaskWords(t, { records: 1 })).toContain(over);
    // A page left open: the call is over by the time it is read again.
    const gone = new Date(Date.now() - 1_000).toISOString();
    expect(mayMaskWords(t, { records: 1, until: gone })).toContain(over);
  });

  it('come back with the backup, once the call is over, or are said held by none', () => {
    const until = new Date(Date.now() + 5 * 60_000).toISOString();
    expect(unansweredWords(t, { records: 2, until, inBackup: true })).toMatch(
      / Restore its backup from then on to get their values back\.$/,
    );
    expect(unansweredWords(t, { records: 2, inBackup: true })).toMatch(
      / Restore its backup to get their values back\.$/,
    );
    expect(unansweredWords(t, { records: 2, until })).toMatch(
      / No backup kept here holds the values they had\.$/,
    );
  });
});
