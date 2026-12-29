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
              ],
            },
          },
          { objectApiName: 'Contact' },
        ]}
      />,
    );

    expect(
      screen.getByRole('region', { name: 'Written again without a field the target org refused' }),
    ).toBeDefined();
    expect(
      screen
        .getAllByTestId('checkpoint-replay-result-written-without-row')
        .map((row) => row.textContent),
    ).toEqual([
      'Account.Tier__c — 2 records — a restricted picklist refused its value — without the field — bad value for restricted picklist field: Gold',
      'Account.Phone — 1 record — a validation rule refused it — in another form that reaches no one — Write it +33',
    ]);
  });

  it('says nothing when every record went in whole', () => {
    const { container } = render(
      <ReplayWrittenWithoutFields perObject={[{ objectApiName: 'Account' }]} />,
    );
    expect(container.textContent).toBe('');
  });
});
