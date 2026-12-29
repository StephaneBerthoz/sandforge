import { describe, expect, it } from 'vitest';

import { MASKING_LINE, askedOfMasking, maskingAskedSchema, maskingLineOf } from './maskingLine.js';

describe('the line of a masking', () => {
  it('is the same whatever the order, the case and the repeats of its objects, and the spaces round its filter', () => {
    const line = maskingLineOf(['Contact', 'Lead'], "Name = 'A'");
    expect(line).toMatch(MASKING_LINE);
    expect(maskingLineOf(['lead', 'CONTACT', 'Lead'], "  Name = 'A' ")).toBe(line);
    expect(maskingLineOf(['Contact'], '  ')).toBe(maskingLineOf(['Contact']));
  });

  it('is another for another object, one more, or another filter', () => {
    const lines = [
      maskingLineOf(['Contact']),
      maskingLineOf(['Lead']),
      maskingLineOf(['Contact', 'Lead']),
      maskingLineOf(['Contact'], "Name = 'A'"),
      // The case of a value is the filter's own: the org may tell the two apart.
      maskingLineOf(['Contact'], "Name = 'a'"),
    ];
    expect(new Set(lines).size).toBe(lines.length);
  });
});

describe('what a masking was asked for', () => {
  it('holds the line of what it was planned over, and what its request named alone', () => {
    const named = askedOfMasking({ objects: ['Contact'], where: " Name = 'A' " }, ['Contact']);
    expect(named).toEqual({
      line: maskingLineOf(['Contact'], "Name = 'A'"),
      objects: ['Contact'],
      where: "Name = 'A'",
    });
    expect(maskingAskedSchema.parse(named)).toEqual(named);
    // The template's own objects, its request having named none.
    expect(askedOfMasking({ where: ' ' }, ['Contact', 'Lead'])).toEqual({
      line: maskingLineOf(['Contact', 'Lead']),
    });
  });

  it('is not read from an entry whose line is none', () => {
    expect(maskingAskedSchema.safeParse({ line: 'Contact' }).success).toBe(false);
  });
});
