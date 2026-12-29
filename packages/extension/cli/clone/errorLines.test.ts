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

  it('says apart the rows an earlier part of the run lost, which this one counts in no error', () => {
    const earlier = (objectApiName: string, rows: number, codes: string[]) => ({
      stage: 'scope' as const,
      objectApiName,
      failedCount: 0,
      attemptedCount: 0,
      samples: [{ recordSummary: '(of an earlier part)', messages: ['said below'] }],
      refusedEarlier: { rows, codes },
    });

    const lines = cloneErrorLines([
      earlier('OrderItem', 1, ['FIELD_CUSTOM_VALIDATION_EXCEPTION']),
      earlier('Contact', 12, []),
    ]);

    expect(lines).toEqual([
      '',
      'refused or held back by an earlier part of this run, not sent again (2 object(s)):',
      '  OrderItem  1 record(s) — FIELD_CUSTOM_VALIDATION_EXCEPTION',
      '  Contact  12 record(s)',
      '  This part counts none of them. Why is in the summary the earlier part ended on.',
    ]);
  });

  it('says nothing of a run without a refusal', () => {
    expect(cloneErrorLines([])).toEqual([]);
  });
});
