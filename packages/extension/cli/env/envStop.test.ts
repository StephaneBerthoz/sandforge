import { describe, it, expect } from 'vitest';
import { stopCut, verbExit, wentThrough } from './envStop.js';

/** The code a verb ends with, and what it said of its stop. */
function ended(
  stop: Parameters<typeof verbExit>[0],
  work: number,
): { code: number; said: string[] } {
  const said: string[] = [];
  const code = verbExit(stop, work, 'the apply', (line) => said.push(line));
  return { code, said };
}

describe('the code a verb of an environment ends with', () => {
  it('is its work’s when no stop came, and nothing is said', () => {
    expect(ended({ cut: false }, 3)).toEqual({ code: 3, said: [] });
  });

  it('is its work’s when the stop cut nothing, and says so', () => {
    expect(ended({ by: 'SIGTERM', cut: false }, 0)).toEqual({
      code: 0,
      said: ['the stop cut nothing of the apply short: it ends as it would have without it'],
    });
  });

  it('is the signal’s when the stop left something undone, or stopped a script of it', () => {
    expect(ended({ by: 'SIGTERM', cut: true }, 0)).toEqual({ code: 143, said: [] });
    // The script heard a SIGINT, which is what its runner sends it.
    expect(ended({ by: 'SIGTERM', code: 130, cut: false }, 0)).toEqual({ code: 143, said: [] });
  });

  it('is the script’s when a signal of its own stopped it', () => {
    expect(ended({ code: 130, cut: true }, 0)).toEqual({ code: 130, said: [] });
    expect(stopCut({ cut: true })).toBe(false);
  });

  it('takes a script that left records, or found nothing stable, for one that went through', () => {
    expect([0, 3, 4].map(wentThrough)).toEqual([true, true, true]);
    expect([1, 2, 130, 143].map(wentThrough)).toEqual([false, false, false, false]);
  });
});
