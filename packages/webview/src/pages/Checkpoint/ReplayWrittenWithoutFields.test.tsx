import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import '../../i18n';
import { ReplayWrittenWithoutFields } from './ReplayWrittenWithoutFields';

describe('ReplayWrittenWithoutFields', () => {
  afterEach(cleanup);

  it('says of each field how many records, what refused it, what stands there now and the org’s words', () => {
    render(
      <ReplayWrittenWithoutFields
        perObject={[
          {
            objectApiName: 'Account',
            writtenWithoutFields: {
              rows: 3,
              fields: [
                {
                  field: 'Tier__c',
                  refusedBy: 'restricted-picklist',
                  reason: 'bad value for restricted picklist field: Gold',
                  rows: 2,
                },
                {
                  field: 'Phone',
                  refusedBy: 'validation-rule',
                  reason: 'Write it +33',
                  rows: 1,
                  otherForm: true,
                },
                {
                  field: 'Kind__c',
                  refusedBy: 'restricted-picklist',
                  reason: 'bad value for restricted picklist field: Odd',
                  rows: 1,
                  replacedWith: 'Low',
                  firstOf: 'record-type',
                },
                {
                  field: 'Rank__c',
                  refusedBy: 'restricted-picklist',
                  reason: 'bad value for restricted picklist field: Odd',
                  rows: 1,
                  replacedWith: 'Low',
                  firstOf: 'list',
                },
              ],
            },
          },
          {
            objectApiName: 'Contact',
            writtenWithoutFields: {
              rows: 1,
              fields: [
                { field: 'Email', refusedBy: 'invalid-email', reason: 'invalid email', rows: 1 },
              ],
            },
          },
          { objectApiName: 'Case' },
        ]}
      />,
    );

    expect(
      screen.getByRole('region', {
        name: 'Refused by the target org on a field, then written again',
      }),
    ).toBeDefined();
    expect(
      screen
        .getAllByTestId('checkpoint-replay-result-written-without-row')
        .map((row) => row.textContent),
    ).toEqual([
      'Account.Tier__c — 2 records — a restricted picklist refused its value — without the field — bad value for restricted picklist field: Gold',
      'Account.Phone — 1 record — a validation rule refused it — in another form that reaches no one — Write it +33',
      'Account.Kind__c — 1 record — a restricted picklist refused its value — written with “Low”, the first value its record type takes — bad value for restricted picklist field: Odd',
      'Account.Rank__c — 1 record — a restricted picklist refused its value — written with “Low”, the first value of its list — bad value for restricted picklist field: Odd',
      'Contact.Email — 1 record — the target org does not take its value as an email address — without the field — invalid email',
    ]);
  });

  it('says nothing when every record went in whole', () => {
    const { container } = render(
      <ReplayWrittenWithoutFields perObject={[{ objectApiName: 'Account' }]} />,
    );
    expect(container.textContent).toBe('');
  });
});
