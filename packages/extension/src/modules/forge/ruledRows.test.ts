import { describe, it, expect } from 'vitest';
import type { ForgeGap } from '@sandforge/shared';
import { allowanceAnswerOf, objectsARuleMayBlock } from './ruledRows.js';

/** What a duplicate rule of the target does on insert, as Review reads it. */
function ruleOn(objectApiName: string, action: 'allow' | 'block' | 'unknown'): ForgeGap {
  return {
    id: `${objectApiName}-${action}`,
    kind: 'duplicate_rule',
    severity: action === 'allow' ? 'info' : 'warning',
    source: 'metadata',
    objectApiName,
    rows: 0,
    detail: { rule: 'A rule', action },
    decisions: ['ignore'],
  };
}

describe('objectsARuleMayBlock', () => {
  it('counts the objects a rule blocks an insert of, or may, and none a rule only alerts on', () => {
    expect(
      objectsARuleMayBlock([
        ruleOn('Account', 'allow'),
        ruleOn('Contact', 'block'),
        ruleOn('Lead', 'unknown'),
        { ...ruleOn('Case', 'block'), kind: 'validation_rule' },
      ]),
    ).toEqual(new Set(['Contact', 'Lead']));
  });
});

describe('allowanceAnswerOf', () => {
  it('hands the run the requests counted for those rows apart from its smaller calls', () => {
    const parts = { run: 100, duplicates: 200 };

    expect(allowanceAnswerOf({ estimate: 300, remaining: 700, parts })).toEqual({
      splitAllowance: 200,
      ruledRows: 200,
    });
    // Counted against a target that would not say what it has left, too.
    expect(allowanceAnswerOf({ estimate: 300, parts })).toEqual({ ruledRows: 200 });
    // Left out of the estimate, or none to count: its smaller calls alone.
    const without = { estimate: 100, remaining: 200, parts: { run: 100, duplicates: 0 } };
    expect(allowanceAnswerOf(without)).toEqual({ splitAllowance: 50 });
    expect(allowanceAnswerOf({ estimate: 1, remaining: 3 })).toEqual({ splitAllowance: 1 });
  });
});
