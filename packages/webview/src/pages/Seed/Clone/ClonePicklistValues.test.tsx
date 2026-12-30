import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ForgePicklistValuesChanged } from '@sandforge/shared';
import '../../../i18n';
import { ClonePicklistValues } from './ClonePicklistValues';

const CHANGES: ForgePicklistValuesChanged[] = [
  {
    objectApiName: 'Account',
    field: 'Tier__c',
    reason: 'not-in-target',
    values: ['Bronze', 'Tin'],
    rows: 1200,
  },
  {
    objectApiName: 'Account',
    field: 'Zone__c',
    reason: 'not-in-target',
    values: ['East'],
    rows: 1,
    replacedBy: 'North',
    replacement: 'first',
  },
  { objectApiName: 'Letter__c', field: 'From__c', reason: 'not-in-target', values: [], rows: 2 },
];

describe('ClonePicklistValues', () => {
  it('says per field how many records went without which values, or with which instead, and the way to have them', () => {
    render(<ClonePicklistValues changes={CHANGES} />);

    expect(
      screen.getByRole('heading', { name: 'Picklist values not written as read' }),
    ).toBeDefined();
    expect(
      screen.getAllByTestId('clone-picklist-values-row').map((row) => row.textContent),
    ).toEqual([
      'Account.Tier__c on 1,200 records: Bronze, Tin, left out',
      'Account.Zone__c on 1 record: East, replaced by North',
      'Letter__c.From__c on 2 records: an address or a phone number, not shown here, left out',
    ]);
    expect(screen.getByTestId('clone-picklist-values').textContent).toContain(
      'To have them in your next clone, add them to the list there.',
    );
  });

  it('counts together the records whose types take the same value, and apart those given another', () => {
    const given = (recordType: string, replacedBy: string, rows: number, values: string[]) => ({
      ...CHANGES[1],
      recordType,
      replacedBy,
      rows,
      values,
    });
    render(
      <ClonePicklistValues
        changes={[
          given('Retail', 'North', 2, ['West']),
          given('Partner', 'South', 1, ['East']),
          given('Master', 'North', 3, ['East']),
        ]}
      />,
    );

    expect(
      screen.getAllByTestId('clone-picklist-values-row').map((row) => row.textContent),
    ).toEqual([
      'Account.Zone__c on 5 records: East, West, replaced by North',
      'Account.Zone__c on 1 record: East, replaced by South',
    ]);
  });

  it('says a preview’s of records yet to be written', () => {
    render(<ClonePicklistValues changes={CHANGES.slice(0, 1)} planned />);

    const said = screen.getByTestId('clone-picklist-values').textContent;
    expect(said).toContain('Picklist values the clone will not write as read');
    expect(said).toContain('then preview again');
  });

  it('draws nothing when every value goes in', () => {
    render(<ClonePicklistValues changes={[]} />);

    expect(screen.queryByTestId('clone-picklist-values')).toBeNull();
  });
});
