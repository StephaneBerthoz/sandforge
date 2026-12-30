import { describe, expect, it } from 'vitest';

import { MASKING_STORES_NAMED, maskingStoresLine, maskingStoresParam } from './mcpMaskingStores.js';

describe('maskingStores, the folders a tool that gives values back takes', () => {
  it('gives each folder to the script with its flag, in order, and nothing when none is named', () => {
    expect(maskingStoresLine({ maskingStores: ['one', '/srv/two words'] })).toEqual([
      '--masking-store',
      'one',
      '--masking-store',
      '/srv/two words',
    ]);
    expect(maskingStoresLine({})).toEqual([]);
  });

  it('takes several folders, never a word the script would read as a flag, nor an empty list', () => {
    const param = maskingStoresParam();
    expect(param.parse(['one', 'two'])).toEqual(['one', 'two']);
    expect(param.parse(undefined)).toBeUndefined();
    for (const bad of [[], [''], ['--yes'], ['a\nb']]) {
      expect(param.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('says what of the tool it goes with, and stands for the flag the lines name', () => {
    expect(maskingStoresParam('with undo only: ').description).toMatch(
      /^with undo only: the folders/,
    );
    expect(Object.keys(MASKING_STORES_NAMED)).toEqual(['--masking-store']);
    expect(MASKING_STORES_NAMED['--masking-store']).toContain('maskingStores');
  });
});
