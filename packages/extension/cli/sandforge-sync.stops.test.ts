/**
 * Where `sandforge-sync` stops before its first write, through the real
 * orchestrator over a pair of fake orgs. Refused for its files, a dry run
 * names the refusal under `wouldBeRefused`, with the code a real run is
 * refused with, and ends on the code the run ends on; a real run says it
 * under `"refused"` and on its `refused (CODE):` line. A dry run ended on 0
 * with `"wouldBeRefused": null`, and the real run on 1 with stdout empty. A
 * dry run stopped by an error a read met ends on 1, as the run does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import type { SyncSimulationResult } from '@sandforge/shared';
import { noFieldClassified } from '../src/test/noFieldClassified.js';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  })),
  makeConn: vi.fn(),
}));
// Nothing of the target's automation runs on the accounts.
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({
    read: async () => ({
      objectsRead: ['Account'],
      objects: [{ objectApiName: 'Account', flows: [], triggers: [] }],
      bypassGrants: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 0,
    }),
  }),
}));

import { makeConn } from './sfSession.js';
import { main } from './sandforge-sync.js';

/** The command line, after the script's own two words. */
const argv = (...rest: string[]): string[] => [
  'node',
  'sandforge-sync.ts',
  '--source',
  'SRC',
  '--target',
  'TGT',
  '--object',
  'Account',
  ...rest,
];

const field = (name: string, type: string, over: Record<string, unknown> = {}) => ({
  name,
  type,
  createable: true,
  updateable: true,
  queryable: true,
  nillable: true,
  defaultedOnCreate: false,
  length: 80,
  referenceTo: [],
  picklistValues: [],
  ...over,
});

const DESCRIBED = {
  name: 'Account',
  createable: true,
  updateable: true,
  recordTypeInfos: [],
  fields: [field('Id', 'id', { createable: false, updateable: false }), field('Name', 'string')],
};

/**
 * A source of two accounts and an empty sandbox target: each write to the
 * target, and each query of either org that names a file, in `events`. The
 * source's read of the accounts fails with `readFails` when given.
 */
function orgs(events: string[], readFails?: string): void {
  const page = (records: unknown[]) => ({ records, totalSize: records.length, done: true });
  const conn = (side: 'source' | 'target') => ({
    version: '66.0',
    query: async (soql: string) => {
      if (/ContentDocument|ContentVersion|Attachment/.test(soql)) events.push(`file query`);
      if (
        readFails !== undefined &&
        side === 'source' &&
        /^SELECT Id, Name FROM Account/.test(soql)
      ) {
        throw new Error(readFails);
      }
      if (soql.includes('FROM Organization')) {
        return page([{ Id: '00D000000000002AAA', IsSandbox: true }]);
      }
      if (/COUNT\(\)/.test(soql)) {
        return { records: [], totalSize: side === 'source' ? 2 : 0, done: true };
      }
      if (soql.includes('FROM Account') && side === 'source') {
        return page([
          { Id: '001000000000001AAA', Name: 'One' },
          { Id: '001000000000002AAA', Name: 'Two' },
        ]);
      }
      return page([]);
    },
    queryMore: async () => page([]),
    sobject: () => ({
      describe: async () => DESCRIBED,
      create: async (records: unknown[]) => {
        events.push('write');
        return records.map(() => ({ id: '001000000000010AAA', success: true, errors: [] }));
      },
    }),
    describe: async () => DESCRIBED,
    tooling: {
      query: async (soql: string) => noFieldClassified(soql),
      queryMore: async () => page([]),
    },
    request: async () => ({
      DataStorageMB: { Max: 200, Remaining: 150 },
      FileStorageMB: { Max: 200, Remaining: 150 },
      DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
      SingleEmail: { Max: 5_000, Remaining: 5_000 },
    }),
  });
  const source = conn('source');
  const target = conn('target');
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? source : target) as unknown as Connection,
  );
}

/** Thrown where the command would exit: a test reads the code. */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`exit ${code}`);
  }
}

