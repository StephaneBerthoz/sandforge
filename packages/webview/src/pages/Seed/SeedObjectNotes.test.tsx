import { afterEach, describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { SeedLimitCost } from '@sandforge/shared';
import i18n from '../../i18n';
import de from '../../i18n/locales/de.json';
import en from '../../i18n/locales/en.json';
import fr from '../../i18n/locales/fr.json';
import { hasNotes, SeedObjectNotes } from './SeedObjectNotes';

const NOTE =
  'Contact: Ledger_Trigger hit Too many SOQL queries on a call of 150: sent 75 at a time, 3 calls more.';

/** What a limit cost an object of 200 contacts, the last of a job's stopped. */
const COST: SeedLimitCost = {
  automation: 'Ledger_Trigger',
  limit: 'Too many SOQL queries',
  from: 200,
  size: 50,
  extraCalls: 9,
  refusedAlone: 0,
  notTried: 0,
  allowed: 500,
  jobRowsAgain: { written: 150, mayHaveWritten: 0, left: 50 },
};

describe('SeedObjectNotes', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('words what a limit cost the object in the page’s language, and reads at 11 pixels at least', async () => {
    const { rerender } = render(
      <SeedObjectNotes result={{ limitCost: COST, notes: [NOTE] }} testId="notes-Contact" />,
    );
    const cost = () => screen.getByTestId('notes-Contact-limit').textContent;
    expect(hasNotes({ limitCost: COST })).toBe(true);
    expect(cost()).toContain('sent them again 50 at a time, which took 9 more API requests');
    expect(cost()).toContain(
      'Of those a Bulk API job was refused, 150 were written through REST. ' +
        'The run was stopped before 50 of them were written.',
    );
    expect(screen.getByTestId('notes-Contact').innerHTML).not.toContain('text-[10px]');

    i18n.addResourceBundle('de', 'translation', de, true, true);
    await i18n.changeLanguage('de');
    rerender(<SeedObjectNotes result={{ limitCost: COST }} testId="notes-Contact" />);
    expect(cost()).toContain('wurden 150 über REST geschrieben');
    expect(cost()).not.toContain('API requests');
  });

  it('lists each note of an object, in the order the run said them', () => {
    render(
      <SeedObjectNotes result={{ notes: [NOTE, 'and a second note'] }} testId="notes-Contact" />,
    );

    const items = screen.getByTestId('notes-Contact').querySelectorAll('li');
    expect([...items].map((item) => item.textContent)).toEqual([NOTE, 'and a second note']);
  });

  it('says in the page’s language how many prices took the org’s standard one, and that it would not say it', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    const notes = [
      '2 price(s) that use the standard price (UseStandardPrice) go in at the amount the target ' +
        'org holds it at, not the one read, as Salesforce requires.',
      'The standard prices the target holds could not be read, so a price that uses one ' +
        '(UseStandardPrice) goes at its own amount, which the target refuses where its standard ' +
        'price has another. INSUFFICIENT_ACCESS',
    ];
    render(<SeedObjectNotes result={{ notes }} testId="notes-PricebookEntry" />);

    // The words of a run's notes are loaded with the first page that has one.
    await screen.findByText(/^2 prix/);
    const items = screen.getByTestId('notes-PricebookEntry').querySelectorAll('li');
    expect([...items].map((item) => item.textContent)).toEqual([
      "2 prix qui utilisent le prix standard sont écrits au montant de celui-ci dans l'org cible, et non au montant lu, comme Salesforce l'exige.",
      "Les prix standard que détient l'org cible n'ont pas pu être lus : un prix qui en utilise un est écrit à son propre montant, et l'org cible le refuse si son prix standard en a un autre. INSUFFICIENT_ACCESS",
    ]);
  });

  it('says which fields of its template it replaced, and names the box that keeps them where there is one', () => {
    const result = {
      contactPointsReplaced: [
        { field: 'Email', kind: 'email' as const },
        { field: 'Phone', kind: 'phone' as const },
      ],
    };
    const { rerender } = render(<SeedObjectNotes result={result} testId="notes-Contact" />);

    const line = () => screen.getByTestId('notes-Contact-contact-points').textContent ?? '';
    expect(hasNotes(result)).toBe(true);
    expect(line()).toMatch(/^Email, Phone: the template sets an email or a phone number/);
    expect(line()).not.toContain(en.runResults.contactPoints.keep);

    rerender(<SeedObjectNotes result={result} testId="notes-Contact" keepOffered />);
    expect(line()).toContain(en.runResults.contactPoints.keep);
  });

  it('says from their figures the addresses and numbers a rule refused in their first form, in the interface language', async () => {
    const result = {
      contactPointForms: [
        { field: 'Email', kind: 'email' as const, otherForm: 20, withoutField: 0 },
        { field: 'Phone', kind: 'phone' as const, otherForm: 1, withoutField: 2 },
      ],
    };
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    render(<SeedObjectNotes result={result} testId="notes-Contact" />);

    expect(hasNotes(result)).toBe(true);
    const said = screen.getByTestId('notes-Contact-refused-forms');
    expect(said.textContent).toContain(fr.runResults.contactPoints.refusedForms);
    expect([...said.querySelectorAll('li')].map((item) => item.textContent)).toEqual([
      'Email — 20 enregistrements sous une autre forme, 0 enregistrement sans le champ',
      'Phone — 1 enregistrement sous une autre forme, 2 enregistrements sans le champ',
    ]);
  });

  it('says a note of the run in the interface language', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    render(
      <SeedObjectNotes
        result={{
          notes: [
            'Written with Region__c, which this org requires and the template names no rule for.',
          ],
        }}
        testId="notes-Contact"
      />,
    );
    expect((await screen.findByText(/^Écrit avec Region__c/)).textContent).not.toContain(
      'requires',
    );
  });

  it('says nothing of an object with no note', () => {
    const { container } = render(<SeedObjectNotes result={{}} testId="notes-Contact" />);

    expect(container.innerHTML).toBe('');
    expect(hasNotes({})).toBe(false);
    expect(hasNotes({ notes: [] })).toBe(false);
    expect(hasNotes({ notes: [NOTE] })).toBe(true);
  });
});
