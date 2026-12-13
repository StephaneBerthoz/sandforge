import { describe, expect, it } from 'vitest';
import { runFileStopOf, seedSentNothing, type RunFileState } from './runFileStop.js';

const DISK = 'ENOSPC: no space left on device, write';
/** A run its orchestrator returned stopped, as it returns a cancelled one. */
const STOPPED = { status: 'partial' as 'partial' | 'failure', cancelled: true, totalSuccess: 1 };
const STATE: RunFileState = {
  unkept: DISK,
  interrupted: false,
  callRefused: true,
  sentNothing: false,
};

describe('runFileStopOf', () => {
  it('says the stop its file caused under its code, with no cancel nobody asked for', () => {
    const stop = runFileStopOf(STOPPED, STATE);

    const message =
      `The run's file could not take the line of a call (${DISK}): the call was not sent, nor ` +
      'any after it, and the run stopped there.';
    expect(stop).toMatchObject({ code: 'RUN_FILE_UNWRITTEN', message, sentNothing: false });
    expect(stop?.result).toEqual({
      status: 'partial',
      totalSuccess: 1,
      stopped: { code: 'RUN_FILE_UNWRITTEN', message },
    });
  });

  it('says it partial whatever its calls answered: it left rows unsent', () => {
    expect(runFileStopOf({ ...STOPPED, status: 'failure' }, STATE)?.result.status).toBe('partial');
  });

  it('says a run sent nothing as it was told, which its command refuses', () => {
    expect(runFileStopOf(STOPPED, { ...STATE, sentNothing: true })?.sentNothing).toBe(true);
  });

  it('says nothing of a run a signal stopped, one whose refused line named no call, or one whose file took every line', () => {
    expect(runFileStopOf(STOPPED, { ...STATE, interrupted: true })).toBeUndefined();
    expect(runFileStopOf(STOPPED, { ...STATE, callRefused: false })).toBeUndefined();
    expect(runFileStopOf(STOPPED, { ...STATE, unkept: undefined })).toBeUndefined();
  });
});

describe('seedSentNothing', () => {
  it('says a seed sent nothing only when it created none and had none refused, a call broken once out among them', () => {
    expect(seedSentNothing({ totalRecordsCreated: 0, totalRecordsFailed: 0 })).toBe(true);
    expect(seedSentNothing({ totalRecordsCreated: 0, totalRecordsFailed: 2 })).toBe(false);
    expect(seedSentNothing({ totalRecordsCreated: 1, totalRecordsFailed: 0 })).toBe(false);
  });
});
