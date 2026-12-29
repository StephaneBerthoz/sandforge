import { describe, expect, it } from 'vitest';
import { accountNamesOf, requiredFieldsUnmapped } from './required-fields.js';

const field = (name: string, needsValue = true) => ({ name, label: `${name} label`, needsValue });

describe('requiredFieldsUnmapped', () => {
  it('names the fields every new record needs that no column goes to, by label too', () => {
    const fields = [field('LastName'), field('CloseDate'), field('Title', false)];

    expect(requiredFieldsUnmapped(fields, new Set(['LastName', 'Title']))).toEqual([
      { field: 'CloseDate', label: 'CloseDate label' },
    ]);
    expect(requiredFieldsUnmapped(fields, new Set(['LastName', 'CloseDate']))).toEqual([]);
  });

  it('asks for no Name beside a LastName, which a person account’s is made of, and for no LastName beside a Name', () => {
    const fields = [field('Name'), field('LastName', false)];

    expect(requiredFieldsUnmapped(fields, new Set(['LastName']))).toEqual([]);
    expect(requiredFieldsUnmapped(fields, new Set(['Title']))).toEqual([
      { field: 'Name', label: 'Name label' },
    ]);
  });

  it('asks a file of accounts for a name of either kind, which an org with person accounts describes as optional', () => {
    const fields = [field('Name', false), field('LastName', false), field('Region__c')];
    const unnamed = {
      field: 'Name',
      label: 'Name label',
      forPersonAccounts: { field: 'LastName', label: 'LastName label' },
    };
    const missing = (mapped: string[], object = 'Account') =>
      requiredFieldsUnmapped(fields, new Set(mapped), object);

    expect(missing(['Phone', 'Region__c'])).toEqual([unnamed]);
    expect(missing(['Phone'])).toEqual([unnamed, { field: 'Region__c', label: 'Region__c label' }]);
    // Either names the record: a company's, or a person's.
    expect(missing(['Name', 'Region__c'])).toEqual([]);
    expect(missing(['LastName', 'Region__c'])).toEqual([]);
    // A field both kinds may leave empty on any other object is asked of none.
    expect(missing(['Phone', 'Region__c'], 'Partner__c')).toEqual([]);
    // Without person accounts, an account has no last name: Name alone, as described.
    expect(requiredFieldsUnmapped([field('Name')], new Set(['Phone']), 'Account')).toEqual([
      { field: 'Name', label: 'Name label' },
    ]);
  });

  it('asks for a field required of contacts, shown on an account as __pc, of a file of person accounts alone', () => {
    const fields = [field('Birth_Date__pc'), field('Birth_Date__c')];

    expect(requiredFieldsUnmapped(fields, new Set(['Name']))).toEqual([
      { field: 'Birth_Date__c', label: 'Birth_Date__c label' },
    ]);
    expect(
      requiredFieldsUnmapped(fields, new Set(['LastName'])).map(({ field: name }) => name),
    ).toEqual(['Birth_Date__pc', 'Birth_Date__c']);
  });
});

describe('accountNamesOf', () => {
  it('gives the name of each kind of account of an org with person accounts, and none anywhere else', () => {
    const fields = [field('Phone'), field('Name'), field('LastName')];

    expect(accountNamesOf('Account', fields)).toEqual({ business: fields[1], person: fields[2] });
    expect(accountNamesOf('Account', [field('Name')])).toBeUndefined();
    expect(accountNamesOf('Contact', fields)).toBeUndefined();
  });
});
