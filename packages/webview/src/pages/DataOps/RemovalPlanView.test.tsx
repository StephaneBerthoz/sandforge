import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import type { RemovalPlanObject } from '@sandforge/shared';
import { plannedRecords, RemovalOutcomeView, RemovalPlanView } from './RemovalPlanView';

const contactPlan: RemovalPlanObject = {
  objectApiName: 'Contact',
  label: 'Contact',
  records: 2,
  fields: [
    { fieldApiName: 'Email', label: 'Email', method: 'fake' },
    { fieldApiName: 'Fax', label: 'Fax', method: 'nullify' },
  ],
  kept: [{ fieldApiName: 'Birthdate', label: 'Birthdate' }],
};

describe('RemovalPlanView', () => {
  it('names each field an erasure overwrites and how, and the ones it cannot write', () => {
    render(<RemovalPlanView mode="anonymize" plan={[contactPlan]} />);

    expect(screen.getByTestId('removal-plan-fields').textContent).toBe(
      'Overwrites: Email (made up), Fax (emptied)',
    );
    expect(screen.getByTestId('removal-plan-kept').textContent).toContain('Birthdate');
    expect(screen.getByTestId('removal-plan-Contact').textContent).toContain('2 records');
  });

  it('names the fields it overwrites because the org classifies them, with their groups', () => {
    render(
      <RemovalPlanView
        mode="anonymize"
        plan={[
          {
            ...contactPlan,
            fields: [
              ...(contactPlan.fields ?? []),
              {
                fieldApiName: 'Reference__c',
                label: 'Reference',
                method: 'nullify',
                orgClassification: { complianceGroups: ['GDPR'], classification: 'PII' },
              },
            ],
          },
        ]}
      />,
    );

    expect(screen.getByTestId('removal-plan-fields').textContent).toContain('Reference (emptied)');
    expect(screen.getByTestId('removal-plan-classified').textContent).toBe(
      'Classified by the org: Reference (GDPR)',
    );
    expect(screen.queryByTestId('removal-plan-classification-unread')).toBeNull();
  });

  it('names apart a field the org classifies that the connected user cannot see, and says the result left it', () => {
    const plan: RemovalPlanObject[] = [
      {
        ...contactPlan,
        hiddenClassified: [
          {
            fieldApiName: 'Secret__c',
            orgClassification: { complianceGroups: ['GDPR'], classification: 'PII' },
          },
        ],
      },
    ];
    render(<RemovalPlanView mode="anonymize" plan={plan} />);
    expect(screen.getByTestId('removal-plan-hidden-classified').textContent).toContain(
      'Classified by the org, hidden from you: not read, not overwritten: Secret__c (GDPR).',
    );

    render(
      <RemovalOutcomeView
        mode="anonymize"
        outcome={{ status: 'success', done: 2, failed: 0, objects: [], errors: [] }}
        plan={plan}
      />,
    );
    expect(screen.getByTestId('removal-outcome-classified-left').textContent).toBe(
      '1 field the org classifies was left as it is: hidden from you, not read, not overwritten.',
    );
  });

  it('names the checkboxes that say what the person chose, which it leaves as they are', () => {
    const optOuts = [{ fieldApiName: 'Refus_Contact__c', label: 'Refuse d’être contacté' }];
    render(<RemovalPlanView mode="anonymize" plan={[{ ...contactPlan, optOuts }]} />);
    expect(screen.getByTestId('removal-plan-opt-outs').textContent).toBe(
      'Left as they are, since they say what the person chose (an opt-out, a refusal or a ' +
        'consent): Refuse d’être contacté. Unticked, the record would say they chose otherwise.',
    );
  });

  it('says the org refused the read of its classification', () => {
    render(
      <RemovalPlanView
        mode="anonymize"
        plan={[{ ...contactPlan, classificationError: 'INSUFFICIENT_ACCESS' }]}
      />,
    );

    expect(screen.getByTestId('removal-plan-classification-unread').textContent).toContain(
      'INSUFFICIENT_ACCESS',
    );
    expect(screen.queryByTestId('removal-plan-classified')).toBeNull();
  });

  it('names what the org deletes along with the records, and what it would not count', () => {
    render(
      <RemovalPlanView
        mode="delete"
        plan={[
          {
            objectApiName: 'Account',
            label: 'Account',
            records: 1,
            related: [
              { objectApiName: 'Contact', label: 'Contact', records: 4 },
              { objectApiName: 'Task', label: 'Task', records: 1 },
            ],
            uncounted: ['Actionable List Member'],
          },
        ]}
      />,
    );

    expect(screen.getByTestId('removal-plan-related').textContent).toBe(
      'The org deletes along with them: Contact: 4 records, Task: 1 record',
    );
    expect(screen.getByTestId('removal-plan-uncounted').textContent).toContain(
      'Actionable List Member',
    );
    expect(screen.getByTestId('removal-plan-Account').textContent).toContain('1 record');
  });

  it('says why some were not counted, and that what goes along runs none of its delete automation', () => {
    render(
      <RemovalPlanView
        mode="delete"
        plan={[
          {
            objectApiName: 'Account',
            label: 'Account',
            records: 1,
            related: [{ objectApiName: 'Contact', label: 'Contact', records: 4 }],
            // Past the relationships counted, or refused by the org: the plan
            // does not say which, and the org was not asked for the first.
            uncounted: ['Actionable List Member'],
          },
        ]}
      />,
    );

    expect(screen.getByTestId('removal-plan-uncounted').textContent).toBe(
      'Not counted — past the relationships counted, or the org would not count them — and ' +
        'deleted along with them all the same: Actionable List Member',
    );
    // A contact deleted with its account ran neither the before delete flow
    // nor the after delete trigger of Contact, which each ran on its own delete.
    expect(screen.getByTestId('removal-plan-along-automation').textContent).toBe(
      'What the org deletes along with them runs none of its delete automation: Salesforce runs ' +
        'no flow or trigger on a record deleted with its parent, so the confirmation lists what ' +
        'fires on these records alone.',
    );
  });

  it('says nothing of what goes along when nothing does', () => {
    render(
      <RemovalPlanView
        mode="delete"
        plan={[{ objectApiName: 'Lead', label: 'Lead', records: 3, related: [], uncounted: [] }]}
      />,
    );

    expect(screen.queryByTestId('removal-plan-along-automation')).toBeNull();
  });

  it('says why an object is left alone', () => {
    render(
      <RemovalPlanView
        mode="delete"
        plan={[
          {
            objectApiName: 'Lead',
            label: 'Lead',
            records: 0,
            refused: 'The connected user may not delete Lead records.',
          },
        ]}
      />,
    );

    expect(screen.getByTestId('removal-plan-refused').textContent).toBe(
      'Left alone: The connected user may not delete Lead records.',
    );
  });

  it('counts only the records of the objects a run acts on', () => {
    expect(
      plannedRecords([
        contactPlan,
        { objectApiName: 'Lead', label: 'Lead', records: 5, refused: 'no' },
      ]),
    ).toBe(2);
  });
});

