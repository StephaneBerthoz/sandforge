import { afterEach, describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import type { AutopilotPlanRequiredFields } from '@sandforge/shared';
import i18n from '../../../i18n';
import fr from '../../../i18n/locales/fr.json';
import { RequiredInTarget } from './RequiredInTarget';

/** A target that requires one field more of its accounts, and all that stays out for it. */
const REQUIRED: AutopilotPlanRequiredFields = {
  fields: [
    {
      objectApiName: 'Account',
      field: 'Target_Only__c',
      type: 'string',
      reason: 'notInSource',
      records: 41,
    },
  ],
  heldBack: [
    { objectApiName: 'Account', records: 41 },
    { objectApiName: 'Contact', records: 1201, under: ['Account', 'Contact'] },
  ],
};

describe('RequiredInTarget', () => {
  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('names each field, why the run does not write it, and the records left out, those under them included', () => {
    render(<RequiredInTarget required={REQUIRED} target="QA" />);

    const section = screen.getByRole('alert');
    expect(section.textContent).toContain(
      'Fields QA requires that records of this run would go without',
    );
    expect(screen.getByTestId('step4-required-field').textContent).toBe(
      'Account.Target_Only__c' +
        'The source has no field of that name, or hides it from the user SandForge reads as.',
    );
    expect(
      [...screen.getByTestId('step4-required-left-out').children].map((line) => line.textContent),
    ).toEqual([
      'Account: up to 41',
      'Contact: up to 1,201, whose lookup names a record left out of Account, Contact',
    ]);
    expect(section.textContent).toContain(
      'To keep them, make the field optional in QA, or copy with Forge, which takes a value for it.',
    );
  });

  it('says a field the framework empties, one asked of person accounts, and an object whose records were not read', () => {
    render(
      <RequiredInTarget
        required={{
          fields: [
            {
              objectApiName: 'Account',
              field: 'Target_Only__pc',
              type: 'string',
              reason: 'emptied',
              records: 2,
              personAccountsOnly: true,
            },
          ],
          heldBack: [{ objectApiName: 'Account', records: 2 }],
          notCounted: [{ objectApiName: 'Contact', why: 'QUERY_TIMEOUT' }],
        }}
        target="QA"
      />,
    );

    const said = screen.getByTestId('step4-required-in-target').textContent;
    expect(said).toContain('The framework of this plan empties it.');
    expect(said).toContain('Asked of person accounts alone.');
    expect(said).toContain(
      'The records of Contact were not read (QUERY_TIMEOUT): of them, and of those that name ' +
        'one, the count is the most that may stay out.',
    );
  });

  it('says a lookup the target requires both ways, which no order of writing fills', () => {
    render(
      <RequiredInTarget
        required={{
          fields: [
            {
              objectApiName: 'Account',
              field: 'Primary_Contact__c',
              type: 'reference',
              reason: 'requiredCycle',
              records: 2,
            },
          ],
          heldBack: [{ objectApiName: 'Account', records: 2 }],
        }}
        target="QA"
      />,
    );

    expect(screen.getByTestId('step4-required-field').textContent).toBe(
      'Account.Primary_Contact__c' +
        'The records it names cannot be written before: QA requires a lookup the other way too, ' +
        'and no order writes both.',
    );
  });

  it('says an object the target would not describe, with no alert of a field', () => {
    render(
      <RequiredInTarget
        required={{ fields: [], heldBack: [], notRead: [{ objectApiName: 'Case', why: 'NO' }] }}
        target="QA"
      />,
    );

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('step4-required-not-read').textContent).toBe(
      'QA would not describe Case (NO): what it requires of its records is not known.',
    );
  });

  it('shows nothing for a target that asks no more than the source', () => {
    const { container } = render(
      <RequiredInTarget required={{ fields: [], heldBack: [] }} target="QA" />,
    );

    expect(container.childElementCount).toBe(0);
  });

  it('says it in the language of the page', async () => {
    await act(async () => {
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
    });
    render(<RequiredInTarget required={REQUIRED} target="QA" />);

    expect(screen.getByRole('alert').textContent).toContain(
      'Champs que QA exige et qui manqueraient à des enregistrements de cette exécution',
    );
  });

  it('says how many records hold a value the list of a required field does not take', () => {
    render(
      <RequiredInTarget
        required={{
          fields: [
            {
              objectApiName: 'Case',
              field: 'Level__c',
              type: 'picklist',
              reason: 'valueNotInTarget',
              records: 1200,
            },
          ],
          heldBack: [{ objectApiName: 'Case', records: 1200 }],
        }}
        target="QA"
      />,
    );

    expect(screen.getByTestId('step4-required-field').textContent).toBe(
      'Case.Level__cThe records hold a value its list does not take there: 1,200. Add it to the list, or they stay out.',
    );
  });

  it('says how many records leave empty a field the source has too, beside a value its list does not take', () => {
    const field = { objectApiName: 'Case', field: 'Level__c', type: 'picklist' };
    render(
      <RequiredInTarget
        required={{
          fields: [
            { ...field, reason: 'emptyInSource', records: 1300 },
            { ...field, reason: 'valueNotInTarget', records: 2 },
          ],
          heldBack: [{ objectApiName: 'Case', records: 1302 }],
        }}
        target="QA"
      />,
    );

    expect(screen.getAllByTestId('step4-required-field').map((line) => line.textContent)).toEqual([
      'Case.Level__cThe source has this field too. Records that leave it empty: up to 1,300. Fill it there, or they stay out.',
      'Case.Level__cThe records hold a value its list does not take there: 2. Add it to the list, or they stay out.',
    ]);
  });

  it('says that which records leave a field empty could not be read, never that the source does', () => {
    render(
      <RequiredInTarget
        required={{
          fields: [
            {
              objectApiName: 'Account',
              field: 'Region__c',
              type: 'string',
              reason: 'emptyNotRead',
              records: 1300,
            },
          ],
          heldBack: [{ objectApiName: 'Account', records: 1300, atLeast: 0 }],
          notCounted: [{ objectApiName: 'Account', why: 'QUERY_TIMEOUT' }],
        }}
        target="QA"
      />,
    );

    expect(screen.getByTestId('step4-required-field').textContent).toBe(
      'Account.Region__cThe source has this field too, and SandForge could not read which records leave it empty: 1,300 at most. Those that do stay out.',
    );
  });
});
