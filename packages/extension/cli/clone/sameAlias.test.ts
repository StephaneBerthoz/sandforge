import { afterEach, describe, expect, it, vi } from 'vitest';
import { refuseOneOrgBothWays, sameAliasRefusal } from './sameAlias.js';
import { failureAnswer } from '../jsonFailure.js';

/** Thrown in place of `process.exit`, as the process ends where it is called. */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

const SAME =
  '--source and --target both name DEV: a clone reads its records in one org and writes ' +
  'copies of them in another. Give --target the alias of the org to copy into. Nothing was ' +
  'read or written.';

describe('sameAliasRefusal', () => {
  it('refuses one alias given as the source and the target, in words that name it and the way out', () => {
    expect(sameAliasRefusal({ source: 'DEV', target: 'DEV' })).toBe(SAME);
  });

  it('lets two aliases through, however alike', () => {
    expect(sameAliasRefusal({ source: 'DEV', target: 'dev' })).toBeUndefined();
    expect(sameAliasRefusal({ source: 'SRC', target: 'DEV' })).toBeUndefined();
  });
});

describe('refuseOneOrgBothWays', () => {
  it('ends the clone on its line, exit 2, which the answer of its exit says under USAGE', () => {
    const stderr: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderr.push(String(chunk));
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new Exited(typeof code === 'number' ? code : undefined);
    });

    let exited: number | undefined;
    try {
      refuseOneOrgBothWays({ source: 'DEV', target: 'DEV' });
    } catch (err: unknown) {
      if (!(err instanceof Exited)) throw err;
      exited = err.code;
    }

    expect(exited).toBe(2);
    expect(stderr).toEqual([`${SAME}\n`]);
    expect(
      failureAnswer({ tool: 'sandforge-clone', exitCode: 2, stderr: stderr.join('') }).refused,
    ).toEqual({ code: 'USAGE', message: SAME });
  });

  it('says nothing, and goes on, for two aliases', () => {
    const write = vi.spyOn(process.stderr, 'write');
    const exit = vi.spyOn(process, 'exit');

    refuseOneOrgBothWays({ source: 'SRC', target: 'DEV' });

    expect(write).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });
});
