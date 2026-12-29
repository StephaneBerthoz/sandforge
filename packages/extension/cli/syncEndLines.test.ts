import { describe, expect, it } from 'vitest';
import { syncEndLines } from './syncEndLines.js';

const end = { target: 'TGT', created: 0, over: 0, backups: '/b/backups', keptInFile: undefined };

describe('the last lines of a Sync run', () => {
  it('name what it wrote over and created, each with the line that gives it back', () => {
    expect(
      syncEndLines({ ...end, created: 3, over: 2, keptInFile: '/runs/sync-1.ndjson' }),
    ).toEqual([
      '\nwrote over 2 record(s) of TGT, their values from before kept in /b/backups: ' +
        '--remove /runs/sync-1.ndjson gives them back',
      '\ncreated 3 record(s) and file(s) in TGT: --remove /runs/sync-1.ndjson takes them back',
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
