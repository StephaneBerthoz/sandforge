import type { ForgeGraphNode } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';

import { ForgeAnonymizer } from './ForgeAnonymizer.js';
import { optOutsOf, personalFieldFactsOf, writtenMethodOf } from './personalFieldFacts.js';

describe('personalFieldFactsOf', () => {
  it('keeps the type of each personal field, and that the source requires it', () => {
    const fields = [
      { name: 'Birthdate', type: 'date', nillable: false },
      { name: 'Notes__c', type: 'textarea', nillable: true },
      { name: 'Title', type: 'string', nillable: false },
      // A checkbox is never empty: its describe always says so.
      { name: 'Disability__c', type: 'boolean', nillable: false },
    ];
    expect(personalFieldFactsOf(['Birthdate', 'Notes__c', 'Disability__c'], fields)).toEqual({
      piiFieldFacts: {
        Birthdate: { type: 'date', required: true },
        Notes__c: { type: 'textarea' },
        Disability__c: { type: 'boolean' },
      },
    });
    expect(personalFieldFactsOf([], fields)).toEqual({});
  });
});

describe('optOutsOf', () => {
  it('keeps the checkboxes recognized by name or label that say what the person chose, and no other', () => {
    const box = (name: string, label = name, createable = true) => ({
      name,
      label,
      type: 'boolean',
      createable,
    });
    expect(
      optOutsOf([
        box('Religion_Opt_Out__c'),
        box('Flag_4__c', 'Refus enquête religion'),
        box('Has_Disability__c'),
        box('Active__c'),
        // No run writes it.
        box('Religion_Refusal__c', 'Refus religion', false),
        { name: 'Religion_Opt_Out_Reason__c', label: 'Reason', type: 'string', createable: true },
      ]),
    ).toEqual({ optOuts: ['Religion_Opt_Out__c', 'Flag_4__c'] });
    expect(optOutsOf([box('Has_Disability__c')])).toEqual({});
  });
});

describe('writtenMethodOf', () => {
  const anonymizer = new ForgeAnonymizer();

  /** The method said of a field of a type, none for a graph that kept no type. */
  const said = (
    objectApiName: string,
    name: string,
    facts?: { type: string; required?: true },
    { everything = true, methods = {} } = {},
  ): string => {
    const node: Pick<ForgeGraphNode, 'objectApiName' | 'piiFieldFacts' | 'orgClassified'> = {
      objectApiName,
      ...(facts ? { piiFieldFacts: { [name]: facts } } : {}),
    };
    return writtenMethodOf(anonymizer, node, name, everything, methods).method;
  };

  it('says emptied what a run in the mode everything empties, whatever the method of its category', () => {
    const emptied: ReadonlyArray<readonly [string, string, string]> = [
      ['Contact', 'MailingState', 'string'],
      ['Contact', 'MailingCountryCode', 'picklist'],
      ['Account', 'BillingCountry', 'string'],
      ['ReturnOrder', 'ShipFromState', 'string'],
      ['Contact', 'Home__CountryCode__s', 'picklist'],
      ['Contact', 'Home__Latitude__s', 'double'],
      ['Contact', 'Geboren_am__c', 'date'],
      ['Contact', 'LinkedIn__c', 'url'],
    ];
    for (const [object, name, type] of emptied) {
      expect(said(object, name, { type }), name).toBe('nullify');
      const methods = { address: 'hash', other: 'mask' } as const;
      expect(said(object, name, { type }, { methods }), name).toBe('nullify');
    }
    // The street and the city beside them take a made-up one.
    expect(said('Contact', 'MailingCity', { type: 'string' })).toBe('fake');
  });

  it('says a long text redacted, and made up what the source requires', () => {
    expect(said('Case', 'Description', { type: 'textarea' })).toBe('redact');
    expect(said('Contact', 'Geboren_am__c', { type: 'date', required: true })).toBe('fake');
    // One value of the org's own list, the same for every record.
    const listed = { type: 'picklist', required: true } as const;
    expect(said('Contact', 'Home__CountryCode__s', listed)).toBe('fake');
    for (const type of ['date', 'picklist']) {
      const required = { type, required: true } as const;
      expect(said('Contact', 'Gender__c', required, { everything: false }), type).toBe('fake');
    }
  });

  it('says emptied a date, a number or a picked value in either mode: none takes the text of a method', () => {
    const methods = { other: 'fake' } as const;
    for (const type of ['date', 'double', 'picklist']) {
      expect(said('Contact', 'Gender__c', { type }, { everything: false, methods }), type).toBe(
        'nullify',
      );
    }
    expect(said('Contact', 'Gender__c', { type: 'string' }, { everything: false, methods })).toBe(
      'fake',
    );
  });

  it('reads the name alone in a graph that kept no type', () => {
    for (const name of [
      'MailingState',
      'Home__CountryCode__s',
      'Home__Latitude__s',
      'Geo_Latitude__c',
      'Website',
    ]) {
      expect(said('Contact', name), name).toBe('nullify');
    }
    expect(said('Contact', 'Full_Name__c')).toBe('fake');
  });

  it('says a method the user chose where the run writes it, and none where the mode empties the field', () => {
    const node = { objectApiName: 'Contact' };
    const methods = { address: 'hash' } as const;
    expect(writtenMethodOf(anonymizer, node, 'MailingCity', true, methods)).toEqual({
      method: 'hash',
      userOverridden: true,
    });
    expect(writtenMethodOf(anonymizer, node, 'MailingState', true, methods)).toEqual({
      method: 'nullify',
      userOverridden: false,
    });
  });
});
