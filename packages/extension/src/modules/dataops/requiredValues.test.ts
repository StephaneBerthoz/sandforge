import { describe, expect, it } from 'vitest';

import { madeUpWhereRequired } from './requiredValues.js';

describe('madeUpWhereRequired', () => {
  it('makes up a value of the field’s type, one that is no one’s', () => {
    expect(madeUpWhereRequired('date', '1f0c9a2b')).toBe('1970-01-01');
    expect(madeUpWhereRequired('DateTime', '1f0c9a2b')).toBe('1970-01-01T00:00:00.000Z');
    expect(madeUpWhereRequired('double', '1f0c9a2b')).toBe(0);
    expect(madeUpWhereRequired('url', '1f0c9a2b')).toBe('https://example.invalid/1f0c9a2b');
    expect(madeUpWhereRequired('string', '1f0c9a2b')).toBe('fake_1f0c9a2b');
    expect(madeUpWhereRequired('textarea', '1f0c9a2b', 255)).toBe('fake_1f0c9a2b');
  });

  it('writes no text longer than its field, two records still apart in it', () => {
    expect(madeUpWhereRequired('string', '1f0c9a2b', 9)).toBe('1f0c9a2b');
    expect(madeUpWhereRequired('string', '1f0c9a2b', 3)).toBe('1f0');
    expect(madeUpWhereRequired('url', '1f0c9a2b', 24)).toBe('https://example.invalid');
  });

  it('makes up none where the org holds the value to its own list or checks what it is', () => {
    for (const type of [
      'picklist',
      'multipicklist',
      'reference',
      'email',
      'phone',
      'boolean',
      '',
    ]) {
      expect(madeUpWhereRequired(type, '1f0c9a2b'), type).toBeUndefined();
    }
  });
});
