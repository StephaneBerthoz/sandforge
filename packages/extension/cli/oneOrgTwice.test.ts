import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SalesforceOrg } from '@sandforge/shared';

vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));

import { failureAnswer } from './jsonFailure.js';
import { oneOrgTwiceRefusal, refuseOneOrgTwice } from './oneOrgTwice.js';
import type { PanelHost } from './panelHost.js';
import { main as autopilot } from './sandforge-autopilot.js';
import { main as clone } from './sandforge-clone.js';
import { main as compare } from './sandforge-compare.js';
import { main as sync } from './sandforge-sync.js';
import { loadOrg, makeConn } from './sfSession.js';

const WHY = 'a sync copies the records of one org into another';
/** One org, its id as `sf` writes it, 18 characters or 15. */
const DEV = { alias: 'DEV', orgId: '00D000000000001AAA' };
const DEV_BY_USERNAME = { alias: 'admin@example.test', orgId: '00D000000000001' };
const OTHER = { alias: 'QA', orgId: '00D000000000002AAA' };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('oneOrgTwiceRefusal', () => {
  it('refuses an alias and the username of the same org, both named, with the way out', () => {
    expect(oneOrgTwiceRefusal(DEV, DEV_BY_USERNAME, WHY)).toBe(
      '--source DEV and --target admin@example.test are the same org, by the Organization Id of ' +
        'each: a sync copies the records of one org into another. Give --target the alias of ' +
        'another org. Nothing was read or written.',
    );
  });

  it('refuses one alias given twice, whether its id is known or not', () => {
    expect(oneOrgTwiceRefusal({ alias: 'DEV' }, { alias: 'DEV' }, WHY)).toContain(
      '--source and --target both name DEV',
    );
  });

  it('lets two orgs through, and two aliases of which one shows no id', () => {
    expect(oneOrgTwiceRefusal(DEV, OTHER, WHY)).toBeUndefined();
    expect(oneOrgTwiceRefusal(DEV, { alias: 'QA' }, WHY)).toBeUndefined();
    expect(oneOrgTwiceRefusal({ alias: 'DEV' }, { alias: 'QA' }, WHY)).toBeUndefined();
  });
});

describe('refuseOneOrgTwice', () => {
  it('ends the command on its line, exit 2, which the answer of its exit says under USAGE', () => {
    const stderr: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderr.push(String(chunk));
      return true;
    });
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exited');
    });

    expect(() => refuseOneOrgTwice(DEV, DEV_BY_USERNAME, WHY)).toThrow('exited');

    expect(exit).toHaveBeenCalledWith(2);
    expect(
      failureAnswer({ tool: 'sandforge-sync', exitCode: 2, stderr: stderr.join('') }).refused.code,
    ).toBe('USAGE');
  });

  it('goes on for two orgs', () => {
    const exit = vi.spyOn(process, 'exit');
    refuseOneOrgTwice(DEV, OTHER, WHY);
    expect(exit).not.toHaveBeenCalled();
  });
});

describe('the commands of two orgs, given an alias and the username of one', () => {
  /** Thrown in place of `process.exit`, as the process ends where it is called. */
  class Exited extends Error {
    constructor(readonly code: number | undefined) {
      super(`process.exit(${String(code)})`);
    }
  }
  const LINE = ['--source', DEV.alias, '--target', DEV_BY_USERNAME.alias];
  let stderr: string[];

  beforeEach(() => {
    stderr = [];
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new Exited(typeof code === 'number' ? code : undefined);
    });
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderr.push(String(chunk));
      return true;
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(makeConn).mockReset();
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: DEV_BY_USERNAME.alias,
      instanceUrl: 'https://dev.example.invalid',
      accessToken: 'token',
      orgId: DEV.orgId,
    }));
  });

  afterEach(() => {
    process.exitCode = undefined;
  });

  /** The code the command ended on. */
  async function endOf(play: () => Promise<unknown>): Promise<number | undefined> {
    try {
      await play();
    } catch (err: unknown) {
      if (err instanceof Exited) return err.code;
      throw err;
    }
    return typeof process.exitCode === 'number' ? process.exitCode : undefined;
  }

  it.each([
    ['clone', clone, ['--record', '001000000000001AAA']],
    ['sync', sync, ['--object', 'Account']],
    ['autopilot', autopilot, ['--object', 'Account']],
  ] as const)(
    '%s is refused before either org is asked anything, its dry run too',
    async (name, main, what) => {
      for (const more of [[], ['--dry-run']]) {
        stderr.length = 0;
        const argv = ['node', `sandforge-${name}.ts`, ...LINE, ...what, ...more];
        expect(await endOf(() => main(argv))).toBe(2);
        expect(stderr.join('')).toContain(
          '--source DEV and --target admin@example.test are the same org',
        );
      }
      expect(makeConn).not.toHaveBeenCalled();
    },
  );

  it('compare is refused once both orgs answered, and asks for no comparison', async () => {
    const request = vi.fn();
    const host = {
      posted: [],
      connect: async () =>
        ({ id: DEV.orgId, orgId: DEV.orgId, orgType: 'Sandbox' }) as unknown as SalesforceOrg,
      request,
    } as unknown as PanelHost;

    const argv = ['node', 'sandforge-compare.ts', ...LINE, '--op', 'data'];
    expect(await endOf(() => compare(argv, { createHost: () => host }))).toBe(2);
    expect(stderr.join('')).toContain(
      '--source DEV and --target admin@example.test are the same org',
    );
    expect(request).not.toHaveBeenCalled();
  });
});
