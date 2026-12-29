import { describe, expect, it } from 'vitest';

import { formatNumber } from '../../utils/formatters';
import { fieldsCounted } from './fieldsCounted';

describe('fieldsCounted', () => {
  it('lists each field with how many of its values, written as the panel writes numbers', () => {
    expect(
      fieldsCounted([
        { field: 'EmailMessage.ValidatedFromAddress', values: 12_500 },
        { field: 'Case.Origin', values: 1 },
      ]),
    ).toBe(`EmailMessage.ValidatedFromAddress (${formatNumber(12_500)}), Case.Origin (1)`);
  });

  it('is empty with none', () => {
    expect(fieldsCounted()).toBe('');
    expect(fieldsCounted([])).toBe('');
  });
});
