import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../../i18n';
import { useForgeStore } from '../../stores/useForgeStore';
import { TemplateChoiceNote } from './TemplateChoiceNote';

/*
 * A template applied earlier holds the next run to its personal fields: said
 * on the tabs that do not name it, with the way to let it go.
 */

const CHOICES = [{ objectApiName: 'Contact', fieldNames: ['LastName'] }];

describe('TemplateChoiceNote', () => {
  beforeEach(() => {
    useForgeStore.getState().reset();
    useForgeStore.getState().setAnonymizeFieldChoices(CHOICES, 'standard', 'Open cases');
    useForgeStore.getState().setAnonymizationPresetId('preset:gdpr-default');
  });

  it('names the template that still chooses the fields, and lets its choice and its preset go', () => {
    render(<TemplateChoiceNote onTemplateTab={false} everything={false} />);

    expect(screen.getByTestId('forge-template-choice').textContent).toContain(
      'The template “Open cases” still chooses the personal fields the next run anonymizes: those ' +
        'it left out go into the target as the source holds them. Email addresses and phone ' +
        'numbers among them are neutralized all the same.',
    );

    fireEvent.click(screen.getByTestId('forge-template-choice-drop'));

    expect(screen.queryByTestId('forge-template-choice')).toBeNull();
    expect(useForgeStore.getState()).toMatchObject({
      anonymizeFieldChoices: null,
      anonymizeChoicesOf: null,
      anonymizationPresetId: '',
    });
  });

  it('says nothing on the Template tab, which names it', () => {
    render(<TemplateChoiceNote onTemplateTab everything={false} />);
    expect(screen.queryByTestId('forge-template-choice')).toBeNull();
  });

  it('says nothing of a choice the runs set aside, anonymizing everything', () => {
    const { rerender } = render(<TemplateChoiceNote onTemplateTab={false} everything />);
    expect(screen.queryByTestId('forge-template-choice')).toBeNull();

    useForgeStore.getState().setAnonymizeFieldChoices(CHOICES, 'everything', 'Open cases');
    rerender(<TemplateChoiceNote onTemplateTab={false} everything />);
    expect(screen.getByTestId('forge-template-choice')).toBeDefined();
  });

  it('says nothing of a template that names no field, whose lists and preset the runs set aside', () => {
    useForgeStore
      .getState()
      .setAnonymizeFieldChoices(
        [{ objectApiName: 'Contact', fieldNames: [] }],
        'standard',
        'Open cases',
      );
    render(<TemplateChoiceNote onTemplateTab={false} everything={false} />);
    expect(screen.queryByTestId('forge-template-choice')).toBeNull();
  });

  it('says nothing once a discovery found that the template lists no field SandForge recognizes', () => {
    useForgeStore.setState({ templateNamedNone: 'Open cases' });
    const { unmount } = render(<TemplateChoiceNote onTemplateTab={false} everything={false} />);
    expect(screen.queryByTestId('forge-template-choice')).toBeNull();
    unmount();

    // Another template, applied since, chooses its own.
    useForgeStore.setState({ anonymizeChoicesFrom: 'Partners' });
    render(<TemplateChoiceNote onTemplateTab={false} everything={false} />);
    expect(screen.getByTestId('forge-template-choice').textContent).toContain('Partners');
  });

  it('names a preset picked on Review of a run before, on every tab, and lets it go', () => {
    useForgeStore.getState().setAnonymizeFieldChoices(null);
    render(<TemplateChoiceNote onTemplateTab everything={false} />);

    expect(screen.getByTestId('forge-template-choice').textContent).toContain(
      'The preset “GDPR — default”, picked on Review of an earlier run, still chooses the personal',
    );

    fireEvent.click(screen.getByTestId('forge-template-choice-drop'));

    expect(screen.queryByTestId('forge-template-choice')).toBeNull();
    expect(useForgeStore.getState().anonymizationPresetId).toBe('');
  });

  it('says nothing of a preset picked for a standard run where the runs anonymize everything', () => {
    useForgeStore.getState().setAnonymizeFieldChoices(null);
    const { rerender } = render(<TemplateChoiceNote onTemplateTab={false} everything />);
    expect(screen.queryByTestId('forge-template-choice')).toBeNull();

    useForgeStore.getState().setAnonymizationPresetId('preset:gdpr-default', 'everything');
    rerender(<TemplateChoiceNote onTemplateTab={false} everything />);
    expect(screen.getByTestId('forge-template-choice')).toBeDefined();
  });

  it('says nothing when neither a template nor a preset chose any', () => {
    useForgeStore.getState().setAnonymizeFieldChoices(null);
    useForgeStore.getState().setAnonymizationPresetId('');
    render(<TemplateChoiceNote onTemplateTab={false} everything={false} />);
    expect(screen.queryByTestId('forge-template-choice')).toBeNull();
  });
});
