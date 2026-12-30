import { describe, expect, it } from 'vitest';
import { typedWord } from './invocation.js';
import { leftOfCreated, seedInterruptedLine, seedLeftLines } from './seedStop.js';

const LEFT = [
  { objectApiName: 'Contact', recordCount: 40 },
  { objectApiName: 'Case', recordCount: 12 },
];
const AGAIN =
  'the same seed made again takes nothing up: it writes every record anew, so delete these first';

describe('what a seed stopped before its end says last', () => {
  it('names what it still had to write, what deletes what it wrote, and what the same seed does', () => {
    const runFile = '/runs of a seed/sandforge-seed-1.ndjson';

    expect(seedInterruptedLine({ runFile, created: 20, left: LEFT })).toBe(
      'interrupted: the seed stopped before it was through, with 40 Contact, 12 Case still to ' +
        `write; ${runFile} keeps what it wrote, and --remove ${typedWord(runFile)} deletes it; ` +
        AGAIN,
    );
  });

  it('sends to the summary what no file keeps', () => {
    expect(seedInterruptedLine({ created: 20, left: [] })).toBe(
      'interrupted: the seed stopped before it was through; the summary above says what it ' +
        `wrote, and --remove deletes it, given that summary saved to a file (--json); ${AGAIN}`,
    );
  });

  it('has nothing to delete of a seed stopped before its first record', () => {
    expect(seedInterruptedLine({ created: 0, left: LEFT })).toBe(
      'interrupted: the seed stopped before it was through, with 40 Contact, 12 Case still to ' +
        'write; it created nothing, and the same seed made again writes all',
    );
  });

  it('says the same of one its file or an error stopped, from what its file keeps it created', () => {
    const left = leftOfCreated(
      [
        { objectApiName: 'Account', recordCount: 10 },
        { objectApiName: 'Contact', recordCount: 60 },
        { objectApiName: 'Case', recordCount: 12 },
      ],
      [
        { objectApiName: 'Account', ids: Array<string>(10).fill('001') },
        { objectApiName: 'Contact', ids: Array<string>(20).fill('003') },
      ],
    );

    expect(left).toEqual(LEFT);
    expect(seedLeftLines(left)).toEqual([`not written, or refused: 40 Contact, 12 Case; ${AGAIN}`]);
    expect(seedLeftLines([])).toEqual([]);
  });
});
