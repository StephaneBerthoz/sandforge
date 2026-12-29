import { describe, expect, it } from 'vitest';
import { linkedPastCopies } from './sync-linked-copies.js';

describe('linkedPastCopies', () => {
  const copies = [
    { records: 2, runAt: '2026-10-14T08:00:00.000Z' },
    { records: 1, runAt: '2026-10-15T08:00:00.000Z' },
  ];

  it('gives the records linked to one the target held of its own', () => {
    expect(linkedPastCopies(5, copies)).toBe(2);
    expect(linkedPastCopies(3, copies)).toBe(0);
  });

  it('gives every record when no earlier run is known to have created what they are linked to', () => {
    expect(linkedPastCopies(4, undefined)).toBe(4);
    expect(linkedPastCopies(4, [])).toBe(4);
  });

  it('never goes below none', () => {
    expect(linkedPastCopies(1, copies)).toBe(0);
  });
});
