import { describe, it, expect } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import { lookupsOf, orderSyncObjects, type WriteLookup } from './syncWriteOrder.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';

const object = (
  objectApiName: string,
  insertOrder: number,
  overrides: Partial<SyncObjectConfig> = {},
): SyncObjectConfig => ({
  objectApiName,
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder,
  ...overrides,
});

const lookup = (field: string, ...referenceTo: string[]): WriteLookup => ({ field, referenceTo });

describe('orderSyncObjects', () => {
  it('writes the parent a lookup names before the object added before it', () => {
    // Added in the list's alphabetical order: Account, Case, Contact.
    const { ordered, order } = orderSyncObjects(
      [object('Account', 0), object('Case', 1), object('Contact', 2)],
      new Map([
        ['Case', [lookup('AccountId', 'Account'), lookup('ContactId', 'Contact')]],
        ['Contact', [lookup('AccountId', 'Account')]],
      ]),
    );

    expect(ordered.map((o) => o.objectApiName)).toEqual(['Account', 'Contact', 'Case']);
    expect(order.objects).toEqual(['Account', 'Contact', 'Case']);
    expect(order.moved).toEqual([{ objectApiName: 'Case', after: 'Contact', field: 'ContactId' }]);
    expect(order.cycles).toEqual([]);
  });

  it('finds a parent whatever the case it is written in: an SFDMU query keeps `from account`', () => {
    const { ordered } = orderSyncObjects(
      [object('contact', 0), object('account', 1)],
      new Map([['contact', [lookup('AccountId', 'Account')]]]),
    );

    expect(ordered.map((o) => o.objectApiName)).toEqual(['account', 'contact']);
  });

  it('keeps the order of the configuration where no lookup decides', () => {
    const { order } = orderSyncObjects(
      [object('Lead', 0), object('Product2', 1), object('Account', 2)],
      new Map(),
    );

    expect(order.objects).toEqual(['Lead', 'Product2', 'Account']);
    expect(order.moved).toEqual([]);
  });

  it('reads the order from insertOrder, whatever order the objects come in', () => {
    const { order } = orderSyncObjects(
      [object('Contact', 1), object('Account', 0)],
      new Map([['Contact', [lookup('AccountId', 'Account')]]]),
    );

    expect(order.objects).toEqual(['Account', 'Contact']);
    expect(order.moved).toEqual([]);
  });

  it('writes the objects of a cycle in the order listed, after the parents outside it', () => {
    // Account and Contact name each other; Opportunity names the account,
    // and the pricebook comes first for no lookup at all.
    const { order } = orderSyncObjects(
      [
        object('Opportunity', 0),
        object('Contact', 1),
        object('Account', 2),
        object('Pricebook2', 3),
      ],
      new Map([
        ['Opportunity', [lookup('AccountId', 'Account')]],
        ['Contact', [lookup('AccountId', 'Account')]],
        ['Account', [lookup('Primary_Contact__c', 'Contact')]],
      ]),
    );

    expect(order.objects).toEqual(['Contact', 'Account', 'Opportunity', 'Pricebook2']);
    expect(order.cycles).toEqual([['Contact', 'Account']]);
    expect(order.moved).toEqual([
      { objectApiName: 'Opportunity', after: 'Account', field: 'AccountId' },
    ]);
  });

  it('ignores a lookup of an object at itself, which its write sets on a second pass', () => {
    const { order } = orderSyncObjects(
      [object('Account', 0), object('Contact', 1)],
      new Map([
        ['Account', [lookup('ParentId', 'Account')]],
        ['Contact', [lookup('AccountId', 'Account'), lookup('ReportsToId', 'Contact')]],
      ]),
    );

    expect(order.objects).toEqual(['Account', 'Contact']);
    expect(order.cycles).toEqual([]);
  });

  it('follows a lookup that may name several objects to each the run writes', () => {
    const { order } = orderSyncObjects(
      [object('Task', 0), object('Lead', 1), object('Opportunity', 2)],
      new Map([
        ['Task', [lookup('WhoId', 'Contact', 'Lead'), lookup('WhatId', 'Account', 'Opportunity')]],
      ]),
    );

    expect(order.objects).toEqual(['Lead', 'Opportunity', 'Task']);
    expect(order.moved).toEqual([{ objectApiName: 'Task', after: 'Opportunity', field: 'WhatId' }]);
  });

  it('orders neither by nor around an object the run deletes', () => {
    const { order } = orderSyncObjects(
      [object('Contact', 0), object('Account', 1, { operation: 'delete' })],
      new Map([['Contact', [lookup('AccountId', 'Account')]]]),
    );

    expect(order.objects).toEqual(['Contact', 'Account']);
    expect(order.moved).toEqual([]);
  });
});

