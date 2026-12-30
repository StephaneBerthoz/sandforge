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

  describe('of a call no answer came for, whose records the org may hold', () => {
    const runFile = '/runs of a seed/sandforge-seed-1.ndjson';
    const mayHold =
      'no answer came for 50 Asset it sent, and the org may hold them: ' +
      `--remove ${typedWord(runFile)} --sweep-list lists them, deleting nothing, and --remove ${typedWord(runFile)} --sweep ` +
      'deletes them';

    it('never says that it created nothing, nor to seed again before that call is settled', () => {
      const said = seedInterruptedLine({
        runFile,
        created: 0,
        left: [{ objectApiName: 'Asset', recordCount: 100 }],
        unanswered: [{ objectApiName: 'Asset', rows: 50 }],
      });

      expect(said).toBe(
        'interrupted: the seed stopped before it was through, with 100 Asset still to write; ' +
          `${mayHold}; the same seed made again takes nothing up: it writes every record anew, ` +
          'so settle that first',
      );
    });

    it('says it beside what deletes the records it knows of', () => {
      const said = seedInterruptedLine({
        runFile,
        created: 20,
        left: [],
        unanswered: [{ objectApiName: 'Asset', rows: 50 }],
      });

      expect(said).toBe(
        `interrupted: the seed stopped before it was through; ${runFile} keeps what it wrote, ` +
          `and --remove ${typedWord(runFile)} deletes it; ${mayHold} with the rest; the same seed made again ` +
          'takes nothing up: it writes every record anew, so delete these and settle that first',
      );
    });

    it('says it of one an error stopped, those records in none of the counts left to write', () => {
      const unanswered = [{ objectApiName: 'Contact', rows: 30 }];
      const left = leftOfCreated(
        [
          { objectApiName: 'Account', recordCount: 10 },
          { objectApiName: 'Contact', recordCount: 60 },
        ],
        [{ objectApiName: 'Account', ids: Array<string>(10).fill('001') }],
        unanswered,
      );

      expect(left).toEqual([{ objectApiName: 'Contact', recordCount: 30 }]);
      expect(seedLeftLines(left, { unanswered, runFile })).toEqual([
        'no answer came for 30 Contact it sent, and the org may hold them: ' +
          `--remove ${typedWord(runFile)} --sweep-list lists them, deleting nothing, and --remove ${typedWord(runFile)} ` +
          '--sweep deletes them with the rest',
        'not written, or refused: 30 Contact; the same seed made again takes nothing up: it ' +
          'writes every record anew, so delete these and settle that first',
      ]);
      expect(seedLeftLines([], { unanswered, runFile })).toHaveLength(1);
    });

    it('counts what an object written after the call still had to write', () => {
      expect(
        leftOfCreated(
          [
            { objectApiName: 'Account', recordCount: 10 },
            { objectApiName: 'Contact', recordCount: 60 },
          ],
          [{ objectApiName: 'Contact', ids: Array<string>(20).fill('003') }],
          [{ objectApiName: 'Account', rows: 10 }],
        ),
      ).toEqual([{ objectApiName: 'Contact', recordCount: 40 }]);
    });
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

  it('counts what the org refused of an object before the last, whatever the order they are written in', () => {
    expect(
      leftOfCreated(
        [
          { objectApiName: 'Contact', recordCount: 60 },
          { objectApiName: 'Account', recordCount: 10 },
        ],
        [
          { objectApiName: 'Account', ids: Array<string>(8).fill('001') },
          { objectApiName: 'Contact', ids: Array<string>(20).fill('003') },
        ],
      ),
    ).toEqual([
      { objectApiName: 'Contact', recordCount: 40 },
      { objectApiName: 'Account', recordCount: 2 },
    ]);
  });
});
