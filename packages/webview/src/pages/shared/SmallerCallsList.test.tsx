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

    expect(screen.getByText('Large calls refused for a Salesforce limit')).toBeDefined();
    expect(screen.getByTestId('smaller-insert-Account').textContent).toBe(
      'Account inserts: Ledger_Trigger hit Too many SOQL queries on a call of 200: sent 50 at a ' +
        'time, 19 calls more.',
    );
    expect(screen.getByTestId('smaller-update-Order').textContent).toBe(
      'Order updates: Order_Trigger hit Too many SOQL queries on a call of 60. 60 not sent in ' +
        'smaller calls: the run had spent the 3 smaller calls it allows itself.',
    );
  });

  it('says nothing was sent smaller above the lines of a load whose smaller calls were all spent, and names the deletes the purge’s', () => {
    // Titled "Sent in smaller calls", it said the records went again smaller
    // above a line saying the day's requests allowed none.
    const notSplit = [
      {
        objectApiName: 'Contact',
        write: 'delete' as const,
        notes: [
          'Contact_Trigger (before delete) hit Too many SOQL queries on a call of 200.',
          '200 not sent in smaller calls: what the org has left today allowed the run none.',
        ],
      },
    ];
    render(<SmallerCallsList entries={notSplit} testId="smaller" />);

    const list = screen.getByTestId('smaller');
    const heading = list.querySelector('span')?.textContent ?? '';
    expect(heading).not.toBe('');
    expect(heading.toLowerCase()).not.toContain('sent');
    expect(list.querySelector('p')?.textContent).not.toMatch(/went again|were sent/i);
    expect(list.querySelector('p')?.textContent).toContain('what stayed refused');
    expect(screen.getByTestId('smaller-delete-Contact').textContent).toMatch(
      /^Contact reload's deletes: Contact_Trigger \(before delete\) hit/,
    );
  });

  it('says what it cost in the interface language, from the figures, and what to do for what stayed refused', async () => {
    const entries = [
      {
        ...SAID[0],
        cost: {
          automation: 'Ledger_Trigger',
          limit: 'Too many SOQL queries',
          from: 200,
          size: 50,
          extraCalls: 19,
          refusedAlone: 0,
          notTried: 0,
          allowed: 500,
        },
      },
      {
        ...SAID[1],
        cost: {
          limit: 'Too many SOQL queries',
          from: 60,
          extraCalls: 3,
          refusedAlone: 0,
          notTried: 60,
          allowed: 3,
        },
      },
    ];
    const { unmount } = render(<SmallerCallsList entries={entries} testId="smaller" />);
    expect(screen.getByTestId('smaller-insert-Account').textContent).toBe(
      'Account inserts: Ledger_Trigger hit a Salesforce limit (Too many SOQL queries) on a call ' +
        'of 200 records, and the org refused the whole call. The run sent them again 50 at a ' +
        'time, which took 19 more API requests.',
    );
    expect(screen.getByTestId('smaller-update-Order').textContent).toBe(
      'Order updates: A trigger or a Flow of the org hit a Salesforce limit (Too many SOQL ' +
        'queries) on a call of 60 records, and the org refused the whole call. 60 records ' +
        'stayed refused: the run had used the 3 extra API requests it may take. For what stayed ' +
        'refused to go through, have that automation fixed, or turned off in the org while a ' +
        'run writes.',
    );
    unmount();

    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    render(<SmallerCallsList entries={entries} testId="smaller" />);
    const said = screen.getByTestId('smaller-insert-Account').textContent;
    expect(said).toContain('Ledger_Trigger a dépassé une limite de Salesforce');
    expect(said).toContain("L'exécution les a renvoyés par 50 à la fois");
    expect(said).not.toContain('calls more');
  });

  it('says to wait first where the day’s API requests ran out, which is enough, and names the automation next', async () => {
    const ranOut = (refusedAlone: number) => [
      {
        objectApiName: 'Contact',
        write: 'insert' as const,
        notes: ['Contact_Trigger hit Too many SOQL queries on a call of 200.'],
        cost: {
          automation: 'Contact_Trigger',
          limit: 'Too many SOQL queries',
          from: 200,
          extraCalls: 0,
          refusedAlone,
          notTried: 200,
          allowed: 0,
        },
      },
    ];
    const said = (): string => screen.getByTestId('smaller-insert-Contact').textContent ?? '';
    const { rerender } = render(<SmallerCallsList entries={ranOut(0)} testId="smaller" />);
    expect(said()).toMatch(
      /For what stayed refused to go through, wait until the org has API requests again, within 24 hours\. Or have that automation fixed, or turned off in the org while a run writes\.$/,
    );

    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    expect(said()).toContain(fr.runResults.smallerCalls.fixLater);

    // A record refused on its own is refused tomorrow too: no word of waiting.
    rerender(<SmallerCallsList entries={ranOut(1)} testId="smaller" />);
    expect(said()).toContain(fr.runResults.smallerCalls.fix);
    expect(said()).not.toContain(fr.runResults.smallerCalls.fixLater);
  });

  it('says its title, its hint and each kind of write in the interface language, the run’s sentences as the run said them where a report kept no figure', async () => {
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
