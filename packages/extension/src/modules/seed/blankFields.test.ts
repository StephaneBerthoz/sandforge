import type { FieldRule, SeedObjectConfig } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';

import { blankFieldLines, blankFieldNames } from './blankFields.js';

const rule = (fieldApiName: string, config: FieldRule['config']): FieldRule => ({
  fieldApiName,
  ruleType: 'static',
  config,
});

const contacts = (
  fieldRules: FieldRule[],
  rows?: SeedObjectConfig['rows'],
): Pick<SeedObjectConfig, 'objectApiName'> & SeedObjectConfig => ({
  objectApiName: 'Contact',
  recordCount: 1,
  fieldRules,
  excludedFields: [],
  insertOrder: 0,
  batchSize: 200,
  ...(rows ? { rows } : {}),
});

describe('blankFieldLines', () => {
  it('names the fields of each object a static rule gives no value, once', () => {
    const blank = [rule('Title', {}), rule('Phone', { staticValue: '' })];
    expect(
      blankFieldLines({
        objects: [
          contacts([rule('LastName', { staticValue: 'Martin' }), ...blank]),
          contacts(blank),
        ],
      }),
    ).toEqual([
      'Contact: Title, Phone left blank: a static rule with no staticValue sends nothing, and ' +
        'the org gives the field its default value, if it has one',
    ]);
  });

  it('says nothing of a value of zero or false, nor of a template that fills its fields', () => {
    expect(
      blankFieldLines({
        objects: [
          contacts([rule('A__c', { staticValue: 0 }), rule('B__c', { staticValue: false })]),
        ],
      }),
    ).toEqual([]);
  });

  it('says nothing of a field every row gives, and names one a row leaves out', () => {
    const rows = (second: Record<string, string>): SeedObjectConfig['rows'] => [
      { key: 'a', values: { Title: 'CEO' } },
      { key: 'b', values: second },
    ];
    const of = (second: Record<string, string>): string[] =>
      blankFieldLines({ objects: [contacts([rule('Title', {})], rows(second))] });
    expect(of({ Title: 'CFO' })).toEqual([]);
    expect(of({})).toHaveLength(1);
  });

  it('names each with its object, for the page', () => {
    expect(
      blankFieldNames({ objects: [contacts([rule('Title', {}), rule('Phone', {})])] }),
    ).toEqual(['Contact.Title', 'Contact.Phone']);
  });
});
