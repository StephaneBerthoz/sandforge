import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir, uptime } from 'node:os';
import { join, resolve } from 'node:path';
import {
  UNCOUNTED_WINDOW_MINUTES,
  noteOrgsUnder,
  noteRunsAs,
  noteStorageBegun,
  noteStorageEnded,
  noteStorageSaid,
  noteStorageWritten,
  orgFileKey,
  othersNotedIn,
  runsGoingOn,
  runsNotedIn,
  storageWrittenDirOf,
  uncountedWritesOf,
  writtenOfCounts,
  type RecordBytesOf,
  type RunAim,
} from './storageWritten';

const ORG = '00D000000000001AAA';
const OTHER = '00D000000000002AAA';
const at = (minutes: number): Date => new Date(Date.UTC(2026, 10, 19, 9, 0) + minutes * 60_000);
/** 2 KB a record, as most take: 512 records a MB. */
const bytesOf: RecordBytesOf = (_object, rows) => rows * 2 * 1024;
const RECORDS_PER_MB = 512;

describe('what runs from this machine wrote to an org that its /limits has not counted yet', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-storage-written-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('takes off all a run wrote while /limits still says what it said before the run', () => {
    noteStorageSaid(ORG, 5, { dir, now: at(0) });
    noteStorageWritten(ORG, { Contact: 2 * RECORDS_PER_MB }, { dir, now: at(2) });

    expect(uncountedWritesOf(ORG, 5, bytesOf, { dir, now: at(3) })).toEqual({
      mb: 2,
      runs: 1,
      minutes: 1,
    });
  });

  it('keeps the notes it cannot read as it writes its file again without those that no longer count', () => {
    noteStorageSaid(ORG, 5, { dir, now: at(0) });
    const key = orgFileKey(ORG) ?? '';
    const [name = ''] = readdirSync(dir).filter((file) => file.includes(key));
    const file = join(dir, name);
    const unread = ['{"at":"2026-11-19T09:00:00.000Z","moved":12}', '{"at":"some day","saidMB":5}'];
    writeFileSync(file, `${readFileSync(file, 'utf8')}${unread.join('\n')}\n{"at":"2026-\n`);
    for (let n = 1; n <= 250; n++) noteStorageSaid(ORG, 5 + n / 1000, { dir, now: at(n / 60) });

    const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
    expect(lines.length).toBeLessThan(220);
    expect(lines.filter((line) => unread.includes(line))).toEqual(unread);
    expect(lines).not.toContain('{"at":"2026-');
  });

  it('takes off nothing once /limits has counted what the run wrote', () => {
    noteStorageSaid(ORG, 5, { dir, now: at(0) });
    noteStorageWritten(ORG, { Contact: 998 }, { dir, now: at(2) });

    expect(uncountedWritesOf(ORG, 3, bytesOf, { dir, now: at(6) })).toBeUndefined();
  });

  it('takes off what /limits has not counted yet of two runs, one counted and one not', () => {
    noteStorageSaid(ORG, 5, { dir, now: at(0) });
    noteStorageWritten(
      ORG,
      { Account: RECORDS_PER_MB, Contact: RECORDS_PER_MB },
      { dir, now: at(1) },
    );
    noteStorageSaid(ORG, 3, { dir, now: at(4) });
    noteStorageWritten(ORG, { Lead: RECORDS_PER_MB }, { dir, now: at(5) });

    // The run not counted alone, and since it ended: the line names what
    // is taken off, not the run counted before it.
    expect(uncountedWritesOf(ORG, 3, bytesOf, { dir, now: at(6) })).toEqual({
      mb: 1,
      runs: 1,
      minutes: 1,
    });
  });

  it('reads what was said in the same millisecond as a run ended as said before it, in the order noted', () => {
    noteStorageSaid(ORG, 5, { dir, now: at(1) });
    noteStorageWritten(ORG, { Contact: 2 * RECORDS_PER_MB }, { dir, now: at(1) });

    expect(uncountedWritesOf(ORG, 3, bytesOf, { dir, now: at(2) })).toBeUndefined();
    expect(uncountedWritesOf(ORG, 5, bytesOf, { dir, now: at(2) })?.mb).toBe(2);
  });

  it('counts a removal against what its run wrote', () => {
    noteStorageSaid(ORG, 5, { dir, now: at(0) });
    noteStorageWritten(ORG, { Contact: 2 * RECORDS_PER_MB }, { dir, now: at(1) });
    noteStorageWritten(ORG, { Contact: -2 * RECORDS_PER_MB }, { dir, now: at(3) });

    // Counted, then freed: back to what it said before the run.
    expect(uncountedWritesOf(ORG, 5, bytesOf, { dir, now: at(5) })).toBeUndefined();
  });

  describe('the runs of a real gate on a scratch org of 500 MB', () => {
    // Its `/limits` counted an insert 15 to 22 s after the run ended, a
    // removal 24 to 28 s after; a clone's gate reads them about 58 s after
    // it starts, a seed's dry run in about 6 s.
    const utc = (time: string): Date => new Date(`2026-11-19T${time}.000Z`);
    /** What the run wrote: 540 records, about 1.05 MB. */
    const RUN = { Account: 5, Contact: 479, Case: 11, Opportunity: 2, Task: 32, FeedItem: 11 };
    const REMOVED = Object.fromEntries(Object.entries(RUN).map(([object, n]) => [object, -n]));
    const RUN_MB = (540 * 2 * 1024) / (1024 * 1024);

    it('takes off what a run wrote after the removal of an earlier one, whose recount raised what the org says', () => {
      noteStorageSaid(ORG, 500, { dir, now: utc('14:01:20') });
      noteStorageWritten(ORG, RUN, { dir, now: utc('14:02:46') });
      noteStorageSaid(ORG, 499, { dir, now: utc('14:03:48') });
      noteStorageSaid(ORG, 499, { dir, now: utc('14:08:34') });
      // Removed, and counted: 499 back to 500.
      noteStorageWritten(ORG, REMOVED, { dir, now: utc('14:09:34') });
      noteStorageSaid(ORG, 500, { dir, now: utc('14:10:42') });
      // Run again: the seed's gate reads 500 fifteen seconds after it, not counted.
      noteStorageWritten(ORG, RUN, { dir, now: utc('14:13:39') });

      const uncounted = uncountedWritesOf(ORG, 500, bytesOf, { dir, now: utc('14:13:54') });
      expect(uncounted).toMatchObject({ runs: 1, minutes: 1 });
      expect(uncounted?.mb).toBeCloseTo(RUN_MB, 6);
      // Counted at 14:14:01: 499, nothing more taken off.
      noteStorageSaid(ORG, 500, { dir, now: utc('14:13:54') });
      expect(uncountedWritesOf(ORG, 499, bytesOf, { dir, now: utc('14:15:02') })).toBeUndefined();
    });

    it('holds a run counted once what the org says has dropped by what it wrote, to the MB it says it in', () => {
      noteStorageSaid(ORG, 500, { dir, now: utc('14:01:20') });
      noteStorageWritten(ORG, RUN, { dir, now: utc('14:02:46') });

      // Three seconds after: not counted, all of it taken off.
      expect(uncountedWritesOf(ORG, 500, bytesOf, { dir, now: utc('14:02:49') })?.mb).toBeCloseTo(
        RUN_MB,
        6,
      );
      // 500 to 499 for 1.05 MB written: counted, nothing of it left to say.
      for (const time of ['14:03:48', '14:05:21', '14:08:34']) {
        expect(uncountedWritesOf(ORG, 499, bytesOf, { dir, now: utc(time) })).toBeUndefined();
      }
    });

    it('takes nothing off once a removal is noted and not yet counted, never more room than the org says', () => {
      noteStorageSaid(ORG, 500, { dir, now: utc('14:20:00') });
      noteStorageWritten(ORG, RUN, { dir, now: utc('14:21:10') });
      noteStorageSaid(ORG, 499, { dir, now: utc('14:28:00') });
      noteStorageWritten(ORG, REMOVED, { dir, now: utc('14:29:34') });

      expect(uncountedWritesOf(ORG, 499, bytesOf, { dir, now: utc('14:29:49') })).toBeUndefined();
      expect(uncountedWritesOf(ORG, 500, bytesOf, { dir, now: utc('14:30:10') })).toBeUndefined();
    });

    it('names the run written after a run and its removal, no gate between them, as the one it takes off', () => {
      // Run for real: A, its removal and A2 within three minutes, nothing
      // said between them, the org still at 500 as the seed's gate read it.
      // It took off 1.06 MB, rightly, but said "what 2 runs … in the last 3
      // minute(s)": A and its removal cancel each other.
      noteStorageSaid(ORG, 500, { dir, now: utc('15:21:00') });
      noteStorageWritten(ORG, RUN, { dir, now: utc('15:22:51') });
      noteStorageWritten(ORG, REMOVED, { dir, now: utc('15:23:50') });
      noteStorageWritten(ORG, RUN, { dir, now: utc('15:25:20') });

      const uncounted = uncountedWritesOf(ORG, 500, bytesOf, { dir, now: utc('15:25:39') });
      expect(uncounted).toMatchObject({ runs: 1, minutes: 1 });
      expect(uncounted?.mb).toBeCloseTo(RUN_MB, 6);
    });
  });

  describe('a run its gate let through, still writing', () => {
    /** The run's process, gone or not, as the gate that reads its note asks. */
    const alive = (running: boolean) => () => running;

    it('takes off what a run let through is to write while it writes, and what it wrote once it ends', () => {
      noteStorageSaid(ORG, 5, { dir, now: at(0) });
      noteStorageBegun(ORG, 'run-a', 2, { dir, now: at(0) });

      // A second run's gate, a minute into the first: nothing ended, nothing counted.
      expect(uncountedWritesOf(ORG, 5, bytesOf, { dir, now: at(1), alive: alive(true) })).toEqual({
        mb: 2,
        runs: 1,
        minutes: 1,
        writing: 1,
      });
      noteStorageWritten(ORG, { Contact: 2 * RECORDS_PER_MB }, { dir, now: at(3), run: 'run-a' });
      expect(uncountedWritesOf(ORG, 5, bytesOf, { dir, now: at(4), alive: alive(true) })).toEqual({
        mb: 2,
        runs: 1,
        minutes: 1,
      });
    });

    it('takes off what the org has not counted of a run still writing, its part counted since it began left out', () => {
      noteStorageSaid(ORG, 500, { dir, now: at(0) });
      noteStorageBegun(ORG, 'run-a', 30, { dir, now: at(0) });

      // 20 of its 30 MB written and counted: 480 left, 10 MB still to come.
      expect(uncountedWritesOf(ORG, 480, bytesOf, { dir, now: at(4), alive: alive(true) })).toEqual(
        { mb: 10, runs: 1, minutes: 4, writing: 1 },
      );
    });

    it('takes off both runs when two write at once, one ended and one still writing', () => {
      noteStorageSaid(ORG, 50, { dir, now: at(0) });
      noteStorageBegun(ORG, 'run-a', 10, { dir, now: at(0) });
      noteStorageSaid(ORG, 50, { dir, now: at(1) });
      noteStorageBegun(ORG, 'run-b', 4, { dir, now: at(1) });
      noteStorageWritten(ORG, { Contact: 4 * RECORDS_PER_MB }, { dir, now: at(2), run: 'run-b' });

      expect(uncountedWritesOf(ORG, 50, bytesOf, { dir, now: at(3), alive: alive(true) })).toEqual({
        mb: 14,
        runs: 2,
        minutes: 3,
        writing: 1,
      });
    });

    it('counts, past the window, a run still writing against the runs that ended since it began', () => {
      // A run of the whole org writes for an hour; a seed into the same org
      // ended twenty minutes in, counted since.
      noteStorageSaid(ORG, 500, { dir, now: at(0) });
      noteStorageBegun(ORG, 'run-a', 100, { dir, now: at(0) });
      noteStorageWritten(ORG, { Contact: 5 * RECORDS_PER_MB }, { dir, now: at(20) });

      // 500 → 435: the seed's 5 MB and 60 of the clone's.
      expect(
        uncountedWritesOf(ORG, 435, bytesOf, { dir, now: at(45), alive: alive(true) }),
      ).toEqual({ mb: 40, runs: 1, minutes: 45, writing: 1 });
    });

    it('credits a run still writing with nothing the org counted before it began', () => {
      // Run for real on a scratch org of 500 MB, which says its storage to
      // the MB: two seeds A and B, then A2 and B2, then A3 alone. The drop to
      // 499 came before A3 began, and its question said 0.08 MB of the
      // 0.39 MB it was let through to write: the remnant of A and B under the
      // MB, counted with B2 and A2, was credited to A3.
      const utc = (time: string): Date => new Date(`2026-11-20T${time}Z`);
      const said = (time: string, mb: number) => noteStorageSaid(ORG, mb, { dir, now: utc(time) });
      const begun = (time: string, run: string, accounts: number) =>
        noteStorageBegun(ORG, run, (accounts * 2) / 1024, { dir, now: utc(time) });
      const ended = (time: string, run: string, accounts: number) =>
        noteStorageWritten(ORG, { Account: accounts }, { dir, now: utc(time), run });
      said('14:46:34.105', 500);
      said('14:49:47.409', 500);
      begun('14:49:47.421', 'a', 200);
      said('14:50:03.191', 500);
      said('14:50:24.599', 500);
      begun('14:50:24.612', 'b', 150);
      ended('14:50:36.366', 'b', 150);
      ended('14:50:52.996', 'a', 200);
      said('14:52:23.888', 500);
      said('14:53:20.070', 500);
      said('15:01:16.166', 500);
      begun('15:01:16.178', 'a2', 200);
      said('15:01:33.079', 500);
      said('15:01:48.748', 500);
      begun('15:01:48.758', 'b2', 150);
      ended('15:01:59.519', 'b2', 150);
      said('15:02:06.029', 499);
      ended('15:02:22.243', 'a2', 200);
      said('15:03:19.452', 499);
      begun('15:03:19.463', 'a3', 200);

      // 499 since A3's gate: nothing of it counted, all of it taken off.
      const asked = uncountedWritesOf(ORG, 499, bytesOf, {
        dir,
        now: utc('15:03:32.247'),
        alive: alive(true),
      });
      expect(asked).toMatchObject({ runs: 1, minutes: 1, writing: 1 });
      expect(asked?.mb).toBeCloseTo(200 / 512, 6);
      // Ended, and 499 still: what the 1 MB less counted came to, nothing left.
      ended('15:04:25.624', 'a3', 200);
      expect(
        uncountedWritesOf(ORG, 499, bytesOf, { dir, now: utc('15:04:43.805'), alive: alive(true) }),
      ).toBeUndefined();
    });

    it('credits a run still writing with what the org counted since it began, less what runs that ended since wrote', () => {
      noteStorageSaid(ORG, 500, { dir, now: at(0) });
      noteStorageBegun(ORG, 'run-a', 30, { dir, now: at(0) });
      noteStorageSaid(ORG, 500, { dir, now: at(1) });
      noteStorageBegun(ORG, 'run-b', 4, { dir, now: at(1) });
      noteStorageWritten(ORG, { Contact: 4 * RECORDS_PER_MB }, { dir, now: at(2), run: 'run-b' });

      // 10 MB less said: B's 4 and 6 of A's 30, 24 still to come.
      expect(uncountedWritesOf(ORG, 490, bytesOf, { dir, now: at(3), alive: alive(true) })).toEqual(
        { mb: 24, runs: 1, minutes: 3, writing: 1 },
      );
    });

    it('holds a run that ended past the window as counted, however little the org has dropped since', () => {
      noteStorageSaid(ORG, 500, { dir, now: at(0) });
      noteStorageBegun(ORG, 'run-a', 100, { dir, now: at(0) });
      noteStorageWritten(ORG, { Contact: 5 * RECORDS_PER_MB }, { dir, now: at(20) });

      // 2 MB less said, past the window of the seed's end: the seed is not
      // named again, and the clone still writing is taken off whole.
      expect(
        uncountedWritesOf(ORG, 498, bytesOf, { dir, now: at(45), alive: alive(true) }),
      ).toEqual({ mb: 100, runs: 1, minutes: 45, writing: 1 });
    });

    it('takes nothing off for a run that ended having written nothing', () => {
      noteStorageSaid(ORG, 5, { dir, now: at(0) });
      noteStorageBegun(ORG, 'run-a', 2, { dir, now: at(0) });
      noteStorageWritten(ORG, {}, { dir, now: at(1), run: 'run-a' });

      expect(
        uncountedWritesOf(ORG, 5, bytesOf, { dir, now: at(2), alive: alive(true) }),
      ).toBeUndefined();
    });

    it('takes nothing off for a run whose process is gone without saying it ended', () => {
      noteStorageSaid(ORG, 5, { dir, now: at(0) });
      noteStorageBegun(ORG, 'run-a', 2, { dir, now: at(0) });

      expect(
        uncountedWritesOf(ORG, 5, bytesOf, { dir, now: at(1), alive: alive(false) }),
      ).toBeUndefined();
    });

    it('reads its own process as running, and one no process answers as gone', () => {
      noteStorageSaid(ORG, 5, { dir, now: at(0) });
      noteStorageBegun(ORG, 'run-a', 2, { dir, now: at(0) });

      expect(uncountedWritesOf(ORG, 5, bytesOf, { dir, now: at(1) })?.writing).toBe(1);
      const file = join(dir, `${ORG.slice(0, 15)}.ndjson`);
      const lines = readFileSync(file, 'utf8').replace(`"pid":${process.pid}`, '"pid":2147483646');
      writeFileSync(file, lines);
      expect(uncountedWritesOf(ORG, 5, bytesOf, { dir, now: at(1) })).toBeUndefined();
    });

    it('keeps what a run still writing began with once its file is rewritten as it grows', () => {
      noteStorageSaid(ORG, 500, { dir, now: at(0) });
      noteStorageBegun(ORG, 'run-a', 30, { dir, now: at(0) });
      for (let n = 1; n <= 300; n++) noteStorageSaid(ORG, 500, { dir, now: at(n / 10) });

      expect(
        uncountedWritesOf(ORG, 500, bytesOf, { dir, now: at(31), alive: alive(true) }),
      ).toMatchObject({ mb: 30, writing: 1 });
    });

    it('takes a run whose end was never noted, once whatever ran it is over, for having written what it was let through', () => {
      // A run of the panel whose end its path never noted stayed "still
      // writing" for a day: its process, the window's, ran on.
      noteStorageSaid(ORG, 5, { dir, now: at(0) });
      noteStorageBegun(ORG, 'run-a', 2, { dir, now: at(0) });
      noteStorageEnded(ORG, 'run-a', { dir, now: at(3) });

      expect(uncountedWritesOf(ORG, 5, bytesOf, { dir, now: at(4), alive: alive(true) })).toEqual({
        mb: 2,
        runs: 1,
        minutes: 1,
      });
      // Gone with the window, as any run that ended is, and once the org counted it.
      expect(
        uncountedWritesOf(ORG, 5, bytesOf, { dir, now: at(14), alive: alive(true) }),
      ).toBeUndefined();
      expect(
        uncountedWritesOf(ORG, 3, bytesOf, { dir, now: at(4), alive: alive(true) }),
      ).toBeUndefined();
    });

    it('reads a run by its own end once it notes it after the end noted for it', () => {
      noteStorageSaid(ORG, 5, { dir, now: at(0) });
      noteStorageBegun(ORG, 'run-a', 2, { dir, now: at(0) });
      noteStorageEnded(ORG, 'run-a', { dir, now: at(3) });
      noteStorageWritten(ORG, { Contact: RECORDS_PER_MB }, { dir, now: at(4), run: 'run-a' });

      expect(uncountedWritesOf(ORG, 5, bytesOf, { dir, now: at(5), alive: alive(true) })).toEqual({
        mb: 1,
        runs: 1,
        minutes: 1,
      });
    });

    it('notes no end for a run that noted its own, nor for one never begun', () => {
      noteStorageSaid(ORG, 5, { dir, now: at(0) });
      noteStorageBegun(ORG, 'run-a', 2, { dir, now: at(0) });
      noteStorageWritten(ORG, {}, { dir, now: at(1), run: 'run-a' });
      const file = join(dir, `${ORG.slice(0, 15)}.ndjson`);
      const before = readFileSync(file, 'utf8');

      noteStorageEnded(ORG, 'run-a', { dir, now: at(2) });
      noteStorageEnded(ORG, 'run-never-begun', { dir, now: at(2) });

      expect(readFileSync(file, 'utf8')).toBe(before);
    });

    it('weighs what a run wrote as its gate weighed each record of it, a person account at 4 KB', () => {
      // Run for real: a sync's gate let it through for 0.365 MB, 117
      // accounts of which 70 person accounts; ended, it was taken off as 117
      // accounts at 2 KB, 0.23 MB, and the next gate read 0.137 MB of room
      // the sync had taken.
      const accounts = (47 * 2 + 70 * 4) * 1024;
      noteStorageSaid(ORG, 500, { dir, now: at(0) });
      noteStorageBegun(ORG, 'run-s', accounts / (1024 * 1024), {
        dir,
        now: at(0),
        rowBytes: { Account: accounts / 117 },
      });
      noteStorageWritten(ORG, { Account: 117 }, { dir, now: at(2), run: 'run-s' });

      const ended = uncountedWritesOf(ORG, 500, bytesOf, { dir, now: at(3), alive: alive(true) });
      expect(ended).toMatchObject({ runs: 1, minutes: 1 });
      expect(ended?.mb).toBeCloseTo(accounts / (1024 * 1024), 9);
      // Its removal, which no gate let through, is weighed by the sizes of the gate that asks.
      noteStorageWritten(ORG, { Account: -117 }, { dir, now: at(4), run: 'run-s-removal' });
      expect(
        uncountedWritesOf(ORG, 500, bytesOf, { dir, now: at(5), alive: alive(true) })?.mb,
      ).toBeCloseTo((accounts - 117 * 2 * 1024) / (1024 * 1024), 9);
    });

    it("weighs by the sizes of the gate that asks an object its run's gate did not weigh", () => {
      noteStorageSaid(ORG, 500, { dir, now: at(0) });
      noteStorageBegun(ORG, 'run-s', 1, { dir, now: at(0), rowBytes: { Account: 4096 } });
      noteStorageWritten(ORG, { Contact: RECORDS_PER_MB }, { dir, now: at(1), run: 'run-s' });

      expect(uncountedWritesOf(ORG, 500, bytesOf, { dir, now: at(2), alive: alive(true) })).toEqual(
        { mb: 1, runs: 1, minutes: 1 },
      );
    });

    it('keeps no note of what a run began with nothing to write', () => {
      noteStorageBegun(ORG, 'run-a', 0, { dir, now: at(0) });

      expect(() => readFileSync(join(dir, `${ORG.slice(0, 15)}.ndjson`), 'utf8')).toThrow();
    });
  });

  describe('told what a run does, for the sweep of another run', () => {
    it('says it from when it began to when it ended, or up to now while no end is noted, and which side ran it', () => {
      noteStorageBegun(ORG, 'run-r', 0, { dir, now: at(0), action: 'backup_restore' });
      const load = { action: 'frozen_load', sas: 'sha256:1', keptAs: 'mapping-1' };
      noteRunsAs('extension');
      try {
        noteStorageBegun(ORG, 'run-l', 2, { dir, now: at(1), ...load });
      } finally {
        noteRunsAs('terminal');
      }
      // Noted for the gates alone, as nothing says what it does.
      noteStorageBegun(ORG, 'run-s', 2, { dir, now: at(1) });

      const time = (minutes: number): number => at(minutes).getTime();
      const restored = {
        id: 'run-r',
        action: 'backup_restore',
        side: 'terminal',
        from: time(0),
      };
      // Known by the id it keeps what it writes under, when it gives one.
      const loaded = {
        id: 'mapping-1',
        action: 'frozen_load',
        sas: 'sha256:1',
        side: 'extension',
        from: time(1),
      };
      // What a refusal names each by: no more than a day, their process running.
      const unended = (action: string, begun: number) => ({
        action,
        begunAt: at(begun).toISOString(),
        countedTo: at(begun + 24 * 60).toISOString(),
      });
      expect(runsNotedIn(ORG.slice(0, 15), { dir, now: at(5) })).toEqual([
        { ...restored, to: time(5), unended: unended('backup_restore', 0) },
        { ...loaded, to: time(5), unended: unended('frozen_load', 1) },
      ]);
      expect(runsNotedIn(OTHER, { dir, now: at(5) })).toEqual([]);

      noteStorageWritten(ORG, {}, { dir, now: at(6), run: 'run-r' });
      noteStorageEnded(ORG, 'run-l', { dir, now: at(8) });
      expect(runsNotedIn(ORG, { dir, now: at(90) })).toEqual([
        { ...restored, to: time(6), ended: true },
        { ...loaded, to: time(8), ended: true },
      ]);
    });

    it('takes one with no end whose process still answers for having written no more than a day', () => {
      const day = 24 * 60;
      noteStorageBegun(ORG, 'run-r', 0, { dir, now: at(0), action: 'backup_restore' });

      expect(runsNotedIn(ORG, { dir, now: at(3 * day) })).toEqual([
        {
          id: 'run-r',
          action: 'backup_restore',
          side: 'terminal',
          from: at(0).getTime(),
          to: at(day).getTime(),
          unended: {
            action: 'backup_restore',
            begunAt: at(0).toISOString(),
            countedTo: at(day).toISOString(),
          },
        },
      ]);
    });

    describe('one killed before its end', () => {
      const RESTORE = { action: 'backup_restore' };
      const gone = (): boolean => false;
      /** Up to when the restore counts, in minutes, and whether it is said stopped. */
      const countedAt = (minutes: number, options = {}): [number, boolean] => {
        const [run] = runsNotedIn(ORG, { dir, now: at(minutes), alive: gone, ...options });
        return [((run?.to ?? NaN) - at(0).getTime()) / 60_000, run?.unended?.stopped === true];
      };

      it('counts up to when a run first saw it gone, whatever looks next', () => {
        noteStorageBegun(ORG, 'run-r', 0, { dir, now: at(21), ...RESTORE });
        // Half an hour on, the gate of a load reads the org, and the load begins.
        noteStorageSaid(ORG, 100, { dir, now: at(55), alive: gone });
        noteStorageBegun(ORG, 'run-l', 1, { dir, now: at(56), alive: gone, action: 'frozen_load' });

        // Two minutes short of it: past what a sweep gives the clocks.
        expect(countedAt(58)).toEqual([53, true]);
        expect(countedAt(600)).toEqual([53, true]);
        // Its process id given to another process since.
        expect(countedAt(600, { alive: () => true })).toEqual([53, true]);
      });

      it('keeps when it was first read gone, where no run looked before', () => {
        noteStorageBegun(ORG, 'run-r', 0, { dir, now: at(21), ...RESTORE });

        expect(countedAt(58)).toEqual([56, true]);
        expect(countedAt(600)).toEqual([56, true]);
        expect(runsNotedIn(ORG, { dir, now: at(600), alive: gone })[0]?.unended).toEqual({
          action: 'backup_restore',
          begunAt: at(21).toISOString(),
          countedTo: at(56).toISOString(),
          stopped: true,
        });
      });

      it('counts past the last note made while it ran, for as long as the org may go on with its last call', () => {
        noteStorageBegun(ORG, 'run-r', 0, { dir, now: at(0), ...RESTORE });
        noteStorageSaid(ORG, 100, { dir, now: at(20) });

        expect(countedAt(21)).toEqual([21, true]);
        expect(countedAt(60)).toEqual([30, true]);
      });

      it('counts again once it is taken up, and to its end once it says it', () => {
        noteStorageBegun(ORG, 'run-r', 0, { dir, now: at(0), ...RESTORE });
        expect(countedAt(60)).toEqual([58, true]);

        noteStorageBegun(ORG, 'run-r', 0, { dir, now: at(90), ...RESTORE });
        expect(countedAt(95, { alive: () => true })).toEqual([95, false]);

        noteStorageWritten(ORG, {}, { dir, now: at(100), run: 'run-r' });
        expect(countedAt(200)).toEqual([100, false]);
      });

      describe('and that a later one finished', () => {
        const REWIND = { action: 'checkpoint_rewind' };
        /** What is said of the one killed at the minute 0, looked at ten minutes on. */
        const killed = () =>
          runsNotedIn(ORG, { dir, now: at(10), alive: gone }).find(({ id }) => id === 'rw-1')
            ?.unended;
        const begins = (aim: RunAim): void =>
          noteStorageBegun(ORG, 'rw-1', 0, { dir, now: at(0), aim, ...REWIND });
        const ends = (minutes: number, run: string, reached?: RunAim): void =>
          noteStorageWritten(ORG, {}, { dir, now: at(minutes), run, ...(reached && { reached }) });

        it('is told with when that one ended, and counts up to as late as before', () => {
          begins({ id: 'cp-1' });
          noteStorageBegun(ORG, 'rw-2', 0, { dir, now: at(1), aim: { id: 'cp-1' }, ...REWIND });
          const before = killed();
          expect(before).toMatchObject({ stopped: true });
          expect(before).not.toHaveProperty('finishedAt');

          ends(2, 'rw-2', { id: 'cp-1' });

          expect(killed()).toEqual({ ...before, finishedAt: at(2).toISOString() });
        });

        it('is told so of one that found nothing left to write, which no storage gate counts', () => {
          begins({ id: 'cp-1' });
          noteStorageSaid(ORG, 5, { dir, now: at(1) });
          ends(2, 'rw-2', { id: 'cp-1' });

          expect(killed()).toMatchObject({ finishedAt: at(2).toISOString() });
          noteStorageWritten(ORG, { Contact: 2 * RECORDS_PER_MB }, { dir, now: at(3) });
          expect(uncountedWritesOf(ORG, 5, bytesOf, { dir, now: at(4), alive: gone })).toEqual({
            mb: 2,
            runs: 1,
            minutes: 1,
          });
        });

        it.each([
          ['ended before it began', -1, { id: 'cp-1' }],
          ['went to another checkpoint', 2, { id: 'cp-2' }],
          ['took fewer of its objects', 2, { id: 'cp-1', objects: ['Account'] }],
          ['did not get there', 2, undefined],
        ])('is not told so of one that %s', (_why, minutes, reached) => {
          begins({ id: 'cp-1' });
          ends(minutes, 'rw-2', reached);
          expect(killed()).not.toHaveProperty('finishedAt');
        });

        it('is told so of one of some objects once a later one took them all', () => {
          begins({ id: 'cp-1', objects: ['Account', 'Contact'] });
          ends(2, 'rw-2', { id: 'cp-1', objects: ['Contact'] });
          expect(killed()).not.toHaveProperty('finishedAt');
          ends(3, 'rw-3', { id: 'cp-1', objects: ['Case', 'Contact', 'Account'] });
          expect(killed()).toMatchObject({ finishedAt: at(3).toISOString() });
        });
      });

      it('counts for a day still when it ran on another machine, which cannot be looked at', () => {
        const line = {
          at: at(0).toISOString(),
          begunMB: 0,
          run: 'run-r',
          pid: 4_000_000,
          host: `not-${hostname()}`,
          ...RESTORE,
        };
        writeFileSync(join(dir, `${ORG.slice(0, 15)}.ndjson`), `${JSON.stringify(line)}\n`);
        noteStorageSaid(ORG, 100, { dir, now: at(55) });

        expect(countedAt(58, { alive: undefined })).toEqual([58, false]);
        expect(countedAt(3 * 24 * 60, { alive: undefined })).toEqual([24 * 60, false]);
      });

      it('is kept so as the file is rewritten, and takes nothing off a gate', () => {
        noteStorageBegun(ORG, 'run-r', 0, { dir, now: at(21), ...RESTORE });
        for (let said = 0; said < 250; said++) {
          noteStorageSaid(ORG, 100, { dir, now: at(55 + said), alive: gone });
        }
        const file = readFileSync(join(dir, `${ORG.slice(0, 15)}.ndjson`), 'utf8');
        expect(file.trim().split('\n').length).toBeLessThan(205);
        expect(file.match(/"goneBy"/g)).toHaveLength(1);

        expect(countedAt(600)).toEqual([53, true]);
        expect(
          uncountedWritesOf(ORG, 100, bytesOf, { dir, now: at(306), alive: gone }),
        ).toBeUndefined();
      });
    });

    it('keeps it for ninety days, past what the gates keep, and rewrites the file no oftener for it', () => {
      const day = 24 * 60;
      const file = join(dir, `${ORG.slice(0, 15)}.ndjson`);
      const lines = (): number => readFileSync(file, 'utf8').trim().split('\n').length;
      for (let run = 0; run < 150; run++) {
        noteStorageBegun(ORG, `run-${run}`, 0, { dir, now: at(run), action: 'backup_restore' });
        noteStorageWritten(ORG, {}, { dir, now: at(run + 1), run: `run-${run}` });
      }
      expect(lines()).toBe(300);
      const say = (days: number, times: number): void => {
        for (let line = 0; line < times; line++) {
          noteStorageSaid(ORG, 5, { dir, now: at(days * day) });
        }
      };

      say(3, 201);
      expect(runsNotedIn(ORG, { dir, now: at(3 * day) })).toHaveLength(150);
      expect(lines()).toBe(400);

      say(100, 101);
      expect(runsNotedIn(ORG, { dir, now: at(100 * day) })).toEqual([]);
      expect(lines()).toBe(101);
    });

    it('tells those that go on: begun, no end noted, their process alive, noted within the day', () => {
      const alive = (pid: number): boolean => pid === process.pid;
      const day = 24 * 60;
      for (const [run, minutes] of [
        ['run-m', 0],
        ['run-e', 1],
      ] as const) {
        noteStorageBegun(ORG, run, 0, { dir, now: at(minutes), action: 'anonymize_execute' });
      }
      noteStorageBegun(ORG, 'run-s', 2, { dir, now: at(2) });
      noteStorageWritten(ORG, {}, { dir, now: at(3), run: 'run-e' });

      const going = {
        id: 'run-m',
        action: 'anonymize_execute',
        side: 'terminal',
        from: at(0).getTime(),
        pid: process.pid,
        host: hostname(),
      };
      expect(runsGoingOn(ORG, { dir, now: at(5), alive })).toEqual([going]);
      expect(runsGoingOn(ORG, { dir, now: at(5), alive: () => false })).toEqual([]);
      expect(runsGoingOn(ORG, { dir, now: at(day + 1), alive })).toEqual([]);
      expect(runsGoingOn('uat', { dir, alive })).toEqual([]);

      // Noted again as it goes on, it counts from there, and began when it did.
      noteStorageBegun(ORG, 'run-m', 0, { dir, now: at(day), action: 'anonymize_execute' });
      expect(runsGoingOn(ORG, { dir, now: at(day + 60), alive })).toEqual([going]);
    });

    it('takes a run begun before this machine last started for gone, whatever has its number now', () => {
      const booted = Date.now() - uptime() * 1000;
      const note = { action: 'anonymize_execute', dir };
      noteStorageBegun(ORG, 'run-before', 0, { ...note, now: new Date(booted - 60_000) });
      noteStorageBegun(ORG, 'run-since', 0, { ...note, now: new Date() });

      expect(runsGoingOn(ORG, { dir }).map((run) => run.id)).toEqual(['run-since']);
    });

    it('leaves what a gate takes off as it was: a restore is weighed by none', () => {
      noteStorageSaid(ORG, 100, { dir, now: at(0) });
      noteStorageBegun(ORG, 'run-r', 0, { dir, now: at(1), action: 'backup_restore' });
      expect(uncountedWritesOf(ORG, 100, bytesOf, { dir, now: at(2) })).toBeUndefined();

      noteStorageWritten(ORG, {}, { dir, now: at(2), run: 'run-r' });
      // Read from the restore's end, the drop another user made would have
      // counted the run after it, not counted yet.
      noteStorageSaid(ORG, 98, { dir, now: at(3) });
      noteStorageWritten(ORG, { Contact: 2 * RECORDS_PER_MB }, { dir, now: at(4) });

      expect(uncountedWritesOf(ORG, 98, bytesOf, { dir, now: at(5) })).toEqual({
        mb: 2,
        runs: 1,
        minutes: 1,
      });
    });
  });

  it('sizes what was written by the sizes of the gate that asks', () => {
    noteStorageSaid(ORG, 500, { dir, now: at(0) });
    noteStorageWritten(ORG, { Campaign: 128 }, { dir, now: at(1) });

    const campaigns: RecordBytesOf = (object, rows) =>
      rows * (object === 'Campaign' ? 8 : 2) * 1024;
    expect(uncountedWritesOf(ORG, 500, campaigns, { dir, now: at(2) })?.mb).toBe(1);
  });

  it(`forgets a run once ${UNCOUNTED_WINDOW_MINUTES} minutes have passed since it ended`, () => {
    noteStorageSaid(ORG, 5, { dir, now: at(0) });
    noteStorageWritten(ORG, { Contact: 2 * RECORDS_PER_MB }, { dir, now: at(1) });

    expect(
      uncountedWritesOf(ORG, 5, bytesOf, { dir, now: at(1 + UNCOUNTED_WINDOW_MINUTES - 1) }),
    ).toBeDefined();
    expect(
      uncountedWritesOf(ORG, 5, bytesOf, { dir, now: at(1 + UNCOUNTED_WINDOW_MINUTES + 1) }),
    ).toBeUndefined();
  });

  it('takes off all a run wrote when nothing said what the org had left before it', () => {
    noteStorageWritten(ORG, { Contact: 205 }, { dir, now: at(1) });

    expect(uncountedWritesOf(ORG, 5, bytesOf, { dir, now: at(2) })?.mb).toBeCloseTo(0.4, 2);
  });

  it('keeps each org apart, under its 15-character id whatever the length it is given in', () => {
    noteStorageSaid(ORG, 5, { dir, now: at(0) });
    noteStorageWritten(ORG.slice(0, 15), { Contact: RECORDS_PER_MB }, { dir, now: at(1) });

    expect(uncountedWritesOf(OTHER, 5, bytesOf, { dir, now: at(2) })).toBeUndefined();
    expect(uncountedWritesOf(ORG, 5, bytesOf, { dir, now: at(2) })?.mb).toBe(1);
  });

  it('keeps nothing for what is not an org id, nor for a run that wrote nothing', () => {
    noteStorageWritten('../TGT', { Contact: RECORDS_PER_MB }, { dir, now: at(1) });
    noteStorageWritten(ORG, { Contact: 0 }, { dir, now: at(1) });

    expect(uncountedWritesOf('../TGT', 5, bytesOf, { dir, now: at(2) })).toBeUndefined();
    expect(() => readFileSync(join(dir, '..', 'TGT.ndjson'), 'utf8')).toThrow();
    expect(() => readFileSync(join(dir, `${ORG.slice(0, 15)}.ndjson`), 'utf8')).toThrow();
  });

  describe('told a name that is no Organization Id', () => {
    // An alias of fifteen letters has the length of an id, and was noted in a
    // file of its own, which no reader of the org opens.
    it.each(['UAT', 'IntegrationTest', 'acme-integration'])(
      'keeps nothing under %s, and says once that its runs are not noted, and what to check',
      (alias) => {
        const said: string[] = [];
        noteRunsAs('extension', (line) => said.push(line));
        try {
          noteStorageBegun(alias, 'run-1', 0, { dir, now: at(0), action: 'backup_restore' });
          noteStorageWritten(alias, { Contact: 1 }, { dir, now: at(1) });
          expect(runsNotedIn(alias, { dir, now: at(2) })).toEqual([]);
        } finally {
          noteRunsAs('terminal');
        }

        expect(readdirSync(dir)).toEqual([]);
        expect(said).toHaveLength(1);
        expect(said[0]).toContain(`"${alias}" is not an Organization Id`);
        // Ended, it is in the audit trail, which a removal reads; no storage check does.
        expect(said[0]).toContain('A storage check of the org does not count them');
        expect(said[0]).toContain('counts them only once they have ended');
        expect(said[0]).toContain('check by hand what was made meanwhile');
      },
    );

    it('says it on stderr for a command line, and names no username', () => {
      const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      try {
        noteStorageSaid('someone@example.com', 5, { dir, now: at(0) });

        expect(write).toHaveBeenCalledTimes(1);
        expect(String(write.mock.calls[0][0])).toMatch(/^A username is not an Organization Id: /);
        expect(String(write.mock.calls[0][0])).not.toContain('someone@example.com');
      } finally {
        write.mockRestore();
      }
    });

    it('says nothing for an Organization Id, in either form', () => {
      const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      try {
        noteStorageSaid(ORG, 5, { dir, now: at(0) });
        noteStorageSaid(OTHER.slice(0, 15), 5, { dir, now: at(0) });

        expect(write).not.toHaveBeenCalled();
      } finally {
        write.mockRestore();
      }
    });
  });

  it('notes and reads the runs of an org under the id it answers with now, by the one it was registered under too', () => {
    // A sandbox refreshed since: the extension's registry keeps its first id,
    // a command line reads the new one.
    noteOrgsUnder((orgId) => (orgId === OTHER ? ORG : undefined));
    try {
      noteStorageBegun(OTHER, 'run-1', 0, { dir, now: at(0), action: 'backup_restore' });
      expect(runsNotedIn(OTHER, { dir, now: at(1) })).toHaveLength(1);
    } finally {
      noteOrgsUnder(() => undefined);
    }

    expect(runsNotedIn(ORG, { dir, now: at(1) })).toHaveLength(1);
    expect(runsNotedIn(OTHER, { dir, now: at(1) })).toEqual([]);
  });

  it('names the files of an org by its id of fifteen characters, and those of no other name', () => {
    expect(orgFileKey(ORG)).toBe(ORG.slice(0, 15));
    expect(orgFileKey(ORG.slice(0, 15))).toBe(ORG.slice(0, 15));
    expect(orgFileKey('trap')).toBeUndefined();
  });

  describe('told what the other runs noted in an org wrote', () => {
    const begun = (run: string, keptAs?: string): void =>
      noteStorageBegun(ORG, run, 0, {
        dir,
        now: at(0),
        action: 'sync_execute',
        ...(keptAs !== undefined ? { keptAs } : {}),
      });
    const said = ({ any, objects, every }: ReturnType<typeof othersNotedIn>) => ({
      any,
      objects: [...objects].sort(),
      every,
    });

    it('says there is none for an org nothing was noted in, or named otherwise', () => {
      expect(said(othersNotedIn(ORG, 'mine', { dir }))).toEqual({
        any: false,
        objects: [],
        every: true,
      });
      noteStorageWritten(ORG, { Account: 1 }, { dir, now: at(1), over: [] });
      expect(othersNotedIn(OTHER, 'mine', { dir }).any).toBe(false);
      expect(othersNotedIn('trap', 'mine', { dir }).any).toBe(false);
    });

    it('leaves out the run asked for, by the id it was kept under', () => {
      begun('run-1', 'mine');
      noteStorageWritten(ORG, { Account: 1 }, { dir, now: at(1), run: 'run-1', over: [] });
      begun('run-2', 'theirs');
      noteStorageWritten(ORG, { Lead: 1 }, { dir, now: at(1), run: 'run-2', over: ['Case'] });

      expect(said(othersNotedIn(ORG, 'mine', { dir }))).toEqual({
        any: true,
        objects: ['Case', 'Lead'],
        every: true,
      });
      expect(said(othersNotedIn(ORG, 'theirs', { dir }))).toEqual({
        any: true,
        objects: ['Account'],
        every: true,
      });
    });

    it('leaves out, for a run that does not know its id, those this process has under way', () => {
      begun('run-1');
      expect(othersNotedIn(ORG, undefined, { dir }).any).toBe(false);
      noteStorageWritten(ORG, { Lead: 1 }, { dir, now: at(1), run: 'run-1', over: [] });
      expect(othersNotedIn(ORG, undefined, { dir }).any).toBe(true);
    });

    it('says it does not know every object, of a run with no end and of one an earlier version noted', () => {
      begun('run-1', 'theirs');
      expect(said(othersNotedIn(ORG, 'mine', { dir }))).toEqual({
        any: true,
        objects: [],
        every: false,
      });
      noteStorageWritten(ORG, {}, { dir, now: at(1), run: 'run-1', over: ['Account'] });
      expect(othersNotedIn(ORG, 'mine', { dir }).every).toBe(true);
      // As 1.95.1 noted one: no word of the objects it changed.
      noteStorageWritten(ORG, { Contact: 1 }, { dir, now: at(2) });
      expect(said(othersNotedIn(ORG, 'mine', { dir }))).toEqual({
        any: true,
        objects: ['Account', 'Contact'],
        every: false,
      });
    });
  });

  it('passes over a line it cannot read, and never throws for a folder it cannot write', () => {
    noteStorageSaid(ORG, 5, { dir, now: at(0) });
    writeFileSync(join(dir, `${ORG.slice(0, 15)}.ndjson`), 'not json\n{"at":1}\n', { flag: 'a' });
    noteStorageWritten(ORG, { Contact: RECORDS_PER_MB }, { dir, now: at(1) });

    expect(uncountedWritesOf(ORG, 5, bytesOf, { dir, now: at(2) })?.mb).toBe(1);
    const file = join(dir, 'a-file');
    writeFileSync(file, '');
    const below = { dir: join(file, 'below') };
    expect(() => noteStorageWritten(ORG, { Contact: 1 }, below)).not.toThrow();
    expect(uncountedWritesOf(ORG, 5, bytesOf, below)).toBeUndefined();
  });

  it('keeps no more than the last day, once the file grows', () => {
    for (let n = 0; n < 300; n++) noteStorageSaid(ORG, 5, { dir, now: at(-3 * 24 * 60 + n) });
    noteStorageSaid(ORG, 5, { dir, now: at(0) });

    const lines = readFileSync(join(dir, `${ORG.slice(0, 15)}.ndjson`), 'utf8')
      .split('\n')
      .filter((line) => line !== '');
    expect(lines.length).toBeLessThan(300);
  });

  it.skipIf(process.platform === 'win32')(
    'keeps its folder and each file its owner’s alone, a file rewritten as it grows among them',
    () => {
      const own = join(dir, 'storage-written');
      noteStorageSaid(ORG, 5, { dir: own, now: at(0) });
      const file = join(own, `${ORG.slice(0, 15)}.ndjson`);

      expect(statSync(own).mode & 0o777).toBe(0o700);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      for (let n = 0; n < 300; n++) noteStorageSaid(OTHER, 5, { dir: own, now: at(n) });
      expect(statSync(join(own, `${OTHER.slice(0, 15)}.ndjson`)).mode & 0o777).toBe(0o600);
    },
  );

  // Made before 1.84 as the umask left it, the folder stayed every local
  // user's to open: a mode given to mkdir holds only for what it makes.
  it.skipIf(process.platform === 'win32')(
    'shuts the folder an earlier version left open as it notes what a gate read',
    () => {
      const own = join(dir, 'storage-written');
      mkdirSync(own);
      chmodSync(own, 0o755);

      noteStorageSaid(ORG, 5, { dir: own, now: at(0) });

      expect(statSync(own).mode & 0o777).toBe(0o700);
    },
  );

  it('counts what a run created, upserted and deleted, per object, from its audit counts', () => {
    expect(
      writtenOfCounts([
        { objectApiName: 'Account', created: 3, deleted: 0, upserted: 2 },
        { objectApiName: 'Contact', created: 0, deleted: 4 },
      ]),
    ).toEqual({ Account: 5, Contact: -4 });
  });

  it('lives in the folder the journals are kept in', () => {
    expect(storageWrittenDirOf({ SANDFORGE_JOURNAL_DIR: '/tmp/journals' })).toBe(
      join(resolve('/tmp/journals'), 'storage-written'),
    );
  });
});
