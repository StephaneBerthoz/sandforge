import { describe, it, expect } from 'vitest';

import { cutShortLine, targetLostLine } from './cloneTakeUp.js';
import { typedWord } from './invocation.js';

describe('how a clone whose rows were not all sent goes on', () => {
  const journal = '/runs/my clones/run-1.ndjson';

  it('names the sign-in and the line that takes up a run its target left', () => {
    expect(targetLostLine('The target is gone.', 'TGT', journal)).toBe(
      'The target is gone. If the session of TGT expired, "sf org login web --alias TGT" signs in ' +
        `again. Then the same line with --resume ${typedWord(journal)} writes what is left, and nothing twice.`,
    );
  });

  it('has a run that wrote nothing run again, which kept no journal', () => {
    expect(targetLostLine('The target is gone.', 'TGT', undefined)).toMatch(
      /signs in again\. Then run the clone again\.$/,
    );
  });

  it('names the objects of a run that ended without some of their records', () => {
    expect(cutShortLine(['Contact', 'Case'], 'TGT', journal)).toBe(
      'Contact, Case: a call to TGT failed, and the records after it were never sent. ' +
        `The same line with --resume ${typedWord(journal)} sends them, and nothing twice.`,
    );
  });
});
