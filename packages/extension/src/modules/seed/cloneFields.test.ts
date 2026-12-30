import { describe, it, expect } from 'vitest';
import {
  fieldsACloneReads,
  fieldsReadForTheClone,
  holdsAValueSet,
  objectsToOffer,
} from './cloneFields.js';

/** A task as an org describes it to a user, who may create tasks there or only read them. */
function task(createable: boolean) {
  return [
    { name: 'Id', type: 'id', createable: false },
    { name: 'Subject', type: 'combobox', createable },
    { name: 'WhoId', type: 'reference', createable },
    { name: 'IsClosed', type: 'boolean', createable: false },
    { name: 'CreatedDate', type: 'datetime', createable: false },
    { name: 'Note__c', type: 'string', createable, custom: true, calculated: false },
    { name: 'Score__c', type: 'double', createable: false, custom: true, calculated: true },
    { name: 'Ref__c', type: 'string', createable: false, custom: true, autoNumber: true },
  ];
}

describe('fieldsACloneReads', () => {
  it('reads of a source its user only reads what the target lets a record be created with', () => {
    expect(fieldsACloneReads(task(false), task(true))).toEqual([
      'Id',
      'Subject',
      'WhoId',
      'Note__c',
    ]);
  });

  it('reads the same of a source its user may write', () => {
    expect(fieldsACloneReads(task(true), task(true))).toEqual([
      'Id',
      'Subject',
      'WhoId',
      'Note__c',
    ]);
  });

  it('reads a field the target does not have, which the results name as left out', () => {
    const withoutNote = task(true).filter((field) => field.name !== 'Note__c');

    expect(fieldsACloneReads(task(false), withoutNote)).toContain('Note__c');
    // A formula and an auto number hold no value anyone set: nothing is lost with them.
    expect(fieldsACloneReads(task(false), [task(true)[1]])).not.toContain('Score__c');
    expect(fieldsACloneReads(task(false), [task(true)[1]])).not.toContain('Ref__c');
  });

  it('leaves a date of the source out unless both orgs let it be set', () => {
    const settingDates = (createable: boolean) =>
      task(createable).map((field) =>
        field.name === 'CreatedDate' ? { ...field, createable: true } : field,
      );

    expect(fieldsACloneReads(task(true), settingDates(true))).not.toContain('CreatedDate');
    expect(fieldsACloneReads(settingDates(true), settingDates(true))).toContain('CreatedDate');
  });

  it('goes by the source alone when the target says nothing of the object', () => {
    expect(fieldsACloneReads(task(true))).toEqual(['Id', 'Subject', 'WhoId', 'Note__c']);
    expect(fieldsACloneReads(task(false), [])).toEqual(['Id', 'WhoId']);
  });
});

describe('holdsAValueSet', () => {
  it('takes the word of the org for a standard field, and what it is made of for a custom one', () => {
    const held = task(false)
      .filter(holdsAValueSet)
      .map((field) => field.name);

    expect(held).toEqual(['Note__c']);
  });
});

describe('fieldsReadForTheClone', () => {
  const described = (...names: string[]) => ({ fields: names.map((name) => ({ name })) });

  it('reads the flag of a person account, and the currency a row takes of its parent', () => {
    expect(fieldsReadForTheClone('Account', described('Name', 'IsPersonAccount'))).toEqual([
      'IsPersonAccount',
    ]);
    expect(
      fieldsReadForTheClone('OpportunityLineItem', {
        fields: [{ name: 'Id' }, { name: 'CurrencyIsoCode', createable: false }],
      }),
    ).toEqual(['CurrencyIsoCode']);
  });

  it('reads what tells an event from its copies and from a series, of what the source lists', () => {
    const field = (name: string) => ({ name, type: 'boolean', createable: false });

    expect(
      fieldsReadForTheClone('Event', { fields: ['Id', 'IsChild', 'IsRecurrence'].map(field) }),
    ).toEqual(['IsChild', 'IsRecurrence']);
    expect(fieldsReadForTheClone('Task', { fields: ['Id', 'IsRecurrence'].map(field) })).toEqual([
      'IsRecurrence',
    ]);
    expect(fieldsReadForTheClone('Event', { fields: [field('Id')] })).toEqual([]);
  });

  it('reads nothing more of an object neither concerns', () => {
    expect(fieldsReadForTheClone('Case', described('Subject', 'CurrencyIsoCode'))).toEqual([]);
  });
});

describe('objectsToOffer', () => {
  const object = (name: string, createable: boolean, queryable = true) => ({
    name,
    createable,
    queryable,
  });

  it('offers what the source reads and the target creates', () => {
    const source = [
      object('Account', false),
      object('AccountHistory', false),
      object('AccountShare', false, false),
    ];
    const target = [
      object('Account', true),
      object('AccountHistory', false),
      object('AccountShare', true),
    ];

    expect(objectsToOffer(source, target).map((o) => o.name)).toEqual(['Account']);
  });

  it('keeps offering what the source creates, for the preview to say what the target does not', () => {
    const source = [object('Account', true), object('Legacy__c', true)];

    expect(objectsToOffer(source, [object('Account', false)]).map((o) => o.name)).toEqual([
      'Account',
      'Legacy__c',
    ]);
  });

  it('goes by the source alone without a target', () => {
    expect(
      objectsToOffer([object('Account', true), object('Case', false)]).map((o) => o.name),
    ).toEqual(['Account']);
  });
});
