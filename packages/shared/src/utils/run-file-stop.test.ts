import { describe, expect, it } from 'vitest';
import { saysRunFileStop, withRunFileStops, type RunFileStopSaid } from './run-file-stop.js';

/** What the sentences of `text` name, and the text with each replaced by a mark. */
function read(text: string): { said: RunFileStopSaid[]; left: string } {
  const said: RunFileStopSaid[] = [];
  const left = withRunFileStops(text, (one) => {
    said.push(one);
    return '#';
  });
  return { said, left };
}

describe('withRunFileStops', () => {
  it('reads the call of an object the disk had no room for', () => {
    expect(
      read(
        "The run's file could not take the line of a call of Contact (ENOSPC: no space left on " +
          'device, write): the call was not sent, nor any after it, and the run stopped there.',
      ),
    ).toEqual({
      said: [{ kind: 'call', objectApiName: 'Contact', why: 'full', reason: 'ENOSPC' }],
      left: '#',
    });
  });

  it('reads a call of no object named, the file the disk closed, and what to do', () => {
    expect(
      read(
        "The run's file could not take the line of a call (EACCES: permission denied, open " +
          "'/home/someone/a (b)/run.jsonl'): the call was not sent, nor any after it, and the run " +
          "stopped there. Free some disk space, or restore the right to write in SandForge's " +
          'storage folder, before you run it again.',
      ),
    ).toEqual({
      said: [
        {
          kind: 'call',
          why: 'denied',
          reason: 'EACCES',
          path: '/home/someone/a (b)/run.jsonl',
        },
        { kind: 'wayOut' },
      ],
      left: '# #',
    });
  });

  it("reads a clone's journal and a load's, with the rows of its call", () => {
    expect(
      read(
        "The run's journal could not take a line (EFBIG: file too large, write): the run stopped " +
          'there, and sent no call after it.',
      ).said,
    ).toEqual([{ kind: 'call', why: 'tooBig', reason: 'EFBIG' }]);
    expect(
      read(
        "The load's journal could not take the line of a call of 200 Case row(s) (EIO: i/o " +
          'error, write): the call was not sent, nor any after it, and the load stopped there.\n' +
          'The load failed before it had written the whole dataset.',
      ),
    ).toEqual({
      said: [
        {
          kind: 'call',
          objectApiName: 'Case',
          rows: 200,
          why: 'other',
          reason: 'EIO: i/o error, write',
        },
      ],
      left: '#\nThe load failed before it had written the whole dataset.',
    });
  });

  it('leaves every other text as it came', () => {
    for (const text of [
      'REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]',
      "The run's file could not be read.",
      '',
    ]) {
      expect(read(text)).toEqual({ said: [], left: text });
    }
  });
});

describe('saysRunFileStop', () => {
  it('tells a run its file stopped from any other end, the way out alone included', () => {
    expect(
      saysRunFileStop(
        "The run's file could not take the line of a call (EROFS): the call was not sent.",
      ),
    ).toBe(true);
    expect(
      saysRunFileStop(
        "Free some disk space, or restore the right to write in SandForge's storage folder, " +
          'before you run it again.',
      ),
    ).toBe(false);
    expect(saysRunFileStop('The org refused the call.')).toBe(false);
  });
});
