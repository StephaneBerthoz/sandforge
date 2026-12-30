import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { SeedLimitCost } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { SeedLimitNote } from './SeedLimitNote';

/** The paragraphs of the note, as they read. */
function said(over: Partial<SeedLimitCost>): (string | undefined)[] {
  render(
    <SeedLimitNote
      cost={{
        automation: 'Ledger_Trigger',
        limit: 'Too many SOQL queries',
        from: 200,
        extraCalls: 0,
        refusedAlone: 0,
        notTried: 0,
        allowed: 500,
        ...over,
      }}
    />,
  );
  const note = screen.getByTestId('seed-limit-note');
  expect(note.textContent).toContain('Large calls refused for a Salesforce limit');
  return [...note.querySelectorAll('p')].map((p) => p.textContent?.trim());
}

describe('SeedLimitNote', () => {
  it('says which automation hit which limit, and what the smaller calls took, with nothing to do once every record went in', () => {
    expect(said({ size: 50, extraCalls: 19 })).toEqual([
      'Ledger_Trigger hit a Salesforce limit (Too many SOQL queries) on a call of 200 records, and the org refused the whole call. The run sent them again 50 at a time, which took 19 more API requests.',
    ]);
  });

  it('names no trigger the refusal did not, and says how to have written the records refused even on their own', () => {
    expect(said({ automation: undefined, extraCalls: 2, refusedAlone: 200 })).toEqual([
      'A trigger or a Flow of the org hit a Salesforce limit (Too many SOQL queries) on a call of 200 records, and the org refused the whole call.',
      '200 records stayed refused: the automation passes the limit on a record sent on its own.',
      'To have what was refused written, turn that automation off in the org or have it fixed. Then delete what this run created, if anything, and run it again.',
    ]);
  });

  it('says once the smaller calls it may send are spent how many it could, and how to have the rest written', () => {
    expect(said({ size: 25, extraCalls: 500, notTried: 1 }).slice(1)).toEqual([
      '1 record stayed refused: the run had used the 500 extra API requests it may take.',
      'To have what was refused written, turn that automation off in the org or have it fixed. Then delete what this run created, if anything, and run it again.',
    ]);
  });

  it('says when the day’s API requests allowed no smaller call that they come back', () => {
    expect(said({ notTried: 149, allowed: 0 }).slice(1)).toEqual([
      '149 records stayed refused: too few API requests are left in the org today to try them in smaller calls.',
      'To have what was refused written, wait until the org has API requests again, within 24 hours, or turn that automation off there. Then delete what this run created, if anything, and run it again.',
    ]);
  });

  it('says what became of the records a Bulk API job, and no call, was refused', () => {
    expect(
      said({ size: 100, jobRowsAgain: { written: 100, mayHaveWritten: 1, left: 1_200 } }).slice(1),
    ).toEqual([
      'Of those a Bulk API job was refused, 100 were written through REST. 1 of them was in a call that broke once sent: the org may hold it. The run was stopped before 1,200 of them were written.',
    ]);
  });

  it('names the object where it stands apart from it, and its words in French', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(
        <SeedLimitNote
          objectApiName="Invoice__c"
          cost={{
            automation: 'Ledger_Trigger',
            limit: 'Too many SOQL queries',
            from: 200,
            size: 50,
            extraCalls: 5,
            refusedAlone: 0,
            notTried: 3,
            allowed: 5,
          }}
        />,
      );
      const said = screen.getByTestId('seed-limit-note').textContent;
      expect(said).toContain('Invoice__c — ');
      expect(said).toContain("L'exécution les a renvoyés par 50 à la fois");
      expect(said).toContain('Supprimez ensuite ce que cette exécution a créé');
    } finally {
      await i18n.changeLanguage('en');
    }
  });
});
