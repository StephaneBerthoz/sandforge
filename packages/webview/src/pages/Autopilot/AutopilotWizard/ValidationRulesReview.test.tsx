import { describe, it, expect, afterEach } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import type { AutopilotPlanValidationRules } from '@sandforge/shared';
import i18n from '../../../i18n';
import fr from '../../../i18n/locales/fr.json';
import { RefusedByRule, ValidationRulesReview } from './ValidationRulesReview';

/**
 * The target's rules as a plan of accounts and contacts names them: one its
 * user cannot lift, one its user's own permission keeps quiet, one whose
 * formula was not read, one a change alone meets.
 */
const RULES: AutopilotPlanValidationRules = {
  rules: [
    {
      objectApiName: 'Account',
      name: 'Partner_Only',
      message: 'Only partners may be edited.',
      liftedBy: ['Account_Bypass'],
    },
    {
      objectApiName: 'Account',
      name: 'Phone_Required',
      message: 'A phone is required.',
      field: 'Phone',
      liftedBy: ['Edit_Partners'],
      held: ['Edit_Partners'],
    },
    { objectApiName: 'Contact', name: 'Not_Read', message: 'No.' },
  ],
  onChangeOnly: [{ objectApiName: 'Contact', names: ['Locked_Once_Sent'] }],
};

describe('ValidationRulesReview', () => {
  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('names per object the rules that may refuse the inserts, and what lifts each for the user SandForge writes as', () => {
    render(<ValidationRulesReview rules={RULES} target="QA" />);

    const section = screen.getByTestId('step4-validation-rules');
    expect(section.textContent).toContain('Validation rules of QA');
    expect(section.textContent).toContain('SandForge does not evaluate them: QA does');
    const [partner, phone, notRead] = screen.getAllByTestId('step4-validation-rule');
    expect(partner?.textContent).toContain('Only partners may be edited.');
    expect(partner?.textContent).toContain(
      'Lifted for a user who holds $Permission.Account_Bypass, which the user SandForge writes as does not.',
    );
    expect(within(phone as HTMLElement).getByText('Phone')).toBeTruthy();
    expect(phone?.textContent).toContain(
      'Kept quiet for this run: the user SandForge writes as holds $Permission.Edit_Partners.',
    );
    expect(notRead?.textContent).toContain('Its formula was not read: what lifts it is not known.');
    expect(screen.getByTestId('step4-validation-rules-change').textContent).toContain(
      'Contact: Locked_Once_Sent',
    );
  });

  it('says the target would not list them, and that any may refuse a record', () => {
    render(
      <ValidationRulesReview rules={{ rules: [], unread: 'INSUFFICIENT_ACCESS' }} target="QA" />,
    );

    expect(screen.getByTestId('step4-validation-rules-unread').textContent).toBe(
      'The validation rules of QA could not be listed (INSUFFICIENT_ACCESS): any of them may refuse a record.',
    );
  });

  it('says a target with no rule on the objects so', () => {
    render(<ValidationRulesReview rules={{ rules: [] }} target="QA" />);

    expect(screen.getByTestId('step4-validation-rules').textContent).toContain(
      'QA has no active validation rule on the objects this run writes.',
    );
  });

  it('says under a rule that reads an email or a phone the run writes unreachable what the run does if it refuses it', () => {
    render(
      <ValidationRulesReview
        rules={{
          rules: [
            {
              objectApiName: 'Contact',
              name: 'Email_Format',
              message: 'Bad address.',
              field: 'Email',
              liftedBy: [],
              readsUnreachable: ['Email'],
            },
          ],
        }}
        target="QA"
      />,
    );

    expect(screen.getByTestId('step4-validation-rule-unreachable').textContent).toBe(
      'Reads Email, which the run writes unreachable unless Neutralize emails and phone numbers ' +
        'is unticked: refused, a record goes again with an address under .test or the phone ' +
        'number in another layout of the same fictional number, then without the field, unless the target org requires it.',
    );
  });

  it('says a rule the mute would lift is lifted once its box is ticked, and may refuse the inserts while it is not', () => {
    const rules: AutopilotPlanValidationRules = {
      rules: [
        {
          objectApiName: 'Contact',
          name: 'Email_Format',
          message: 'Type a real address.',
          liftedBy: ['Skip_Rules'],
          liftedIfMuted: { permission: 'Skip_Rules', permissionSet: 'Data Load' },
        },
      ],
    };
    const { rerender } = render(<ValidationRulesReview rules={rules} target="QA" />);
    const said = (): HTMLElement =>
      within(screen.getByTestId('step4-validation-rule')).getByText(/\$Permission\.Skip_Rules/);
    expect(said().textContent).toBe(
      'Lifted for a user who holds $Permission.Skip_Rules, which the user SandForge writes as does not.',
    );
    expect(said().className).toContain('text-status-warning');

    rerender(<ValidationRulesReview rules={rules} target="QA" muted />);
    expect(said().textContent).toContain('Data Load');
    expect(said().textContent).not.toContain('does not');
    expect(said().className).not.toContain('text-status-warning');
  });

  it('says it in French too', async () => {
    await act(async () => {
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
    });
    render(<ValidationRulesReview rules={RULES} target="QA" />);

    expect(screen.getByTestId('step4-validation-rules').textContent).toContain(
      'Règles de validation de QA',
    );
  });
});

describe('RefusedByRule', () => {
  const refusal = (message: string, statusCode = 'FIELD_CUSTOM_VALIDATION_EXCEPTION') => ({
    statusCode,
    message,
  });

  it('names under a refusal the rule the plan listed that says its words, and what lifts it', () => {
    render(
      <RefusedByRule
        rules={RULES}
        objectApiName="Account"
        refusal={refusal('Only partners may be edited.')}
      />,
    );

    expect(screen.getByTestId('node-refused-by-rule').textContent).toBe(
      'Refused by Partner_Only, which the plan listed. Lifted for a user who holds ' +
        '$Permission.Account_Bypass, which the user SandForge writes as does not.',
    );
  });

  it('points at the list when no rule of the object says the words, or the list could not be read', () => {
    const { rerender } = render(
      <RefusedByRule rules={RULES} objectApiName="Account" refusal={refusal('Other words.')} />,
    );
    expect(screen.getByTestId('node-refused-by-rule').textContent).toBe(
      'Refused by a validation rule of the target: the plan listed those that may refuse these inserts.',
    );

    rerender(
      <RefusedByRule
        rules={{ rules: [], unread: 'no' }}
        objectApiName="Account"
        refusal={refusal('Other words.')}
      />,
    );
    expect(screen.getByTestId('node-refused-by-rule').textContent).toBe(
      'Refused by a validation rule of the target, which the plan could not list.',
    );
  });

  it('says nothing under another refusal, or without a list', () => {
    const { container, rerender } = render(
      <RefusedByRule
        rules={RULES}
        objectApiName="Account"
        refusal={refusal('x', 'DUPLICATE_VALUE')}
      />,
    );
    expect(container.textContent).toBe('');

    rerender(<RefusedByRule rules={null} objectApiName="Account" refusal={refusal('x')} />);
    expect(container.textContent).toBe('');
  });
});
