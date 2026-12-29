import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { HeldInKeysLines, HeldInKeysResult } from './HeldInKeysResult';

const textOf = (testId: string): string | null => screen.getByTestId(testId).textContent;

const HELD = { Contact: { Badge__c: 1, Legacy_Key__c: 1200 }, Case: { Ticket_Key__c: 2 } };

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('en');
});

describe('HeldInKeysResult', () => {
  it('names each key with its records, why it stays and what has it replaced', () => {
    render(<HeldInKeysResult held={HELD} />);

    expect(screen.getByRole('heading', { name: 'Keys kept as read' })).toBeDefined();
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Contact.Badge__c: personal data on 1 record',
      'Contact.Legacy_Key__c: personal data on 1,200 records',
      'Case.Ticket_Key__c: personal data on 2 records',
    ]);
    expect(textOf('held-in-keys')).toContain('is a key a write finds records by');
    expect(textOf('held-in-keys')).toContain('classify it as personal in the source org');
  });

  it('speaks the language of the panel', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    render(<HeldInKeysResult held={HELD} />);

    expect(textOf('held-in-keys')).toContain(
      'Contact.Badge__c : données personnelles sur 1 enregistrement',
    );
  });
});

describe('HeldInKeysLines', () => {
  it('says nothing of keys that hold none', () => {
    const { container } = render(<HeldInKeysLines held={{}} />);
    expect(container.textContent).toBe('');
  });
});
