import { describe, expect, it } from 'vitest';
import type { SyncFilesOutcome, SyncObjectResult } from '@sandforge/shared';
import { syncRunWrote } from './syncRunWrote.js';

/** An object whose records were all left as they are, and `did` beside them. */
const unchanged = (did: Partial<SyncObjectResult> = {}): SyncObjectResult => ({
  objectApiName: 'Account',
  operation: 'upsert',
  processed: 4,
  success: 0,
  failed: 0,
  skipped: 4,
  conflictCount: 0,
  errors: [],
  ...did,
});

const FILES: SyncFilesOutcome = {
  copied: 0,
  versions: 0,
  bytes: 0,
  links: 0,
  unchanged: 2,
  tooLarge: 1,
  pastRunCap: 0,
  external: 0,
  recordNotWritten: 0,
  failed: 1,
};

const DELTA = {
  read: 'delta',
  changed: 0,
  deletionsChecked: true,
  deleted: 0,
  deleteFailed: 0,
} as const;

describe('syncRunWrote', () => {
  it('says a run wrote once a record of any of its objects went in', () => {
    expect(syncRunWrote({ totalSuccess: 1, objectResults: [unchanged({ success: 1 })] })).toBe(
      true,
    );
  });

  it.each([
    ['a deletion the source called for', { delta: { ...DELTA, deleted: 1 } }],
    [
      'a lookup an earlier run left owed',
      { lookupsFromEarlierRuns: { set: 1, held: 0, kept: [], fields: ['ParentId'] } },
    ],
    ['a file copied', { files: { ...FILES, copied: 1 } }],
    ['a new version of a file', { files: { ...FILES, versions: 1 } }],
    ['an attachment replaced', { files: { ...FILES, replaced: 1 } }],
    ['a file linked to another record', { files: { ...FILES, links: 1 } }],
  ])('says a run wrote for %s alone, which no total of records counts', (_what, did) => {
    expect(syncRunWrote({ totalSuccess: 0, objectResults: [unchanged(), unchanged(did)] })).toBe(
      true,
    );
  });

  it('says a run wrote nothing when the target refused, held or was sent none of it', () => {
    expect(syncRunWrote({ totalSuccess: 0, objectResults: [] })).toBe(false);
    expect(
      syncRunWrote({
        totalSuccess: 0,
        objectResults: [
          unchanged({
            failed: 3,
            delta: { ...DELTA, deleteFailed: 2 },
            files: FILES,
            lookupsFromEarlierRuns: {
              set: 0,
              held: 2,
              kept: [{ records: 1, reason: 'notReached' }],
              fields: ['ParentId'],
            },
          }),
        ],
      }),
    ).toBe(false);
  });
});
