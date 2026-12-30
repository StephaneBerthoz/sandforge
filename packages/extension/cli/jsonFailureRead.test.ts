import { describe, expect, it } from 'vitest';
import { failureAnswer } from './jsonFailure.js';
import { refusalOfFailure } from './jsonFailureRead.js';
import { refusedSummary } from './runRefused.js';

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
    // A run refused by its gate says more than its refusal: its own answer,
    // which gives no exit code.
    const ofItsGate = refusedSummary(
      { tool: 'sandforge-clone', source: 'SRC', target: 'DEV', elapsedMs: 3 },
      answer.refused,
    );
    expect(refusalOfFailure(JSON.parse(ofItsGate))).toBeUndefined();
    expect(refusalOfFailure({ refusal: answer.refused })).toBeUndefined();
    expect(refusalOfFailure(undefined)).toBeUndefined();
  });

  it('gives that of a clone that could not type its target, which names its orgs beside', () => {
    const refused = { code: 'ORG_UNTYPED', message: 'DEV did not answer.' };
    const answer = { tool: 'sandforge-clone', source: 'SRC', target: 'DEV', dryRun: true };

    expect(refusalOfFailure({ ...answer, exitCode: 1, refused, elapsedMs: 3 })).toEqual(refused);
    expect(refusalOfFailure({ ...answer, exitCode: 1, refused, result: {} })).toBeUndefined();
  });

  it('gives that of a run an error ended once it had written, which says what it wrote beside', () => {
    const refused = { code: 'FAILED', message: 'TotalRequests Limit exceeded.' };
    const done = {
      source: 'SRC',
      target: 'DEV',
      result: { status: 'failure', objectResults: [] },
      created: { runFile: '/home/ci/.sandforge/sync-runs/a.ndjson', objects: [] },
    };
    const answer = failureAnswer(
      { tool: 'sandforge-sync', exitCode: 1, stderr: `${refused.message}\n` },
      [],
      done,
    );

    expect(answer).toEqual({ tool: 'sandforge-sync', exitCode: 1, refused, ...done });
    expect(refusalOfFailure(JSON.parse(JSON.stringify(answer)))).toEqual(refused);
  });
});
