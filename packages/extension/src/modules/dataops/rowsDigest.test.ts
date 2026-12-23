import { describe, expect, it } from 'vitest';

import { ROWS_DIGEST, RowsDigest } from './rowsDigest.js';

const idOf = (n: number): string => `003${String(n).padStart(12, '0')}`;
const digestOf = (ids: readonly string[]): string => {
  const digest = new RowsDigest();
  for (const id of ids) digest.add(id);
  return digest.toString();
};

describe('RowsDigest', () => {
  it('is the same for the same rows, whatever their order and the form of their Ids', () => {
    const ids = [1, 2, 3].map(idOf);

    expect(digestOf([...ids].reverse())).toBe(digestOf(ids));
    expect(digestOf(ids.map((id) => `${id}AAA`))).toBe(digestOf(ids));
  });

  it('differs for one row more, and for another in the place of one', () => {
    const held = digestOf([idOf(1), idOf(2)]);

    expect(digestOf([idOf(1), idOf(2), idOf(3)])).not.toBe(held);
    expect(digestOf([idOf(1), idOf(3)])).not.toBe(held);
  });

  it('is a count and a hash, which names no record', () => {
    const digest = digestOf(Array.from({ length: 500 }, (_, n) => idOf(n)));

    expect(digest).toMatch(ROWS_DIGEST);
    expect(digest.startsWith('500-')).toBe(true);
    expect(digestOf([])).toMatch(ROWS_DIGEST);
  });
});
