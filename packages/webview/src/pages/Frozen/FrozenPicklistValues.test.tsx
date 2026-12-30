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
    ).toContain('The target org does not take these values');
    expect(
      screen.getAllByTestId('frozen-picklist-values-row').map((row) => row.textContent),
    ).toEqual([
      "Account.Tier__c on 1,200 records: not on the field's list, left out",
      "Account.Level__c on 1 record: not on the field's list, replaced by “Low”",
      'Case.Kind__c on 1 record: not taken by the record type, left out',
      'Case.Reason__c on 3 records: not taken by the record type, replaced by “Other”',
    ]);
  });

  it('says how to keep a value by what did not take it: the list of the field, or the record type', () => {
    const [listed, , ofType] = REWRITTEN;
    const { container, rerender } = render(<FrozenPicklistValues rewritten={[listed]} />);
    const ADD_IT = "To keep a value that is not on the field's list, add it to that list";
    // On the list already, the value is one its record type does not offer.
    const SELECT_IT =
      "To keep a value the record type does not take, select it among that record type's " +
      'picklist values in the target org (Setup > Object Manager > the object > Record Types)';

    expect(container.textContent).toContain(`${ADD_IT} in the target org.`);
    expect(container.textContent).not.toContain('Record Types');

    rerender(<FrozenPicklistValues rewritten={[ofType]} planned />);
    expect(container.textContent).toContain(`${SELECT_IT}, then simulate again.`);
    expect(container.textContent).not.toContain('add it to');

    rerender(<FrozenPicklistValues rewritten={REWRITTEN} />);
    expect(container.textContent).toContain(ADD_IT);
    expect(container.textContent).toContain(`${SELECT_IT}.`);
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
    expect(container.textContent).toContain('of the configuration, then simulate again.');

    // The panel hands a replay no configuration.
    rerender(<FrozenPicklistValues rewritten={[empty]} planned replay />);
    expect(container.textContent).toContain(
      'To choose the value, replay from the command line with a configuration whose ' +
        'requiredFieldDefaults declares it for the field (--replay-config).',
    );
    expect(container.textContent).not.toContain('simulate again');
  });

  it('says nothing when the target takes every value', () => {
    const { container } = render(<FrozenPicklistValues rewritten={[]} />);
    expect(container.textContent).toBe('');
  });
});
