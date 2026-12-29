import { afterEach, describe, expect, it, vi } from 'vitest';
import { PARTIAL_REASONS } from '../src/modules/forge/partialReasons.js';
import { parseArgs as cloneArgs } from './sandforge-clone.js';
import { parseArgs as seedArgs } from './sandforge-seed.js';
import { parseArgs as syncArgs } from './sandforge-sync.js';

/** The help a command prints, on one line, its lines' indents gone. */
function helpOf(command: string, parse: (argv: string[]) => unknown): string {
  const printed: string[] = [];
  const keep = (text: unknown): boolean => {
    printed.push(String(text));
    return true;
  };
  vi.spyOn(process.stdout, 'write').mockImplementation(keep);
  vi.spyOn(console, 'log').mockImplementation(keep);
  vi.spyOn(process, 'exit').mockImplementation(() => {
    throw new Error('exit');
  });
  expect(() => parse(['node', command, '--help'])).toThrow('exit');
  return printed.join('\n').replace(/\s+/g, ' ');
}

afterEach(() => vi.restoreAllMocks());

describe('the help of --verify', () => {
  it.each([
    ['sandforge-clone.ts', cloneArgs],
    ['sandforge-seed.ts', seedArgs],
    ['sandforge-sync.ts', syncArgs],
  ])('names every reason a verification ends on 3 for (%s)', (command, parse) => {
    const help = helpOf(command, parse);
    // The one list of them, in the passage of --verify, before what exits 4.
    const partial = /(?:3 when PARTIAL|3 partial)(.+?)4 (?:when UNSTABLE|unstable)/.exec(help)?.[1];
    expect(partial).toBeDefined();
    const missing = PARTIAL_REASONS.map(({ said }) => said).filter(
      (said) => !partial?.includes(said),
    );
    expect(missing).toEqual([]);
  });
});
