import { describe, expect, it } from 'vitest';
import i18n from '../i18n';
import { loadRefusalWords } from './refusalWordsLoader';

describe('loadRefusalWords', () => {
  it('brings the words of what SandForge refuses, and their English', async () => {
    const words = await loadRefusalWords();
    expect(words.refusalText(i18n.t, 'Schedule not found: 6f1e')).toBe(
      'This schedule is no longer there: another window may have deleted it.',
    );
  });
});
