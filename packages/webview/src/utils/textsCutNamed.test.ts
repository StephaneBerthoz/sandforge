import { describe, expect, it } from 'vitest';
import { textsCutNamed } from './textsCutNamed';

describe('textsCutNamed', () => {
  it('lists each field with its records, and nothing when none was cut', () => {
    expect(textsCutNamed({ Case: { Subject: 1200, Notes__c: 1 }, Lead: { Company: 2 } })).toBe(
      'Case.Subject (1,200), Case.Notes__c (1), Lead.Company (2)',
    );
    expect(textsCutNamed({})).toBe('');
    expect(textsCutNamed(undefined)).toBe('');
  });
});
