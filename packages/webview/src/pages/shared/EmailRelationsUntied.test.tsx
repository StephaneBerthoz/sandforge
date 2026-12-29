import { afterEach, describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { EmailRelationsUntied } from './EmailRelationsUntied';

describe('EmailRelationsUntied', () => {
  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('says how many are tied to nobody, and what they miss', () => {
    render(<EmailRelationsUntied count={1200} testId="untied" />);
    expect(screen.getByTestId('untied').textContent).toBe(
      'Of them, email relations tied to nobody, no match being found in the target for their contact, lead or user: 1,200',
    );
  });

  it('says which rule keeps the type a dataset goes without', () => {
    render(<EmailRelationsUntied count={2} missing="type" testId="untied" />);
    expect(screen.getByTestId('untied').textContent).toContain(
      'Extract it again with rules that keep EmailMessageRelation.RelationType.',
    );
  });

  it('shows nothing for none', () => {
    const { container } = render(<EmailRelationsUntied testId="untied" />);
    expect(container.textContent).toBe('');
  });

  it('says it in French', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    render(<EmailRelationsUntied count={2} missing="dataset" testId="untied" />);
    expect(screen.getByTestId('untied').textContent).toContain("relations d'e-mail");
  });
});
