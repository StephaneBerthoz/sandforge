import { describe, expect, it } from 'vitest';

import { NamesDrawnAhead } from './namesDrawnAhead.js';
import { MADE_UP_COMPANIES } from './SmartAnonymizer.js';

/** The `n`-th record of a run. */
const idOf = (n: number): string => `003xx${String(n).padStart(10, '0')}`;

describe('NamesDrawnAhead', () => {
  it('gives a record the name kept for it, and another run what it wrote', () => {
    const ahead = new NamesDrawnAhead(100);
    expect(ahead.of(idOf(1))).toBeUndefined();
    ahead.keep(idOf(1), { name: 42, before: 0 });
    ahead.keep(idOf(2), { name: 99, before: 3 });

    const next = new NamesDrawnAhead(100);
    expect(next.takeFrom(ahead.written())).toBe(true);

    for (const run of [ahead, next]) {
      expect(run.of(idOf(1))).toEqual({ name: 42, before: 0 });
      expect(run.of(idOf(2))).toEqual({ name: 99, before: 3 });
      expect(run.of(idOf(3))).toBeUndefined();
      expect(run.keyPast(true, 'the key')).toBeUndefined();
    }
  });

  it('keeps the company drawn with the name, and reads what was written before it did', () => {
    const ahead = new NamesDrawnAhead(100);
    ahead.keep(idOf(1), { name: 42, before: 3, company: 0 });
    const last = MADE_UP_COMPANIES.length - 1;
    ahead.keep(idOf(2), { name: 43, before: 70_000, company: last });
    ahead.keep(idOf(3), { name: 44, before: 5 });
    const next = new NamesDrawnAhead(100);
    expect(next.takeFrom(ahead.written())).toBe(true);

    for (const run of [ahead, next]) {
      expect(run.of(idOf(1))).toEqual({ name: 42, before: 3, company: 0 });
      expect(run.of(idOf(2))).toEqual({ name: 43, before: 4095, company: last });
      expect(run.of(idOf(3))).toEqual({ name: 44, before: 5 });
    }
  });

  it('picks those past its bound with one key, whoever asks, and the run that carries on with the same', () => {
    const ahead = new NamesDrawnAhead(2);
    ahead.keep(idOf(1), { name: 0, before: 0 });
    expect(ahead.keyPast(true, 'the key')).toBeUndefined();
    ahead.keep(idOf(2), { name: 1, before: 0 });
    // Full, and no one drawn ahead past it: a record is drawn as any other.
    expect(ahead.keyPast(false, 'the key')).toBeUndefined();

    const past = ahead.keyPast(true, 'the key');
    expect(past).toMatch(/^[0-9a-f]{64}$/);
    expect(past).not.toContain('the key');
    expect(ahead.keyPast(false, 'the key')).toBe(past);
    const next = new NamesDrawnAhead(2);
    next.takeFrom(ahead.written());
    expect(next.keyPast(false, 'another key')).toBe(past);
    expect(next.keyPast(true, 'another key')).toBe(past);
    next.clear();
    expect(next.keyPast(false, 'another key')).toBeUndefined();
    expect(next.of(idOf(1))).toBeUndefined();
  });

  it('writes nothing while it holds no one, and refuses what it did not write', () => {
    const none = new NamesDrawnAhead(2);
    expect(none.written()).toHaveLength(0);
    expect(none.takeFrom(Buffer.alloc(0))).toBe(true);

    const three = new NamesDrawnAhead(100);
    for (const n of [1, 2, 3]) three.keep(idOf(n), { name: n, before: 0 });
    const written = three.written();
    expect(written.length).toBeLessThanOrEqual(three.bytesMost);
    // Cut short, more names than there are, and a name past them.
    expect(none.takeFrom(written.subarray(0, -1))).toBe(false);
    expect(none.takeFrom(Buffer.alloc(16))).toBe(false);
    expect(none.takeFrom(written)).toBe(false);
    const past = new NamesDrawnAhead(100);
    past.keep(idOf(1), { name: 7, before: 0 });
    expect(none.takeFrom(past.written())).toBe(false);
    expect(none.of(idOf(1))).toBeUndefined();
  });
});
