import { describe, expect, it } from 'vitest';

import {
  compareDataGaps,
  featureMissing,
  isEmptyInTarget,
  isSettingMissing,
  type CompareDataComparison,
} from './compareData.types.js';

/** Two orgs alike on everything the comparison reads. */
function alike(): CompareDataComparison {
  return {
    objects: [{ objectApiName: 'Account', source: 12, target: 12, counted: false }],
    notRecounted: 0,
    traits: {
      personAccounts: { source: 'off', target: 'off' },
      multiCurrency: { source: 'off', target: 'off' },
      stateCountryPicklists: { source: 'on', target: 'on' },
      currenciesInactiveInTarget: null,
    },
    recordTypes: [],
    recordTypesUnread: [],
    customSettings: [{ objectApiName: 'Flags__c', source: 1, target: 1 }],
    customSettingsUncounted: 0,
    readAt: '2026-12-03T10:00:00.000Z',
  };
}

describe('what the target lacks of the source data', () => {
  it('finds nothing missing between two orgs alike', () => {
    expect(compareDataGaps(alike())).toEqual({
      emptyObjects: 0,
      features: 0,
      currencies: 0,
      recordTypes: 0,
      customSettings: 0,
      total: 0,
    });
  });

  it('counts an object the source holds records of and the target none, not one it holds fewer of', () => {
    const data = alike();
    data.objects = [
      { objectApiName: 'Invoice__c', source: 40, target: 0, counted: true },
      { objectApiName: 'Case', source: 600, target: 3, counted: false },
      { objectApiName: 'Lead', source: 0, target: 9, counted: false },
    ];
    expect(data.objects.map(isEmptyInTarget)).toEqual([true, false, false]);
    expect(compareDataGaps(data).emptyObjects).toBe(1);
  });

  it('misses person accounts and currencies only when the source has them and the target not', () => {
    expect(featureMissing('personAccounts', { source: 'on', target: 'off' })).toBe(true);
    expect(featureMissing('personAccounts', { source: 'off', target: 'on' })).toBe(false);
    expect(featureMissing('multiCurrency', { source: 'on', target: 'off' })).toBe(true);
    expect(featureMissing('multiCurrency', { source: 'off', target: 'on' })).toBe(false);
  });

  it('misses state and country picklists set either way, which change what the target takes', () => {
    expect(featureMissing('stateCountryPicklists', { source: 'on', target: 'off' })).toBe(true);
    expect(featureMissing('stateCountryPicklists', { source: 'off', target: 'on' })).toBe(true);
    expect(featureMissing('stateCountryPicklists', { source: 'off', target: 'off' })).toBe(false);
  });

  it('calls no feature missing that an org would not say', () => {
    expect(featureMissing('personAccounts', { source: 'on', target: 'unread' })).toBe(false);
    expect(featureMissing('stateCountryPicklists', { source: 'unread', target: 'on' })).toBe(false);
  });

  it('counts a custom setting the target lacks or holds no row of, not one it would not count', () => {
    expect(isSettingMissing({ objectApiName: 'A__c', source: 2, target: 'absent' })).toBe(true);
    expect(isSettingMissing({ objectApiName: 'B__c', source: 2, target: 0 })).toBe(true);
    expect(isSettingMissing({ objectApiName: 'C__c', source: 2, target: 'unread' })).toBe(false);
    expect(isSettingMissing({ objectApiName: 'D__c', source: 2, target: 1 })).toBe(false);
  });

  it('adds every gap up, each currency and record type on its own', () => {
    const data = alike();
    data.objects.push({ objectApiName: 'Invoice__c', source: 40, target: 0, counted: true });
    data.traits.personAccounts = { source: 'on', target: 'off' };
    data.traits.currenciesInactiveInTarget = ['GBP', 'JPY'];
    data.recordTypes = [
      { objectApiName: 'Account', recordType: 'Partner', sourceRecords: 3, inTarget: 'absent' },
    ];
    data.customSettings.push({ objectApiName: 'Endpoints__c', source: 4, target: 'absent' });
    expect(compareDataGaps(data)).toEqual({
      emptyObjects: 1,
      features: 1,
      currencies: 2,
      recordTypes: 1,
      customSettings: 1,
      total: 6,
    });
  });
});
