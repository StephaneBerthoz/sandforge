import { describe, expect, it } from 'vitest';

import {
  BackupCancelledError,
  BackupNotWholeError,
  BackupWriteError,
  endedBeforeDone,
  pastTheCap,
} from './backupErrors.js';

describe('what a snapshot fails on by its own doing', () => {
  it('keeps what the disk answered beside its own words', () => {
    const full = new Error('ENOSPC: no space left on device');
    const error = new BackupWriteError(full);

    expect(error.message).toBe(
      'The backup could not be written to disk: ENOSPC: no space left on device',
    );
    expect(error.cause).toBe(full);
  });

  it('is worth trying again after a read cut short, not past the cap', () => {
    const cut = endedBeforeDone('Contact', 400);
    const over = pastTheCap('Contact', 12000, 5000);

    expect(cut).toBeInstanceOf(BackupNotWholeError);
    expect([cut.retryable, over.retryable]).toEqual([true, false]);
    expect(cut.message).toContain('the read of Contact after 400 record(s)');
    expect(over.message).toContain('Contact holds 12000 records, past the 5000');
    expect(pastTheCap('Contact', undefined, 5000).message).toContain('Contact holds more records');
  });

  it('says a cancel kept nothing', () => {
    expect(new BackupCancelledError().message).toContain('Nothing was saved');
  });
});
