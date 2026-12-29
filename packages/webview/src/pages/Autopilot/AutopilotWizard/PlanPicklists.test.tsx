import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../../i18n';
import { PlanPicklists } from './PlanPicklists';

describe('PlanPicklists', () => {
  it('says the values left out with their records, and the objects it could not tell of', () => {
    render(
      <PlanPicklists
        picklists={{
          changes: [
            {
              objectApiName: 'Case',
              field: 'Level__c',
              reason: 'not-in-target',
              values: ['Urgent'],
              rows: 3,
            },
          ],
          notRead: [{ objectApiName: 'Contact', why: 'QUERY_TIMEOUT' }],
        }}
        target="QA"
      />,
    );

    expect(screen.getByTestId('forge-results-picklists-row').textContent).toContain(
      'Case.Level__c — 3 rows: Urgent',
    );
    expect(screen.getByTestId('step4-picklists-not-read').textContent).toBe(
      'The picklist values of Contact could not be told (QUERY_TIMEOUT): the run checks each record as it goes.',
    );
  });

  it('is nothing for a plan whose target takes every value', () => {
    const { container } = render(<PlanPicklists picklists={{ changes: [] }} target="QA" />);

    expect(container.innerHTML).toBe('');
  });
});
