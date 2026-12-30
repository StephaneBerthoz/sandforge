import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { loadSchemaIssues } from '../../utils/schemaIssuesLoader';
import { SchemaIssueText } from './SchemaIssueText';

// The text is still on the page: it says its words anew.
afterEach(async () => {
  await act(async () => {
    await i18n.changeLanguage('en');
  });
});

describe('SchemaIssueText', () => {
  it('says a line of a refusal in the language of the page, once its words are in', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    render(
      <p data-testid="line">
        <SchemaIssueText line="topics: Too small: expected array to have >=3 items" />
      </p>,
    );
    await act(async () => {
      await loadSchemaIssues();
    });
    expect(screen.getByTestId('line').textContent).toBe(
      'topics : La liste est trop courte. Éléments au moins : 3.',
    );
  });
});
