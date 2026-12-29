import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ForgeContactPointsReport } from '@sandforge/shared';
import i18n from '../../i18n';
import { ForgeContactPointsResult } from './ForgeContactPointsResult';

const NEUTRALIZED: ForgeContactPointsReport = {
  neutralized: true,
  fields: [
    { objectApiName: 'Contact', field: 'Email', kind: 'email', values: 3 },
    { objectApiName: 'Contact', field: 'SMS_Number__c', kind: 'phone', values: 1 },
  ],
  values: 4,
};

describe('ForgeContactPointsResult', () => {
  it('says the run neutralized the contact points, how many values in how many fields, field by field', () => {
    render(<ForgeContactPointsResult report={NEUTRALIZED} />);

    expect(screen.getByRole('heading', { name: 'Emails and phone numbers' })).toBeDefined();
    expect(screen.getByTestId('forge-results-contact-points-summary').textContent).toBe(
      i18n.t('runResults.contactPoints.neutralized', { values: '4 values', fields: '2 fields' }),
    );
    expect(
      screen.getAllByTestId('forge-results-contact-points-row').map((row) => row.textContent),
    ).toEqual(['Contact.Email — 3 values', 'Contact.SMS_Number__c — 1 value']);
    expect(screen.queryByTestId('forge-results-contact-points-kept')).toBeNull();
  });

  it('names the fields a framework replaced in a run that kept the others, and says those were kept', () => {
    const KEPT: ForgeContactPointsReport = { neutralized: false, fields: [], values: 0 };
    const { rerender } = render(
      <ForgeContactPointsResult
        report={{
          ...KEPT,
          replacedByFramework: [
            { objectApiName: 'Contact', field: 'Email' },
            { objectApiName: 'Contact', field: 'Phone' },
          ],
        }}
      />,
    );

    expect(screen.getByTestId('forge-results-contact-points-replaced').textContent).toBe(
      'The framework replaced the emails and phone numbers of Contact.Email, Contact.Phone. ' +
        'Those of any other field were written as the source holds them, as the run was asked: ' +
        "the target org's automation may have emailed or texted real people through them.",
    );
    expect(screen.queryByTestId('forge-results-contact-points-kept')).toBeNull();

    rerender(<ForgeContactPointsResult report={KEPT} />);
    expect(screen.getByTestId('forge-results-contact-points-kept')).toBeDefined();
    expect(screen.queryByTestId('forge-results-contact-points-replaced')).toBeNull();
  });

  it('says how many phone numbers were left empty once the fictional range ran out, and nothing when none was', () => {
    const { rerender } = render(
      <ForgeContactPointsResult report={{ ...NEUTRALIZED, numbersExhausted: 3 }} />,
    );

    expect(screen.getByTestId('forge-results-contact-points-exhausted').textContent).toBe(
      "3 phone numbers left empty: the range's 10,000 fictional numbers were all given to other numbers of the run.",
    );

    rerender(<ForgeContactPointsResult report={NEUTRALIZED} />);
    expect(screen.queryByTestId('forge-results-contact-points-exhausted')).toBeNull();
  });

  it('says, field by field, the records a rule of the target refused under the first form, written under another or without the field', () => {
    const { rerender } = render(
      <ForgeContactPointsResult
        report={{
          ...NEUTRALIZED,
          refusedForms: [
            {
              objectApiName: 'Contact',
              field: 'Email',
              kind: 'email',
              otherForm: 1,
              withoutField: 0,
            },
            {
              objectApiName: 'Contact',
              field: 'Phone',
              kind: 'phone',
              otherForm: 2,
              withoutField: 1,
            },
          ],
        }}
      />,
    );

    expect(screen.getByTestId('forge-results-contact-points-refused').textContent).toContain(
      i18n.t('runResults.contactPoints.refusedForms'),
    );
    expect(
      screen
        .getAllByTestId('forge-results-contact-points-refused-row')
        .map((row) => row.textContent),
    ).toEqual([
      'Contact.Email — 1 record under another form, 0 records without the field',
      'Contact.Phone — 2 records under another form, 1 record without the field',
    ]);

    rerender(<ForgeContactPointsResult report={NEUTRALIZED} />);
    expect(screen.queryByTestId('forge-results-contact-points-refused')).toBeNull();
  });

  it('says what a real run would do after a simulation, which wrote nothing', () => {
    // Said in the past, it told of addresses that went in and a target that
    // reached no one, on a run that wrote no record.
    render(<ForgeContactPointsResult report={NEUTRALIZED} simulation />);

    expect(screen.getByTestId('forge-results-contact-points-summary').textContent).toBe(
      i18n.t('runResults.contactPoints.neutralizedSimulated', {
        values: '4 values',
        fields: '2 fields',
      }),
    );
  });

  it('warns what a real run would write after a simulation that keeps the contact points', () => {
    render(
      <ForgeContactPointsResult
        report={{ neutralized: false, fields: [], values: 0 }}
        simulation
      />,
    );

    expect(screen.getByTestId('forge-results-contact-points-kept').textContent).toBe(
      i18n.t('runResults.contactPoints.keptSimulated'),
    );
  });

  it('says so when the records written held none', () => {
    render(
      <ForgeContactPointsResult
        report={{ neutralized: true, fields: [], values: 0, alreadyUnreachable: 0 }}
      />,
    );

    expect(screen.getByTestId('forge-results-contact-points-summary').textContent).toBe(
      'Nothing to neutralize: the records written held no email address or phone number.',
    );
    expect(screen.queryAllByTestId('forge-results-contact-points-row')).toEqual([]);
  });

  it('says of addresses that reached no one already that none was to neutralize, never that there was none', () => {
    const report: ForgeContactPointsReport = { neutralized: true, fields: [], values: 0 };
    const { rerender } = render(
      <ForgeContactPointsResult report={{ ...report, alreadyUnreachable: 6 }} />,
    );
    const summary = () => screen.getByTestId('forge-results-contact-points-summary').textContent;

    expect(summary()).toBe(
      'Nothing to neutralize: no email address or phone number of the records written could reach ' +
        'anyone. Each was already under .invalid or .test, or a fictional number.',
    );

    // A run kept from before the count: which of the two it was is not known.
    rerender(<ForgeContactPointsResult report={report} />);
    expect(summary()).toContain('no email address or phone number of the records written could');

    rerender(<ForgeContactPointsResult report={{ ...report, alreadyUnreachable: 6 }} simulation />);
    expect(summary()).toBe(
      'Nothing to neutralize: no email address or phone number of the records a real run would ' +
        'write could reach anyone. Each is already under .invalid or .test, or a fictional number.',
    );
  });

  it('lists the addresses a rule of the target had go in under another form, though it neutralized none', () => {
    // Run for real: six addresses already under .invalid went in under .test,
    // and the result said the records held no address.
    render(
      <ForgeContactPointsResult
        report={{
          neutralized: true,
          fields: [],
          values: 0,
          alreadyUnreachable: 6,
          refusedForms: [
            {
              objectApiName: 'Contact',
              field: 'Email',
              kind: 'email',
              otherForm: 6,
              withoutField: 0,
            },
          ],
        }}
      />,
    );

    expect(screen.getByTestId('forge-results-contact-points-summary').textContent).not.toContain(
      'held no email',
    );
    expect(
      screen
        .getAllByTestId('forge-results-contact-points-refused-row')
        .map((row) => row.textContent),
    ).toEqual(['Contact.Email — 6 records under another form, 0 records without the field']);
  });

  it('warns that the records went with their own addresses and numbers when the run kept them', () => {
    render(<ForgeContactPointsResult report={{ neutralized: false, fields: [], values: 0 }} />);

    expect(screen.getByTestId('forge-results-contact-points-kept').textContent).toBe(
      "Written as the source holds them, as the run was asked: the target org's automation may have emailed or texted real people.",
    );
    expect(screen.queryByTestId('forge-results-contact-points-summary')).toBeNull();
  });
});
