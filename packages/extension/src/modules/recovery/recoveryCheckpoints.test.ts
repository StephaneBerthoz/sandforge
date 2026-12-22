import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  BEFORE_REFRESH_NAMES,
  TESTERS_START_NAMES,
  keptForNextRefresh,
  newestToReplay,
  testersStartOf,
  type RecoveryCheckpoint,
} from './recoveryCheckpoints.js';

/** The page's own words, in the languages it is written in. */
const LOCALES = resolve(__dirname, '../../../../webview/src/i18n/locales');

const taken = (day: string, over: Partial<RecoveryCheckpoint> = {}): RecoveryCheckpoint => ({
  takenAt: `${day}T12:00:00.000Z`,
  keptUntilDeleted: true,
  ...over,
});

describe('which checkpoint each step of the way back into service means', () => {
  it('knows the names the page gives its two checkpoints, in every language of the page', () => {
    const names = readdirSync(LOCALES)
      .filter((file) => file.endsWith('.json'))
      .map((file) => {
        const { recovery } = JSON.parse(readFileSync(resolve(LOCALES, file), 'utf8')) as {
          recovery: { names: { beforeRefresh: string; testersStart: string } };
        };
        return recovery.names;
      });
    expect(names.map(({ beforeRefresh }) => beforeRefresh).sort()).toEqual(
      [...BEFORE_REFRESH_NAMES].sort(),
    );
    expect(names.map(({ testersStart }) => testersStart).sort()).toEqual(
      [...TESTERS_START_NAMES].sort(),
    );
  });

  it('replays the newest a person took, else the newest a run took first', () => {
    const run = taken('2026-11-17', { beforeRun: true });
    const own = taken('2026-11-10');
    expect(newestToReplay([run, own])).toBe(own);
    expect(newestToReplay([run])).toBe(run);
    expect(newestToReplay([])).toBeUndefined();
  });

  it("takes the testers' start after the last step that wrote, else the first one taken", () => {
    const first = taken('2026-11-18');
    const second = taken('2026-11-20');
    const third = taken('2026-11-25');
    const newestFirst = [third, second, first];
    expect(testersStartOf(newestFirst, [undefined])).toBe(first);
    expect(testersStartOf(newestFirst, ['2026-11-19T00:00:00.000Z', undefined])).toBe(second);
    expect(testersStartOf(newestFirst, ['2026-12-01T00:00:00.000Z'])).toBe(first);
    expect(testersStartOf([taken('2026-11-18', { beforeRun: true })], [])).toBeUndefined();
  });

  it('never takes a checkpoint under the name of one step for the other', () => {
    const start = taken('2026-11-18', { name: "Testers' start" });
    const before = taken('2027-02-01', { name: 'avant le rafraîchissement ' });
    expect(testersStartOf([before], [])).toBeUndefined();
    expect(testersStartOf([before, start], ['2027-01-10T00:00:00.000Z'])).toBe(start);
    expect(keptForNextRefresh([start], undefined)).toBeUndefined();
    expect(keptForNextRefresh([before, start], start)).toBe(before);
  });

  it('keeps for the next refresh what a person took and keeps until deleted, whatever a run took since', () => {
    const start = taken('2026-11-18');
    const kept = taken('2027-02-01');
    const run = taken('2027-02-02', { keptUntilDeleted: false, beforeRun: true });
    expect(keptForNextRefresh([run, kept, start], start)).toBe(kept);
    expect(keptForNextRefresh([run, start], start)).toBeUndefined();
    expect(
      keptForNextRefresh([taken('2027-02-01', { keptUntilDeleted: false }), start], start),
    ).toBeUndefined();
  });
});
