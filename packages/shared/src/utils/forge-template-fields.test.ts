import { describe, it, expect } from 'vitest';
import {
  forgeTemplateFieldsAsRead,
  forgeTemplateObjectsSetAside,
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

  it('names none of a run in standard, of a template saved in everything, or of one with no list', () => {
    const everything = {
      config: { anonymizePII: true, anonymizationMode: 'everything' as const },
      anonymization,
    };

    expect(
      forgeTemplateObjectsSetAside({ config: { anonymizePII: true }, anonymization }, 'standard'),
    ).toEqual([]);
    expect(forgeTemplateObjectsSetAside(everything, 'everything')).toEqual([]);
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
