import { describe, expect, it } from 'vitest';

import type { SliceSummary } from '@sandforge/shared';
import { slicesReachedOf, slicesReachedWords, sliceStateWords } from './slicesReached.js';

const slice = (over: Partial<SliceSummary> = {}) => ({
  state: 'masked' as const,
  masked: 0,
  refused: 0,
  nothingToMask: 0,
  ...over,
});

const words = (...slices: Array<Partial<SliceSummary>>): string =>
  slicesReachedWords(slicesReachedOf(slices.map(slice)));

describe('slicesReachedWords', () => {
  it('says slices gone through, and no record masked, of a set whose every record the org refused', () => {
    expect(words({ refused: 100 }, { refused: 100 }, { refused: 50 })).toBe(
      '3 of 3 slice(s) gone through: 0 record(s) masked, 250 refused, still holding their values',
    );
  });

  it('counts what each slice masked, had nothing to mask of, and had put back since', () => {
    expect(
      words(
        { masked: 97, nothingToMask: 3 },
        { state: 'masking', masked: 40, putBack: 2 },
        { state: 'pending' },
      ),
    ).toBe(
      '1 of 3 slice(s) gone through: 137 record(s) masked, 3 with nothing to mask, ' +
        '2 put back since, holding their values again',
    );
  });

  it('says how many of those masked hold a value still, in a field the org takes no other in', () => {
    expect(words({ masked: 100, keepAValue: 1 }, { masked: 50, refused: 2 })).toBe(
      '2 of 2 slice(s) gone through: 150 record(s) masked, 1 of them but for a field, 2 refused, ' +
        'still holding their values',
    );
    expect(slicesReachedOf([slice({ masked: 100 })])).not.toHaveProperty('recordsKeepingAValue');
  });

  it('counts no record of a slice a restore wrote back as masked', () => {
    expect(words({ masked: 100 }, { state: 'restored', masked: 100 })).toBe(
      '2 of 2 slice(s) gone through: 100 record(s) masked',
    );
  });

  it('says the slices alone of a set whose records were not counted', () => {
    expect(slicesReachedWords({ done: 1, total: 3 })).toBe('1 of 3 slice(s) gone through');
  });
});

describe('sliceStateWords', () => {
  it('says a slice gone through where its state is masked, and every other state as it is', () => {
    expect(sliceStateWords('masked')).toBe('gone through');
    expect(sliceStateWords('restored')).toBe('restored');
  });
});
