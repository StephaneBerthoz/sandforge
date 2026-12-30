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

  it('says of a picklist the target requires, left empty, the value it is given and how to choose it', () => {
    const empty: FrozenPicklistValuesRewritten = {
      objectApiName: 'Opportunity',
      field: 'StageName',
      scope: 'empty',
      records: 2,
      replacedWith: 'Prospecting',
    };
    const { container, rerender } = render(<FrozenPicklistValues rewritten={[empty]} />);

    expect(screen.getByTestId('frozen-picklist-values-row').textContent).toBe(
      'Opportunity.StageName on 2 records: left empty, given “Prospecting”',
    );
    expect(container.textContent).toContain(
      'To choose the value, declare it for the field in requiredFieldDefaults',
    );
    // No value of theirs was refused: nothing to add to a list.
    expect(container.textContent).not.toContain('does not take these values');

    rerender(<FrozenPicklistValues rewritten={[...REWRITTEN, empty]} planned />);
    expect(container.textContent).toContain('does not take these values');
    expect(container.textContent).toContain('Each would get the first value of the list');
  });

  it('says nothing when the target takes every value', () => {
    const { container } = render(<FrozenPicklistValues rewritten={[]} />);
    expect(container.textContent).toBe('');
  });
});
