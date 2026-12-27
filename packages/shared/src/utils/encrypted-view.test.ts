import { describe, expect, it } from 'vitest';
import { encryptedViewWords } from './encrypted-view.js';

describe('encryptedViewWords', () => {
  it('says the permission is lacking only when the org said so, and else why it could not be read', () => {
    expect(encryptedViewWords(undefined)).toBe('the user lacks View Encrypted Data');
    expect(encryptedViewWords('ECONNRESET')).toBe(
      'whether the user has View Encrypted Data could not be read (ECONNRESET)',
    );
    expect(encryptedViewWords(undefined, 'the user the source is read as')).toBe(
      'the user the source is read as lacks View Encrypted Data',
    );
  });
});
