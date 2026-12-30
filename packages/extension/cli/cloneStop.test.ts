import { afterEach, describe, expect, it, vi } from 'vitest';
import { codeOfAStoppedClone, sayCloneStop, statusOfACutClone } from './cloneStop.js';
import { interruptedLine } from './cloneTakeUp.js';

const CUT_NOTHING = 'the stop cut nothing of the clone short: it ends as it would have without it';

afterEach(() => vi.restoreAllMocks());

describe('codeOfAStoppedClone', () => {
  it.each([
    ['no stop', {}, 3, []],
    ['a stop once the last write was through', { signal: 'SIGTERM', afterwards: true }, 3, 'over'],
    ['one that left nothing', { signal: 'SIGTERM', leftSome: false }, 3, 'over'],
    ['one that left orders drafts', { signal: 'SIGTERM', leftSome: true }, 143, 'cut'],
    [
      'one come since, of a clone the target left drafts of',
      { signal: 'SIGINT', afterwards: true, leftSome: true },
      3,
      'over',
    ],
  ] as const)('of %s, ends on the right code', (_, stop, code, said) => {
    const lines: string[] = [];

    expect(
      codeOfAStoppedClone(
        {
          afterwards: false,
          leftSome: false,
          summaryPath: '/tmp/run.json',
          journal: '/tmp/run',
          ...stop,
        },
        3,
        (line) => lines.push(line),
      ),
    ).toBe(code);

    expect(lines).toEqual(
      said === 'over'
        ? [CUT_NOTHING]
        : said === 'cut'
          ? [interruptedLine('/tmp/run.json', '/tmp/run')]
          : [],
    );
  });
});

describe('statusOfACutClone', () => {
  const nothing = {
    successCount: 0,
    updatedCount: 0,
    linkedCount: 0,
    failedCount: 0,
    failedReads: [],
  };
  it.each([
    ['one stopped before the target refused it anything', { successCount: 4 }, true, 'partial'],
    ['one that wrote some and lost others', { successCount: 4, failedCount: 1 }, true, 'partial'],
    ['one that produced only failures', { failedCount: 2 }, true, 'failure'],
    ['one that had sent nothing', {}, true, 'partial'],
    ['one an error ended, whatever it wrote', { successCount: 4 }, false, 'failure'],
  ] as const)('of %s, says it ended %4$s', (_, counts, byTheUser, status) => {
    expect(statusOfACutClone({ ...nothing, ...counts }, byTheUser)).toBe(status);
  });
});

describe('sayCloneStop', () => {
  it.each([
    [false, 'the clone stops after the call under way, and says what it created'],
    [true, 'the clone is over, and the command ends once it has said what it wrote'],
  ])('says what the stop does (over: %s)', (over, words) => {
    const written = vi.spyOn(process.stderr, 'write').mockReturnValue(true);

    sayCloneStop('SIGTERM', over);

    expect(written.mock.calls.map(([line]) => String(line)).join('')).toContain(
      `interrupted: ${words} (a second signal ends it at once)`,
    );
  });
});