describe('orderSyncObjects, in a target with person accounts', () => {
  const lookups = new Map([
    ['Account', [lookup('Primary_Contact__c', 'Contact')]],
    ['Contact', [lookup('AccountId', 'Account')]],
  ]);

  it('writes the accounts before the contacts of a cycle the configuration lists the other way', () => {
    const objects = [object('Contact', 0), object('Case', 1), object('Account', 2)];

    const held = orderSyncObjects(objects, lookups, { personAccounts: true });

    expect(held.order.objects).toEqual(['Account', 'Contact', 'Case']);
    expect(held.order.moved).toEqual([
      { objectApiName: 'Contact', after: 'Account', field: 'AccountId' },
    ]);
    expect(held.order.cycles).toEqual([['Account', 'Contact']]);
    // Any other target takes the two as the configuration lists them.
    expect(orderSyncObjects(objects, lookups).order.objects).toEqual([
      'Contact',
      'Account',
      'Case',
    ]);
  });

  it('writes the relations of emails after the accounts that bring their contacts, in a run without contacts', () => {
    const objects = [object('EmailMessageRelation', 0), object('Account', 1)];
    const lookups = new Map([
      ['EmailMessageRelation', [{ field: 'RelationId', referenceTo: ['Contact', 'Lead', 'User'] }]],
    ]);

    expect(orderSyncObjects(objects, lookups, { personAccounts: true }).order).toMatchObject({
      objects: ['Account', 'EmailMessageRelation'],
      moved: [{ objectApiName: 'EmailMessageRelation', after: 'Account', field: 'RelationId' }],
    });
    // Without person accounts, no account brings a contact.
    expect(orderSyncObjects(objects, lookups).order.objects).toEqual([
      'EmailMessageRelation',
      'Account',
    ]);
  });

  it('writes them first too when the contacts are sent without their account', () => {
    const { order } = orderSyncObjects([object('Contact', 0), object('Account', 1)], new Map(), {
      personAccounts: true,
    });

    expect(order.objects).toEqual(['Account', 'Contact']);
    expect(order.moved).toEqual([
      { objectApiName: 'Contact', after: 'Account', field: 'PersonContactId' },
    ]);
  });

  describe('of emails and their tasks', () => {
    const LOOKUPS = new Map([
      ['Case', [lookup('ContactId', 'Contact')]],
      ['EmailMessage', [lookup('ParentId', 'Case'), lookup('ActivityId', 'Task')]],
      [
        'EmailMessageRelation',
        [lookup('EmailMessageId', 'EmailMessage'), lookup('RelationId', 'Contact', 'Lead')],
      ],
      ['Task', [lookup('WhoId', 'Contact', 'Lead'), lookup('WhatId', 'Case', 'Campaign')]],
    ]);

    it('writes the tasks after the relations that tie their emails, which the email names all the same', () => {
      const { order } = orderSyncObjects(
        ['Task', 'EmailMessageRelation', 'EmailMessage', 'Case', 'Contact'].map((name, at) =>
          object(name, at),
        ),
        LOOKUPS,
      );

      expect(order.objects).toEqual([
        'Contact',
        'Case',
        'EmailMessage',
        'EmailMessageRelation',
        'Task',
      ]);
      expect(order.cycles).toEqual([]);
      expect(order.moved).toContainEqual({
        objectApiName: 'Task',
        after: 'EmailMessageRelation',
        field: 'ActivityId',
        why: 'emailTasks',
      });
    });

    it('writes whom the emails are tied to, and what their tasks hang from, before the emails', () => {
      const { order } = orderSyncObjects(
        ['EmailMessage', 'Task', 'Campaign', 'Lead'].map((name, at) => object(name, at)),
        LOOKUPS,
      );

      expect(order.objects).toEqual(['Campaign', 'Lead', 'EmailMessage', 'Task']);
    });

    it('leaves the tasks before the emails that name them when a run creates no email', () => {
      const { order } = orderSyncObjects(
        [object('EmailMessage', 0, { operation: 'update' }), object('Task', 1)],
        LOOKUPS,
      );

      expect(order.objects).toEqual(['Task', 'EmailMessage']);
    });

    it('writes a feed after the emails and the activities the platform posts to it', () => {
      const lookups = new Map([
        ...LOOKUPS,
        ['FeedItem', [lookup('ParentId', 'Case', 'Contact')]],
        ['FeedComment', [lookup('FeedItemId', 'FeedItem')]],
      ]);
      const { order } = orderSyncObjects(
        ['FeedComment', 'FeedItem', 'EmailMessage', 'Case', 'Task'].map((name, at) =>
          object(name, at),
        ),
        lookups,
      );

      expect(order.objects).toEqual(['Case', 'EmailMessage', 'Task', 'FeedItem', 'FeedComment']);
      expect(order.cycles).toEqual([]);
      expect(order.moved).toContainEqual({
        objectApiName: 'FeedItem',
        after: 'Task',
        field: 'ParentId',
        why: 'feedPosts',
      });
    });

    it('leaves a feed where it is listed when nothing the platform posts to it is created', () => {
      const { order } = orderSyncObjects(
        [object('FeedItem', 0), object('EmailMessage', 1, { operation: 'update' })],
        new Map([['FeedItem', [lookup('ParentId', 'Case')]]]),
      );

      expect(order.objects).toEqual(['FeedItem', 'EmailMessage']);
      expect(order.moved).toEqual([]);
    });

    it('leaves to the cycle a task another of their lookups writes before its email', () => {
      const lookups = new Map([
        ...LOOKUPS,
        ['Visit__c', [lookup('Task__c', 'Task')]],
        ['EmailMessage', [lookup('Visit__c', 'Visit__c'), lookup('ActivityId', 'Task')]],
      ]);
      const { order } = orderSyncObjects(
        ['EmailMessage', 'Visit__c', 'Task'].map((name, at) => object(name, at)),
        lookups,
      );

      expect(order.objects).toEqual(['Task', 'Visit__c', 'EmailMessage']);
      expect(order.cycles).toEqual([]);
    });
  });
});

