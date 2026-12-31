import { describe, expect, it } from 'vitest';
import { encodedRead } from './encodedText.js';
import { headerPartsRead } from './headerParts.js';

describe('headerPartsRead', () => {
  it.each([
    [
      "filename*0*=UTF-8''Robert; filename*1*=%20Kesselring.pdf",
      "filename*0*=UTF-8''Robert%20Kesselring.pdf",
    ],
    [
      'name*0="Robert Kes";\r\n name*1="selring.pdf"; size=4',
      'name*0="Robert Kesselring.pdf"; size=4',
    ],
    ['Name*0=Rob; name*1=ert; name*2=.pdf', 'Name*0=Robert.pdf'],
  ])('reads the parts of a parameter as one: %s', (text, expected) => {
    expect(headerPartsRead(text)?.text).toBe(expected);
  });

  it.each([
    "filename*=UTF-8''Robert%20Kesselring.pdf",
    'name*0="Robert"; size=3',
    'name*0="Robert"; title*1="Kesselring"',
    'a*0 = 3; b*1 = 4',
    'no header',
  ])('reads nothing else otherwise: %s', (text) => {
    expect(headerPartsRead(text)).toBeUndefined();
  });

  it('writes what is changed over two parts in the first, and keeps the count of the parts', () => {
    const text = "x; filename*0*=UTF-8''Robert; filename*1*=%20Kesselring; filename*2*=.pdf";
    const { text: read, back } = encodedRead(text);
    const start = read.indexOf('Robert');
    const [change] = back([
      { start, end: start + 'Robert Kesselring'.length, replacement: 'Zoé Ashbury' },
    ]);
    expect(text.slice(0, change!.start) + change!.replacement + text.slice(change!.end)).toBe(
      "x; filename*0*=UTF-8''Zo%C3%A9%20Ashbury; filename*1*=; filename*2*=.pdf",
    );
  });
});
