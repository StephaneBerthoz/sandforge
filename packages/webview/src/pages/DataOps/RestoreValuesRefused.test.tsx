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

  it('are told apart from those of a field it writes on no record, each with why in the page language', () => {
    const english = 'the user SandForge connects as may not write it';
    const left = (field: string, leftOut: 'notWritable' | 'notInOrg' | 'notCompared') => ({
      ...address,
      field,
      leftOut,
      reason: english,
    });
    render(
      <RestoreValuesRefused
        values={[
          address,
          left('ClosedDate', 'notWritable'),
          left('Old__c', 'notInOrg'),
          left('Tier__c', 'notCompared'),
        ]}
      />,
    );

    const said = screen.getByTestId('restore-values-left-out');
    expect(said.textContent).toContain(en.dataops.restoreValuesLeftOut);
    expect(said.textContent).not.toContain(english);
    // The restore may have had nothing to write of these records.
    expect(said.textContent).not.toContain('other fields');
    const ids = `${idOf(1)}, ${idOf(2)}`;
    expect(
      within(said)
        .getAllByRole('listitem')
        .map((line) => line.textContent),
    ).toEqual([
      `Contact.ClosedDate: ${ids}${en.dataops.restoreLeftOut.notWritable}`,
      `Contact.Old__c: ${ids}${en.dataops.restoreLeftOut.notInOrg}`,
      `Contact.Tier__c: ${ids}${en.dataops.restoreLeftOut.notCompared}`,
    ]);
    expect(
      within(screen.getByTestId('restore-values-refused')).getAllByRole('listitem'),
    ).toHaveLength(4);
  });

  it('are told apart too of the prices that take the amount of the org’s standard one, once why', () => {
    const price = {
      ...address,
      objectApiName: 'PricebookEntry',
      field: 'UnitPrice',
      leftOut: 'standardPrice' as const,
      reason: 'it uses the standard price',
    };
    render(<RestoreValuesRefused values={[price]} />);

    const said = screen.getByTestId('restore-prices-at-standard');
    expect(said.textContent).toBe(
      `${en.dataops.restoreLeftOut.standardPrice}PricebookEntry.UnitPrice: ${idOf(1)}, ${idOf(2)}`,
    );
    expect(screen.queryByTestId('restore-values-left-out')).toBeNull();
    expect(valuesRefusedOf({ fields: [price] })).toEqual([price]);
  });

  it('say nothing of the org refusing one when none was sent', () => {
    render(<RestoreValuesRefused values={[{ ...address, leftOut: 'notWritable' }]} />);
    expect(screen.getByTestId('restore-values-refused').textContent).not.toContain(
      en.dataops.restoreValuesRefused,
    );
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
    const left = { ...address, leftOut: 'notInOrg' };
    expect(valuesRefusedOf({ fields: [left, { ...address, leftOut: 'later' }] })).toEqual([
      left,
      address,
    ]);
    for (const answer of [undefined, null, 'Email', {}, { fields: 'Email' }, { fields: [] }]) {
      expect(valuesRefusedOf(answer)).toBeUndefined();
    }
  });
});
