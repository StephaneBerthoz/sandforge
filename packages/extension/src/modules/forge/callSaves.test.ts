import { describe, expect, it } from 'vitest';

import { ofSend, savesOf, savesTogether } from './callSaves.js';

const LAST = Date.parse('2026-10-20T10:08:00.000Z');
const FIRST = LAST - 480_000;
const BETWEEN = LAST - 240_000;

/** Records created `seconds` after the last send went. */
const at = (...seconds: number[]): Array<{ created: number }> =>
  seconds.map((second) => ({ created: LAST + second * 1_000 }));

describe('savesOf', () => {
  it('groups the records by the save that made them, two seconds wide at most, whatever their order', () => {
    expect(savesOf(at(60, 0, 1, 2, 3))).toEqual([at(0, 1, 2), at(3), at(60)]);
    expect(savesOf([])).toEqual([]);
  });
});

describe('savesTogether', () => {
  it('is the one group of a call, a record alone left out, and none when there are two', () => {
    expect(savesTogether(savesOf(at(0, 1, 60)))).toEqual([at(0, 1)]);
    expect(savesTogether(savesOf(at(0, 60)))).toEqual([]);
    expect(savesTogether(savesOf(at(0, 1, 60, 61)))).toBeUndefined();
  });

  it('is one group each time of a call that went twice, and none when one time has two', () => {
    const together = (...seconds: number[]) =>
      savesTogether(savesOf(at(...seconds)), [FIRST, LAST]);

    expect(together(-480, -480, 5, 5)).toEqual([at(-480, -480), at(5, 5)]);
    // Dated to the second, by clocks a little apart: the last one a second early.
    expect(together(-480, -480, -1, -1)).toEqual([at(-480, -480), at(-1, -1)]);
    expect(together(5, 5)).toEqual([at(5, 5)]);
    expect(together(-480, -480, -300, -300)).toBeUndefined();
    expect(together(60, 60, 300, 300)).toBeUndefined();
    expect(together(-480, -480, 5, 5, 60, 60)).toBeUndefined();
  });

  it('is one group at most for each send of a call that went more, those that created nothing passed over', () => {
    const together = (...seconds: number[]) =>
      savesTogether(savesOf(at(...seconds)), [FIRST, BETWEEN, LAST]);

    expect(together(-470, -470, -230, -230, 5, 5)).toEqual([
      ...[at(-470, -470), at(-230, -230), at(5, 5)],
    ]);
    // Killed in the third, which created nothing yet, or the second created nothing.
    expect(together(-470, -470, -230, -230)).toEqual([at(-470, -470), at(-230, -230)]);
    expect(together(-470, -470, 5, 5)).toEqual([at(-470, -470), at(5, 5)]);
    expect(together(-470, -470, -300, -300)).toBeUndefined();
    expect(together(-470, -470, -230, -230, -100, -100)).toBeUndefined();
    expect(together(-470, -470, -230, -230, 5, 5, 60, 60)).toBeUndefined();
  });

  it('gives a save dated a second past the next send to the one that made it', () => {
    // Two sends a second apart, each a save of its own, dated to the second.
    const sends = [LAST, LAST + 1_000, LAST + 60_000];
    const saves = savesOf(at(2, 2, 61, 61));
    expect(savesTogether(saves, sends)).toEqual([at(2, 2), at(61, 61)]);
    expect(savesTogether(savesOf(at(0, 0, 3, 3)), sends)).toEqual([at(0, 0), at(3, 3)]);
  });
});

describe('ofSend', () => {
  it('gives each save to the last send that went before it', () => {
    const sends = [FIRST, BETWEEN, LAST];
    const sendOf = (second: number): number[] =>
      sends.flatMap((_, nth) => (ofSend(at(second), sends, nth) ? [nth] : []));

    expect([-490, -481, -243, -242, -3, -2, 0, 30].map(sendOf)).toEqual([
      ...[[], [0], [0], [1], [1], [2], [2], [2]],
    ]);
  });
});
