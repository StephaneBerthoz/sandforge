import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ForgePicklistValuesChanged } from '@sandforge/shared';
import '../../i18n';
import { ForgePicklistsResult } from './ForgePicklistsResult';

const CHANGES: ForgePicklistValuesChanged[] = [
  {
    objectApiName: 'Order__c',
    field: 'Status__c',
    reason: 'record-type',
    values: ['Old', 'Older'],
    rows: 3,
    recordType: 'Retail',
    replacedBy: 'New',
    replacement: 'default',
  },
  {
    objectApiName: 'Order__c',
    field: 'Entity__c',
    reason: 'record-type',
    values: ['East'],
    rows: 1,
    recordType: 'Retail',
    replacedBy: 'North',
    replacement: 'first',
  },
  {
    objectApiName: 'Order__c',
    field: 'Reason__c',
    reason: 'controlling-value',
    values: ['Late'],
    rows: 1,
    recordType: 'Retail',
    controllingField: 'Status__c',
  },
  {
    objectApiName: 'Invoice__c',
    field: 'Kind__c',
    reason: 'not-in-target',
    values: ['Gone'],
    rows: 2,
  },
  {
    objectApiName: 'Invoice__c',
    field: 'Zone__c',
    reason: 'not-in-target',
    values: ['East'],
    rows: 1,
    replacedBy: 'North',
    replacement: 'first',
  },
  {
    objectApiName: 'Invoice__c',
    field: 'Stage__c',
    reason: 'not-in-target',
    values: ['Old'],
    rows: 1,
    replacedBy: 'New',
    replacement: 'decision',
  },
  {
    objectApiName: 'Invoice__c',
    field: 'Stage__c',
    reason: 'not-in-target',
    values: ['Old'],
    rows: 2,
    keptInTarget: true,
  },
  {
    objectApiName: 'Visit__c',
    field: 'Kind__c',
    reason: 'not-in-target',
    values: ['Old'],
    rows: 1,
    replacedBy: 'North',
    replacement: 'first',
    firstOf: 'record-type',
  },
  {
    objectApiName: 'Visit__c',
    field: 'Kind__c',
    reason: 'record-type',
    values: ['East'],
    rows: 1,
    recordType: 'Retail',
    replacedBy: 'North',
    replacement: 'first',
    firstOf: 'list',
  },
];

describe('ForgePicklistsResult', () => {
  it('says per object and field which values the run replaced, left out or left as the target holds them, on how many rows, and why', () => {
    render(<ForgePicklistsResult changes={CHANGES} />);

    expect(
      screen.getByRole('heading', { name: 'Picklist values not written as read' }),
    ).toBeDefined();
    expect(
      screen.getAllByTestId('forge-results-picklists-row').map((row) => row.textContent),
    ).toEqual([
      'Order__c.Status__c — 3 rows: Old, Older — not allowed for record type Retail, replaced by New, the default of record type Retail',
      'Order__c.Entity__c — 1 row: East — not allowed for record type Retail, replaced by North, the first value record type Retail allows: the field is required and has no default there',
      'Order__c.Reason__c — 1 row: Late — not allowed with the value of Status__c, left out',
      'Invoice__c.Kind__c — 2 rows: Gone — not a value of the field in the target org, left out',
      'Invoice__c.Zone__c — 1 row: East — not a value of the field in the target org, replaced by North, the first value of its list: the field is required and has no default there',
      'Invoice__c.Stage__c — 1 row: Old — not a value of the field in the target org, replaced by New, the default you chose for the field',
      'Invoice__c.Stage__c — 2 rows: Old — not a value of the field in the target org, the field left as the target org holds it',
      'Visit__c.Kind__c — 1 row: Old — not a value of the field in the target org, replaced by North, the first value its record type takes: the field is required and has no default there',
      'Visit__c.Kind__c — 1 row: East — not allowed for record type Retail, replaced by North, the first value of its list: the field is required and has no default there',
    ]);
  });

  it('says what the run does with a value the target would refuse', () => {
    render(<ForgePicklistsResult changes={CHANGES.slice(0, 1)} />);

    expect(screen.getByTestId('forge-results-picklists').textContent).toContain(
      "Each was replaced by the record type's default for the field",
    );
  });

  it('says of a field the anonymization emptied what the rows were given, and not that the target lacks its values', () => {
    render(
      <ForgePicklistsResult
        changes={[
          {
            objectApiName: 'Contact',
            field: 'Gender__c',
            reason: 'anonymized',
            values: [],
            rows: 2,
            recordType: 'Retail',
            replacedBy: 'Not said',
            replacement: 'first',
          },
        ]}
      />,
    );

    expect(screen.getByTestId('forge-results-picklists').textContent).toBe(
      'Picklist values not written as read' +
        'Contact.Gender__c — 2 rows: emptied by the anonymization, replaced by Not said, the ' +
        'first value record type Retail allows: the field is required and has no default there',
    );
  });

  it('says of a plan what its run will do, and counts what reaches a person without saying it', () => {
    render(
      <ForgePicklistsResult
        changes={[
          {
            objectApiName: 'Case',
            field: 'Contact_By__c',
            reason: 'not-in-target',
            values: [],
            rows: 2,
          },
        ]}
        plannedInto="QA"
      />,
    );

    expect(
      screen.getByRole('heading', { name: 'Picklist values this run will not write as read' }),
    ).toBeDefined();
    expect(screen.getByText(/^QA does not list these values/)).toBeDefined();
    expect(screen.getByTestId('forge-results-picklists-row').textContent).toBe(
      'Case.Contact_By__c — 2 rows: an address or a phone number, not shown here — not a value of the field in the target org, left out',
    );
  });
});
