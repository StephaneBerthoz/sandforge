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
  const created = [
    { objectApiName: 'Account', ids: ['a', 'b'] },
    { objectApiName: 'Contact', ids: ['c'] },
    { objectApiName: 'ContentDocument', ids: ['d'] },
  ];
  const objects = [
    { objectApiName: 'Account', operation: 'insert' as const },
    { objectApiName: 'Contact', operation: 'upsert' as const },
  ];

  it('is the same run made again, once its configuration keeps which record became which', () => {
    expect(syncWayOnLine({ created, objects, keepsPairs: true })).toBe(
      'stopped before its end: the same run made again writes what is left, and copies nothing ' +
        'twice',
    );
  });

  it('says how many records the same run would insert a second time, once nothing keeps them', () => {
    expect(syncWayOnLine({ created, objects, keepsPairs: false })).toBe(
      'stopped before its end: the same run made again would copy a second time the 2 record(s) ' +
        'it inserted, unless they are deleted first',
    );
  });

  it('is the same run made again for an upsert, which finds the records it wrote', () => {
    expect(
      syncWayOnLine({ created: created.slice(1), objects: objects.slice(1), keepsPairs: false }),
    ).toContain('copies nothing twice');
  });
});
