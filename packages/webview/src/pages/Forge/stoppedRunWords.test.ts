import { describe, expect, it } from 'vitest';
import type { ForgeExecutionError } from '@sandforge/shared';

import i18n from '../../i18n';
import { stoppedRunWords } from './stoppedRunWords';

const words = (run: Parameters<typeof stoppedRunWords>[1]): string =>
  stoppedRunWords(i18n.getFixedT('en'), run);

const drafts = (failedCount: number, perhapsDraft?: number): ForgeExecutionError => ({
  objectApiName: 'Order',
  stage: 'insert',
  failedCount,
  attemptedCount: failedCount,
  samples: [],
  leftDraft: true,
  ...(perhapsDraft !== undefined ? { perhapsDraft } : {}),
});
const LOST = [
  { objectApiName: 'Account', sourceIds: ['001000000000001AAA'] },
  { objectApiName: 'Contact', sourceIds: ['003000000000001AAA', '003000000000002AAA'] },
];
const TAKE_UP =
  '“Resume where it stopped”, on its results, looks at what the target org holds and finishes the run.';

describe('stoppedRunWords', () => {
  it('counts the records the run created, and those alone when it created some', () => {
    expect(words({ createdCount: 2, mayHaveBeenWritten: LOST, resumable: true })).toBe(
      'Before it stopped, it had created 2 records in the target org.',
    );
  });

  it('says of one that created none what may be there, and how to finish it', () => {
    expect(words({ createdCount: 0, mayHaveBeenWritten: LOST, resumable: true })).toBe(
      `A call to the target org never had its answer: 3 records may be there. ${TAKE_UP}`,
    );
  });

  it('offers no way to finish one that has none', () => {
    expect(words({ createdCount: 0, mayHaveBeenWritten: LOST })).toBe(
      'A call to the target org never had its answer: 3 records may be there.',
    );
  });

  it('tells the records left in Draft from those that may be', () => {
    expect(words({ createdCount: 0, errors: [drafts(3, 1)], resumable: true })).toBe(
      'Before it stopped, it left 2 records in Draft in the target org. ' +
        `A call to the target org never had its answer: 1 record may be in Draft there. ${TAKE_UP}`,
    );
  });

  it('never says a run created 0 records', () => {
    expect(words({ createdCount: 0, resumable: true })).toBe('');
    expect(words({})).toBe('');
  });
});