describe('lookupsOf', () => {
  const target = targetWriteFieldsOf({
    name: 'Case',
    fields: [
      { name: 'Id', createable: false, type: 'id' },
      { name: 'Subject', createable: true, type: 'string' },
      { name: 'AccountId', createable: true, type: 'reference', referenceTo: ['Account'] },
      { name: 'ContactId', createable: true, type: 'reference', referenceTo: ['Contact'] },
      { name: 'RecordTypeId', createable: true, type: 'reference', referenceTo: ['RecordType'] },
      { name: 'MasterRecordId', createable: false, type: 'reference', referenceTo: ['Case'] },
    ],
  });

  it('names every lookup the running user may write when the object maps nothing', () => {
    expect(lookupsOf(object('Case', 0), target)).toEqual([
      lookup('AccountId', 'Account'),
      lookup('ContactId', 'Contact'),
    ]);
  });

  it('leaves out the lookup an exclude mapping names, and names what an add-on writes', () => {
    const mapped = object('Case', 0, {
      fieldMappings: [
        { sourceField: 'Subject', targetField: 'Subject', type: 'direct' },
        { sourceField: 'AccountId', targetField: 'AccountId', type: 'exclude' },
      ],
      addOnFields: [{ fieldApiName: 'ContactId', value: '', overwriteExisting: true }],
    });

    expect(lookupsOf(mapped, target)).toEqual([lookup('ContactId', 'Contact')]);
  });

  it('names the lookups a mapping does not name, which go as read', () => {
    // Read as "a write with mappings sends their fields alone", an object
    // with one rename was ordered as if it carried none of its lookups, and
    // a case went in before the contact it names.
    const renamed = object('Case', 0, {
      fieldMappings: [{ sourceField: 'Subject', targetField: 'Description', type: 'rename' }],
    });

    expect(lookupsOf(renamed, target)).toEqual([
      lookup('AccountId', 'Account'),
      lookup('ContactId', 'Contact'),
    ]);
  });

  it('leaves out a lookup the object excludes, or a mapping takes to another field', () => {
    const config = object('Case', 0, {
      fieldMappings: [{ sourceField: 'ContactId', targetField: 'Legacy__c', type: 'rename' }],
      excludedFields: ['accountid'],
    });

    expect(lookupsOf(config, target)).toEqual([]);
  });

  it('names none for a delete, which writes no field', () => {
    expect(lookupsOf(object('Case', 0, { operation: 'delete' }), target)).toEqual([]);
  });
});
