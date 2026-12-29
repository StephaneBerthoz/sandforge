import { describe, expect, it } from 'vitest';

import {
  FakeSampleSource,
  cascadesTo,
  drawFakeSample,
  fakeId,
  lookup,
  required,
  type FakeObject,
} from '../../../test/sampleSource';
import { sampleLinksOf, type SampleLinks } from './sampleLinks';
import { writtenWithOf } from './sampleWrittenWith';

function linksOf(objects: FakeObject[]): SampleLinks {
  return sampleLinksOf({
    objects: new FakeSampleSource(objects).inputs(),
    roomBytes: 0,
    wholeBytes: (_name, rows) => rows * 2048,
  });
}

const object = (name: string, keyPrefix: string, fields: FakeObject['fields']): FakeObject => ({
  name,
  keyPrefix,
  fields,
  records: [],
});

describe('the records the platform writes with a record of a sample', () => {
  it('tells the direct relation of a contact, the primary role of an opportunity and what an activity is about', () => {
    const links = linksOf([
      object('Account', '001', []),
      object('Contact', '003', [lookup('AccountId', 'Account')]),
      object('AccountContactRelation', '07k', [
        required('AccountId', 'Account'),
        required('ContactId', 'Contact'),
      ]),
      object('Opportunity', '006', [
        lookup('AccountId', 'Account'),
        lookup('ContactId', 'Contact'),
      ]),
      object('OpportunityContactRole', '00K', [
        required('OpportunityId', 'Opportunity'),
        required('ContactId', 'Contact'),
      ]),
      object('Task', '00T', [lookup('WhatId', ['Account', 'Opportunity'])]),
      object('TaskRelation', '0RT', [
        required('TaskId', 'Task'),
        lookup('RelationId', ['Account', 'Contact']),
      ]),
      object('Event', '00U', [lookup('WhatId', ['Account', 'Opportunity'])]),
      object('EventRelation', '0RE', [
        required('EventId', 'Event'),
        lookup('RelationId', ['Account', 'Contact']),
      ]),
    ]);
    const told = (name: string) => {
      const written = writtenWithOf(links, name);
      return written && [written.told, written.ownField];
    };
    expect(told('AccountContactRelation')).toEqual(['IsDirect', 'ContactId']);
    expect(told('OpportunityContactRole')).toEqual(['IsPrimary', 'OpportunityId']);
    expect(told('TaskRelation')).toEqual(['IsWhat', 'TaskId']);
    expect(told('EventRelation')).toEqual(['IsWhat', 'EventId']);
    expect(told('Contact')).toBeUndefined();
  });

  it('tells none of a run that does not send the lookup they are written from, whose records only they reach', () => {
    const links = linksOf([
      object('Contact', '003', []),
      object('Opportunity', '006', [
        lookup('ContactId', 'Contact', { createable: false, updateable: false }),
      ]),
      object('OpportunityContactRole', '00K', [
        required('OpportunityId', 'Opportunity'),
        required('ContactId', 'Contact'),
      ]),
    ]);
    expect(writtenWithOf(links, 'OpportunityContactRole')).toBeUndefined();
  });

  it('keeps the cap on the opportunities of an account whose contacts hold their primary roles', async () => {
    const O = (n: number) => fakeId('006', n);
    const numbers = [1, 2, 3, 4, 5, 6];
    const { cut } = await drawFakeSample(
      [
        { ...object('Account', '001', []), records: [{ id: fakeId('001', 1) }] },
        {
          ...object('Contact', '003', [lookup('AccountId', 'Account')]),
          childRelationships: [cascadesTo('OpportunityContactRole', 'ContactId')],
          records: [1, 2].map((n) => ({
            id: fakeId('003', n),
            refs: { AccountId: fakeId('001', 1) },
          })),
        },
        {
          ...object('Opportunity', '006', [
            lookup('AccountId', 'Account'),
            lookup('ContactId', 'Contact'),
          ]),
          childRelationships: [cascadesTo('OpportunityContactRole', 'OpportunityId')],
          records: numbers.map((n) => ({
            id: O(n),
            refs: { AccountId: fakeId('001', 1), ContactId: fakeId('003', 1) },
          })),
        },
        {
          ...object('OpportunityContactRole', '00K', [
            required('OpportunityId', 'Opportunity'),
            required('ContactId', 'Contact'),
          ]),
          records: [
            ...numbers.map((n) => ({
              id: fakeId('00K', n),
              refs: { OpportunityId: O(n), ContactId: fakeId('003', 1) },
              writtenWith: 'OpportunityId',
            })),
            // Someone gave the second contact a role on the first opportunity.
            { id: fakeId('00K', 9), refs: { OpportunityId: O(1), ContactId: fakeId('003', 2) } },
          ],
        },
      ],
      { bytes: 1_000 * 1024, closure: { children: 2 } },
    );
    if (cut.kind !== 'sample') throw new Error('no sample');
    expect(cut.ids.get('Opportunity')).toEqual([O(1), O(5), O(6)]);
    expect(cut.ids.get('OpportunityContactRole')).toEqual(
      [1, 5, 6, 9].map((n) => fakeId('00K', n)),
    );
    // Three past the cap of the account, and of the contact; the first came all the same.
    expect(cut.objects.find((o) => o.objectApiName === 'Opportunity')).toMatchObject({
      kept: 3,
      childrenCut: [
        { field: 'AccountId', rows: 3 },
        { field: 'ContactId', rows: 3 },
      ],
    });
  });

  it.each([
    { newest: 'those of its newest tasks', dayOf: (n: number) => n },
    { newest: 'those of its oldest tasks', dayOf: (n: number) => 100 - n },
    { newest: 'those of some of its newest tasks', dayOf: (n: number) => (n === 10 ? 1 : n) },
  ])(
    'says of the relations of an account to its tasks those the sample leaves out, its newest $newest',
    async ({ dayOf }) => {
      const numbers = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
      const account = fakeId('001', 1);
      const { cut } = await drawFakeSample(
        [
          { ...object('Account', '001', []), records: [{ id: account }] },
          object('Contact', '003', []),
          {
            ...object('Task', '00T', [lookup('WhatId', ['Account'])]),
            childRelationships: [cascadesTo('TaskRelation', 'TaskId')],
            records: numbers.map((n) => ({
              id: fakeId('00T', n),
              refs: { WhatId: account },
              createdAt: n,
            })),
          },
          {
            ...object('TaskRelation', '0RT', [
              required('TaskId', 'Task'),
              lookup('RelationId', ['Account', 'Contact']),
            ]),
            records: numbers.map((n) => ({
              id: fakeId('0RT', n),
              refs: { TaskId: fakeId('00T', n), RelationId: account },
              writtenWith: 'TaskId',
              createdAt: dayOf(n),
            })),
          },
        ],
        { bytes: 1_000 * 1024, closure: { children: 4 } },
      );
      if (cut.kind !== 'sample') throw new Error('no sample');
      const said = (name: string) => {
        const object = cut.objects.find((o) => o.objectApiName === name);
        return object && { kept: object.kept, childrenCut: object.childrenCut };
      };
      expect(said('Task')).toEqual({ kept: 4, childrenCut: [{ field: 'WhatId', rows: 6 }] });
      expect(said('TaskRelation')).toEqual({
        kept: 4,
        childrenCut: [{ field: 'RelationId', rows: 6 }],
      });
    },
  );
});
