import { describe, expect, it } from 'vitest';
import type { SyncRunVerification } from '@sandforge/shared';
import {
  keysAsReadLines,
  keysToLeaveLines,
  leftAsReadLines,
  leftAsReadOf,
  withLeftAsRead,
} from './keysAsRead.js';

describe('leftAsReadOf — every field a run left as read', () => {
  it('names, by object, what it matched on and the keys it left, one name or a list, each once', () => {
    expect(
      leftAsReadOf({
        matchedAsRead: { Contact: 'Email', Opportunity: ['Name', 'AccountRef__c'] },
        keysAsRead: { Contact: ['Badge__c', 'Email'], Lead: ['Ext_Id__c'] },
      }),
    ).toEqual({
      Contact: ['Badge__c', 'Email'],
      Opportunity: ['AccountRef__c', 'Name'],
      Lead: ['Ext_Id__c'],
    });
  });

  it('is nothing for a run that left none, and for a report that does not read', () => {
    expect(leftAsReadOf(undefined)).toBeUndefined();
    expect(leftAsReadOf({})).toBeUndefined();
    expect(leftAsReadOf({ matchedAsRead: { Contact: [] }, keysAsRead: 'Email' })).toBeUndefined();
    expect(leftAsReadOf({ keysAsRead: { Contact: [3, null] } })).toBeUndefined();
  });
});

describe('keysToLeaveLines — said before the first write', () => {
  it('names what the write matches on, and apart what an earlier run did and what the target holds unique', () => {
    expect(
      keysToLeaveLines({
        matched: { Contact: ['Email'], Opportunity: ['Name'] },
        matchedBefore: { Asset: ['Name'] },
        unique: { Contact: ['Customer_SSN__c', 'Passport_Number__c'], Lead: ['NIR__c'] },
      }),
    ).toEqual([
      'written as read, whatever they hold of a person: Contact.Email, Opportunity.Name: the ' +
        "write finds the target's records by it",
      'written as read, whatever it holds of a person: Asset.Name: an earlier run of this ' +
        'configuration matched on it',
      'Contact.Customer_SSN__c, Contact.Passport_Number__c: personal, written as read: the ' +
        'target holds them unique, keys a write may match on',
      'Lead.NIR__c: personal, written as read: the target holds it unique, a key a write may ' +
        'match on',
    ]);
    expect(keysToLeaveLines({ matched: {}, matchedBefore: {}, unique: {} })).toEqual([]);
  });
});

describe('keysAsReadLines — said at the end', () => {
  it('tells a field that is personal from a text that holds personal data, with its records and why it is left', () => {
    expect(
      keysAsReadLines({
        matchedAsRead: { Contact: 'Email', Opportunity: 'Name' },
        keysAsRead: { Contact: ['Badge__c'], Lead: ['Ext_Id__c'], Asset: ['Name'] },
        heldInKeys: { Opportunity: { Name: 3 }, Lead: { Ext_Id__c: 1 }, Asset: { Name: 2 } },
        matchedBefore: { Asset: ['Name'] },
      }),
    ).toEqual([
      "Contact.Email: personal, written as read: the write matches the target's records on it",
      "Opportunity.Name: holds personal data on 3 record(s), written as read: the write matches the target's records on it",
      'Contact.Badge__c: personal, written as read: the target holds it unique, a key a write may match on',
      'Lead.Ext_Id__c: holds personal data on 1 record(s), written as read: an External ID of the target, or a field it holds unique, a key a write may match on',
      'Asset.Name: holds personal data on 2 record(s), written as read: an earlier run of this configuration matched on it; a new configuration that matches on another field replaces it',
    ]);
  });
});

describe('withLeftAsRead — a verification that says it', () => {
  const verified = { verdict: 'verified' } as SyncRunVerification;

  it('names the fields, and leaves the verdict as it is', () => {
    const told = withLeftAsRead(verified, { Contact: ['Email'], Opportunity: ['Name'] });
    expect(told).toEqual({
      verdict: 'verified',
      leftAsRead: { Contact: ['Email'], Opportunity: ['Name'] },
    });
    expect(leftAsReadLines(told)).toEqual([
      'left as read: 2 field(s) that are personal or hold personal data, as the source holds ' +
        'them, since a write finds records by them: Contact.Email, Opportunity.Name',
    ]);
  });

  it('is the verification itself when the run left none', () => {
    expect(withLeftAsRead(verified, undefined)).toBe(verified);
    expect(withLeftAsRead(verified, { Contact: [] })).toBe(verified);
    expect(leftAsReadLines(verified)).toEqual([]);
  });
});
