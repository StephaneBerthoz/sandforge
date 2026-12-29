import { describe, expect, it } from 'vitest';
import { undoCannotAhead } from './undoCannotAhead.js';

const held = (
  objectApiName: string,
  more: { undeletable?: boolean; restrictParents?: string[] } = {},
) => ({ objectApiName, undeletable: true, ...more });

describe('undoCannotAhead', () => {
  it('names a case, which goes before the account and the contact it names, by those lookups', () => {
    expect(
      undoCannotAhead([
        held('Case', { restrictParents: ['AccountId', 'ContactId'] }),
        held('Contact'),
        held('Account'),
      ]),
    ).toEqual([
      { objectApiName: 'Case', when: 'beforeParent', fields: ['AccountId', 'ContactId'] },
    ]);
  });

  it('names what Salesforce undeletes only with its parent, when that parent stays', () => {
    expect(undoCannotAhead([held('OpportunityLineItem', { undeletable: false })])).toEqual([
      { objectApiName: 'OpportunityLineItem', when: 'parentStays' },
    ]);
    // Both: a record that names one the rewind deletes, and one whose parent stays.
    expect(
      undoCannotAhead([held('Line__c', { undeletable: false, restrictParents: ['Item__c'] })]),
    ).toEqual([
      { objectApiName: 'Line__c', when: 'beforeParent', fields: ['Item__c'] },
      { objectApiName: 'Line__c', when: 'parentStays' },
    ]);
  });

  it('names of the relations of contacts those to another account, once each', () => {
    expect(
      undoCannotAhead([held('AccountContactRelation', { undeletable: false }), held('Contact')]),
    ).toEqual([{ objectApiName: 'AccountContactRelation', when: 'otherAccount' }]);
  });

  it('names nothing of objects whose records an undo brings back, nor of a checkpoint that kept no restricting lookup', () => {
    expect(undoCannotAhead([held('Account'), held('Contact', { restrictParents: [] })])).toEqual(
      [],
    );
  });
});
