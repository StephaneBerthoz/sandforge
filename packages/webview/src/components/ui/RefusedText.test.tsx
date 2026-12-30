import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { loadRefusalWords } from '../../utils/refusalWordsLoader';
import { RefusedText } from './RefusedText';

// The text is still on the page: it says its words anew.
afterEach(async () => {
  await act(async () => {
    await i18n.changeLanguage('en');
  });
});

describe('RefusedText', () => {
  it('says what was refused in the interface language', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    render(
      <p data-testid="said">
        <RefusedText text="Its newest record was not read." />
      </p>,
    );
    await act(async () => {
      await loadRefusalWords();
    });
    expect(screen.getByTestId('said').textContent).toBe(fr.refusals.newestUnread);
  });
});
