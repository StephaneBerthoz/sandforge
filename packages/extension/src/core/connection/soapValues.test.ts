import { describe, expect, it } from 'vitest';

import {
  asJsonWrites,
  carriedInXml,
  empties,
  escapedInXml,
  soapFieldsOf,
  textInXml,
} from './soapValues.js';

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

describe('asJsonWrites', () => {
  it('writes each value as JSON does, and leaves out what the client keeps for itself', () => {
    const row = {
      ...{ attributes: { type: 'Contact' }, type: 'Contact', Id: '1', Gone: undefined },
      ...{ At: new Date(0), None: Number.POSITIVE_INFINITY, Zero: Object(0) as unknown },
      ...{ Account: { Ext__c: 'a' }, Kept: '', Null: null, No: false },
    };
    expect(asJsonWrites(row)).toEqual({
      ...{ Id: '1', At: '1970-01-01T00:00:00.000Z', None: null, Zero: 0 },
      ...{ Account: { Ext__c: 'a' }, Kept: '', Null: null, No: false },
    });
  });
});

describe('carriedInXml', () => {
  it.each([
    ['boolean', [true, 'false'], ['yes', 'TRUE', 1]],
    ['int', [4, '-12'], [4.5, '1,000']],
    ['double', [4.5, '1e+21', '.5'], ['4,5', '12 €']],
    ['date', ['2026-01-31'], ['31/01/2026', '2026-01-31T00:00:00Z']],
    ['datetime', ['2026-01-31T10:00:00.000+0000', '2026-01-31T10:00:00Z'], ['2026-01-31', 'now']],
    ['time', ['10:00:00.000Z', '10:00:00'], ['10h']],
    ['string', ['31/01/2026', 4, true], ['a\u0001', { a: 1 }, 'half \uD83D']],
    [undefined, ['31/01/2026'], ['a\u0001']],
  ])('knows what a tag of a %s field takes', (type, taken, refused) => {
    expect([null, undefined, ' ', ...taken].map((value) => carriedInXml(value, type))).toEqual(
      [null, undefined, ' ', ...taken].map(() => true),
    );
    expect(refused.map((value) => carriedInXml(value, type))).toEqual(refused.map(() => false));
  });
});

describe('the text of a tag', () => {
  it('says which values empty a field', () => {
    expect([null, '', ' \r\n\t'].every(empties)).toBe(true);
    // A space the platform keeps, a number and a no hold something.
    expect(['\u00A0', 0, false, undefined].some(empties)).toBe(false);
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
