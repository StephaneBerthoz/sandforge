import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { KeptAsChanged, type KeptAsChangedProps } from './KeptAsChanged';

const JANE = '005000000000003AAA';
const ids = (n: number): string[] =>
  Array.from({ length: n }, (_, i) => `00100000000000${String(i + 1)}AAA`);

const renderKept = (
  kept: KeptAsChangedProps['kept'],
  userNames: Readonly<Record<string, string>> = { [JANE]: 'Jane Doe' },
): void => {
  render(<KeptAsChanged kept={kept} orgName="DEV-SB" userNames={userNames} />);
};
const lines = (objectApiName: string): Array<string | null> =>
  screen
    .getAllByTestId(`checkpoint-result-kept-${objectApiName}`)
    .map(({ textContent }) => textContent);

describe('KeptAsChanged', () => {
  it('names each record an undo left, by who last changed it, and says what can be done of it', () => {
    const [one, two, three] = ids(3);
    renderKept([
      {
        objectApiName: 'Account',
        count: 3,
        records: [{ id: one, by: JANE }, { id: two }, { id: three, by: JANE }],
      },
    ]);
    expect(lines('Account')).toEqual([
      `Account, last changed by Jane Doe: ${one}, ${three}`,
      `Account, DEV-SB did not say who changed it: ${two}`,
    ]);
    expect(screen.getByTestId('checkpoint-result-kept').textContent).toContain(
      'An undo leaves these records to whoever changed them. To set one back, change it in DEV-SB.',
    );
  });

  it('names five of a user at most, and says there are more, those it does not name included', () => {
    const named = (n: number) => ids(n).map((id) => ({ id, by: JANE }));
    renderKept(
      [
        { objectApiName: 'Account', count: 6, records: named(6) },
        { objectApiName: 'Contact', count: 70, records: named(2) },
      ],
      {},
    );
    expect(lines('Account')).toEqual([`Account, last changed by ${JANE}: ${ids(5).join(', ')}, …`]);
    expect(lines('Contact')).toEqual([`Contact, last changed by ${JANE}: ${ids(2).join(', ')}, …`]);
  });
});
