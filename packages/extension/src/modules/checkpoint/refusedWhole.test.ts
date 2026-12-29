import { describe, expect, it } from 'vitest';

import { WORDS_KEPT } from './refusedValues.js';
import { RefusedWhole } from './refusedWhole.js';

const id = (n: number): string => `003${String(n).padStart(12, '0')}`;

describe('RefusedWhole', () => {
  it('says each record in the org’s words for it, of the write it refused it', () => {
    const refused = new RefusedWhole<'restore' | 'removal'>((words) => words.toLowerCase());
    refused.add('restore', 'Contact', id(1), 'UNABLE_TO_LOCK_ROW: busy');
    refused.add('restore', 'Contact', id(2), 'INVALID_EMAIL_ADDRESS: not one');
    refused.add('removal', 'Contact', id(1), 'DELETE_FAILED: held');
    // Said once: what a later call of the pass answered of it does not replace it.
    refused.add('restore', 'Contact', id(1), 'INVALID_EMAIL_ADDRESS: not one');

    expect(refused.wordsOf('restore', 'Contact', `${id(1)}AAA`)).toBe('unable_to_lock_row: busy');
    expect(refused.wordsOf('restore', 'Contact', id(2))).toBe('invalid_email_address: not one');
    expect(refused.wordsOf('removal', 'Contact', id(1))).toBe('delete_failed: held');
    expect(refused.wordsOf('removal', 'Contact', id(2))).toBeUndefined();
    expect(refused.wordsOf('restore', 'Account', id(1))).toBeUndefined();
  });

  it('keeps a record in the first words of its own code, once the org has said it in many', () => {
    const refused = new RefusedWhole<'removal'>((words) => words);
    for (let n = 0; n < WORDS_KEPT + 2; n++) {
      refused.add('removal', 'Account', id(n), `DELETE_FAILED: ${n} is named elsewhere`);
    }
    refused.add('removal', 'Account', id(100), 'UNABLE_TO_LOCK_ROW: 100 is busy');
    refused.add('removal', 'Account', id(101), 'UNABLE_TO_LOCK_ROW: 101 is busy');

    const said = (n: number): string | undefined => refused.wordsOf('removal', 'Account', id(n));
    expect(said(WORDS_KEPT - 1)).toBe(`DELETE_FAILED: ${WORDS_KEPT - 1} is named elsewhere`);
    expect(said(WORDS_KEPT + 1)).toBe('DELETE_FAILED: 0 is named elsewhere');
    // Never in those of another code, however many there were before it.
    expect(said(100)).toBe('UNABLE_TO_LOCK_ROW: 100 is busy');
    expect(said(101)).toBe('UNABLE_TO_LOCK_ROW: 100 is busy');
  });
});
