import { describe, expect, it } from 'vitest';
import { UpsertsSent } from './callsWritingOver.js';
import type { UnansweredCall } from './unansweredCalls.js';

const SENT = '2026-11-08T10:00:01.000Z';
/** Once the org can no longer be running a call sent then. */
const AFTER = Date.parse(SENT) + 10 * 60_000;

const id = (n: number, checked = 'AAA'): string => `001${String(n).padStart(12, '0')}${checked}`;
const call = (rows: number, at = SENT) => ({ objectApiName: 'Account', rows, at });
/** A call no line answers, of the accounts it names as it goes. */
const named = (ids: string[], more: Partial<UnansweredCall> = {}): UnansweredCall => ({
  objectApiName: 'Account',
  ids,
  at: SENT,
  ...more,
});

describe('UpsertsSent', () => {
  const upserts = new UpsertsSent();
  upserts.sent('Account', SENT);

  it('gives the records a call went to once the org has ended it, every row of it on one named', () => {
    expect(upserts.allNamed(call(2), [named([id(1), id(2)])], AFTER)).toEqual([id(1), id(2)]);
  });

  it('keeps a call out while the org may still run it', () => {
    expect(upserts.allNamed(call(2), [named([id(1), id(2)])], AFTER - 1)).toBeUndefined();
  });

  it('keeps out a call with a row no record is named for, which it may have created', () => {
    expect(upserts.allNamed(call(3), [named([id(1), id(2)])], AFTER)).toBeUndefined();
    // One record named twice stands for one row.
    expect(upserts.allNamed(call(2), [named([id(1), id(1, 'BBB')])], AFTER)).toBeUndefined();
    expect(upserts.allNamed(call(1), [], AFTER)).toBeUndefined();
  });

  it('counts the records of that call alone', () => {
    const others = [
      named([id(2)], { objectApiName: 'Contact' }),
      named([id(3)], { at: '2026-11-08T10:00:00.000Z' }),
      named([id(4)], { job: '750000000000001AAA' }),
    ];
    expect(upserts.allNamed(call(2), [named([id(1)]), ...others], AFTER)).toBeUndefined();
  });

  it('adds up two calls that went in the same millisecond, and broke as one', () => {
    expect(upserts.allNamed(call(3), [named([id(1), id(2)]), named([id(3)])], AFTER)).toEqual([
      id(1),
      id(2),
      id(3),
    ]);
  });

  it('keeps out a call that is no upsert: an insert writes nothing over', () => {
    const inserted = '2026-11-08T09:59:00.000Z';
    expect(
      upserts.allNamed(call(1, inserted), [named([id(1)], { at: inserted })], AFTER),
    ).toBeUndefined();
  });
});