describe('RemovalOutcomeView', () => {
  it('says how many were written and how many the org refused, with what it said', () => {
    render(
      <RemovalOutcomeView
        mode="delete"
        outcome={{
          status: 'partial',
          done: 3,
          failed: 1,
          objects: [{ objectApiName: 'Contact', done: 3, failed: 1 }],
          errors: [{ objectApiName: 'Contact', message: 'DELETE_FAILED: associated with cases' }],
        }}
      />,
    );

    expect(screen.getByRole('status').textContent).toContain(
      '3 records deleted. 1 refused by the org, and left as it was.',
    );
    expect(screen.getByTestId('removal-outcome-errors').textContent).toBe(
      'Contact: DELETE_FAILED: associated with cases',
    );
  });

  it('says in the interface language which field an erasure left a value in', async () => {
    const said =
      '003xx still holds its LastName: the org took no other value there. The rest of the record ' +
      'is erased. Let the org take an empty value, or another one, in that field, then erase it ' +
      'again, or delete the record.';
    i18n.addResourceBundle('fr', 'translation', fr);
    await i18n.changeLanguage('fr');
    try {
      render(
        <RemovalOutcomeView
          mode="anonymize"
          outcome={{
            status: 'partial',
            done: 1,
            failed: 1,
            objects: [{ objectApiName: 'Contact', done: 1, failed: 1 }],
            errors: [{ objectApiName: 'Contact', message: said }],
          }}
        />,
      );
      expect(screen.getByTestId('removal-outcome-errors')).toHaveTextContent(
        /^Contact: 003xx garde ce qu'il contenait dans LastName : l'org n'y a accepté aucune autre valeur\./,
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('says a clean erasure in place overwrote every record', () => {
    render(
      <RemovalOutcomeView
        mode="anonymize"
        outcome={{
          status: 'success',
          done: 1,
          failed: 0,
          objects: [{ objectApiName: 'Contact', done: 1, failed: 0 }],
          errors: [],
        }}
      />,
    );

    expect(screen.getByRole('status').textContent).toBe('1 record overwritten.');
  });

  it('names, once an erasure in place ended, the checkboxes it left, and none after a delete', () => {
    const outcome = { status: 'success' as const, done: 2, failed: 0, objects: [], errors: [] };
    const optOuts = [{ fieldApiName: 'Refus_Contact__c', label: 'Refuse d’être contacté' }];
    const plan = [{ ...contactPlan, optOuts }];
    const { unmount } = render(
      <RemovalOutcomeView mode="anonymize" outcome={outcome} plan={plan} />,
    );
    expect(screen.getByTestId('removal-outcome-opt-outs').textContent).toContain(
      'a consent): Contact: Refuse d’être contacté.',
    );
    unmount();

    render(<RemovalOutcomeView mode="delete" outcome={outcome} plan={plan} />);
    expect(screen.queryByTestId('removal-outcome-opt-outs')).toBeNull();
  });
});
