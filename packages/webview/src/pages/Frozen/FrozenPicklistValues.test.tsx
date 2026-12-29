import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { FrozenPicklistValuesRewritten } from '@sandforge/shared';
import '../../i18n';
import { FrozenPicklistValues } from './FrozenPicklistValues';

const REWRITTEN: FrozenPicklistValuesRewritten[] = [
  { objectApiName: 'Account', field: 'Tier__c', scope: 'global', records: 1200 },
  { objectApiName: 'Account', field: 'Level__c', scope: 'global', records: 1, replacedWith: 'Low' },
  { objectApiName: 'Case', field: 'Kind__c', scope: 'record-type', records: 1 },
  {
    objectApiName: 'Case',
    field: 'Reason__c',
    scope: 'record-type',
    records: 3,
    replacedWith: 'Other',
  },
];

describe('FrozenPicklistValues', () => {
  afterEach(cleanup);

  it('says of each field how many records, what does not take the value and what stands there now', () => {
    render(<FrozenPicklistValues rewritten={REWRITTEN} />);

    expect(
      screen.getByRole('region', { name: 'Picklist values not written as read' }).textContent,
    ).toContain("add it to the field's list");
    expect(
      screen.getAllByTestId('frozen-picklist-values-row').map((row) => row.textContent),
    ).toEqual([
      "Account.Tier__c on 1,200 records: not on the field's list, left out",
      "Account.Level__c on 1 record: not on the field's list, replaced by “Low”",
      'Case.Kind__c on 1 record: not taken by the record type, left out',
      'Case.Reason__c on 3 records: not taken by the record type, replaced by “Other”',
    ]);
  });

  it('says it of a simulation as what would be written', () => {
    render(<FrozenPicklistValues rewritten={REWRITTEN} planned />);

    const region = screen.getByRole('region', {
      name: 'Picklist values that would not be written as read',
    });
    expect(region.textContent).toContain('then simulate again');
  });

  it('says nothing when the target takes every value', () => {
    const { container } = render(<FrozenPicklistValues rewritten={[]} />);
    expect(container.textContent).toBe('');
  });
});
