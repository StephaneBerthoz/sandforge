import { describe, expect, it } from 'vitest';

import {
  LOADED_AT,
  leavesACallAlone,
  loadedAtArgOf,
  loadPicked,
  ofLoad,
} from './frozenLoadAsked.js';

const LAST = '2026-10-01T10:00:02.500Z';
const KILLED = '2026-10-02T08:00:10.000Z';
const next = { loadedAt: LAST };
const forItsCall = { loadedAt: KILLED, forItsCall: true as const };

describe('loadedAtArgOf', () => {
  it('reads the date of a load, and nothing without the option', () => {
    expect(loadedAtArgOf(['remove', LOADED_AT, KILLED, '--sweep'])).toEqual({ loadedAt: KILLED });
    expect(loadedAtArgOf(['remove', '--sweep'])).toEqual({});
  });

  it('refuses one that is no date of a load, or given twice', () => {
    for (const args of [
      [LOADED_AT],
      [LOADED_AT, 'yesterday'],
      [LOADED_AT, '2026-10-02'],
      [LOADED_AT, '2026-13-45T99:00:00Z'],
    ]) {
      expect(loadedAtArgOf(args)).toEqual({ refusal: expect.stringContaining('takes the date') });
    }
    expect(loadedAtArgOf([LOADED_AT, LAST, LOADED_AT, KILLED])).toEqual({
      refusal: '--loaded-at is given once.',
    });
  });

  it('is named by the lines as it is read', () => {
    expect(loadedAtArgOf(ofLoad(KILLED).split(' '))).toEqual({ loadedAt: KILLED });
  });
});

describe('loadPicked', () => {
  it('is the load a removal takes next, or the one named by its date', () => {
    expect(loadPicked([next, forItsCall], undefined, 'TGT')).toEqual({ load: next });
    expect(loadPicked([next, forItsCall], KILLED, 'TGT')).toEqual({ load: forItsCall });
    expect(loadPicked([next, forItsCall], LAST, 'TGT')).toEqual({ load: next });
    expect(loadPicked([], undefined, 'TGT')).toEqual({ load: undefined });
  });

  it('refuses a date that names neither, with the loads it takes', () => {
    expect(loadPicked([next, forItsCall], '2026-01-01T00:00:00Z', 'TGT')).toEqual({
      refused: {
        code: 'LOAD_CHANGED',
        message:
          'no load of 2026-01-01T00:00:00Z into TGT is one a removal is of now: it is of the ' +
          `load of ${LAST}, or that of ${KILLED}. Nothing was deleted.`,
      },
    });
    expect(loadPicked([], KILLED, 'TGT')).toEqual({
      refused: expect.objectContaining({ message: expect.stringContaining('none is recorded') }),
    });
  });
});

describe('leavesACallAlone', () => {
  const inFlightCall = { objectApiName: 'Contact', rows: 3, at: KILLED, datable: true };
  const alone = { created: [], recorded: true, inFlightCall };

  it('is a load killed as its first call went, and no load that named a record or was taken back', () => {
    expect(leavesACallAlone(alone)).toBe(true);
    expect(leavesACallAlone({ ...alone, created: [{ objectApiName: 'Account', count: 1 }] })).toBe(
      false,
    );
    const removed = { removedAt: KILLED, deleted: 1, alreadyGone: 0, kept: 0, refused: 0 };
    expect(leavesACallAlone({ ...alone, removed })).toBe(false);
    expect(leavesACallAlone({ created: [], recorded: true })).toBe(false);
    expect(leavesACallAlone({ ...alone, recorded: false })).toBe(false);
  });
});
