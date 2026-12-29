import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import type { SyncMatchedOutcome } from '@sandforge/shared';
import { SyncMatchedOnlyLines } from './SyncMatchedOnlyLines';

const FOUND: SyncMatchedOutcome = {
  objectApiName: 'Product2',
  matchKey: ['ProductCode'],
  named: 4,
  found: 4,
  notFound: 0,
  ambiguous: 0,
  empty: 0,
};

describe('SyncMatchedOnlyLines', () => {
  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('says how many of the records the lookups name were found, and nothing of the others', () => {
    render(<SyncMatchedOnlyLines matched={[FOUND]} testId="matched" />);

    expect(screen.getByTestId('matched-Product2').textContent).toBe(
      'Product2: matched on ProductCode, never written. Of 4 records the lookups name, 4 found ' +
        'in the target.',
    );
  });

  it("counts, by why, those whose lookups went with the source's ids", () => {
    render(
      <SyncMatchedOnlyLines
        matched={[{ ...FOUND, found: 0, notFound: 2, ambiguous: 1, empty: 1 }]}
        testId="matched"
      />,
    );

    expect(screen.getByTestId('matched-Product2').textContent).toContain(
      "Lookups left with the source's ids, which the target may refuse: 2 not found in the " +
        'target, 1 held by several target records, 1 with an empty key field.',
    );
  });

  it('says it in the language of the panel', async () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    render(<SyncMatchedOnlyLines matched={[{ ...FOUND, named: 1, found: 1 }]} testId="matched" />);

    expect(screen.getByTestId('matched-Product2').textContent).toBe(
      'Product2 : apparié sur ProductCode, jamais écrit. Sur 1 enregistrement que désignent les ' +
        'champs de référence, 1 trouvé dans la cible.',
    );
  });

  it('renders nothing for a run that matched no object of that kind', () => {
    const { container } = render(<SyncMatchedOnlyLines matched={undefined} testId="matched" />);

    expect(container.innerHTML).toBe('');
  });
});
