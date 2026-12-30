import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { StepText } from './StepText';
import { loadStepWords } from './stepWordsLoader';

const TEXT = 'Step "Load" was stopped before it started.';
const IN_FRENCH = "L'étape « Load » a été arrêtée avant de démarrer.";

const draw = (): void => {
  i18n.addResourceBundle('fr', 'translation', fr);
  render(
    <p data-testid="said">
      <StepText text={TEXT} />
    </p>,
  );
};
const shown = (): string | null => screen.getByTestId('said').textContent;

afterEach(async () => {
  cleanup();
  await act(() => i18n.changeLanguage('en'));
});

describe('StepText', () => {
  it('says a text in the language, once its words are in', async () => {
    await act(() => i18n.changeLanguage('fr'));
    draw();
    await act(async () => {
      await loadStepWords();
    });
    expect(shown()).toBe(IN_FRENCH);
  });

  it('follows the language as it changes', async () => {
    await act(async () => {
      await loadStepWords();
    });
    draw();
    expect(shown()).toBe(TEXT);
    await act(() => i18n.changeLanguage('fr'));
    expect(shown()).toBe(IN_FRENCH);
  });
});
