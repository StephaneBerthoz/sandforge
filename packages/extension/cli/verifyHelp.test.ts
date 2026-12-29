import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PARTIAL_REASONS } from '../src/modules/forge/partialReasons.js';
import { parseArgs as cloneArgs } from './sandforge-clone.js';
import { parseArgs as envArgs } from './sandforge-env.js';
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

/** The reasons a verification ends partial for that a passage found in a text leaves out. */
function missingFrom(found: readonly string[] | null): string[] {
  const passage = found?.[1];
  expect(passage).toBeDefined();
  return PARTIAL_REASONS.map(({ said }) => said).filter((said) => !passage?.includes(said));
}

afterEach(() => vi.restoreAllMocks());

describe('the help of --verify', () => {
  it.each([
    ['sandforge-clone.ts', cloneArgs],
    ['sandforge-seed.ts', seedArgs],
    ['sandforge-sync.ts', syncArgs],
  ])('names every reason a verification ends on 3 for (%s)', (command, parse) => {
    // The one list of them, in the passage of --verify, before what exits 4.
    expect(
      missingFrom(
        /(?:3 when PARTIAL|3 partial)(.+?)4 (?:when UNSTABLE|unstable)/.exec(
          helpOf(command, parse),
        ),
      ),
    ).toEqual([]);
  });
});

describe('what else says why a verification ended partial', () => {
  it('names every reason in the help of an environment, whose forge resources are verified', () => {
    const help = helpOf('sandforge-env.ts', envArgs);
    expect(
      missingFrom(/the clone verifies what it created(.+?)A source that is/.exec(help)),
    ).toEqual([]);
  });

  it('names every reason in the heading of the panel, which the list under it details', () => {
    const { forgeRun } = JSON.parse(
      readFileSync(join(__dirname, '../../webview/src/i18n/locales/en.json'), 'utf8'),
    ) as { forgeRun: { verify: { verdictPartial: string } } };
    expect(missingFrom([forgeRun.verify.verdictPartial, forgeRun.verify.verdictPartial])).toEqual(
      [],
    );
  });
});
