import { describe, expect, it } from 'vitest';
import { syncEndLines, syncWayOnLine } from './syncEndLines.js';

const end = { target: 'TGT', created: 0, over: 0, backups: '/b/backups', keptInFile: undefined };

describe('the last lines of a Sync run', () => {
  it('name what it wrote over and created, each with the line that gives it back', () => {
    expect(
      syncEndLines({ ...end, created: 3, over: 2, keptInFile: '/runs/sync-1.ndjson' }),
    ).toEqual([
      '\nwrote over 2 record(s) of TGT, their values from before kept in /b/backups: ' +
        '--remove /runs/sync-1.ndjson gives them back',
      '\ncreated 3 record(s) and file(s) in TGT: --remove /runs/sync-1.ndjson deletes them',
    ]);
  });

  it('ask for the summary of a run no file keeps', () => {
    expect(syncEndLines({ ...end, created: 1, over: 1 })).toEqual([
      expect.stringContaining('--remove with the --json summary gives them back'),
      expect.stringContaining('run with --json and save the summary to a file'),
    ]);
  });

  it('are none for a run that wrote nothing', () => {
    expect(syncEndLines(end)).toEqual([]);
  });
});

describe('the way on of a Sync run stopped before its end', () => {
  const at = '2026-10-14T08:00:00.000Z';
  const stop = {
    created: [
      { objectApiName: 'Account', ids: ['a', 'b'] },
      { objectApiName: 'Contact', ids: ['c'] },
      { objectApiName: 'ContentDocument', ids: ['d'] },
    ],
    objects: [
      { objectApiName: 'Account', operation: 'insert' as const },
      { objectApiName: 'Contact', operation: 'upsert' as const },
    ],
    wrote: true,
    keepsPairs: false,
    run: {},
    target: 'TGT',
    runFile: '/runs/sync-1.ndjson',
  };
  const broke = (objectApiName: string, rows: number) => ({
    brokenCalls: [{ objectApiName, rows, at }],
  });
  const HOLDS =
    'stopped before its end: no answer came for 50 Account it sent, and TGT may hold them: ' +
    '--remove /runs/sync-1.ndjson --sweep-list lists them, deleting nothing, and ' +
    '--remove /runs/sync-1.ndjson --sweep deletes them';

  it('is the same run made again, once its configuration keeps which record became which', () => {
    expect(syncWayOnLine({ ...stop, keepsPairs: true })).toBe(
      'stopped before its end: the same run made again writes what is left, and copies nothing ' +
        'twice',
    );
  });

  it('says of a configuration that keeps its pairs which records the same run would insert again: a job made them, matched to no row', () => {
    const unmatched = new Map([
      ['Account', 1],
      ['Contact', 1],
    ]);
    expect(syncWayOnLine({ ...stop, keepsPairs: true, unmatched })).toBe(
      'stopped before its end: the same run made again would copy a second time the 1 record(s) ' +
        'it inserted, unless they are deleted first',
    );
  });

  it('says how many records the same run would insert a second time, once nothing keeps them', () => {
    expect(syncWayOnLine(stop)).toBe(
      'stopped before its end: the same run made again would copy a second time the 2 record(s) ' +
        'it inserted, unless they are deleted first',
    );
  });

  it('is the same run made again for an upsert, which finds the records it wrote', () => {
    const upserts = {
      ...stop,
      created: stop.created.slice(1),
      objects: stop.objects.slice(1),
      run: broke('Contact', 50),
    };
    expect(syncWayOnLine(upserts)).toContain('copies nothing twice');
  });

  it('says that a second run may insert again the records of an insert no answer came for', () => {
    expect(syncWayOnLine({ ...stop, created: [], wrote: false, run: broke('Account', 50) })).toBe(
      `${HOLDS}. The same run made again may copy them a second time, unless they are deleted first`,
    );
    expect(syncWayOnLine({ ...stop, run: broke('Account', 50) })).toBe(
      `${HOLDS} with the rest. The same run made again may copy them a second time, and would the ` +
        '2 record(s) it inserted, unless they are deleted first',
    );
  });

  const REFUSED =
    'The same run is refused until one of the two settles that call, then writes what is left ' +
    'and copies nothing twice';

  it('says that a saved configuration is refused until the call no answer came for is settled', () => {
    expect(
      syncWayOnLine({
        ...stop,
        keepsPairs: true,
        created: [],
        wrote: false,
        run: broke('Account', 50),
      }),
    ).toBe(`${HOLDS}. ${REFUSED}`);
  });

  it('says it of a Bulk API job not read back, which refuses the next run of a configuration too', () => {
    const run = { jobs: [{ objectApiName: 'Account', rows: 50, at }] };
    expect(syncWayOnLine({ ...stop, keepsPairs: true, run })).toBe(
      `${HOLDS} with the rest. ${REFUSED}`,
    );
    // A run of the line is refused for no earlier one.
    expect(syncWayOnLine({ ...stop, run })).toBe(
      `${HOLDS} with the rest. The same run made again may copy them a second time, and would the ` +
        '2 record(s) it inserted, unless they are deleted first',
    );
  });

  it('is none of a run that wrote nothing, every call of it answered', () => {
    expect(syncWayOnLine({ ...stop, created: [], wrote: false })).toBeUndefined();
  });
});
