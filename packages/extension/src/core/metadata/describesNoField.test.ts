import { describe, expect, it } from 'vitest';
import { describesNoField, targetDescribesNoField } from './describesNoField.js';

describe('describesNoField', () => {
  it('names the object, the org and what to do', () => {
    expect(describesNoField('Contact', 'source org')).toBe(
      "The source org's describe of Contact names no field, so what its records hold cannot be " +
        'told and none of them is read. Give the user it is read as Read access to its fields, ' +
        'or leave it out.',
    );
    expect(describesNoField('Lead')).toContain("The org's describe of Lead names no field");
  });
});

describe('targetDescribesNoField', () => {
  it('names the object, what is not known of it and the access that tells it', () => {
    expect(targetDescribesNoField('Contact')).toBe(
      "The target org's describe of Contact names no field, so which of them it takes cannot be " +
        'told. Give the user the target is written as Edit access to its fields.',
    );
  });
});
