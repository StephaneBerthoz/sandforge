import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AnonymizeCoverageObject } from '@sandforge/shared';
import '../../i18n';
import { ValuesAhead } from './ValuesAhead';

const contact = (said: Partial<AnonymizeCoverageObject> = {}): AnonymizeCoverageObject => ({
  objectApiName: 'Contact',
  count: 3,
  backedUp: 0,
  truncated: false,
  ...said,
});

describe('ValuesAhead', () => {
  it('says before a run that a fixed value cannot go into a unique field, with the method that does', () => {
    render(
      <ValuesAhead
        objects={[
          contact({
            otherValues: [
              {
                field: 'Passport__c',
                method: 'constant',
                by: 'repeats',
                methods: ['nullify', 'fake'],
              },
            ],
          }),
        ]}
      />,
    );

    expect(screen.getByTestId('anonymize-values-ahead').textContent).toBe(
      'Contact.Passport__c: Constant writes one value for several records, and the org takes ' +
        'each value once. A run gives the others a made-up value there. Method to give the field ' +
        'in a template: Nullify, Fake.',
    );
  });

  it('shows nothing where every rule goes as it is, or before the org was read', () => {
    const { container, rerender } = render(<ValuesAhead objects={[contact()]} />);
    expect(container.innerHTML).toBe('');
    rerender(<ValuesAhead />);
    expect(container.innerHTML).toBe('');
  });
});
