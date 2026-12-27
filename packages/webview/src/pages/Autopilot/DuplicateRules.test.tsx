import { afterEach, describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { DuplicateRules } from './DuplicateRules';

const RULES = {
  objects: [
    { objectApiName: 'Account', rules: ['Same account'] },
    { objectApiName: 'Contact', rules: ['Same contact', 'Same email'] },
  ],
};

describe('DuplicateRules', () => {
  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('names the rules per object, and says what stays of what one reports', () => {
    const { rerender } = render(<DuplicateRules rules={RULES} target="QA" testId="rules" />);

    const text = screen.getByTestId('rules').textContent;
    expect(text).toContain('Duplicate rules of QA active on what this run writes');
    expect(text).toContain('Account: Same account');
    expect(text).toContain('Contact: Same contact, Same email');
    expect(text).toContain('a duplicate record set, stays in QA, empty');

    rerender(<DuplicateRules rules={RULES} target="QA" ofRun testId="rules" />);
    expect(screen.getByTestId('rules').textContent).toContain(
      'Duplicate rules of QA active on what this run wrote',
    );
  });

  it('says they could not be read, and why', () => {
    render(
      <DuplicateRules rules={{ objects: [], unread: 'NO_ACCESS' }} target="QA" testId="rules" />,
    );
    expect(screen.getByTestId('rules').textContent).toContain(
      'The duplicate rules of QA could not be read (NO_ACCESS)',
    );
  });

  it('shows nothing where no rule watches the objects', () => {
    render(<DuplicateRules rules={{ objects: [] }} target="QA" testId="rules" />);
    expect(screen.queryByTestId('rules')).toBeNull();
  });

  it('is written in the interface language', async () => {
    await act(async () => {
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
    });
    render(<DuplicateRules rules={RULES} target="QA" testId="rules" />);
    expect(screen.getByTestId('rules').textContent).toContain(
      fr.autopilot.duplicates.title.replace('{{target}}', 'QA'),
    );
  });
});
