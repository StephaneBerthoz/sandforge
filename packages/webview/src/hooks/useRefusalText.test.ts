import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import fr from '../i18n/locales/fr.json';
import { loadRefusalWords, useRefusalText, useSayRefusal } from './useRefusalText';

const GONE = 'Schedule not found: 6f1e';

beforeAll(() => {
  i18n.addResourceBundle('fr', 'translation', fr, true, true);
});

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('loadRefusalWords', () => {
  it('brings the words of what SandForge refuses, and their English', async () => {
    const words = await loadRefusalWords();
    expect(words.refusalText(i18n.t, GONE)).toBe(
      'This schedule is no longer there: another window may have deleted it.',
    );
  });
});

describe('useRefusalText', () => {
  it('says a refusal in the interface language once its words are in', async () => {
    await i18n.changeLanguage('fr');
    const { result, rerender } = renderHook(({ text }) => useRefusalText(text), {
      initialProps: { text: null as string | null },
    });
    expect(result.current).toBeNull();
    rerender({ text: GONE });
    await act(async () => {
      await loadRefusalWords();
    });
    expect(result.current).toBe(fr.refusals.scheduleGone);
  });

  it('leaves a refusal as the extension wrote it in English, and nothing as nothing', () => {
    const { result, rerender } = renderHook(({ text }) => useRefusalText(text), {
      initialProps: { text: GONE as string | undefined },
    });
    expect(result.current).toBe(GONE);
    rerender({ text: undefined });
    expect(result.current).toBeUndefined();
    rerender({ text: '' });
    expect(result.current).toBe('');
  });

  it('says what an org answered without the statement it quotes, in every language', async () => {
    const said =
      'MALFORMED_QUERY: \nSELECT Id FROM\n       ^\nERROR at Row:1:Column:8\nunexpected end';
    const { result } = renderHook(() => useSayRefusal(true));
    expect(result.current(said)).toBe('MALFORMED_QUERY: unexpected end');
    await act(async () => {
      await i18n.changeLanguage('fr');
      await loadRefusalWords();
    });
    expect(result.current(said)).toBe('MALFORMED_QUERY: unexpected end');
  });

  it('says several of them, and what an org answered as it came', async () => {
    await i18n.changeLanguage('fr');
    const { result } = renderHook(() => useSayRefusal(true));
    await act(async () => {
      await loadRefusalWords();
    });
    expect([GONE, 'INVALID_TYPE'].map(result.current)).toEqual([
      fr.refusals.scheduleGone,
      'INVALID_TYPE',
    ]);
  });
});
