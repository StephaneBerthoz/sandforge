import { describe, expect, it } from 'vitest';
import { syncRunWroteRecords } from './syncRunWrote';

describe('syncRunWroteRecords', () => {
  it('says a run wrote records when it created some, copied a file or wrote over a record', () => {
    expect(
      syncRunWroteRecords({
        runId: 'run-1',
        objects: [{ objectApiName: 'Contact', count: 2 }],
        files: 0,
      }),
    ).toBe(true);
    expect(syncRunWroteRecords({ runId: 'run-1', objects: [], files: 1 })).toBe(true);
    expect(syncRunWroteRecords({ runId: 'run-1', objects: [], files: 0, overwritten: 4 })).toBe(
      true,
    );
  });

  it('says a run that only deleted what the source had deleted wrote none, an object it created none of included', () => {
    expect(
      syncRunWroteRecords({
        runId: 'run-1',
        objects: [{ objectApiName: 'Contact', count: 0 }],
        files: 0,
        deleted: 3,
      }),
    ).toBe(false);
  });
});
