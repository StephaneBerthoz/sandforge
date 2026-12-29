import { describe, it, expect } from 'vitest';
import { cloneErrorLines } from './errorLines.js';

describe('cloneErrorLines', () => {
  it('says each object refused with every sample kept, and what to do once under them', () => {
    const refusal = 'INVALID_CROSS_REFERENCE_KEY: Cannot select a person account: 001000000000001';
    const lines = cloneErrorLines([
      {
        stage: 'insert',
        objectApiName: 'Contact',
        failedCount: 2,
        attemptedCount: 9,
        samples: [
          { recordSummary: 'first contact', messages: [refusal] },
          { recordSummary: 'second contact', messages: [refusal] },
        ],
      },
    ]);

    expect(lines.slice(0, -1)).toEqual([
      '',
      'errors (1 object(s)):',
      '  [insert] Contact  2/9',
      '    first contact',
      `      └ ${refusal}`,
      '    second contact',
      `      └ ${refusal}`,
    ]);
    expect(lines.at(-1)).toContain('    what to do: the account it names is a person account');
  });

  it('says nothing of a run without a refusal', () => {
    expect(cloneErrorLines([])).toEqual([]);
  });
});
