import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import type { SyncMatchKeyOutcome } from '@sandforge/shared';
import { SyncMatchKeyLine } from './SyncMatchKeyLine';

const FOUND: SyncMatchKeyOutcome = {
  fields: ['ProductCode'],
  found: 4,
  notFound: 1,
  ambiguous: 0,
  repeated: 0,
  empty: 0,
  keptAsRead: [],
};

describe('SyncMatchKeyLine', () => {
  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('says the fields a run matched on, and how many records it found and did not', () => {
    render(<SyncMatchKeyLine matchKey={FOUND} testId="line" />);

    const said = screen.getByTestId('line').textContent ?? '';
    expect(said).toContain('Matched on ProductCode: 4 found in the target, 1 not found.');
    expect(said).not.toContain('Refused');
    expect(said).not.toContain('written as the source holds them');
  });

  it('says what a simulation finds a run would find', () => {
    render(<SyncMatchKeyLine matchKey={FOUND} simulated testId="line" />);

    expect(screen.getByTestId('line').textContent).toContain(
      'Matched on ProductCode: 4 would be found in the target, 1 would not.',
    );
  });

  it('names each refusal of a key with its count, and the fields written as read', () => {
    render(
      <SyncMatchKeyLine
        matchKey={{
          ...FOUND,
          fields: ['Email', 'LastName'],
          ambiguous: 1,
          repeated: 2,
          empty: 1,
          parentNotFound: 3,
          keptAsRead: ['Email'],
        }}
        testId="line"
      />,
    );

    const said = screen.getByTestId('line').textContent ?? '';
    expect(said).toContain(
      'Refused for their key: 1 held by several target records, 2 sharing their key with ' +
        'another row, 1 with an empty key field, 3 naming in their key a record the target ' +
        'does not hold.',
    );
    expect(said).toContain(
      'Email: written as the source holds them, neither anonymized nor neutralized',
    );
  });

  it('is said in the language of the panel', async () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    render(<SyncMatchKeyLine matchKey={FOUND} testId="line" />);

    expect(screen.getByTestId('line').textContent).toContain(
      'Apparié sur ProductCode, trouvés dans la cible : 4, introuvables : 1.',
    );
  });
});
