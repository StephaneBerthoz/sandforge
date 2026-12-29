import { describe, it, expect } from 'vitest';
import {
  forgeTemplateChoseAmongAll,
  forgeTemplateFieldsAsRead,
  forgeTemplateNamesNone,
  forgeTemplateObjectsSetAside,
  forgeTemplateSelection,
} from './forge-template-fields.js';

const anonymization = {
  fields: [
    { objectApiName: 'Account', fieldNames: ['Phone'] },
    { objectApiName: 'Contact', fieldNames: [] },
  ],
};

describe('forgeTemplateObjectsSetAside', () => {
  it('names the objects a template of the mode standard lists fields of, for a run asked for everything', () => {
    const standard = { config: { anonymizePII: true }, anonymization };

    expect(forgeTemplateObjectsSetAside(standard, 'everything')).toEqual(['Account', 'Contact']);
    // Its mode kept while its switch was off: its fields were not chosen among what the mode finds.
    expect(
      forgeTemplateObjectsSetAside(
        { config: { anonymizePII: false, anonymizationMode: 'everything' }, anonymization },
        'everything',
      ),
    ).toEqual(['Account', 'Contact']);
  });

  /** Saved in everything: `said` when its lists say what its run copied as it was. */
  const everything = (said: boolean) => ({
    config: { anonymizePII: true, anonymizationMode: 'everything' as const },
    anonymization: {
      fields: anonymization.fields.map((entry) => (said ? { ...entry, asRead: [] } : entry)),
    },
  });

  it('names the objects of a template saved in everything before 1.96.0, whose run may have been held to the fields of a standard one', () => {
    expect(forgeTemplateObjectsSetAside(everything(false), 'everything')).toEqual([
      'Account',
      'Contact',
    ]);
    expect(forgeTemplateChoseAmongAll(everything(false))).toBe(false);
    expect(forgeTemplateChoseAmongAll(everything(true))).toBe(true);
  });

  it('names the objects of a template that names no field, in either mode, unless it says someone took one out', () => {
    const none = (asRead?: string[]) => ({
      config: { anonymizePII: true },
      anonymization: {
        fields: [
          { objectApiName: 'Account', fieldNames: [] },
          { objectApiName: 'Contact', fieldNames: [], ...(asRead ? { asRead } : {}) },
        ],
      },
    });

    expect(forgeTemplateObjectsSetAside(none(), 'standard')).toEqual(['Account', 'Contact']);
    expect(forgeTemplateObjectsSetAside(none([]), 'standard')).toEqual(['Account', 'Contact']);
    expect(forgeTemplateObjectsSetAside(none(['Email']), 'standard')).toEqual([]);
    expect(forgeTemplateNamesNone([])).toBe(false);
    expect(forgeTemplateNamesNone(null)).toBe(false);
  });

  it('names none of a run in standard, of a template saved in everything that says what it left, or of one with no list', () => {
    expect(
      forgeTemplateObjectsSetAside({ config: { anonymizePII: true }, anonymization }, 'standard'),
    ).toEqual([]);
    expect(forgeTemplateObjectsSetAside(everything(true), 'everything')).toEqual([]);
    expect(forgeTemplateObjectsSetAside({ config: { anonymizePII: true } }, 'everything')).toEqual(
      [],
    );
  });
});

describe('forgeTemplateFieldsAsRead', () => {
  it('gives by object the personal fields the run of a template copied as they were', () => {
    expect(
      forgeTemplateFieldsAsRead([
        { objectApiName: 'Account', fieldNames: ['Phone'], asRead: ['Site', 'Tier__c'] },
        { objectApiName: 'Contact', fieldNames: ['Email'], asRead: [] },
        { objectApiName: 'Lead', fieldNames: [] },
      ]),
    ).toEqual({ Account: ['Site', 'Tier__c'] });
  });

  it('says none of a template that names none, one saved before they were kept among them', () => {
    expect(forgeTemplateFieldsAsRead(undefined)).toBeUndefined();
    expect(
      forgeTemplateFieldsAsRead([{ objectApiName: 'Contact', fieldNames: ['Email'] }]),
    ).toBeUndefined();
  });
});

describe('forgeTemplateSelection', () => {
  /** What a run finds personal today: Spouse__c came after the template was saved. */
  const found = ['Email', 'Phone', 'Title', 'Spouse__c'];
  const chosen = { fieldNames: ['Email', 'Phone', 'Gone__c'], asRead: ['Title'] };

  it('takes the fields the template lists, of those found personal', () => {
    expect(forgeTemplateSelection(found, chosen, 'standard')).toEqual(['Email', 'Phone']);
    expect(forgeTemplateSelection(found, chosen, undefined)).toEqual(['Email', 'Phone']);
  });

  it('takes, in the mode everything, those found since too, and leaves those its run copied as they were', () => {
    expect(forgeTemplateSelection(found, chosen, 'everything')).toEqual([
      'Email',
      'Phone',
      'Spouse__c',
    ]);
    expect(forgeTemplateSelection(found, { ...chosen, asRead: [] }, 'everything')).toEqual(found);
  });

  it('leaves none, in the mode everything, of a template that does not say what its run copied as it was', () => {
    expect(forgeTemplateSelection(found, { fieldNames: ['Email'] }, 'everything')).toEqual(found);
    expect(forgeTemplateSelection(found, { fieldNames: ['Email'] }, 'standard')).toEqual(['Email']);
  });
});
