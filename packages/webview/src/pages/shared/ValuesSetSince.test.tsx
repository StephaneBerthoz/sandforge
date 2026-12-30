import { afterEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { ValuesSetSince } from './ValuesSetSince';

const values = [
  { objectApiName: 'Contact', field: 'ReportsToId', count: 2, recordIds: ['003A', '003B'] },
  { objectApiName: 'Order', field: 'Status', count: 21, recordIds: ['801A'] },
];

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('ValuesSetSince', () => {
  it('names each field someone set while the run went on, its records counted and the first named', () => {
    render(<ValuesSetSince values={values} testId="set" />);

    expect(screen.getByTestId('set').textContent).toContain('left as it is');
    expect(screen.getByTestId('set-Contact-ReportsToId').textContent).toBe(
      'Contact.ReportsToId — 2 records (003A, 003B)',
    );
    expect(screen.getByTestId('set-Order-Status').textContent).toBe(
      'Order.Status — 21 records (801A…)',
    );
  });

  it('says it in French', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    render(<ValuesSetSince values={values} testId="set" />);

    expect(screen.getByTestId('set').textContent).toContain('laissé tel quel');
    expect(screen.getByTestId('set-Contact-ReportsToId').textContent).toContain(
      '2 enregistrements',
    );
  });

  it('says nothing when nobody set any', () => {
    const { container } = render(<ValuesSetSince values={undefined} testId="set" />);

    expect(container.innerHTML).toBe('');
  });
});
