import { describe, expect, it } from 'vitest';
import { saysRunFileStop } from '@sandforge/shared';
import {
  ForgeAbortedError,
  ForgeJournalRefusedError,
  JournalUnwrittenError,
  journalRefusedNote,
} from './forgeAborted.js';

describe('what stops a clone between two calls', () => {
  it('stops for its journal as an abort does, under a code and a name of its own: nobody cancelled it', () => {
    const stop = new ForgeJournalRefusedError('ENOSPC: no space left on device, write');

    expect(stop).toBeInstanceOf(ForgeAbortedError);
    expect(stop.name).not.toBe(new ForgeAbortedError('stopped').name);
    expect(stop.code).toBe('RUN_FILE_UNWRITTEN');
    expect(stop.message).toBe(
      "The run's journal could not take a line (ENOSPC: no space left on device, write): the run " +
        'stopped there, and sent no call after it.',
    );
    // Read back by the page, which says it in its language.
    expect(saysRunFileStop(stop.message)).toBe(true);
    expect(journalRefusedNote(stop)).toMatchObject({
      failedCount: 0,
      samples: [{ messages: [stop.message] }],
    });
  });

  it('says a past journal that could not be added to in the words and under the code of the disk', () => {
    const full = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });

    expect(new JournalUnwrittenError(full)).toMatchObject({
      message: 'ENOSPC: no space left on device',
      code: 'ENOSPC',
      cause: full,
    });
    expect(new JournalUnwrittenError('no').code).toBeUndefined();
  });
});
