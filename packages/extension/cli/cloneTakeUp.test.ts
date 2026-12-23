import { describe, it, expect } from 'vitest';

import { ForgeTargetLostError } from '../src/modules/forge/targetWatch.js';
import { cutShortLine, targetLostLine } from './cloneTakeUp.js';
import { typedWord } from './invocation.js';

describe('how a clone whose rows were not all sent goes on', () => {
  const journal = '/runs/my clones/run-1.ndjson';

  const lost = (loss: ForgeTargetLostError['loss']) =>
    new ForgeTargetLostError(new Error('no'), loss);
  const happened =
    'The target could no longer be written to (no), and the run stopped there: what it wrote is ' +
    'kept, and nothing after it was sent.';
  const takeUp = `Then the same line with --resume ${typedWord(journal)} writes what is left, and nothing twice.`;

  it.each([
    ['session', 'The session of TGT is over: "sf org login web --alias TGT" signs in again.'],
    ['unreached', 'No call reaches TGT: wait until it answers.'],
    [
      'requests',
      'TGT gives no more API requests until its last 24 hours hold fewer: wait until it does.',
    ],
  ] as const)(
    'names what to do first, and the line that takes up a run its target left (%s)',
    (loss, first) => {
      expect(targetLostLine(lost(loss), 'TGT', journal)).toBe(`${happened} ${first} ${takeUp}`);
    },
  );

  it('has a run that wrote nothing run again, which kept no journal', () => {
    expect(targetLostLine(lost('session'), 'TGT', undefined)).toMatch(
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
