import { describe, expect, it } from 'vitest';

import { remadeRefused, remadeRequiredWithin, waysToWriteBack } from './remade-required.js';

const required = {
  madeUp: { count: 5, fields: ['LastName'] },
  refused: { count: 3, fields: ['Level__c'], masked: ['Level__c'] },
};

describe('remadeRefused', () => {
  it('adds up the records Salesforce refuses, and counts none of those made with a made-up value', () => {
    expect(
      remadeRefused([
        { toRecreateRequired: required },
        {},
        { toRecreateRequired: { madeUp: { count: 9, fields: ['Name'] } } },
        { toRecreateRequired: { refused: { count: 2, fields: ['Name'] } } },
      ]),
    ).toBe(5);
  });
});

describe('remadeRequiredWithin', () => {
  it('says nothing once the rewind makes none, and no more records than it makes', () => {
    expect(remadeRequiredWithin(required, 0)).toBeUndefined();
    expect(remadeRequiredWithin(undefined, 4)).toBeUndefined();
    expect(remadeRequiredWithin(required, 4)).toEqual({
      madeUp: { count: 4, fields: ['LastName'] },
      refused: { count: 3, fields: ['Level__c'], masked: ['Level__c'] },
    });
  });
});

describe('waysToWriteBack', () => {
  const since = { notCompared: ['Contact.LastName'] };

  it('asks to unmask for a field masked since, and to compare again one its owner set aside', () => {
    expect(waysToWriteBack('Contact', ['Email__c'], ['Email__c'], since)).toEqual({
      untick: [],
      unmask: true,
    });
    expect(waysToWriteBack('Contact', ['Level__c'], [], undefined)).toEqual({
      untick: ['Level__c'],
      unmask: false,
    });
  });

  it('asks for both for a field masked since that its owner set aside too', () => {
    expect(waysToWriteBack('Contact', ['LastName'], ['LastName'], since)).toEqual({
      untick: ['LastName'],
      unmask: true,
    });
    // Another object's field of the same name is not that one.
    expect(waysToWriteBack('Lead', ['LastName'], ['LastName'], since).untick).toEqual([]);
  });
});