describe('sandforge-sync, a run refused for its files', () => {
  let out: string[];
  let err: string[];

  beforeEach(() => {
    out = [];
    err = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      err.push(String(chunk));
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Exited(code);
    }) as never);
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  /** The exit code `main` ends on, once it has. */
  const exitOf = async (line: string[]): Promise<number | undefined> => {
    try {
      await main(line);
      return process.exitCode === undefined ? 0 : Number(process.exitCode);
    } catch (thrown: unknown) {
      if (thrown instanceof Exited) return thrown.code;
      throw thrown;
    }
  };

  /** Files copied by a run that anonymizes every personal field, not accepted as they are. */
  const anonymizingWithFiles = ['--files', '--anonymize-everything'];

  it('names it with --dry-run --json under wouldBeRefused, with the code a real run is refused with, and ends on 1 as the run does', async () => {
    const events: string[] = [];
    orgs(events);

    expect(await exitOf(argv(...anonymizingWithFiles, '--dry-run', '--json'))).toBe(1);
    const dry = JSON.parse(out.join('')) as {
      dryRun: boolean;
      simulation: SyncSimulationResult;
      wouldBeRefused?: string[];
      wouldBeRefusedCodes?: string[];
    };

    out.length = 0;
    err.length = 0;
    orgs(events);
    expect(await exitOf(argv(...anonymizingWithFiles, '--json'))).toBe(1);
    const real = JSON.parse(out.join('')) as {
      dryRun: boolean;
      refused: { code: string; message: string };
    };

    expect(real.dryRun).toBe(false);
    expect(real.refused).toEqual({
      code: 'FILES_NOT_ACCEPTED',
      message: expect.stringContaining('a file cannot be anonymized') as string,
    });
    // On stderr too, under its code: a CI log that keeps stderr alone shows why.
    expect(err.join('')).toContain(`refused (FILES_NOT_ACCEPTED): ${real.refused.message}`);
    expect(dry.dryRun).toBe(true);
    expect(dry.simulation.errorCode).toBe('FILES_NOT_ACCEPTED');
    expect(dry.wouldBeRefused).toEqual([real.refused.message]);
    expect(dry.wouldBeRefusedCodes).toEqual([real.refused.code]);
    // Nothing of a file read, nothing written, by either.
    expect(events).toEqual([]);
  });

  it('says it on its line in a dry run, where the simulation stopped, and ends on 1', async () => {
    orgs([]);

    expect(await exitOf(argv(...anonymizingWithFiles, '--dry-run'))).toBe(1);

    const said = out.join('');
    expect(said).toMatch(
      /\n {2}a run would be refused before it writes \(FILES_NOT_ACCEPTED\): This run anonymizes its records, and a file cannot be anonymized/,
    );
    expect(said).not.toContain('stopped at an object');
  });

  it('says it on its refused line in a real run, nothing written', async () => {
    const events: string[] = [];
    orgs(events);

    expect(await exitOf(argv(...anonymizingWithFiles))).toBe(1);

    expect(out.join('')).toMatch(
      /refused \(FILES_NOT_ACCEPTED\): This run anonymizes its records, and a file cannot be anonymized/,
    );
    expect(events).toEqual([]);
  });

  it('copies on with --files-as-is: no refusal of the files, in a dry run or a run', async () => {
    orgs([]);

    expect(
      await exitOf(argv(...anonymizingWithFiles, '--files-as-is', '--dry-run', '--json')),
    ).toBe(0);

    const dry = JSON.parse(out.join('')) as {
      simulation: SyncSimulationResult;
      wouldBeRefusedCodes?: string[];
    };
    expect(dry.simulation.error).toBeUndefined();
    expect(dry.wouldBeRefusedCodes).toBeUndefined();
  });

  it('ends a dry run stopped by an error a read met on 1, as the run it rehearses would end', async () => {
    orgs([], 'INVALID_FIELD: No such column');

    expect(await exitOf(argv('--dry-run', '--json'))).toBe(1);

    const dry = JSON.parse(out.join('')) as {
      simulation: SyncSimulationResult;
      wouldBeRefusedCodes?: string[];
    };
    expect(dry.simulation.error).toContain('INVALID_FIELD');
    // No refusal: an error, which no code names.
    expect(dry.simulation.errorCode).toBeUndefined();
    expect(dry.wouldBeRefusedCodes).toBeUndefined();
  });
});
