import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import type { SyncAnonymizationReport } from '@sandforge/shared';
import { SyncAnonymizedLine } from './SyncAnonymizedLine';

const REPORT: SyncAnonymizationReport = {
  fields: { Lead: ['Company'], Contact: ['Email', 'FirstName', 'LastName'] },
  values: 240,
  saltFingerprint: 'a1b2c3d4e5f6',
  saltSource: 'secretStorage',
};

describe('SyncAnonymizedLine', () => {
  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('says how many personal fields of which objects a run anonymized, the values replaced and the salt', () => {
    render(<SyncAnonymizedLine report={REPORT} testId="line" />);

    const said = screen.getByTestId('line').textContent ?? '';
    expect(said).toContain(
      '4 personal fields anonymized before the write: Contact 3, Lead 1. 240 values replaced.',
    );
    expect(said).toContain('Pseudonyms keyed by the salt a1b2c3d4e5f6.');
    expect(said).not.toContain('drawn for this run alone');
  });

  it('says what a simulation finds a run would anonymize, with no value replaced', () => {
    const simulated: SyncAnonymizationReport = { ...REPORT };
    delete simulated.values;
    render(<SyncAnonymizedLine report={simulated} simulated testId="line" />);

    const said = screen.getByTestId('line').textContent ?? '';
    expect(said).toContain('4 personal fields would be anonymized before the write');
    expect(said).not.toContain('replaced');
  });

  it('names the picklists the target requires that it emptied, with the value each record was given', () => {
    render(
      <SyncAnonymizedLine
        report={{
          ...REPORT,
          picklistValuesChanged: [
            {
              objectApiName: 'Contact',
              field: 'Gender__c',
              reason: 'anonymized',
              values: [],
              rows: 12,
              replacedBy: 'Not said',
              replacement: 'first',
              firstOf: 'record-type',
            },
          ],
        }}
        testId="line"
      />,
    );

    expect(screen.getByTestId('line').textContent).toContain(
      'Contact.Gender__c — 12 rows: emptied by the anonymization, replaced by Not said, the ' +
        'first value its record type takes: the field is required and has no default there',
    );
  });

  it('says a salt drawn for the run alone, the match field written as read, and a classification unread', () => {
    render(
      <SyncAnonymizedLine
        report={{
          ...REPORT,
          saltSource: 'run',
          matchedAsRead: { Contact: 'Ext_Email__c' },
          classificationUnread: ['Lead', 'Asset'],
          classificationAnswers: { Lead: 'INSUFFICIENT_ACCESS' },
        }}
        testId="line"
      />,
    );

    const said = screen.getByTestId('line').textContent ?? '';
    expect(said).toContain('drawn for this run alone');
    expect(said).toContain('Contact.Ext_Email__c is personal and written as read');
    expect(said).toContain(
      "The source's classification was not read for Lead (INSUFFICIENT_ACCESS), Asset: a field it " +
        'alone classifies as personal in Setup is written as the source holds it.',
    );
  });

  it('names the keys written as read, one that is personal and one whose text holds someone, with why each is', () => {
    // A name an opportunity is matched on went as read, and nothing said it.
    render(
      <SyncAnonymizedLine
        report={{
          ...REPORT,
          matchedAsRead: { Contact: 'Email', Opportunity: 'Name' },
          keysAsRead: { Contact: ['Badge__c'], Lead: ['Ext_Id__c'], Asset: ['Name'] },
          heldInKeys: { Opportunity: { Name: 1200 }, Lead: { Ext_Id__c: 1 }, Asset: { Name: 2 } },
          matchedBefore: { Asset: ['Name'] },
        }}
        testId="line"
      />,
    );

    const said = screen.getByTestId('line').textContent ?? '';
    for (const line of [
      "Contact.Email is personal and written as read: the write matches the target's records on it.",
      "Opportunity.Name holds personal data on 1,200 records, written as read: the write matches the target's records on it.",
      'Contact.Badge__c is personal and written as read: the target holds it unique, a key a write may match on.',
      'Lead.Ext_Id__c holds personal data on 1 record, written as read: it is an External ID of the target or a field it holds unique, which a write may match on.',
      'Asset.Name holds personal data on 2 records, written as read: an earlier run of this configuration matched on it.',
    ]) {
      expect(said).toContain(line);
    }
  });

  it('names the texts it cut to the length of their field, with their records', () => {
    const textsCut = { Case: { Subject: 1200 }, Lead: { Company: 1 } };
    render(<SyncAnonymizedLine report={{ ...REPORT, textsCut }} testId="line" />);
    expect(screen.getByTestId('line').textContent).toContain(
      'Texts cut to the length of their field, their end left out, with how many records of each: Case.Subject (1,200), Lead.Company (1).',
    );
  });

  it('says what the history of the records it wrote over keeps of the fields it replaced', async () => {
    const left = { objectApiName: 'Contact', historyObject: 'ContactHistory', left: 12 };
    render(<SyncAnonymizedLine report={{ ...REPORT, historyLeft: [left] }} testId="line" />);
    expect((await screen.findByTestId('line-left')).textContent).toContain(
      'Contact: 12 lines of field history (ContactHistory) of the records written over',
    );
  });

  it('names the External IDs a run writes over, which a later write may match on', () => {
    render(
      <SyncAnonymizedLine
        report={{ ...REPORT, externalIds: { Contact: ['Email', 'LastName'], Lead: ['Company'] } }}
        testId="line"
      />,
    );

    expect(screen.getByTestId('line').textContent).toContain(
      'External IDs anonymized with the others: Contact.Email, Contact.LastName, Lead.Company. ' +
        "A later write that matches on one of them finds no record by the source's value.",
    );
  });

  it('names the opt-outs a run writes as read, and says why', () => {
    render(
      <SyncAnonymizedLine
        report={{ ...REPORT, optOuts: { Contact: ['Religion_Opt_Out__c'] } }}
        testId="line"
      />,
    );

    expect(screen.getByTestId('line').textContent).toContain(
      'Checkboxes that say what a person chose (an opt-out, a refusal or a consent), written as read: Contact.Religion_Opt_Out__c. Unticked, the copy would say they chose otherwise.',
    );
  });

  it('names the objects whose Name it replaces as a person’s', () => {
    render(
      <SyncAnonymizedLine report={{ ...REPORT, personObjects: ['Patient__c'] }} testId="line" />,
    );

    expect(screen.getByTestId('sync-person-objects').textContent).toMatch(
      /^Replaced as a person's name: Patient__c\.Name\. /,
    );
  });

  it('says it recognized no personal field, never that none holds personal data', () => {
    render(<SyncAnonymizedLine report={{ ...REPORT, fields: {} }} testId="line" />);
    const said = screen.getByTestId('line').textContent ?? '';
    expect(said).toContain('SandForge recognized no personal field in the objects written.');
    expect(said).not.toContain('holds personal data');
  });

  it('says no object had a row to write, never that none holds personal data, when no row reached it', () => {
    render(
      <SyncAnonymizedLine
        report={{ ...REPORT, fields: {}, values: 0, noRows: ['Contact', 'Lead'] }}
        testId="line"
      />,
    );

    const said = screen.getByTestId('line').textContent ?? '';
    expect(said).toContain(
      'No row of Contact, Lead to write: none of their fields was looked at, and nothing of them was anonymized.',
    );
    expect(said).not.toContain('holds personal data');
    expect(said).not.toContain('values replaced');
  });

  it('names beside the fields anonymized the objects that had no row to write', () => {
    render(<SyncAnonymizedLine report={{ ...REPORT, noRows: ['Account'] }} testId="line" />);

    const said = screen.getByTestId('line').textContent ?? '';
    expect(said).toContain('4 personal fields anonymized before the write');
    expect(said).toContain('No row of Account to write');
  });

  it('says how many names of the source the texts were read for, and the objects whose names it refused', () => {
    render(
      <SyncAnonymizedLine
        report={{
          ...REPORT,
          namesInTexts: {
            people: 12,
            companies: 3,
            requests: 4,
            unread: [{ objectApiName: 'Lead', code: 'INVALID_FIELD' }],
            textsLeft: 3,
          },
        }}
        testId="line"
      />,
    );

    const said = screen.getByTestId('line').textContent ?? '';
    expect(said).toContain('12 people by first and last name, and 3 companies');
    expect(said).toContain('Reading these names takes 4 requests to the source');
    expect(said).toContain('Lead (INVALID_FIELD). The run is partial');
    expect(said).toContain('3 texts were not written, as they may say one of these names');
    expect(said).toContain('then run the configuration again');
    // Sync's verification compares fields, and looks for no name in a text.
    expect(said).not.toContain('Verify the values');
  });

  it('says what the next run of a delta configuration does of the texts written without a name', () => {
    const of = (next: 'again' | 'changed') => ({
      ...REPORT,
      namesInTexts: {
        people: 1,
        companies: 0,
        unread: [{ objectApiName: 'Contact', code: 'INVALID_FIELD', next }],
      },
    });
    const { rerender } = render(<SyncAnonymizedLine report={of('changed')} testId="line" />);
    expect(screen.getByTestId('line').textContent).toContain(
      'Give the user read access to Contact, to their fields and to their records, then use Run full next time',
    );

    rerender(<SyncAnonymizedLine report={of('again')} testId="line" />);
    const said = screen.getByTestId('line').textContent ?? '';
    expect(said).toContain('The next run reads the same records again, once');
    expect(said).not.toContain('Run full next time');
  });

  it('speaks the panel’s language', async () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    render(<SyncAnonymizedLine report={REPORT} testId="line" />);
    expect(screen.getByTestId('line').textContent).toContain(
      "4 champs personnels anonymisés avant l'écriture",
    );
  });

  it('says in that language that the source listed no field of an object', async () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    render(
      <SyncAnonymizedLine
        report={{
          ...REPORT,
          classificationUnread: ['Lead'],
          classificationAnswers: { Lead: 'the org listed no field there' },
        }}
        testId="line"
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId('line').textContent).toContain(
        `Lead (${fr.refusals.noFieldListed})`,
      );
    });
  });
});
