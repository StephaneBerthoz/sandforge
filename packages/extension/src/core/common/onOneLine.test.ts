import { describe, expect, it } from 'vitest';
import { onOneLine } from './onOneLine.js';

describe('onOneLine', () => {
  it('joins the lines of a message by a space, blank ones and the spaces around each left out', () => {
    expect(onOneLine('This account is blocked.\r\n\r\n  Call its owner first.\n')).toBe(
      'This account is blocked. Call its owner first.',
    );
    expect(onOneLine('Guard: execution of BeforeDelete\n\ncaused by: refused\rtwice')).toBe(
      'Guard: execution of BeforeDelete caused by: refused twice',
    );
  });

  it('gives a message of one line back as it is, its own spaces with it', () => {
    expect(onOneLine('  two  spaces ')).toBe('  two  spaces ');
    expect(onOneLine('')).toBe('');
  });
});
