import { render, screen } from '@testing-library/react';
import type { AutomaticMaskingPlan } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { ResumeRules } from './ResumeRules';

const KEPT: AutomaticMaskingPlan = {
  objects: ['Contact'],
  defaultObjects: false,
  rules: [{ fieldPattern: 'Contact.Badge__c', ruleType: 'hash' }],
  hidden: [],
  unwritable: [],
  unread: [],
  classificationRefused: [],
  toolingRequests: 0,
  frozen: true,
};

describe('the rules a resume masks with', () => {
  it('says whose they are, and names each field with its method where asked', () => {
    const { rerender } = render(<ResumeRules plan={KEPT} listed testId="rules" />);
    expect(screen.getByTestId('rules')).toHaveTextContent(
      '1 rule of the run that stopped, kept with where it stopped, on Contact: only its resume masks with it',
    );
    expect(screen.getByText('Contact.Badge__c: Hash')).toBeInTheDocument();

    rerender(<ResumeRules plan={KEPT} testId="rules" />);
    expect(screen.getByTestId('rules')).toHaveTextContent('1 rule of the run that stopped');
    expect(screen.queryByText('Contact.Badge__c: Hash')).toBeNull();
  });

  it('says nothing of a template that has rules of its own', () => {
    const { container } = render(<ResumeRules plan={undefined} testId="rules" />);
    expect(container).toBeEmptyDOMElement();
  });
});
