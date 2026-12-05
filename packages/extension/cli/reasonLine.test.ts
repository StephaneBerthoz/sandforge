import { describe, expect, it } from 'vitest';
import { reasonLineOf as environmentReasonLineOf } from './env/kinds/common.js';
import { reasonLineOf, saysWhy } from './reasonLine.js';

describe('the line a command said why it stopped on', () => {
  it('is the last one that says something, past the closing words', () => {
    expect(reasonLineOf('reading…\r\nNo parent left.\nNothing was deleted.\n\n')).toBe(
      'No parent left.',
    );
    expect(reasonLineOf('\n \nNothing written.\n')).toBeUndefined();
  });

  it('tells a line that says why from a blank one or the closing words alone', () => {
    expect(saysWhy('  Missing --target.  ')).toBe(true);
    expect(saysWhy('   ')).toBe(false);
    expect(saysWhy('Nothing was written.')).toBe(false);
    expect(saysWhy('Nothing was written to DEV.')).toBe(true);
  });

  it('is the one the environment reads of the scripts it runs', () => {
    expect(environmentReasonLineOf).toBe(reasonLineOf);
  });
});
