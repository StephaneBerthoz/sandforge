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

describe('forgeTemplateNamesNone, of the objects a discovery described', () => {
  /** What SandForge recognizes on each object, the org's classification not read yet. */
  const found = [
    { objectApiName: 'Contact', fieldCount: 30, piiFields: ['Email', 'Phone'] },
    { objectApiName: 'Account', fieldCount: 20, piiFields: ['Phone'] },
  ];
  /** The lists saved from a run that selected none: Review had selected the field the org alone names. */
  const spoiled = [
    { objectApiName: 'Contact', fieldNames: ['Ref__c'] },
    { objectApiName: 'Account', fieldNames: [] },
  ];

  it('takes lists that hold no field SandForge recognizes for those of a template that names none', () => {
    expect(forgeTemplateNamesNone(spoiled, found)).toBe(true);
    // Nothing tells it before the objects are described.
    expect(forgeTemplateNamesNone(spoiled)).toBe(false);
  });

  it('keeps lists that hold one, or that say someone took a field out', () => {
    const [contact, account] = spoiled;
    const one = { ...account!, fieldNames: ['Phone'] };
    expect(forgeTemplateNamesNone([contact!, one], found)).toBe(false);
    const said = { ...account!, asRead: ['Phone'] };
    expect(forgeTemplateNamesNone([contact!, said], found)).toBe(false);
  });

  it('goes by its name for a field the object does not hold, as in a template of another org', () => {
    const [contact, account] = spoiled;
    const email = { ...account!, fieldNames: ['Email'] };
    expect(forgeTemplateNamesNone([contact!, email], found)).toBe(false);
  });

  it('goes by its name for a field of an object not described', () => {
    const [contact, account] = spoiled;
    const [, described] = found;
    const refused = { objectApiName: 'Contact', fieldCount: 0, piiFields: [] };
    const email = { ...contact!, fieldNames: ['Ref__c', 'Email'] };

    for (const nodes of [[described!], [described!, refused]]) {
      expect(forgeTemplateNamesNone([email, account!], nodes)).toBe(false);
      expect(forgeTemplateNamesNone(spoiled, nodes)).toBe(true);
    }
  });

  it('goes by the names alone where nothing is described yet', () => {
    expect(forgeTemplateNamesNone(spoiled, [])).toBe(true);
    for (const named of ['Email', 'LastName', 'Name']) {
      const entry = { objectApiName: 'Contact', fieldNames: ['Ref__c', named] };
      expect(forgeTemplateNamesNone([entry], [])).toBe(false);
    }
  });

  it('keeps lists that leave nothing out: no field is recognized on their objects', () => {
    const none = [{ objectApiName: 'Contact', fieldCount: 30, piiFields: [] }];
    expect(forgeTemplateNamesNone([spoiled[0]!], none)).toBe(false);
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
