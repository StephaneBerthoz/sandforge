import { describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import { ruleTypeLabel } from './ruleTypeLabel';

describe('ruleTypeLabel', () => {
  it('names a masking method in the reader’s language, and one it does not know as it came', () => {
    expect(ruleTypeLabel(i18n.t, 'preserve_format')).toBe('Preserve format');
    expect(ruleTypeLabel(i18n.t, 'rot13')).toBe('rot13');
  });
});
