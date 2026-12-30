import { describe, expect, it } from 'vitest';

import { notSaidToMasking } from './maskingUnread.js';

const REFUSED = 'INSUFFICIENT_ACCESS: insufficient access rights on object id';
const refused = (...names: string[]) => ({
  classificationRefused: names.map((objectApiName) => ({ objectApiName, message: REFUSED })),
});

describe('notSaidToMasking', () => {
  it('is empty for the template a person wrote, whose rules read no classification', () => {
    expect(notSaidToMasking(undefined, [{ objectApiName: 'Contact', count: 3 }])).toEqual({
      unread: [],
    });
  });

  it('keeps the objects the masking writes a record of, with what the org answered', () => {
    expect(
      notSaidToMasking(refused('Contact', 'Lead'), [
        { objectApiName: 'contact', count: 3 },
        { objectApiName: 'Lead', count: 0 },
      ]),
    ).toEqual({ unread: [{ objectApiName: 'Contact', message: REFUSED }] });
  });

  it('keeps an object whose records were not counted, and one no rule masks a field of', () => {
    // No rule was drawn on `Dossier__c`: what its admin classified is all it may hold.
    expect(
      notSaidToMasking(refused('Contact', 'Dossier__c'), [
        { objectApiName: 'Contact', count: null },
      ]).unread.map((o) => o.objectApiName),
    ).toEqual(['Contact', 'Dossier__c']);
  });

  it('keeps the search for the other objects the org refused, whatever records it counted', () => {
    const plan = { ...refused('Contact'), classifiedObjectsUnread: 'REQUEST_LIMIT_EXCEEDED' };
    expect(notSaidToMasking(plan, [{ objectApiName: 'Contact', count: 0 }])).toEqual({
      unread: [],
      search: 'REQUEST_LIMIT_EXCEEDED',
    });
  });
});
