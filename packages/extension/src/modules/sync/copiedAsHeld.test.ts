import { describe, expect, it, vi } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';

import type { OrgClassificationRead } from '../../core/precheck/readOrgClassification.js';
import type { CopiedAsHeldReads } from './copiedAsHeld.js';
import { syncCopiedAsHeldOf } from './copiedAsHeld.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';

const field = (name: string, type: string, over: Record<string, unknown> = {}) => ({
  name,
  label: name,
  type,
  createable: true,
  updateable: true,
  length: 80,
  ...over,
});

const CONTACT = [
  field('Id', 'id', { createable: false }),
  field('LastName', 'string'),
  field('Email', 'email'),
  field('Birthdate', 'date'),
  field('Description', 'textarea', { length: 32_000 }),
  field('Has_Disability__c', 'boolean'),
  field('Religion_Opt_Out__c', 'boolean'),
  field('Ref_9__c', 'string'),
  field('Colour__c', 'string'),
  field('Ext_Email__c', 'email', { externalId: true, idLookup: true }),
];

const objectOf = (over: Partial<SyncObjectConfig> = {}): SyncObjectConfig => ({
  objectApiName: 'Contact',
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
  ...over,
});

/** A source that classifies `Ref_9__c` alone, or refuses to say. */
const classification = (refused?: string): OrgClassificationRead => ({
  requests: 1,
  objects: new Map([
    [
      'Contact',
      refused === undefined
        ? {
            fields: new Map([
              [
                'ref_9__c',
                {
                  apiName: 'Ref_9__c',
                  classification: { complianceGroups: ['GDPR'], classification: 'PII' as const },
                } as never,
              ],
            ]),
          }
        : { fields: new Map(), refused },
    ],
  ]),
});

/** Two orgs that describe a contact alike, but for the source's missing fields. */
function reads(over: Partial<CopiedAsHeldReads> = {}, lacking: string[] = []): CopiedAsHeldReads {
  return {
    describeTarget: vi.fn(async () => targetWriteFieldsOf({ name: 'Contact', fields: CONTACT })),
    describeSource: vi.fn(async () => ({
      fields: CONTACT.filter(({ name }) => !lacking.includes(name)),
    })),
    classify: vi.fn(async () => classification()),
    ...over,
  };
}

describe('syncCopiedAsHeldOf', () => {
  it('names the personal fields copied, those the org alone classifies among them, and no other', async () => {
    const copied = await syncCopiedAsHeldOf({ objects: [objectOf()] }, reads());

    // Not the addresses, which the run makes unreachable, nor what the person
    // chose, nor a field nothing says is personal.
    expect(copied).toEqual({
      fields: {
        Contact: ['LastName', 'Birthdate', 'Description', 'Has_Disability__c', 'Ref_9__c'],
      },
    });
  });

  it('names the emails a configuration keeps, and the one the write matches on', async () => {
    const kept = await syncCopiedAsHeldOf(
      { objects: [objectOf()], keepContactPoints: true },
      reads(),
    );
    expect(kept.fields['Contact']).toEqual(expect.arrayContaining(['Email', 'Ext_Email__c']));

    const matched = await syncCopiedAsHeldOf(
      { objects: [objectOf({ operation: 'upsert', externalIdField: 'Ext_Email__c' })] },
      reads(),
    );
    expect(matched.fields['Contact']).toContain('Ext_Email__c');
    expect(matched.fields['Contact']).not.toContain('Email');
  });

  it('leaves out what the run does not take from the source: a field it lacks, one excluded, a constant', async () => {
    const copied = await syncCopiedAsHeldOf(
      {
        objects: [
          objectOf({
            excludedFields: ['Description'],
            fieldMappings: [
              { sourceField: '', targetField: 'Ref_9__c', type: 'constant' },
              { sourceField: 'LastName', targetField: 'Colour__c', type: 'rename' },
            ],
          }),
        ],
      },
      reads({}, ['Birthdate']),
    );
    expect(copied.fields).toEqual({ Contact: ['Has_Disability__c'] });
  });

  it('follows a classified field to the target field its mapping writes', async () => {
    const copied = await syncCopiedAsHeldOf(
      {
        objects: [
          objectOf({
            fieldMappings: [{ sourceField: 'Ref_9__c', targetField: 'Colour__c', type: 'rename' }],
          }),
        ],
      },
      reads(),
    );
    expect(copied.fields['Contact']).toContain('Colour__c');
    expect(copied.fields['Contact']).not.toContain('Ref_9__c');
  });

  it('says the objects whose classification the source refused, and those an org did not describe', async () => {
    const refused = await syncCopiedAsHeldOf(
      { objects: [objectOf()] },
      reads({ classify: async () => classification('no access') }),
    );
    expect(refused.classificationUnread).toEqual(['Contact']);
    expect(refused.fields['Contact']).toContain('LastName');

    const failed = await syncCopiedAsHeldOf(
      { objects: [objectOf()] },
      reads({
        classify: () => Promise.reject(new Error('socket hang up')),
        describeTarget: () => Promise.reject(new Error('NOT_FOUND')),
      }),
    );
    expect(failed).toEqual({
      fields: {},
      classificationUnread: ['Contact'],
      undescribed: ['Contact'],
    });
  });

  it('reads nothing for the objects whose records it deletes', async () => {
    const given = reads();
    const copied = await syncCopiedAsHeldOf(
      { objects: [objectOf({ operation: 'delete' })] },
      given,
    );
    expect(copied).toEqual({ fields: {} });
    expect(given.classify).not.toHaveBeenCalled();
    expect(given.describeTarget).not.toHaveBeenCalled();
    expect(given.describeSource).not.toHaveBeenCalled();
  });
});
