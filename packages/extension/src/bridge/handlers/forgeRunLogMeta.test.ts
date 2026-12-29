import { describe, expect, it } from 'vitest';
import type { ForgeExecutionError } from '@sandforge/shared';

import { runLogMeta } from './forgeRunLogMeta.js';

const lost = (more: Partial<ForgeExecutionError> = {}): ForgeExecutionError => ({
  objectApiName: 'Contact',
  stage: 'insert',
  failedCount: 2,
  attemptedCount: 5,
  samples: [
    { recordSummary: 'Kim', messages: ['DUPLICATE_VALUE: kim@example.com is held already'] },
  ],
  ...more,
});

describe('what the log says of a clone that ended', () => {
  it('is its counts, and the objects it lost rows of with the codes the target answered, never a value', () => {
    const said = runLogMeta({
      status: 'partial',
      duration: 1200,
      idRemapCount: 9,
      createdCount: 7,
      linkedExistingCount: 2,
      errors: [
        lost(),
        lost({ objectApiName: 'Order', stage: 'scope', failedCount: 1, samples: [] }),
        // Nothing lost, and what is of no object.
        lost({ objectApiName: 'Account', failedCount: 0 }),
        lost({ objectApiName: '__files__' }),
      ],
      failedReads: ['Case'],
    });

    expect(said).toEqual({
      status: 'partial',
      created: 7,
      linked: 2,
      updated: 0,
      failed: 3,
      durationMs: 1200,
      objectsWithFailures: ['Contact', 'Order'],
      // Held back before the write, where the target answered nothing.
      why: { Contact: ['DUPLICATE_VALUE'], Order: ['scope'] },
      failedReads: ['Case'],
    });
    expect(JSON.stringify(said)).not.toContain('kim');
  });

  it('counts created what it linked to nothing, of a result that says no more', () => {
    expect(
      runLogMeta({ status: 'success', duration: 10, idRemapCount: 5, linkedExistingCount: 1 }),
    ).toEqual({ status: 'success', created: 4, linked: 1, updated: 0, failed: 0, durationMs: 10 });
  });
});
