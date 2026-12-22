import { describe, expect, it } from 'vitest';
import { FakerFallback } from '../src/modules/seed/FakerFallback.js';
import { realDescribe } from '../src/test/realDescribes.js';
import { nothingToFill, optionalRules, rulesFromDescribe } from './seedObjectRules.js';

type Described = Parameters<typeof rulesFromDescribe>[0][number];

const field = (name: string, type: string, over: Partial<Described> = {}): Described => ({
  name,
  type,
  createable: true,
  nillable: true,
  ...over,
});

describe('rulesFromDescribe', () => {
  it('fills a field the org holds unique with a value no other record of the seed has', () => {
    const rules = rulesFromDescribe(
      [
        field('Name', 'string', { length: 80 }),
        field('Invoice_Number__c', 'string', { nillable: false, length: 20, unique: true }),
        field('Serial__c', 'double', { nillable: false, precision: 8, scale: 0, unique: true }),
      ],
      'Invoice__c',
    );
    const records = new FakerFallback().generate(rules, 100);

    expect(new Set(records.map((record) => record['Invoice_Number__c'])).size).toBe(100);
    expect(new Set(records.map((record) => record['Serial__c'])).size).toBe(100);
    expect(records.every((record) => Number(record['Serial__c']) <= 99_999_999)).toBe(true);
  });
});

/** An activity as a real org describes it: no field required, and the org's own defaults. */
function activity(object: 'Task' | 'Event'): Described[] {
  const values: Record<string, string[]> = {
    Subject: ['Call', 'Email'],
    Status: ['Not Started', 'Completed'],
    Priority: ['High', 'Normal'],
  };
  return Object.entries(realDescribe(object)?.fields ?? {}).map(([name, [type, ...flags]]) =>
    field(name, type, {
      createable: flags.includes('create'),
      nillable: type !== 'boolean' && name !== 'Status' && name !== 'Priority',
      defaultedOnCreate: type === 'boolean' || name === 'Status' || name === 'Priority',
      picklistValues: (values[name] ?? []).map((value) => ({ value, active: true })),
    }),
  );
}

describe('optionalRules', () => {
  const names = (rules: ReturnType<typeof optionalRules>): string[] =>
    rules.map((rule) => rule.fieldApiName);

  it('gives a task its subject and its day, and leaves its status to the org', () => {
    const fields = activity('Task');
    expect(rulesFromDescribe(fields, 'Task')).toEqual([]);

    const rules = optionalRules(fields, 'Task');
    expect(names(rules)).toEqual(['Subject', 'ActivityDate']);
    // The subjects the org suggests, not a sentence.
    expect(rules[0].config.picklistValues).toEqual(['Call', 'Email']);
  });

  it('gives an event its subject, its start and its length, which the org wants together', () => {
    const rules = optionalRules(activity('Event'), 'Event');
    expect(names(rules)).toEqual(['Subject', 'StartDateTime', 'DurationInMinutes']);
    for (const record of new FakerFallback().generate(rules.slice(1), 20)) {
      expect(Number.isNaN(Date.parse(String(record['StartDateTime'])))).toBe(false);
      expect(Number(record['DurationInMinutes'])).toBeGreaterThan(0);
    }
  });

  it('fills the first optional fields of an object the org numbers, and no more than five', () => {
    const own = [
      field('Id', 'id', { createable: false, nillable: false }),
      field('Name', 'string', { createable: false, nillable: false }),
      field('OwnerId', 'reference', { nillable: false, defaultedOnCreate: true }),
      field('CurrencyIsoCode', 'picklist', { defaultedOnCreate: true }),
      field('Legacy_Id__c', 'string', { externalId: true }),
      field('Serial__c', 'double', { unique: true }),
      field('Secret__c', 'encryptedstring'),
      field('Parent__c', 'reference'),
      field('Empty__c', 'picklist'),
      field('Amount__c', 'currency', { precision: 6, scale: 2 }),
      field('Active__c', 'boolean', { nillable: false, defaultedOnCreate: true }),
      field('Note__c', 'textarea', { length: 255 }),
      field('Due__c', 'date'),
      field('Seen__c', 'datetime'),
      field('Rate__c', 'percent', { precision: 5, scale: 2 }),
    ];
    expect(rulesFromDescribe(own, 'Ledger__c')).toEqual([]);
    expect(names(optionalRules(own, 'Ledger__c'))).toEqual([
      'Amount__c',
      'Active__c',
      'Note__c',
      'Due__c',
      'Seen__c',
    ]);
  });

  it('finds nothing in an object of lookups and files, and says the ways out', () => {
    const fields = [field('Parent__c', 'reference'), field('Body__c', 'base64')];
    expect(optionalRules(fields, 'Link__c')).toEqual([]);
    expect(nothingToFill(fields, 'Link__c')).toContain('--template-file');
    expect(nothingToFill(fields, 'Link__c')).toContain('--relation Link__c.<Lookup>=<Parent>');
  });

  it('fills nothing of an object that needs a parent, and names the relation that gives it one', () => {
    // Every record would be refused for want of it.
    const fields = [
      field('Order__c', 'reference', { nillable: false, referenceTo: ['Order'] }),
      field('Note__c', 'textarea', { length: 255 }),
    ];
    expect(optionalRules(fields, 'Line__c')).toEqual([]);
    expect(nothingToFill(fields, 'Line__c')).toBe(
      '--object Line__c: the org requires Order__c, which a seed fills from the records of ' +
        'another object. Add --relation Line__c.Order__c=Order, with --existing to take them ' +
        'from the org.',
    );
    const two = [...fields, field('Item__c', 'reference', { nillable: false })];
    expect(nothingToFill(two, 'Line__c')).toContain('the org requires Order__c and Item__c,');
    expect(nothingToFill(two, 'Line__c')).toContain('--template-file');
  });
});
