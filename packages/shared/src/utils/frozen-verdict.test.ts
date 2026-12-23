import { describe, expect, it } from 'vitest';
import { checksNotMade } from './frozen-verdict.js';

describe('checksNotMade', () => {
  it('names the checks a verification did not make, whatever the others found', () => {
    expect(
      checksNotMade([{ name: 'counts' }, { name: 'load' }, { name: 'presence', notChecked: true }]),
    ).toEqual(['presence']);
  });

  it('names none of a verification that made them all, nor of one given before it was said', () => {
    expect(checksNotMade([{ name: 'counts' }, { name: 'presence' }])).toEqual([]);
    expect(checksNotMade([])).toEqual([]);
  });
});
