import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { ListNotWhole, classificationRefusals } from './ListNotWhole';

describe('classificationRefusals', () => {
  it('groups the objects by what the org answered, those it read or failed aside', () => {
    expect(
      classificationRefusals([
        { status: 'scanned', objectApiName: 'Contact', classificationError: 'A' },
        { status: 'scanned', objectApiName: 'Lead', classificationError: 'B' },
        { status: 'scanned', objectApiName: 'Product2', classificationError: 'A' },
        { status: 'scanned', objectApiName: 'Case' },
        { status: 'failed', objectApiName: 'Nope__c' },
      ]),
    ).toEqual([
      { objects: ['Contact', 'Product2'], message: 'A' },
      { objects: ['Lead'], message: 'B' },
    ]);
  });
});

describe('ListNotWhole', () => {
  it('says a line for each answer of the org, and nothing of a whole list', () => {
    const { rerender } = render(
      <ListNotWhole
        refusals={[
          { objects: ['Contact', 'Lead'], message: 'A' },
          { objects: ['Case'], message: 'B' },
        ]}
        testId="not-whole"
      />,
    );
    expect(screen.getAllByTestId('not-whole').map((line) => line.textContent)).toEqual([
      'This list is not whole for Contact, Lead: a field that only the org classifies as personal, in Setup, is not in it. Why that classification was not read: A',
      'This list is not whole for Case: a field that only the org classifies as personal, in Setup, is not in it. Why that classification was not read: B',
    ]);
    rerender(<ListNotWhole refusals={[]} testId="not-whole" />);
    expect(screen.queryByTestId('not-whole')).toBeNull();
  });
});
