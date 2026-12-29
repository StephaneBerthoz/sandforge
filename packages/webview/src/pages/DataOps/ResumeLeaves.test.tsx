import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { ResumeLeaves } from './ResumeLeaves';

const RUN = { id: 'run-1', savedAt: '2026-12-01T10:00:00.000Z' };

describe('what a resume of the automatic template leaves', () => {
  it('names the fields personal in the org since the run began', () => {
    render(
      <ResumeLeaves
        checkpoint={{ ...RUN, recognizedSince: ['Contact.Title', 'Lead.Company'] }}
        testId="leaves"
      />,
    );
    expect(screen.getByTestId('leaves')).toHaveTextContent('Contact.Title, Lead.Company');
    expect(screen.getByTestId('leaves')).toHaveTextContent('A new run masks them too.');
  });

  it('says a read the org refused rather than nothing', () => {
    render(
      <ResumeLeaves
        checkpoint={{ ...RUN, recognizedSinceUnread: 'Contact: insufficient access' }}
        testId="leaves"
      />,
    );
    expect(screen.getByTestId('leaves')).toHaveTextContent(
      'is not known: Contact: insufficient access',
    );
  });

  it('says nothing when a resume leaves no field', () => {
    const { container, rerender } = render(<ResumeLeaves checkpoint={RUN} testId="leaves" />);
    expect(container).toBeEmptyDOMElement();
    rerender(<ResumeLeaves checkpoint={undefined} testId="leaves" />);
    expect(container).toBeEmptyDOMElement();
  });
});
