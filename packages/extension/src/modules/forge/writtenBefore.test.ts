import { describe, expect, it } from 'vitest';
import { isDoneBefore, wasWrittenBefore } from './writtenBefore.js';

const config = { writtenBefore: new Set(['003S00000000001AAA', '07kS00000000001AAA']) };

describe('the rows a retry reads again', () => {
  it('are done when the run before wrote them, and to write when it did not', () => {
    const [written, refused] = [{ Id: '003S00000000001AAA' }, { Id: '003S00000000002AAA' }];

    expect([written, refused, {}].map((row) => wasWrittenBefore(config, row))).toEqual([
      true,
      false,
      false,
    ]);
    expect([written, refused].map((row) => isDoneBefore(config, row))).toEqual([true, false]);
  });

  it('are not done with the relation of a contact with its own account, which may lack a field', () => {
    const relation = {
      Id: '07kS00000000001AAA',
      AccountId: '001S00000000001AAA',
      ContactId: '003S00000000001AAA',
    };

    expect(wasWrittenBefore(config, { ...relation, IsDirect: true })).toBe(true);
    expect(isDoneBefore(config, { ...relation, IsDirect: true })).toBe(false);
    expect(isDoneBefore(config, { ...relation, IsDirect: false })).toBe(true);
  });
});
