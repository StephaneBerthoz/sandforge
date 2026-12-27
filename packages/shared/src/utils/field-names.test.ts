import { describe, expect, it } from 'vitest';
import { isCustomFieldName } from './field-names';

describe('what a field’s API name says of it', () => {
  it('takes a custom field, a person account’s and a compound custom field’s part for custom ones', () => {
    expect(
      ['Region__c', 'Region__pc', 'Site__Latitude__s', 'Home__City__ps', 'ns__Tier__C'].filter(
        isCustomFieldName,
      ),
    ).toEqual(['Region__c', 'Region__pc', 'Site__Latitude__s', 'Home__City__ps', 'ns__Tier__C']);
  });

  it('takes every other name for a standard field, a feature’s or a part of an address', () => {
    expect(
      [
        'CurrencyIsoCode',
        'PersonEmail',
        'RecordTypeId',
        'BillingCity',
        'Name__x',
        'Thing__mdt',
      ].filter(isCustomFieldName),
    ).toEqual([]);
  });
});
