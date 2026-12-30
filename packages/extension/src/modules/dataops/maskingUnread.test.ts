import { describe, expect, it } from 'vitest';

import { unreadOfMasking } from './maskingUnread.js';

const REFUSED = 'INSUFFICIENT_ACCESS: insufficient access rights on object id';
const refused = (...names: string[]) => ({
  classificationRefused: names.map((objectApiName) => ({ objectApiName, message: REFUSED })),
});

describe('unreadOfMasking', () => {
  it('is empty for the template a person wrote, whose rules read no classification', () => {
    expect(unreadOfMasking(undefined, [{ objectApiName: 'Contact', count: 3 }])).toEqual([]);
  });

  it('keeps the objects the masking writes a record of, with what the org answered', () => {
    expect(
      unreadOfMasking(refused('Contact', 'Lead'), [
        { objectApiName: 'contact', count: 3 },
        { objectApiName: 'Lead', count: 0 },
      ]),
    ).toEqual([{ objectApiName: 'Contact', message: REFUSED }]);
  });

  it('keeps an object whose records were not counted, and one no rule masks a field of', () => {
    // No rule was drawn on `Dossier__c`: what its admin classified is all it may hold.
    expect(
      unreadOfMasking(refused('Contact', 'Dossier__c'), [
        { objectApiName: 'Contact', count: null },
      ]).map((o) => o.objectApiName),
    ).toEqual(['Contact', 'Dossier__c']);
  });
});
