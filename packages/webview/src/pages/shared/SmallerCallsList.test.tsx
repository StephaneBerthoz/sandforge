import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { SmallerCallsList } from './SmallerCallsList';

/** What a load whose accounts a trigger refused at 200 said of them, and of the statuses it gave back. */
const SAID = [
  {
    objectApiName: 'Account',
    write: 'insert' as const,
    notes: [
      'Ledger_Trigger hit Too many SOQL queries on a call of 200: sent 50 at a time, 19 calls more.',
    ],
  },
  {
    objectApiName: 'Order',
    write: 'update' as const,
    notes: [
      'Order_Trigger hit Too many SOQL queries on a call of 60.',
      '60 not sent in smaller calls: the run had spent the 3 smaller calls it allows itself.',
    ],
  },
];

describe('SmallerCallsList', () => {
  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('says, object by object and write by write, what a limit of the target’s automation cost the run', () => {
    render(<SmallerCallsList entries={SAID} testId="smaller" />);

    expect(screen.getByText('Sent in smaller calls')).toBeDefined();
    expect(screen.getByTestId('smaller-insert-Account').textContent).toBe(
      'Account inserts: Ledger_Trigger hit Too many SOQL queries on a call of 200: sent 50 at a ' +
        'time, 19 calls more.',
    );
    expect(screen.getByTestId('smaller-update-Order').textContent).toBe(
      'Order updates: Order_Trigger hit Too many SOQL queries on a call of 60. 60 not sent in ' +
        'smaller calls: the run had spent the 3 smaller calls it allows itself.',
    );
  });

  it('says its title, its hint and each kind of write in the interface language, the run’s sentences as the run said them', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    render(<SmallerCallsList entries={SAID} testId="smaller" />);

    expect(screen.getByText(fr.runResults.smallerCalls.title)).toBeDefined();
    expect(screen.getByText(fr.runResults.smallerCalls.hint)).toBeDefined();
    expect(screen.getByTestId('smaller-update-Order').textContent).toMatch(
      new RegExp(`^Order ${fr.runResults.smallerCalls.write.update} Order_Trigger hit`),
    );
  });

  it('says nothing when no limit refused a call', () => {
    const { container } = render(<SmallerCallsList entries={undefined} testId="smaller" />);
    render(<SmallerCallsList entries={[]} testId="none" />);

    expect(container.textContent).toBe('');
    expect(screen.queryByTestId('smaller')).toBeNull();
    expect(screen.queryByTestId('none')).toBeNull();
  });
});
