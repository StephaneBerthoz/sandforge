import { describe, expect, it } from 'vitest';

import { carriedInXml, empties, escapedInXml, soapFieldsOf, textInXml } from './soapValues.js';

describe('soapFieldsOf', () => {
  it('holds the fields by their name in lowercase, and none of a describe that is none', () => {
    const field = { name: 'Seen__c', type: 'datetime', updateable: false, label: 'Seen' };
    expect([...soapFieldsOf({ fields: [field] })]).toEqual([
      ['seen__c', { name: 'Seen__c', type: 'datetime', updateable: false }],
    ]);
    expect(soapFieldsOf(undefined).size).toBe(0);
    expect(soapFieldsOf({ fields: [{ name: 'x' }] }).size).toBe(0);
  });
});

describe('carriedInXml', () => {
  it('knows what a tag takes', () => {
    expect([null, undefined, '', 'a', 4, false].every(carriedInXml)).toBe(true);
    expect(['a\u0001', 'half \uD83D', { a: 1 }].some(carriedInXml)).toBe(false);
  });
});

describe('the text of a tag', () => {
  it('says which values empty a field', () => {
    expect([null, ''].every(empties)).toBe(true);
    expect([0, false, undefined].some(empties)).toBe(false);
  });

  it('escapes a text, and writes the offset of a date and time with its colon', () => {
    expect(escapedInXml('a & <b>\r\n')).toBe('a &amp; &lt;b&gt;&#13;\n');
    expect(textInXml('2026-01-31T10:00:00.000+0530', 'datetime')).toBe(
      '2026-01-31T10:00:00.000+05:30',
    );
    expect(textInXml('2026-01-31T10:00:00Z', 'datetime')).toBe('2026-01-31T10:00:00Z');
    expect(textInXml('2026-01-31T10:00:00.000+0530', 'string')).toBe(
      '2026-01-31T10:00:00.000+0530',
    );
    expect(textInXml(1e21, 'double')).toBe('1e+21');
  });
});
