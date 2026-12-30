import { describe, expect, it } from 'vitest';
import { typedWord } from './invocation.js';
import { mayHoldWords, rowsUnansweredIn, rowsUnansweredOf } from './unansweredRows.js';

const at = '2026-12-05T13:45:00.000Z';
const end = { at, status: 'partial' as const };

describe('the rows of a stopped run no answer came for', () => {
  it('are those of its broken calls and of its jobs not read back, each object once', () => {
    expect(
      rowsUnansweredOf({
        end,
        // Of a run that ended, the last call its file names was answered since.
        inFlight: { objectApiName: 'Case', rows: 5, at },
        brokenCalls: [
          { objectApiName: 'Asset', rows: 50, at },
          { objectApiName: 'Contact', rows: 2, at },
          { objectApiName: 'Asset', rows: 7, at },
        ],
        jobs: [{ objectApiName: 'Contact', rows: 250, at, job: '750000000000001AAA' }],
      }),
    ).toEqual([
      { objectApiName: 'Asset', rows: 57 },
      { objectApiName: 'Contact', rows: 252 },
    ]);
  });

  it('are none of a run no file keeps, or whose file does not read', async () => {
    expect(rowsUnansweredOf(undefined)).toEqual([]);
    expect(await rowsUnansweredIn(undefined, 'r')).toEqual([]);
    expect(await rowsUnansweredIn({ get: () => Promise.reject(new Error('EACCES')) }, 'r')).toEqual(
      [],
    );
  });

  it('are said with what lists them and what deletes them', () => {
    const rows = [
      { objectApiName: 'Asset', rows: 50 },
      { objectApiName: 'Contact', rows: 2 },
    ];
    const file = '/runs of a seed/run-1.ndjson';

    expect(mayHoldWords(rows, 'TGT', file, true)).toBe(
      'no answer came for 50 Asset, 2 Contact it sent, and TGT may hold them: ' +
        `--remove ${typedWord(file)} --sweep-list lists them, deleting nothing, and ` +
        `--remove ${typedWord(file)} --sweep deletes them with the rest`,
    );
    expect(mayHoldWords(rows, 'TGT', undefined, false)).toContain(
      'and --remove <run file> --sweep deletes them',
    );
  });
});
