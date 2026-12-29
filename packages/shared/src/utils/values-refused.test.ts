import { describe, expect, it } from 'vitest';

import { idsNamed, valueRefusedOn } from './values-refused.js';

const id = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

describe('idsNamed', () => {
  it('names every Id of a few, and the first of many with how many more there are', () => {
    const twelve = Array.from({ length: 12 }, (_, n) => id(n));
    expect(idsNamed([id(1), id(2)])).toBe(`${id(1)}, ${id(2)}`);
    expect(idsNamed(twelve)).toBe(`${twelve.slice(0, 10).join(', ')} (+2)`);
    // The count says how many there are when the Ids kept are the first of them.
    expect(idsNamed([id(1)], 40)).toBe(`${id(1)} (+39)`);
    expect(idsNamed([], 3)).toBe('(+3)');
    expect(idsNamed([])).toBe('');
  });
});

describe('valueRefusedOn', () => {
  it('names the field and the records it was refused on', () => {
    const value = {
      objectApiName: 'Contact',
      field: 'Email',
      reason: 'INVALID_EMAIL_ADDRESS: <value>',
      count: 3,
      ids: [id(1), id(2)],
    };
    expect(valueRefusedOn(value)).toBe(`Contact.Email: ${id(1)}, ${id(2)} (+1)`);
  });
});
