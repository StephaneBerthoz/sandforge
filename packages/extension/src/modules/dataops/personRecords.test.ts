import { describe, expect, it } from 'vitest';

import { columnsOfAPerson, fieldsOfAPerson, namedAsAContact } from './personRecords.js';

const named = (...names: string[]) => names.map((name) => ({ name, type: 'string' }));

describe('the fields that name the person a record of an admin is', () => {
  it('are those of their two names, their whole one and the record’s own', () => {
    const own = fieldsOfAPerson(
      'Patient__c',
      named('Name', 'First_Name__c', 'Last_Name__c', 'Full_Name__c', 'Notes__c'),
    );
    expect(own).toEqual({
      first: 'First_Name__c',
      last: 'Last_Name__c',
      others: [],
      whole: ['Full_Name__c', 'Name'],
    });
    expect(columnsOfAPerson(own!)).toEqual([
      'First_Name__c',
      'Last_Name__c',
      'Full_Name__c',
      'Name',
    ]);
  });

  it('is the name of the record where a birthdate says who it is', () => {
    const fields = [...named('Name'), { name: 'Birthdate__c', type: 'date' }];
    expect(fieldsOfAPerson('Tenant__c', fields)).toEqual({ others: [], whole: ['Name'] });
  });

  it.each([
    ['a project', 'Project__c', named('Name', 'Code__c')],
    ['a visit with a name on it', 'Visit__c', named('Name', 'First_Name__c', 'Last_Name__c')],
    ['a contact, which the platform names', 'Contact', named('FirstName', 'LastName')],
    [
      'someone the org gives a number, and no other field names',
      'Patient__c',
      [
        { name: 'Name', type: 'string', createable: false, updateable: false },
        { name: 'Birthdate__c', type: 'date' },
      ],
    ],
  ])('are none of %s', (_what, objectApiName, fields) => {
    expect(fieldsOfAPerson(objectApiName, fields)).toBeUndefined();
  });
});

describe('a record read as a contact is', () => {
  const own = {
    first: 'First_Name__c',
    last: 'Last_Name__c',
    others: [],
    whole: ['Full_Name__c', 'Name'],
  };

  it('keeps its fields, with its two names beside them', () => {
    const row = { Id: 'a', First_Name__c: 'Octavia', Last_Name__c: 'Pemberwick ', Name: 'P-0001' };
    expect(namedAsAContact(row, own)).toEqual({
      ...row,
      FirstName: 'Octavia',
      LastName: 'Pemberwick',
    });
  });

  it.each([
    ['Ottoline Fairweather', 'Ottoline', 'Fairweather'],
    ['Fairweather, Ottoline', 'Ottoline', 'Fairweather'],
    ['佐藤 健', '健', '佐藤'],
    ['Fairweather', null, 'Fairweather'],
    ['P-0001', null, null],
    ['', null, null],
    [null, null, null],
  ])('is named by its whole name, %s, where no field splits it', (Name, FirstName, LastName) => {
    expect(namedAsAContact({ Id: 'a', Name }, own)).toEqual({ Id: 'a', Name, FirstName, LastName });
  });
});
