import { describe, expect, it } from 'vitest';
import { FakerFallback } from '../src/modules/seed/FakerFallback.js';
import { rulesFromDescribe } from './seedObjectRules.js';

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
