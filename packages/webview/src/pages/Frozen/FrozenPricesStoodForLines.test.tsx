import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { FrozenPricesStoodFor } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { FrozenPricesStoodForLines } from './FrozenPricesStoodForLines';

const stoodFor = (over: Partial<FrozenPricesStoodFor> = {}): FrozenPricesStoodFor => ({
  objectApiName: 'PricebookEntry',
  count: 2,
  note: '2 not sent',
  leftOutIn: ['EUR'],
  keptIn: ['USD'],
  ...over,
});

/** The sentences shown, one per line. */
const said = (when: 'preview' | 'report'): Array<string | null> =>
  [...screen.getByTestId(`frozen-${when}-prices-stood-for`).children].map((p) => p.textContent);

describe('FrozenPricesStoodForLines', () => {
  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('says the rule a price is kept by, the currencies left out and kept, and what the amounts are written as', () => {
    render(
      <FrozenPricesStoodForLines
        prices={[stoodFor({ keptIn: ['GBP', 'USD'], writtenAs: 'USD' })]}
        when="report"
      />,
    );

    expect(said('report')).toEqual([
      'Not sent — the target has one currency, and a price book of it takes one price per ' +
        'product: an active price was kept before an inactive one, then the one in the ' +
        "target's currency, then the first, and its amount went in unconverted. The records " +
        'naming another were written with the price kept: PricebookEntry (2)',
      'Left out in EUR, kept in GBP, USD.',
      'The amounts kept in GBP are written as USD, unconverted.',
    ]);
  });

  it('names no currency of prices that differ by something else, nor an amount kept in the target’s own', () => {
    render(<FrozenPricesStoodForLines prices={[stoodFor({ leftOutIn: [] })]} when="preview" />);

    expect(said('preview')).toEqual([
      'Would not be sent — the target has one currency, and a price book of it takes one price ' +
        'per product: an active price is kept before an inactive one, then the one in the ' +
        "target's currency, then the first, and its amount goes in unconverted. The records " +
        'naming another would be written with the price kept: PricebookEntry (2)',
    ]);
  });

  it('says them in the interface’s language', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    render(
      <FrozenPricesStoodForLines
        prices={[stoodFor({ keptIn: ['GBP'], writtenAs: 'USD' })]}
        when="report"
      />,
    );

    expect(said('report').slice(1)).toEqual([
      'Écartés en EUR, gardés en GBP.',
      'Les montants gardés en GBP sont écrits en USD, sans conversion.',
    ]);
  });

  it('shows nothing when the target takes every price', () => {
    const { container } = render(<FrozenPricesStoodForLines prices={undefined} when="report" />);

    expect(container.innerHTML).toBe('');
  });
});
