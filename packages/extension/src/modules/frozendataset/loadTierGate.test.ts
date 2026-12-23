import { describe, expect, it } from 'vitest';
import type { SafetyTier } from '../../core/precheck/ProductionGuard.js';
import { LoadGuardError } from './LoadGuards.js';
import type { FrozenLoadProgressEvent } from './loadTypes.js';
import { endOfACheck, gateLoadTier } from './loadTierGate.js';

function judged(orgTier: SafetyTier, stagingReplay?: true) {
  const lines: FrozenLoadProgressEvent[] = [];
  let refused: unknown;
  try {
    gateLoadTier(
      { orgId: 'org-2', orgName: 'UAT', orgTier, ...(stagingReplay ? { stagingReplay } : {}) },
      (line) => lines.push(line),
    );
  } catch (err: unknown) {
    refused = err;
  }
  return { lines, refused };
}

describe('gateLoadTier', () => {
  it.each(['production', 'staging'] as const)(
    'refuses a %s org on the lines of the safety checks',
    (orgTier) => {
      const { lines, refused } = judged(orgTier);

      expect(refused).toBeInstanceOf(LoadGuardError);
      expect(refused).toMatchObject({ code: 'non-sandbox' });
      expect(lines.map(({ phase, status }) => [phase, status])).toEqual([
        ['guards', 'started'],
        ['guards', 'error'],
      ]);
      expect(lines[1]?.message).toBe(`Safety checks not passed — ${(refused as Error).message}`);
    },
  );

  it.each(['development', 'scratch'] as const)(
    'says nothing of a %s org, which the load judges with its other guards',
    (orgTier) => {
      expect(judged(orgTier)).toEqual({ lines: [], refused: undefined });
    },
  );

  it('lets a replay the person confirmed into a sandbox marked Staging', () => {
    expect(judged('staging', true)).toEqual({ lines: [], refused: undefined });
  });
});

describe('endOfACheck', () => {
  it('says what the check could not say, and why', () => {
    expect(endOfACheck('guards', 2, 'Schema not aligned', new Error('no answer'))).toEqual({
      phase: 'guards',
      status: 'error',
      progress: 2,
      message: 'Schema not aligned — no answer',
    });
  });
});
