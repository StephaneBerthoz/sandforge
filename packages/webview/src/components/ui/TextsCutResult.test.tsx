import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '../../i18n';
import { TextsCutResult } from './TextsCutResult';

describe('<TextsCutResult>', () => {
  afterEach(() => cleanup());

  it('names each field with its texts, and why they lost their end', () => {
    render(<TextsCutResult cut={{ Case: { Subject: 1200, Notes__c: 1 }, Lead: { Company: 2 } }} />);

    expect(
      [...screen.getByTestId('texts-cut-fields').children].map((li) => li.textContent),
    ).toEqual(['Case.Subject: 1,200 texts', 'Case.Notes__c: 1 text', 'Lead.Company: 2 texts']);
    expect(screen.getByRole('region', { name: 'Texts cut to the length of their field' })).toBe(
      screen.getByTestId('texts-cut'),
    );
    expect(screen.getByTestId('texts-cut').textContent).toContain(
      'what stood at the end of these texts is left out.',
    );
  });

  it('shows nothing when none was cut', () => {
    const { container } = render(<TextsCutResult cut={{ Case: {} }} />);
    expect(container.childElementCount).toBe(0);
  });
});
