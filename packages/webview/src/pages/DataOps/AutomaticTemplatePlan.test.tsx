import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { AutomaticMaskingPlan } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { AutomaticTemplatePlan } from './AutomaticTemplatePlan';

const PLAN: AutomaticMaskingPlan = {
  objects: ['Contact', 'Lead'],
  defaultObjects: true,
  rules: [
    { fieldPattern: 'Contact.LastName', ruleType: 'fake' },
    { fieldPattern: 'Contact.Description', ruleType: 'redact' },
  ],
  hidden: [{ objectApiName: 'Contact', fieldApiName: 'Secret__c' }],
  unwritable: [{ objectApiName: 'Lead', fieldApiName: 'Full_Name__c' }],
  unread: [{ objectApiName: 'Case', message: 'not supported' }],
  classificationRefused: [{ objectApiName: 'Lead', message: 'insufficient access' }],
  toolingRequests: 2,
};

describe('AutomaticTemplatePlan', () => {
  it('says the rules are read from the org before any is', () => {
    render(<AutomaticTemplatePlan plan={undefined} />);
    expect(screen.getByTestId('automatic-plan-unread').textContent).toContain(
      'read from this org at Preview',
    );
  });

  it('says the objects masked because the org classifies a field of them, and a search refused', () => {
    const { rerender } = render(
      <AutomaticTemplatePlan plan={{ ...PLAN, classifiedObjects: ['Patient__c'] }} />,
    );
    expect(screen.getByTestId('automatic-plan-classified-objects').textContent).toBe(
      'Classified by the org: Patient__c, masked too, as the org classifies at least one of their fields.',
    );
    rerender(
      <AutomaticTemplatePlan plan={{ ...PLAN, classifiedObjectsUnread: 'INVALID_FIELD' }} />,
    );
    expect(screen.getByTestId('automatic-plan-classified-unread').textContent).toContain(
      'could not be searched (INVALID_FIELD)',
    );
    expect(screen.queryByTestId('automatic-plan-classified-objects')).toBeNull();
  });

  it('says in its language that the org listed no field, of an object and of them all', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(
        <AutomaticTemplatePlan
          plan={{
            ...PLAN,
            classificationRefused: [
              { objectApiName: 'Contact', message: 'the org listed no field there' },
            ],
            classifiedObjectsUnread: 'the org listed no field of any object',
          }}
        />,
      );
      expect(screen.getByTestId('automatic-plan-classified-unread').textContent).toContain(
        fr.dataops.refused.noFieldFound,
      );
      expect(document.body.textContent).toContain(`(${fr.dataops.refused.noFieldListed})`);
      expect(document.body.textContent).not.toContain('the org listed');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('names the other objects of the org that hold personal fields, which it leaves', () => {
    render(
      <AutomaticTemplatePlan
        plan={{ ...PLAN, otherObjects: [{ objectApiName: 'Invoice__c', records: 1204 }] }}
      />,
    );
    expect(screen.getByTestId('automatic-plan-other-objects').textContent).toContain(
      'Invoice__c (1,204)',
    );
    expect(screen.getByText(/the tasks and the events\. Another object/)).toBeTruthy();
  });

  it('lists each rule drawn from the org, and what it cannot mask', () => {
    render(<AutomaticTemplatePlan plan={PLAN} />);

    expect(screen.getByTestId('automatic-plan-rules').textContent).toBe(
      '2 rules read from this org, on Contact, Lead',
    );
    expect(screen.getByText('Contact.LastName: Fake')).toBeTruthy();
    expect(screen.getByText(/Contact\.Description: Redact/)).toBeTruthy();
    expect(screen.getByText(/field-level security hides from you is not read/)).toBeTruthy();
    expect(screen.getByTestId('automatic-plan-hidden').textContent).toContain('Contact.Secret__c');
    expect(screen.getByTestId('automatic-plan-unwritable').textContent).toContain(
      'Lead.Full_Name__c',
    );
    expect(screen.getByText('Case not read: not supported')).toBeTruthy();
    expect(screen.getByText(/--object/)).toBeTruthy();
  });

  it('says a first or a last name hidden from the user, what stays of it, and the access to give', () => {
    const { rerender } = render(<AutomaticTemplatePlan plan={PLAN} />);
    expect(screen.queryByTestId('automatic-plan-hidden-names')).toBeNull();

    rerender(
      <AutomaticTemplatePlan
        plan={{ ...PLAN, hiddenNames: [{ objectApiName: 'Contact', fieldApiName: 'FirstName' }] }}
      />,
    );
    expect(screen.getByTestId('automatic-plan-hidden-names').textContent).toBe(
      'Names of people hidden from you: Contact.FirstName. They are not masked, and a text may ' +
        'still say them. Give the connected user Read and Edit access to them (field-level ' +
        'security, in a permission set) to have them masked, and looked for in the texts.',
    );
  });

  it('names the checkboxes that say what a person chose, which it leaves as they are', () => {
    const { rerender } = render(<AutomaticTemplatePlan plan={PLAN} />);
    expect(screen.queryByTestId('automatic-plan-opt-outs')).toBeNull();

    const optOuts = [{ objectApiName: 'Contact', fieldApiName: 'Refus_Contact__c' }];
    rerender(<AutomaticTemplatePlan plan={{ ...PLAN, optOuts }} />);
    expect(screen.getByTestId('automatic-plan-opt-outs').textContent).toBe(
      'Checkboxes that say what a person chose (an opt-out, a refusal or a consent), left as ' +
        'they are: Contact.Refus_Contact__c. Unticked, the record would say they chose otherwise.',
    );
  });

  it('names the objects whose Name it replaces as a person’s', () => {
    const { rerender } = render(<AutomaticTemplatePlan plan={PLAN} />);
    expect(screen.queryByTestId('automatic-plan-person-objects')).toBeNull();

    rerender(<AutomaticTemplatePlan plan={{ ...PLAN, personObjects: ['Patient__c'] }} />);
    expect(screen.getByTestId('automatic-plan-person-objects').textContent).toMatch(
      /^Replaced as a person's name: Patient__c\.Name\. /,
    );
  });

  it('names the texts a write finds records by, which it leaves whatever they hold', () => {
    const { rerender } = render(<AutomaticTemplatePlan plan={PLAN} />);
    expect(screen.queryByTestId('automatic-plan-keys-left')).toBeNull();

    const keysLeft = [{ objectApiName: 'Contact', fieldApiName: 'Legacy_Key__c' }];
    rerender(<AutomaticTemplatePlan plan={{ ...PLAN, keysLeft }} />);
    expect(screen.getByTestId('automatic-plan-keys-left').textContent).toBe(
      'Texts of one line a write finds records by (an External ID, a unique field), left as they ' +
        'are whatever they hold: Contact.Legacy_Key__c. Verifying the masking looks there for the ' +
        'names and the contact points it replaced, and says those it finds. To have one emptied, ' +
        'or made up where the org requires a value, classify it as personal in Setup (Compliance ' +
        'Categorization) and preview again: a later upsert on it no longer finds the record.',
    );
  });

  it('names the encrypted texts the org shows masked, which it leaves, and the access to give', () => {
    const { rerender } = render(<AutomaticTemplatePlan plan={PLAN} />);
    expect(screen.queryByTestId('automatic-plan-encrypted-left')).toBeNull();

    const encryptedLeft = [{ objectApiName: 'Contact', fieldApiName: 'Secret__c' }];
    rerender(<AutomaticTemplatePlan plan={{ ...PLAN, encryptedLeft }} />);
    expect(screen.getByTestId('automatic-plan-encrypted-left').textContent).toBe(
      'Encrypted texts the org shows you masked, left as they are: Contact.Secret__c. Give the ' +
        'connected user View Encrypted Data to have them read.',
    );
  });

  it('says an object the org classifies with no rule masked in nothing, with the access to give', () => {
    render(
      <AutomaticTemplatePlan
        plan={{
          ...PLAN,
          classifiedObjectsUnmasked: [{ objectApiName: 'W64_Gate__c', reason: 'hidden' }],
        }}
      />,
    );
    expect(screen.queryByTestId('automatic-plan-classified-objects')).toBeNull();
    expect(screen.getByTestId('automatic-plan-classified-unmasked').textContent).toBe(
      'Classified by the org, nothing it can mask: W64_Gate__c. Their classified fields are ' +
        'hidden from you: give the connected user Read and Edit access to them (field-level ' +
        'security, in a permission set) to have them masked.',
    );
  });

  it('says the rules of a resumed run are those it started with', () => {
    render(<AutomaticTemplatePlan plan={{ ...PLAN, defaultObjects: false, frozen: true }} />);
    expect(screen.getByTestId('automatic-plan-rules').textContent).toContain(
      'of the run that stopped',
    );
    expect(screen.queryByText(/--object/)).toBeNull();
  });
});
