import { describe, expect, it } from 'vitest';
import { requiredFieldsUnmapped } from './required-fields.js';

const field = (name: string, needsValue = true) => ({ name, label: `${name} label`, needsValue });

describe('requiredFieldsUnmapped', () => {
  it('names the fields every new record needs that no column goes to, by label too', () => {
    const fields = [field('LastName'), field('CloseDate'), field('Title', false)];

    expect(requiredFieldsUnmapped(fields, new Set(['LastName', 'Title']))).toEqual([
      { field: 'CloseDate', label: 'CloseDate label' },
    ]);
    expect(requiredFieldsUnmapped(fields, new Set(['LastName', 'CloseDate']))).toEqual([]);
  });

  it('asks for no Name beside a LastName, which a person account’s is made of, and for no LastName beside a Name', () => {
    const fields = [field('Name'), field('LastName', false)];

    expect(requiredFieldsUnmapped(fields, new Set(['LastName']))).toEqual([]);
    expect(requiredFieldsUnmapped(fields, new Set(['Title']))).toEqual([
      { field: 'Name', label: 'Name label' },
    ]);
  });
});
