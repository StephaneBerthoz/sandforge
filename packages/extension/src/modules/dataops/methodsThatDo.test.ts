import { describe, expect, it } from 'vitest';
import type { AnonymizeCoverageObject } from '@sandforge/shared';

import { AnonymizationEngine } from './AnonymizationEngine.js';
import type { FieldTakes, RuleOnItsField } from './fieldTakes.js';
import { methodsThatDo, sayValuesAhead, valuesAhead } from './methodsThatDo.js';

function rule(
  method: RuleOnItsField['method'],
  takes: FieldTakes,
  config: RuleOnItsField['config'] = {},
): RuleOnItsField {
  return {
    objectApiName: 'Contact',
    fieldApiName: 'Passport__c',
    method,
    config,
    takes: { type: 'string', length: 255, ...takes },
  };
}

describe('the method a field takes in place of its rule', () => {
  it('names none the org refuses there: empty where a value is required, a digest longer than the field', () => {
    expect(methodsThatDo(rule('mask', { unique: true }), 'repeats')).toEqual([
      'nullify',
      'hash',
      'fake',
    ]);
    expect(methodsThatDo(rule('mask', { unique: true, length: 20 }), 'repeats')).toEqual([
      'nullify',
      'fake',
    ]);
    expect(
      methodsThatDo(rule('constant', { unique: true, length: 20, required: true }), 'duplicate'),
    ).toEqual(['fake']);
    expect(methodsThatDo(rule('mask', { type: 'double', unique: true }), 'repeats')).toEqual([
      'nullify',
      'fake',
    ]);
  });

  it('names a fixed value only where two records may hold it', () => {
    expect(methodsThatDo(rule('hash', { length: 20 }), 'too-long')).toEqual([
      'nullify',
      'fake',
      'constant',
    ]);
    expect(methodsThatDo(rule('hash', { length: 20, unique: true }), 'too-long')).toEqual([
      'nullify',
      'fake',
    ]);
    expect(methodsThatDo(rule('fake', { required: true }), 'picklist', true)).toEqual(['constant']);
    expect(methodsThatDo(rule('fake', { required: true, unique: true }), 'picklist', true)).toEqual(
      [],
    );
  });

  it('names no method where a validation rule keeps the value: it would refuse a fixed one as the others', () => {
    for (const method of ['fake', 'nullify', 'mask'] as const) {
      expect(methodsThatDo(rule(method, {}), 'rule', true)).toEqual([]);
    }
  });

  it('names no method of the rule itself, and none at all where none does', () => {
    expect(methodsThatDo(rule('hash', { unique: true }), 'duplicate')).toEqual(['nullify', 'fake']);
    expect(methodsThatDo(rule('nullify', { required: true }), 'required')).toEqual([
      'fake',
      'hash',
    ]);
    expect(methodsThatDo(rule('nullify', {}), 'rule')).toEqual(['fake', 'hash']);
    expect(methodsThatDo(rule('fake', {}), 'picklist')).toEqual(['nullify', 'constant']);
    expect(methodsThatDo({ method: 'mask' }, 'format')).toEqual(['nullify', 'constant']);
  });
});

describe('the values known before a run not to go in their field', () => {
  const by = (...of: Parameters<typeof rule>): unknown[] => valuesAhead([rule(...of)]);

  it('names every method that writes one value on several records, over a unique field alone', () => {
    for (const method of ['constant', 'mask', 'truncate', 'preserve_format'] as const) {
      const config = { constantValue: 'MASKED', truncateLength: 2 };
      expect(by(method, { unique: true, length: 20 }, config)).toEqual([
        { field: 'Passport__c', method, by: 'repeats', methods: ['nullify', 'fake'] },
      ]);
      expect(by(method, { externalId: true }, config)).toEqual([]);
    }
    for (const method of ['hash', 'fake', 'nullify', 'shuffle', 'redact'] as const) {
      expect(by(method, { unique: true })).toEqual([]);
    }
  });

  it('names a value longer than its field, a digest measured as the engine writes it', () => {
    const hashed = new AnonymizationEngine().applyRule('PP75W0001', {
      ...rule('hash', {}),
      config: { hashSalt: 'k'.repeat(64) },
    });
    const { length } = String(hashed);

    expect(by('hash', { length: length - 1 })).toMatchObject([{ by: 'too-long' }]);
    expect(by('hash', { length })).toEqual([]);
    expect(by('constant', { length: 5 }, { constantValue: 'MASKED' })).toMatchObject([
      { by: 'too-long' },
    ]);
    expect(by('constant', { length: 6 }, { constantValue: 'MASKED' })).toEqual([]);
  });

  it('names a rule that writes nothing over a field that is never empty', () => {
    expect(by('nullify', { required: true })).toMatchObject([{ by: 'required' }]);
    expect(by('constant', { required: true, unique: true })).toMatchObject([{ by: 'required' }]);
    expect(by('truncate', { required: true })).toMatchObject([{ by: 'required' }]);
    // A checkbox is unticked, and a date is given a plain one.
    expect(by('nullify', { type: 'boolean', required: true })).toEqual([]);
    expect(by('nullify', {})).toEqual([]);
    expect(valuesAhead([{ ...rule('nullify', {}), takes: undefined }])).toEqual([]);
  });

  it('is told to the object of a coverage that holds records', () => {
    const covered = (objectApiName: string, count: number | null): AnonymizeCoverageObject => ({
      objectApiName,
      count,
      backedUp: 0,
      truncated: false,
    });
    const objects = [covered('Contact', 3), covered('Lead', 0), covered('Case', null)];
    const rules = [rule('mask', { unique: true })];
    for (const name of ['Contact', 'Lead', 'Case', 'Account']) sayValuesAhead(objects, name, rules);
    sayValuesAhead([objects[0]], 'Case', rules);

    expect(objects.map((each) => each.otherValues?.length)).toEqual([1, undefined, 1]);
  });
});
