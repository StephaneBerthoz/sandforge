import { describe, it, expect } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import type { ForgeFieldNotWritten } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import { ForgeFieldsNotWrittenResult } from './ForgeFieldsNotWrittenResult';

/*
 * A field the source let the run write and the target did not was left out of
 * every row without a word: the clone said success, every record it created
 * empty of it. The command line names each with why; the results say the same.
 */

const NOT_WRITTEN: ForgeFieldNotWritten[] = [
  { objectApiName: 'Account', field: 'Legacy__c', reason: 'absent', rows: 1 },
  { objectApiName: 'Account', field: 'Region__c', reason: 'hidden', rows: 12 },
  { objectApiName: 'Contact', field: 'Score__c', reason: 'not-creatable', rows: 3 },
  {
    objectApiName: 'Contact',
    field: 'Tier__c',
    reason: 'unclassified',
    rows: 2,
    unclassifiedBecause: 'INSUFFICIENT_ACCESS: FieldDefinition',
  },
  { objectApiName: 'Case', field: 'Kind__c', reason: 'unclassified', rows: 1 },
  { objectApiName: 'Case', field: 'CurrencyIsoCode', reason: 'absent', rows: 4 },
];

/** The rows the results list, as read. */
function rows(): string[] {
  return screen
    .getAllByTestId('forge-results-fields-not-written-row')
    .map((row) => row.textContent ?? '');
}

describe('ForgeFieldsNotWrittenResult', () => {
  it('names each field under its object, with the rows sent that carried a value and why the target took none, as the command line does', () => {
    render(<ForgeFieldsNotWrittenResult entries={NOT_WRITTEN} />);

    expect(screen.getByRole('heading').textContent).toBe(
      'Fields left out of the records sent, the target taking none of their values:',
    );
    expect(rows()).toEqual([
      'Account.Legacy__c on 1 row sent: not in the target; deploy it there to copy its values',
      'Account.Region__c on 12 rows sent: hidden from the user the run writes as by field-level security; give that user Edit on it',
      'Contact.Score__c on 3 rows sent: read only for the user the run writes as',
      'Contact.Tier__c on 2 rows sent: left out of what the target shows the user the run writes as; hidden there or missing, its FieldDefinition could not tell (INSUFFICIENT_ACCESS: FieldDefinition)',
      'Case.Kind__c on 1 row sent: left out of what the target shows the user the run writes as; hidden there or missing, its FieldDefinition could not tell',
      // A standard field no deploy brings: a feature, off in the target, gives it.
      'Case.CurrencyIsoCode on 4 rows sent: the target has no such field: the feature that gives it is off there',
    ]);
  });

  it('says them of a simulation as what a run would leave out of the records it sends', () => {
    render(<ForgeFieldsNotWrittenResult entries={NOT_WRITTEN.slice(0, 2)} simulated />);

    expect(screen.getByRole('heading').textContent).toBe(
      'Fields a run would leave out of the records it sends, the target taking none of their values:',
    );
    expect(rows()[1]).toBe(
      'Account.Region__c on 12 rows to send: hidden from the user the run writes as by field-level security; give that user Edit on it',
    );
  });

  it('says nothing when the target took every field', () => {
    const { container } = render(<ForgeFieldsNotWrittenResult entries={[]} />);
    expect(container.textContent).toBe('');
  });

  it('says them in French and in Japanese', async () => {
    try {
      await act(async () => {
        i18n.addResourceBundle('fr', 'translation', fr, true, true);
        await i18n.changeLanguage('fr');
      });
      const { unmount } = render(<ForgeFieldsNotWrittenResult entries={NOT_WRITTEN.slice(1, 2)} />);
      expect(rows()).toEqual([
        `Account.Region__c sur 12 lignes envoyées : ${fr.forgeRun.fieldsNotWritten.why.hidden}`,
      ]);
      unmount();
      await act(async () => {
        i18n.addResourceBundle('ja', 'translation', ja, true, true);
        await i18n.changeLanguage('ja');
      });
      render(<ForgeFieldsNotWrittenResult entries={NOT_WRITTEN.slice(1, 2)} />);
      expect(rows()[0]).toContain('項目レベルセキュリティ');
      expect(rows()[0]).toContain('12 行');
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });
});
