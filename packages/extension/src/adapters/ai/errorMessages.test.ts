import { describe, it, expect } from 'vitest';

import { AI_ERROR_KINDS } from './errorClassifier.js';
import { AI_ERROR_MESSAGES, englishErrorMessage, retryTime } from './errorMessages.js';

describe('the messages of a failed AI call', () => {
  it('there is one for each kind the classifier gives, and no other', () => {
    expect(Object.keys(AI_ERROR_MESSAGES).sort()).toEqual([...AI_ERROR_KINDS].sort());
    expect(new Set(Object.values(AI_ERROR_MESSAGES)).size).toBe(AI_ERROR_KINDS.length);
  });

  it.each(AI_ERROR_KINDS)('%s: whole sentences, with no code in them', (kind) => {
    const message = englishErrorMessage(kind, new Date(2026, 5, 1, 14, 30));
    expect(message).toMatch(/^[A-Z][^]*\.$/);
    expect(message).not.toMatch(/\[|\{|\b[45]\d\d\b|circuit|breaker/i);
  });

  it('gives a time to ask again when waiting is what it takes', () => {
    const timed = AI_ERROR_KINDS.filter((kind) => AI_ERROR_MESSAGES[kind].includes('{0}'));
    expect(timed).toEqual(['overloaded', 'rate-limit', 'paused']);
  });
});

describe('retryTime', () => {
  const now = new Date(2026, 5, 1, 14, 30, 5);

  it('is the whole minute after the wait: earlier, the service refuses again', () => {
    expect(retryTime(new Date(2026, 5, 1, 14, 30, 35), 'fr', now)).toBe('14:31');
    expect(retryTime(new Date(2026, 5, 1, 14, 31, 0), 'fr', now)).toBe('14:31');
  });

  it('names the day when it is not today', () => {
    const at = new Date(2026, 5, 2, 9, 0);
    expect(retryTime(at, 'fr', now)).toBe(
      at.toLocaleString('fr', {
        day: 'numeric',
        month: 'long',
        hour: '2-digit',
        minute: '2-digit',
      }),
    );
    expect(retryTime(at, 'fr', now)).toContain('2 juin');
  });
});
