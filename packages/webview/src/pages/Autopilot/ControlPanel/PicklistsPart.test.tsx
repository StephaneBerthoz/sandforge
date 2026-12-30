import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../../i18n';
import { PicklistsPart } from './PicklistsPart';

describe('PicklistsPart', () => {
  it('says each value the target does not take, once its code is in', async () => {
    render(
      <PicklistsPart
        changes={[
          {
            objectApiName: 'Case',
            field: 'Level__c',
            reason: 'not-in-target',
            values: ['Urgent'],
            rows: 3,
          },
        ]}
      />,
    );

    expect((await screen.findByTestId('forge-results-picklists-row')).textContent).toContain(
      'Case.Level__c — 3 rows: Urgent',
    );
  });

  it('is nothing for a run that wrote every value as read', () => {
    const { container } = render(<PicklistsPart />);

    expect(container.innerHTML).toBe('');
  });
});
