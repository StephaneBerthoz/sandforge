import { describe, expect, it } from 'vitest';

import { changedAsItWroteLine, changedAsItWroteOf } from './journalChanges.js';

const IDS = ['003000000000001AAA', '500000000000002AAA'];

describe('the records someone changed as a clone wrote, in its journal', () => {
  it('are read from the line that keeps them', () => {
    expect(changedAsItWroteOf(changedAsItWroteLine(IDS))).toEqual(IDS);
  });

  it('are none of a line of another kind, cut short, or holding what is no id', () => {
    for (const line of [
      '["c","003000000000001AAA","003000000000002AAA","Contact"]',
      changedAsItWroteLine(IDS).slice(0, -4),
      '["changed",["not an id"]]',
      '["changed"]',
      '',
    ]) {
      expect(changedAsItWroteOf(line)).toBeUndefined();
    }
  });
});
