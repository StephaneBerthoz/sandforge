import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '../../i18n';
import en from '../../i18n/locales/en.json';
import { TemplateContactPointsOption } from './TemplateContactPointsOption';
import type { ContactPointsObject } from './templateContactPoints';

const contactWith = (staticValue: string): ContactPointsObject[] => [
  {
    objectApiName: 'Contact',
    fieldRules: [{ fieldApiName: 'Email', ruleType: 'static', config: { staticValue } }],
  },
];

describe('TemplateContactPointsOption', () => {
  it('names the fields the template sets, and offers to keep them, off', () => {
    const onChange = vi.fn();
    render(
      <TemplateContactPointsOption
        objects={contactWith('jane@acme.com')}
        checked={false}
        onChange={onChange}
        testId="keep"
      />,
    );

    expect(screen.getByTestId('keep-option').textContent).toContain('Contact.Email');
    fireEvent.click(screen.getByRole('checkbox', { name: en.runResults.contactPoints.keep }));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('warns once ticked in the words of a template, which copies no source', () => {
    render(
      <TemplateContactPointsOption
        objects={contactWith('jane@acme.com')}
        checked
        onChange={vi.fn()}
        testId="keep"
      />,
    );

    expect(screen.getByTestId('keep-warning').textContent).toBe(
      en.seed.templateContactPoints.keepWarning,
    );
  });

  it('offers it for a field the last run said it replaced, of an object this one writes', () => {
    render(
      <TemplateContactPointsOption
        objects={contactWith('jane@acme.com')}
        replacedBefore={['Contact.Reach__c', 'Contact.Email', 'Lead.Email']}
        checked={false}
        onChange={vi.fn()}
        testId="keep"
      />,
    );

    expect(screen.getByTestId('keep-option').textContent).toContain(
      ': Contact.Email, Contact.Reach__c.',
    );
  });

  it('draws nothing for a template that sets none', () => {
    const { container } = render(
      <TemplateContactPointsOption
        objects={contactWith('jane@acme.example')}
        checked={false}
        onChange={vi.fn()}
        testId="keep"
      />,
    );

    expect(container.innerHTML).toBe('');
  });
});
