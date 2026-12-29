import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import en from '../../i18n/locales/en.json';
import '../../i18n';
import { RestoreValuesRefused, valuesRefusedOf } from './RestoreValuesRefused';

const idOf = (n: number) => `003${String(n).padStart(12, '0')}AAA`;
const REASON = 'INVALID_EMAIL_ADDRESS: Email: invalid email address: <value>';
const address = {
  objectApiName: 'Contact',
  field: 'Email',
  reason: REASON,
  count: 2,
  ids: [idOf(1), idOf(2)],
};

describe('the values a restore could not put back', () => {
  it('are listed by field, with the records and the org’s words', () => {
    const status = { ...address, field: 'Status__c', reason: '', count: 12 };
    render(<RestoreValuesRefused values={[address, status]} />);

    const said = screen.getByTestId('restore-values-refused');
    expect(said.textContent).toContain(en.dataops.restoreValuesRefused);
    expect(
      within(said)
        .getAllByRole('listitem')
        .map((line) => line.textContent),
    ).toEqual([
      `Contact.Email: ${idOf(1)}, ${idOf(2)}${REASON}`,
      `Contact.Status__c: ${idOf(1)}, ${idOf(2)} (+10)`,
    ]);
  });

  it('are read from the answer, and from nothing else', () => {
    expect(valuesRefusedOf({ total: 2, fields: [address] })).toEqual([address]);
    // A name or a count missing names no record.
    expect(
      valuesRefusedOf({ fields: [{ ...address, field: 7 }, { ...address, count: 0 }, null] }),
    ).toBeUndefined();
    expect(valuesRefusedOf({ fields: [{ ...address, reason: 7, ids: [idOf(1), 7] }] })).toEqual([
      { ...address, reason: '', ids: [idOf(1)] },
    ]);
    for (const answer of [undefined, null, 'Email', {}, { fields: 'Email' }, { fields: [] }]) {
      expect(valuesRefusedOf(answer)).toBeUndefined();
    }
  });
});
