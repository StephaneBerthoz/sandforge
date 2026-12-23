import { describe, expect, it } from 'vitest';
import { AutoFieldMapper } from './AutoFieldMapper.js';
import { quickSyncFieldsOf, type QuickSyncField } from './quickSyncFields.js';

const field = (name: string, over: Partial<QuickSyncField> = {}): QuickSyncField => ({
  name,
  label: name,
  type: 'string',
  createable: true,
  custom: name.endsWith('__c'),
  ...over,
});

const fieldsOf = (source: QuickSyncField[], target: QuickSyncField[]) =>
  quickSyncFieldsOf(new AutoFieldMapper(0.9), source, target);

describe('quickSyncFieldsOf', () => {
  it('names the source fields the target has none of, or none its user may set', () => {
    const { fieldMappings, notCopied } = fieldsOf(
      [field('Name'), field('Score__c'), field('Region__c'), field('Active_Flag__c')],
      [field('Name'), field('Score__c', { createable: false }), field('ActiveFlag__c')],
    );

    expect(notCopied).toEqual(['Region__c', 'Score__c']);
    // A name that differs by its underscores alone is copied, not left out.
    expect(fieldMappings.map((mapping) => mapping.targetField).sort()).toEqual([
      'ActiveFlag__c',
      'Name',
    ]);
  });

  it('names a custom field its reader may only read, which the run reads too', () => {
    const readOnly = field('Legacy__c', { createable: false });

    expect(fieldsOf([readOnly], [field('Name')]).notCopied).toEqual(['Legacy__c']);
    expect(fieldsOf([readOnly], [field('Legacy__c')]).notCopied).toEqual([]);
  });

  it('names none of the fields an org works out by itself', () => {
    const { notCopied } = fieldsOf(
      [
        field('CreatedDate', { createable: false }),
        field('Total__c', { createable: false, calculated: true }),
        field('Number__c', { createable: false, autoNumber: true }),
      ],
      [field('Name')],
    );

    expect(notCopied).toEqual([]);
  });
});
