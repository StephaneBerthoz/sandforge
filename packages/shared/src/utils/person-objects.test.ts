import { describe, it, expect } from 'vitest';

import type { ForgePiiFieldFacts } from '../types/forge.types.js';
import { personObjectsOf } from './person-objects.js';

const node = (
  objectApiName: string,
  facts: Partial<ForgePiiFieldFacts> | undefined,
  { included = true, anonymizeFields = ['Name', 'DOB__c'] } = {},
) => ({
  objectApiName,
  included,
  anonymizeFields,
  ...(facts ? { piiFieldFacts: { Name: { type: 'string', ...facts } } } : {}),
});

describe('personObjectsOf', () => {
  it('names the objects whose own fields say that their records are people', () => {
    expect(
      personObjectsOf([
        node('Patient__c', { ofItsPeople: true }),
        node('Membre__c', { ofItsPeople: true }),
      ]),
    ).toEqual(['Membre__c', 'Patient__c']);
  });

  it('names no object whose Name is a company, a title or a contact’s', () => {
    expect(personObjectsOf([node('Account', {}), node('Invoice__c', undefined)])).toEqual([]);
  });

  it('names no object the clone does not write, nor one whose Name it copies, leaves out or cannot write', () => {
    expect(
      personObjectsOf(
        [
          node('Patient__c', { ofItsPeople: true }, { included: false }),
          node('Membre__c', { ofItsPeople: true }, { anonymizeFields: ['DOB__c'] }),
          node('Student__c', { ofItsPeople: true }),
          node('Nurse__c', { ofItsPeople: true, computed: true }),
        ],
        { Student__c: ['name'] },
      ),
    ).toEqual([]);
  });
});
