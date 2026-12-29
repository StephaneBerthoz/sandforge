import { describe, expect, it } from 'vitest';
import { saysRunFileStop, withRunFileStops } from '@sandforge/shared';
import type { BulkApiConnection } from './BulkApiExecutor.js';
import {
  LoadLineRefusedError,
  RunFileLineError,
  bothLines,
  closedOnceNamed,
  heldLine,
  lineRefusedNote,
  runFileStoppedWords,
  writeStops,
} from './callLines.js';
import { WriteCancelledError } from '../../modules/sync/WriteCancelledError.js';

/** A connection whose one job says each gesture it is sent, its id once opened. */
function connectionTelling() {
  const gestures: string[] = [];
  const connection: BulkApiConnection = {
    bulk2: {
      createJob: () => {
        let id: string | undefined;
        return {
          get id() {
            return id;
          },
          open: async () => {
            id = '750000000000001AAA';
            gestures.push('open');
          },
          uploadData: async () => {
            gestures.push('upload');
          },
          close: async () => {
            gestures.push('close');
          },
          abort: async () => {
            gestures.push('abort');
          },
          check: async () => ({ state: 'JobComplete' }),
          getAllResults: async () => [],
        };
      },
    },
  };
  return { connection, gestures };
}

/** A line the test settles when it says. */
function lineHeld() {
  let settle: (refusal?: Error) => void = () => undefined;
  const line = new Promise<void>((resolve, reject) => {
    settle = (refusal) => (refusal ? reject(refusal) : resolve());
  });
  return { line, settle };
}

const turns = () => new Promise((resolve) => setTimeout(resolve, 10));

describe('closedOnceNamed', () => {
  it('closes a job only once the line naming it is written', async () => {
    const { connection, gestures } = connectionTelling();
    const { line, settle } = lineHeld();
    const job = closedOnceNamed(connection, () => line).bulk2.createJob({
      operation: 'insert',
      object: 'Contact',
    });
    await job.open();
    expect(job.id).toBe('750000000000001AAA');

    const closing = job.close();
    await turns();
    expect(gestures).toEqual(['open']);
    settle();
    await closing;

    expect(gestures).toEqual(['open', 'close']);
  });

  it('aborts the job, never closed, when its line could not be written, and says why', async () => {
    const { connection, gestures } = connectionTelling();
    const { line, settle } = lineHeld();
    const job = closedOnceNamed(connection, () => line).bulk2.createJob({
      operation: 'insert',
      object: 'Contact',
    });
    await job.open();

    const closing = job.close();
    settle(new Error('ENOSPC: no space left on device'));

    await expect(closing).rejects.toThrow('ENOSPC');
    expect(gestures).toEqual(['open', 'abort']);
  });

  it('closes at once a job of a writer that keeps no line', async () => {
    const { connection, gestures } = connectionTelling();
    const job = closedOnceNamed(connection, () => undefined).bulk2.createJob({
      operation: 'insert',
      object: 'Contact',
    });

    await job.close();

    expect(gestures).toEqual(['close']);
  });
});

describe('the lines of a call', () => {
  it('settles the lines of two hooks once both are written', async () => {
    const first = lineHeld();
    const second = lineHeld();
    let settled = false;
    void bothLines(first.line, second.line)?.then(() => (settled = true));

    first.settle();
    await turns();
    expect(settled).toBe(false);
    second.settle();
    await turns();

    expect(settled).toBe(true);
  });

  it('hands back the one line there is, and nothing when no hook keeps one', () => {
    const { line } = lineHeld();

    expect(bothLines(undefined, line)).toBe(line);
    expect(bothLines(line, undefined)).toBe(line);
    expect(bothLines(undefined, undefined)).toBeUndefined();
    expect(heldLine(undefined)).toBeUndefined();
  });

  it('lets a refused line nobody waits for end no process, and still refuses whoever waits', async () => {
    const unhandled: unknown[] = [];
    const note = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', note);
    try {
      const { line, settle } = lineHeld();
      const left = bothLines(line, Promise.resolve());
      heldLine(line);
      settle(new Error('EROFS: read-only file system'));
      await turns();

      expect(unhandled).toEqual([]);
      await expect(left).rejects.toThrow('EROFS');
    } finally {
      process.off('unhandledRejection', note);
    }
  });
});

const STOP_WHY =
  "The run's file could not take the line of a call of Contact (ENOSPC: no space left on " +
  'device, write): the call was not sent, nor any after it, and the run stopped there.';

describe('the sentences of a run its own file stopped', () => {
  const FULL = 'ENOSPC: no space left on device, write';

  it.each([
    ['the error itself', new RunFileLineError(FULL).message, undefined],
    ['the run', runFileStoppedWords(FULL), undefined],
    ['the object', lineRefusedNote('Contact', new RunFileLineError(FULL)), 'Contact'],
    ['a load', new LoadLineRefusedError('Case', 200, FULL).message, 'Case'],
  ])(
    'are read back whole by the page, which says them in its language: %s',
    (_of, said, object) => {
      expect(saysRunFileStop(said)).toBe(true);
      expect(
        withRunFileStops(said, (read) => (read.kind === 'call' ? JSON.stringify(read) : '')),
      ).toBe(
        JSON.stringify({
          kind: 'call',
          ...(object ? { objectApiName: object } : {}),
          ...(object === 'Case' ? { rows: 200 } : {}),
          why: 'full',
          reason: 'ENOSPC',
        }),
      );
    },
  );
});

describe('writeStops', () => {
  const stoppedShort = () => new WriteCancelledError('Contact', [], [STOP_WHY]);

  it('keeps why a write stopped with no cancel, each once, and records the run under its own code', () => {
    const stops = writeStops(new AbortController().signal);
    const objects = [
      { objectApiName: 'Account', errors: [] as Array<{ sourceId: string; message: string }> },
      { objectApiName: 'Contact', errors: [] as Array<{ sourceId: string; message: string }> },
    ];

    stops.note(stoppedShort(), 'Contact');
    stops.note(stoppedShort(), 'Contact');
    stops.tell(objects);

    expect(stops.said()).toEqual([STOP_WHY]);
    expect(objects[1]?.errors).toEqual([{ sourceId: '', message: STOP_WHY }]);
    expect(objects[0]?.errors).toEqual([]);
    expect(stops.code('IMPORT_CANCELLED')).toBe('RUN_FILE_UNWRITTEN');
  });

  it('says nothing of a write the cancel stopped, recorded under the code of a cancel', () => {
    const cancel = new AbortController();
    cancel.abort();
    const stops = writeStops(cancel.signal);

    stops.note(new WriteCancelledError('Contact'));

    expect(stops.said()).toEqual([]);
    expect(stops.code('IMPORT_CANCELLED')).toBe('IMPORT_CANCELLED');
  });

  it('tells a reason of no object it knows among the errors of the last one', () => {
    const stops = writeStops(new AbortController().signal);
    const objects = [
      { objectApiName: 'Account', errors: [] as Array<{ sourceId: string; message: string }> },
    ];

    stops.note(stoppedShort(), 'OpportunityContactRole');
    stops.tell(objects);

    expect(objects[0]?.errors).toEqual([{ sourceId: '', message: STOP_WHY }]);
  });
});
