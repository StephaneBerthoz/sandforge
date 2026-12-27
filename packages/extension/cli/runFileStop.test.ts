import { describe, expect, it } from 'vitest';
import { runFileStopOf, seedWrites, type RunFileState } from './runFileStop.js';

const DISK = 'ENOSPC: no space left on device, write';
/** A run its orchestrator returned stopped, as it returns a cancelled one. */
const STOPPED = { status: 'partial' as 'partial' | 'failure', cancelled: true, totalSuccess: 1 };
const STATE: RunFileState = {
  unkept: DISK,
  interrupted: false,
  callRefused: true,
  sentNothing: false,
  mayHaveWritten: true,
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

  it("leaves out of its result a seed's own word of the stop, which it says under its code", () => {
    const stop = runFileStopOf({ ...STOPPED, stoppedByFile: 'The disk is full.' }, STATE);

    expect(stop?.result).not.toHaveProperty('stoppedByFile');
    expect(stop?.result.stopped.code).toBe('RUN_FILE_UNWRITTEN');
  });

  it('says it partial once it may have written, a failure when nothing was written for certain', () => {
    expect(runFileStopOf({ ...STOPPED, status: 'failure' }, STATE)?.result.status).toBe('partial');
    expect(runFileStopOf(STOPPED, { ...STATE, mayHaveWritten: false })?.result.status).toBe(
      'failure',
    );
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

describe('seedWrites', () => {
  it('says a seed sent nothing only when it created none and had none refused, a call broken once out among them', () => {
    expect(
      seedWrites({ totalRecordsCreated: 0, totalRecordsFailed: 0 }, undefined).sentNothing,
    ).toBe(true);
    expect(
      seedWrites({ totalRecordsCreated: 0, totalRecordsFailed: 2 }, undefined).sentNothing,
    ).toBe(false);
    expect(
      seedWrites({ totalRecordsCreated: 1, totalRecordsFailed: 0 }, undefined).sentNothing,
    ).toBe(false);
  });

  it('says a seed may have written once it created a record, or a call broke once out', () => {
    const none = { totalRecordsCreated: 0, totalRecordsFailed: 2 };
    expect(seedWrites(none, { callBroke: () => false }).mayHaveWritten).toBe(false);
    expect(seedWrites(none, { callBroke: () => true }).mayHaveWritten).toBe(true);
    expect(seedWrites({ ...none, totalRecordsCreated: 1 }, undefined).mayHaveWritten).toBe(true);
  });
});
