import { describe, expect, it, vi } from 'vitest';

import { windowOfEntry, windowOfThePart } from './partWindow.js';

/** A resume dated from what the part before it wrote four minutes earlier. */
const DATED = { first: '2026-10-01T09:55:00.000Z', last: '2026-10-01T10:05:00.000Z' };
const OWN = { first: '2026-10-01T09:59:10.000Z', last: '2026-10-01T10:04:58.000Z' };

describe('windowOfThePart', () => {
  it('counts a run that took up another from the first record it created itself, to the last write its summary says', () => {
    expect(windowOfThePart(DATED, 1, OWN)).toEqual({
      runStartedAt: new Date(OWN.first),
      runEndedAt: new Date(DATED.last),
      takenUp: true,
    });
  });

  it('keeps the window of a run that took up no other, whatever its journal says', () => {
    const kept = { runStartedAt: new Date(DATED.first), runEndedAt: new Date(DATED.last) };

    expect(windowOfThePart(DATED, 0, OWN)).toEqual(kept);
    expect(windowOfThePart(DATED, undefined, OWN)).toEqual(kept);
  });

  it('keeps the dates of the run where its journal dates nothing, or a write past its last', () => {
    const kept = {
      runStartedAt: new Date(DATED.first),
      runEndedAt: new Date(DATED.last),
      takenUp: true,
    };

    expect(windowOfThePart(DATED, 2, undefined)).toEqual(kept);
    expect(
      windowOfThePart(DATED, 2, {
        first: '2026-10-01T11:00:00.000Z',
        last: '2026-10-01T11:00:00.000Z',
      }),
    ).toEqual(kept);
  });

  it('never widens the window: a journal that dates the part from before says nothing of it', () => {
    const before = { first: '2026-10-01T09:00:00.000Z', last: DATED.last };

    expect(windowOfThePart(DATED, 1, before).runStartedAt).toEqual(new Date(DATED.first));
  });
});

describe('windowOfEntry', () => {
  const timestamp = '2026-12-29T10:30:00.000Z';

  it('asks the journal only of a run its entry does not date, or of one that took up another', async () => {
    const own = vi.fn(async () => OWN);
    const dated = { timestamp, writtenBetween: DATED };
    expect(await windowOfEntry(dated, own)).toEqual(windowOfThePart(DATED, undefined, undefined));
    expect(own).not.toHaveBeenCalled();

    expect(await windowOfEntry({ ...dated, journalId: 'run-1', journalPart: 1 }, own)).toEqual(
      windowOfThePart(DATED, 1, OWN),
    );
    expect(own).toHaveBeenCalledWith({ journalId: 'run-1', part: 1, scope: 'part' });
    expect(await windowOfEntry({ timestamp }, own)).toEqual(windowOfThePart(OWN, undefined, OWN));
    expect(own).toHaveBeenCalledTimes(2);
  });

  it('says when a run nothing dates was recorded', async () => {
    expect(await windowOfEntry({ timestamp, journalPart: 1 }, async () => undefined)).toEqual({
      runRecordedAt: new Date(timestamp),
    });
  });
});
