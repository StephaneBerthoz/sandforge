import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { AutopilotOneLineTexts } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { OneLineTextsResult, OneLineTextsReview } from './OneLineTexts';

const textOf = (testId: string): string | null => screen.getByTestId(testId).textContent;

const PLANNED: AutopilotOneLineTexts = {
  shortTexts: [
    { objectApiName: 'Account', fields: ['AccountNumber', 'Site'] },
    { objectApiName: 'Case', fields: ['Subject'] },
  ],
  namesFrom: [
    { objectApiName: 'Contact', records: 4_000 },
    { objectApiName: 'Account', records: 20 },
  ],
  requests: 3,
};

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('en');
});

describe('OneLineTextsReview', () => {
  it('says how many fields the run reads, whose names it reads first and in how many requests, and what stays', () => {
    render(<OneLineTextsReview texts={PLANNED} />);

    expect(textOf('step4-one-line-texts')).toContain(
      'The run will read 3 one-line text fields for the personal data in them',
    );
    expect(textOf('step4-one-line-texts-names')).toBe(
      'It reads these names before its first write, from Contact (4,000), Account (20) and from ' +
        'the people its records point at: 3 requests to the source at most, besides those of the ' +
        'records.',
    );
    expect(textOf('step4-one-line-texts')).toContain(
      'The first or last name alone of someone the record is not about stays, but for a last ' +
        'name after a title such as Mrs',
    );
    expect(textOf('step4-one-line-texts')).toContain(
      'An External ID, or a field either org holds unique, keeps its value too',
    );
    expect(textOf('step4-one-line-texts-fields')).toContain('Account: AccountNumber, Site');
    expect(screen.queryByTestId('step4-one-line-texts-unread')).toBeNull();
    expect(screen.queryByTestId('step4-one-line-texts-past')).toBeNull();
  });

  it('says no maximum where the source did not count whom a relation ties to its records', () => {
    render(<OneLineTextsReview texts={{ ...PLANNED, tiedNotCounted: true }} />);

    expect(textOf('step4-one-line-texts-names')).toBe(
      'It reads these names before its first write, from Contact (4,000), Account (20) and from ' +
        'the people its records point at: about 3 requests to the source, besides those of the ' +
        'records. The source did not count how many people a relation ties to them, the contacts ' +
        'of an account or the members of a campaign: past 2,000 of them, it takes more.',
    );
  });

  it('says the names it may not read, and that the run would end partial', () => {
    render(
      <OneLineTextsReview
        texts={{ ...PLANNED, unread: [{ objectApiName: 'Contact', code: 'INVALID_FIELD' }] }}
      />,
    );

    expect(textOf('step4-one-line-texts-unread')).toMatch(
      /^The first or the last name of Contact is hidden from you: .* the run will end partial\. Give Read access/,
    );
  });

  it('says that the plan copies more people than a run keeps the names of, in the language of the panel', async () => {
    const past: AutopilotOneLineTexts = { ...PLANNED, past: { most: 200_000, people: true } };
    const { unmount } = render(<OneLineTextsReview texts={past} />);
    expect(textOf('step4-one-line-texts-past')).toBe(
      'The run keeps the names of 200,000 people and as many companies, and this plan copies ' +
        'more: a text may still name one of the others.',
    );
    unmount();

    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    render(<OneLineTextsReview texts={past} />);
    expect(textOf('step4-one-line-texts-past')).toContain('ce plan en copie davantage');
  });

  it('says nothing of a plan that reads none', () => {
    const { container } = render(
      <OneLineTextsReview texts={{ shortTexts: [], namesFrom: [], requests: 0 }} />,
    );
    expect(container.textContent).toBe('');
  });

  it('speaks the language of the panel', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    render(<OneLineTextsReview texts={PLANNED} />);

    expect(textOf('step4-one-line-texts')).toContain(
      "L'exécution lira 3 champs de texte d'une ligne",
    );
    expect(textOf('step4-one-line-texts-names')).toContain("3 requêtes à l'org source");
  });
});

describe('OneLineTextsResult', () => {
  it('says the fields read and the names they were read for, the long texts not among them', () => {
    render(
      <OneLineTextsResult
        shortTexts={PLANNED.shortTexts}
        names={{ people: 4_000, companies: 20, requests: 3 }}
      />,
    );

    expect(textOf('control-one-line-texts')).toContain('3 one-line text fields were read');
    expect(textOf('names-in-texts-read')).toMatch(/^The one-line texts were read for the names/);
    expect(textOf('names-in-texts-requests')).toContain('3 requests to the source');
    expect(textOf('control-one-line-texts-fields')).toContain('Case: Subject');
  });

  it('says names that could not be read, where no text field was', () => {
    render(
      <OneLineTextsResult
        names={{
          people: 0,
          companies: 0,
          requests: 1,
          unread: [{ objectApiName: 'Contact', code: 'INVALID_FIELD' }],
        }}
      />,
    );

    expect(textOf('names-in-texts-unread')).toContain('Contact (INVALID_FIELD)');
    expect(screen.queryByTestId('control-one-line-texts-fields')).toBeNull();
  });

  it('names the keys written as read that hold personal data, where no text field was read', () => {
    render(<OneLineTextsResult heldInKeys={{ Case: { Ticket_Key__c: 2 } }} />);

    expect(textOf('control-one-line-texts')).toContain('Keys kept as read');
    expect(textOf('held-in-keys-fields')).toBe('Case.Ticket_Key__c: personal data on 2 records');
  });

  it('says nothing of a run that read none, as one under another framework', () => {
    const { container } = render(<OneLineTextsResult />);
    expect(container.textContent).toBe('');
  });
});
