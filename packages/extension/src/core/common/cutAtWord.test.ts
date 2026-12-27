import { describe, expect, it } from 'vitest';
import { cutAtWord } from './cutAtWord.js';

describe('cutAtWord', () => {
  it('leaves a text that fits as it is', () => {
    expect(cutAtWord('It fits.', 8)).toBe('It fits.');
  });

  it('ends on the last whole sentence that fits', () => {
    expect(cutAtWord('The proxy refused the call. Ask whoever runs it to allow it.', 40)).toBe(
      'The proxy refused the call.',
    );
  });

  it('ends on a whole word where the sentences that fit say too little', () => {
    const cut = cutAtWord('No. The proxy this machine goes through, refused the call.', 42);

    expect(cut).toBe('No. The proxy this machine goes through…');
    expect(cut.length).toBeLessThanOrEqual(42);
  });

  it('cuts a word that is longer than the limit alone', () => {
    expect(cutAtWord('x'.repeat(50), 10)).toBe(`${'x'.repeat(9)}…`);
  });

  it('takes a dot inside a word, a host or a version, for no end', () => {
    expect(cutAtWord('login.salesforce.com could not be reached from here', 30)).toBe(
      'login.salesforce.com could…',
    );
  });
});
