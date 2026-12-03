import { describe, expect, it } from 'vitest';
import { yamlOf } from './yaml-text';

describe('yamlOf', () => {
  it('writes maps and lists in block style, two spaces a level, every text double-quoted', () => {
    expect(
      yamlOf({
        resources: {
          accounts: { kind: 'seed', seed: 11, objects: [{ object: 'Account', count: 3 }] },
        },
      }),
    ).toBe(
      [
        'resources:',
        '  accounts:',
        '    kind: "seed"',
        '    seed: 11',
        '    objects:',
        '      - object: "Account"',
        '        count: 3',
        '',
      ].join('\n'),
    );
  });

  it('writes an empty list and an empty map as such, a flag and nothing as YAML reads them', () => {
    expect(yamlOf({ none: [], empty: {}, on: true, gone: null, left: undefined })).toBe(
      'none: []\nempty: {}\non: true\ngone: null\n',
    );
  });

  it('quotes a key that is no word, and escapes what a YAML reader would not print', () => {
    expect(yamlOf({ 'a key': 'x', 'a-name': 'y', '-x': 'z' })).toBe(
      '"a key": "x"\na-name: "y"\n"-x": "z"\n',
    );
    const escaped = yamlOf({ text: String.fromCharCode(0x7f, 0x2028, 0xfeff) });
    expect(escaped).toBe('text: "\\u007f\\u2028\\ufeff"\n');
  });

  it('refuses a value no scalar holds rather than write it wrong', () => {
    expect(() => yamlOf({ at: Number.NaN })).toThrow(TypeError);
  });
});
