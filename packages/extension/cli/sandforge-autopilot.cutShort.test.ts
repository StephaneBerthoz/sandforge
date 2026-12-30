import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(actual.loadOrg), makeConn: vi.fn(actual.makeConn) };
});
vi.mock('./sandforge-clone.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({
    read: async () => ({
      objectsRead: ['Account', 'Contact'],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 4,
    }),
  }),
}));

import { AutopilotExecutor } from '../src/modules/autopilot/AutopilotExecutor.js';
import { countingConnection, describeOf, largeOrg } from '../src/test/largeOrg';
import { typedWord } from './invocation.js';
import { main } from './sandforge-autopilot';
import { loadOrg, makeConn } from './sfSession.js';

/*
 * An org that refuses the whole call of the last object, as one past its
 * day's requests does: the objects before it are in the target, and what the
 * command answers has to say how many, which, and what deletes them.
 */

const LIMIT = 'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.';

/** A source of three accounts and two contacts, and a target that refuses each call `refuses` names. */
function orgs(refuses: (objectApiName: string) => boolean): void {
  const org = largeOrg();
  org.rows.Account = (org.rows.Account ?? []).slice(0, 3);
  org.rows.Contact = (org.rows.Contact ?? []).slice(0, 2).map((row) => ({
    ...row,
    AccountId: org.rows.Account?.[0]?.Id,
  }));
  const source = countingConnection(org);
  const target = countingConnection(org);
  let next = 0;
  const targetConn = {
    ...target.conn,
    query: async (soql: string) =>
      soql.includes('FROM Organization')
        ? { records: [{ Id: '00D000000000001AAA', IsSandbox: true }], totalSize: 1, done: true }
        : target.conn.query(soql),
    request: vi.fn(async () => ({
      DataStorageMB: { Max: 200, Remaining: 150 },
      DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
    })),
    sobject: (name: string) => ({
      describe: async () => describeOf(org, name),
      create: async (records: unknown[]) => {
        if (refuses(name)) {
          throw Object.assign(new Error(LIMIT), { errorCode: 'REQUEST_LIMIT_EXCEEDED' });
        }
        return records.map(() => ({
          id: `${name === 'Account' ? '001' : '003'}0000000000${String(++next).padStart(2, '0')}AAA`,
          success: true,
          errors: [],
        }));
      },
      update: async (records: Array<{ Id: string }>) =>
        records.map(({ Id }) => ({ id: Id, success: true, errors: [] })),
    }),
  };
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  }));
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? source.conn : targetConn) as never,
  );
}

const argv = (...rest: string[]): string[] => [
  'node',
  'sandforge-autopilot.ts',
  '--source',
  'SRC',
  '--target',
  'TGT',
  '--object',
  'Account',
  '--object',
  'Contact',
  ...rest,
];

interface Answer {
  result: {
    status: string;
    totalSuccess: number;
    totalFailure: number;
    totalNotSent?: number;
    fatalError?: string;
    stoppedObjects?: string[];
    objectOutcomes: Record<string, { written: number; threw?: string; notSent?: number }>;
  };
  created: Record<string, string[]>;
  runFile?: string;
}

describe('sandforge-autopilot: a run the org cuts after its first write', () => {
  let out: string[];
  let err: string[];
  let journals: string | undefined;

  beforeEach(() => {
    journals = process.env['SANDFORGE_JOURNAL_DIR'];
    process.env['SANDFORGE_JOURNAL_DIR'] = mkdtempSync(join(tmpdir(), 'autopilot-cut-'));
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
  });

  afterEach(() => {
    process.env['SANDFORGE_JOURNAL_DIR'] = journals;
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  /** The line that deletes what the run kept of itself. */
  const deletes = (): string => {
    const folder = join(process.env['SANDFORGE_JOURNAL_DIR'] ?? '', 'autopilot-runs');
    const [file] = readdirSync(folder);
    return `--remove ${typedWord(join(folder, file ?? ''))} --target TGT --preview`;
  };

  it('counts what is in the target when the org refuses the last object whole, and says what deletes it', async () => {
    orgs((name) => name === 'Contact');

    await main(argv('--json', '--fail-on-partial'));

    const answer = JSON.parse(out.join('')) as Answer;
    expect(answer.result).toMatchObject({
      status: 'partial',
      totalSuccess: 3,
      totalFailure: 0,
      // Refused with their call and not one by one: of the plan, and not in.
      totalNotSent: 2,
      objectOutcomes: { Account: { written: 3 }, Contact: { written: 0, notSent: 2 } },
    });
    expect(answer.created['Account']).toHaveLength(3);
    expect(answer.runFile).toBeDefined();
    expect(process.exitCode).toBe(3);
    const said = err.join('');
    expect(said).toContain('REQUEST_LIMIT_EXCEEDED');
    expect(said).toContain('Contact: 0 written, 0 refused, 2 not sent');
    expect(said.slice(said.lastIndexOf('to delete what the run created'))).toContain(deletes());

    out = [];
    await main(argv('--accept-second-copy'));
    expect(out.join('') + err.join('')).toContain(
      'written: 3   linked: 0   refused: 0   skipped: 0   not sent: 2',
    );
  });

  it('answers a run that died between two waves with its counts, the objects it did not reach and what deletes them, on 1', async () => {
    orgs(() => false);
    const prototype = AutopilotExecutor.prototype as unknown as {
      writeWave: (objects: readonly string[], ...rest: unknown[]) => Promise<void>;
    };
    const { writeWave } = prototype;
    vi.spyOn(prototype, 'writeWave').mockImplementation(function (this: unknown, objects, ...rest) {
      if (objects.includes('Contact')) return Promise.reject(new Error(LIMIT));
      return writeWave.call(this as never, objects, ...rest);
    });

    await main(argv());

    expect(process.exitCode).toBe(1);
    const said = err.join('') + out.join('');
    expect(said).toContain('status:  failure');
    expect(said).toContain('written: 3');
    expect(said).toContain(`the run died with: ${LIMIT}`);
    expect(said).toContain('not written, or not whole: Contact');
    expect(said.slice(said.lastIndexOf('to delete what the run created'))).toContain(deletes());
    expect(said).not.toContain('the stop came');

    out = [];
    err = [];
    await main(argv('--json', '--accept-second-copy'));
    const answer = JSON.parse(out.join('')) as Answer;
    expect(answer.result).toMatchObject({
      status: 'failure',
      totalSuccess: 3,
      fatalError: LIMIT,
      stoppedObjects: ['Contact'],
      objectOutcomes: { Contact: { written: 0, notSent: 2 } },
    });
    expect(answer.created['Account']).toHaveLength(3);
    expect(answer.runFile).toBeDefined();
  });
});
