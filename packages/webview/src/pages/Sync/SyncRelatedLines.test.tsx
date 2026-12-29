import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { SyncRelatedLines } from './SyncRelatedLines';

describe('SyncRelatedLines', () => {
  it('says how many related records were read, and that a bound left some out', () => {
    render(
      <SyncRelatedLines
        related={[
          { objectApiName: 'Contact', records: 12 },
          { objectApiName: 'Case', records: 50, cut: true },
        ]}
        testId="related"
      />,
    );

    expect(screen.getByTestId('related-Contact').textContent).toBe(
      'Contact: only the records related to those of the other objects are read, 12 found.',
    );
    expect(screen.getByTestId('related-Case').textContent).toContain(
      '50 found. The bound of a read left others out.',
    );
  });

  it('says an object no lookup ties to another was read whole', () => {
    render(
      <SyncRelatedLines
        related={[{ objectApiName: 'Region__c', records: 0, unrelated: true }]}
        testId="related"
      />,
    );

    expect(screen.getByTestId('related-Region__c').textContent).toBe(
      'Region__c: no lookup of the run ties it to another object, so every record its filter ' +
        'selects is read.',
    );
  });

  it('renders nothing for a run that reads no object so', () => {
    const { container } = render(<SyncRelatedLines related={undefined} testId="related" />);

    expect(container.innerHTML).toBe('');
  });
});
