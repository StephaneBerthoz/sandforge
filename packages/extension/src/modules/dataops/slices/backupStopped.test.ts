import { describe, expect, it } from 'vitest';

import { SLICE_REFUSAL } from '@sandforge/shared';

import { BackupWriteError, endedBeforeDone } from '../backupErrors.js';
import { backupStopNotified, backupStopAt, type BackupStop } from './backupStopped.js';
import { SLICE_HALVINGS } from './sliceWords.js';

const KEPT = { setId: 'bk-1', records: 2000, slices: 2 };
const HELD = { count: 2000, formatted: 2000, slices: 2 };

describe('why a backup in slices ended before it held every record', () => {
  it.each<[BackupStop, { message: string; code: string; params: Record<string, unknown> }]>([
    [
      { why: 'cancelled' },
      {
        message: 'The backup in slices was cancelled.',
        code: 'BACKUP_CANCELLED',
        params: HELD,
      },
    ],
    [
      { why: 'tooManyRows', object: 'Task', most: 2000, size: 100 },
      {
        message:
          'Task holds more rows than 2000 slices of 100 do: the backup stopped there. Raise ' +
          'sandforge.backup.maxRecordsPerObject to take larger slices.',
        code: 'BACKUP_TOO_MANY_ROWS',
        params: { object: 'Task', most: 2000, size: 100, ...HELD },
      },
    ],
    [
      { why: 'tooHeavy', object: 'Task', halved: 3, error: new Error('QUERY_TIMEOUT.') },
      {
        message:
          'The org would not read a slice of Task in time, even halved 3 times ' +
          '(QUERY_TIMEOUT.): the backup stopped there. Lower ' +
          'sandforge.backup.maxRecordsPerObject to take smaller slices.',
        code: 'BACKUP_READ_TOO_HEAVY',
        params: { object: 'Task', halved: 3, said: 'QUERY_TIMEOUT', ...HELD },
      },
    ],
    [
      { why: 'notTaken', object: 'Task', error: new Error('INVALID_FIELD: no such column') },
      {
        message:
          'The next slice of Task was not taken (INVALID_FIELD: no such column): the backup ' +
          'stopped there.',
        code: 'BACKUP_SLICE_NOT_TAKEN',
        params: { object: 'Task', said: 'INVALID_FIELD: no such column', ...HELD },
      },
    ],
    [
      {
        why: 'notTaken',
        object: 'Task',
        error: new BackupWriteError(new Error('ENOSPC: no space left on device')),
      },
      {
        message:
          'The next slice of Task was not taken (The backup could not be written to disk: ' +
          'ENOSPC: no space left on device): the backup stopped there.',
        code: 'BACKUP_SLICE_NOT_WRITTEN',
        params: { object: 'Task', said: 'ENOSPC: no space left on device', ...HELD },
      },
    ],
    [
      { why: 'notTaken', object: 'Task', error: endedBeforeDone('Task', 400) },
      {
        message:
          'The next slice of Task was not taken (The org stopped answering the read of Task ' +
          'after 400 record(s), before it said the read was done: no snapshot was kept.): the ' +
          'backup stopped there.',
        code: 'BACKUP_SLICE_CUT_SHORT',
        params: { object: 'Task', ...HELD },
      },
    ],
  ])('says it with a code and what its words hold: %o', (stop, { message, code, params }) => {
    expect(backupStopNotified(stop, KEPT)).toEqual({
      message: `${message} Set bk-1 holds 2000 record(s) in 2 slice(s), listed as partial.`,
      code,
      params,
    });
  });

  it('reads why a slice was not taken: the backup cancelled, a read too heavy, or the rest', () => {
    const failed = new Error('QUERY_TIMEOUT');
    const code = SLICE_REFUSAL.readTooHeavy;
    expect(backupStopAt('Task', { failed, code, cancelled: true })).toEqual({ why: 'cancelled' });
    expect(backupStopAt('Task', { failed, code })).toEqual({
      why: 'tooHeavy',
      object: 'Task',
      halved: SLICE_HALVINGS,
      error: failed,
    });
    expect(backupStopAt('Task', { failed, code: 'QUERY_TIMEOUT' })).toEqual({
      why: 'notTaken',
      object: 'Task',
      error: failed,
    });
  });
});
