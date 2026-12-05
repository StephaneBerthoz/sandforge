import { describe, expect, it } from 'vitest';
import { failureAnswer } from './jsonFailure.js';
import { refusalOfFailure } from './jsonFailureRead.js';

describe('a failure’s answer read back', () => {
  it('gives its refusal, and nothing for a run’s own answer that carries one', () => {
    const answer = failureAnswer({
      tool: 'sandforge-clone',
      exitCode: 2,
      stderr: 'refused (ROOTS_QUERY_REFUSED): a GROUP BY reads other records.\n',
    });

    expect(refusalOfFailure(JSON.parse(JSON.stringify(answer)))).toEqual({
      code: 'ROOTS_QUERY_REFUSED',
      message: 'a GROUP BY reads other records.',
    });
    // A run refused by its gate says more than its refusal: its own answer.
    expect(
      refusalOfFailure({ ...answer, target: 'DEV', dryRun: false, elapsedMs: 3 }),
    ).toBeUndefined();
    expect(refusalOfFailure({ refusal: answer.refused })).toBeUndefined();
    expect(refusalOfFailure(undefined)).toBeUndefined();
  });
});
