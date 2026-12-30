import { describe, expect, it } from 'vitest';
import type { SyncObjectResult } from '../types/sync.types.js';
import { syncCutShort } from './sync-cut-short.js';

type SyncEnd = Parameters<typeof syncCutShort>[0];

const ENDED: SyncEnd = { status: 'success', totalSuccess: 40, objectResults: [] };
const BROKEN: SyncEnd = { ...ENDED, status: 'failure', error: 'The session with dev expired.' };

describe('syncCutShort', () => {
  it('takes a run its own file stopped, or an error once it had written', () => {
    expect(syncCutShort({ ...ENDED, status: 'partial', stoppedByFile: true })).toBe(true);
    expect(syncCutShort(BROKEN)).toBe(true);
    expect(syncCutShort({ ...BROKEN, totalSuccess: 0, mayHaveWritten: true })).toBe(true);
    const deleted = { objectApiName: 'Case', delta: { deleted: 2 } } as SyncObjectResult;
    expect(syncCutShort({ ...BROKEN, totalSuccess: 0, objectResults: [deleted] })).toBe(true);
  });

  it('leaves one that went to its end, one its user cancelled, and one that never wrote', () => {
    expect(syncCutShort(ENDED)).toBe(false);
    // Every record refused: it went to its end, and has no error of its own.
    expect(syncCutShort({ ...ENDED, status: 'failure', totalSuccess: 0 })).toBe(false);
    // At its end, with a line of its file missing: said, and not a stop.
    expect(syncCutShort({ ...ENDED, status: 'partial', error: 'A line is missing.' })).toBe(false);
    expect(syncCutShort({ ...BROKEN, cancelled: true })).toBe(false);
    expect(syncCutShort({ ...BROKEN, totalSuccess: 0 })).toBe(false);
  });
});
