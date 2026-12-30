import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noFieldClassified } from '../src/test/noFieldClassified.js';

// What the org runs as a masking writes its records: nothing.
vi.mock('../src/modules/forge/TargetAutomationReader.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/modules/forge/TargetAutomationReader.js')>()),
  TargetAutomationReader: class {
    read(_orgId: string, objects: readonly string[]) {
      return Promise.resolve({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      });
    }
  },
}));

// The org is reached through these three, and through nothing else.
vi.mock('./sfSession.js', () => ({ loadOrg: vi.fn() }));
vi.mock('../src/core/connection/AuthProvider.js', () => ({
  AuthProvider: class {
    validateConnection = validateConnection;
  },
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

const validateConnection = vi.hoisted(() => vi.fn());

import { loadOrg } from './sfSession.js';
import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import { SlicedOrg, asOneOrg, type SlicedRow } from '../src/test/slicedOrg.js';
import { main } from './sandforge-dataops';
import { parseArgs as emptyArgs } from './sandforge-empty';

/*
 * The emails of an org on the command line: Salesforce lets no one change one
 * sent or received, and says of each of its fields that it may be. A dry run
 * said "A real run would go", the run masked none, and its way out was a
 * --resume the org refuses for good.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const SENT = '3';
const DRAFT = '5';

function email(n: number, Status: string): SlicedRow {
  return {
    Id: `02s${String(n).padStart(12, '0')}AAA`,
    Subject: `Letter ${n}`,
    FromName: `Isaure Quill ${n}`,
    FromAddress: `isaure${n}@example.com`,
    Status,
    CreatedDate: '2020-01-01T00:00:00.000Z',
  };
}

const LETTERS = "Subject LIKE 'Letter%'";

describe('sandforge-dataops over emails', () => {
  let stdout: string;
  let stderr: string;
  let store: string;
  let emails: SlicedOrg;

  beforeEach(() => {
    vi.clearAllMocks();
    store = mkdtempSync(join(tmpdir(), 'sandforge-dataops-emails-'));
    process.exitCode = undefined;
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });
    vi.mocked(loadOrg).mockResolvedValue({
      alias: 'ORG',
      username: 'user@example.com',
      instanceUrl: 'https://org.example.com',
      accessToken: 'token',
    });
    validateConnection.mockResolvedValue({
      userId: '005000000000001AAA',
      username: 'user@example.com',
      displayName: 'User',
      orgId: '00D000000000001AAA',
      orgName: 'Example',
      orgType: 'Developer Edition',
      isSandbox: false,
    });
    emails = new SlicedOrg([email(1, SENT), email(2, SENT)], { objectApiName: 'EmailMessage' });
    vi.mocked(getJsforceConnection).mockResolvedValue(
      Object.assign(asOneOrg([emails]), {
        tooling: { query: async (soql: string) => noFieldClassified(soql) },
      }) as never,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    rmSync(store, { recursive: true, force: true });
  });

  /** Run `anonymize` over the emails with `line`, and the exit code it ended on. */
  async function run(...line: string[]): Promise<number | undefined> {
    stdout = '';
    stderr = '';
    process.exitCode = undefined;
    const asked = ['--object', 'EmailMessage', '--where', LETTERS, '--anonymize-everything'];
    const words = ['anonymize', '--org', 'ORG', ...asked, ...line, '--store', store];
    try {
      await main(['node', 'sandforge-dataops.ts', ...words]);
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
    return typeof process.exitCode === 'number' ? process.exitCode : undefined;
  }

  const updated = (): string[] =>
    emails.journal.flatMap(({ kind, ids = [] }) => (kind === 'update' ? ids : []));

  it('refuses a masking of emails sent or received alone, in its dry run as in its run, and gives a line that works', async () => {
    expect(await run('--dry-run')).toBe(1);
    const rehearsed = stdout + stderr;
    expect(rehearsed).toContain('EmailMessage: 0 record(s) to mask');
    expect(rehearsed).toContain('2 email record(s) sent or received');
    expect(rehearsed).toContain('a run would be refused: Nothing was masked: ');
    expect(rehearsed).not.toContain('A real run would go');

    expect(await run('--yes')).toBe(1);
    const said = stdout + stderr;
    expect(said).toContain('RECORDS_NEVER_CHANGED');
    expect(said).not.toContain('--resume');
    expect(updated()).toEqual([]);

    // The line it gives is one the command it names reads.
    const line = /sandforge empty (--target .+? --dry-run)/.exec(said)?.[1] ?? '';
    expect(emptyArgs(['node', 'sandforge-empty.ts', ...line.split(' ')])).toMatchObject({
      target: 'ORG',
      dryRun: true,
      request: { mode: 'objects', objects: ['EmailMessage'] },
    });
  });

  it('says the refusal under --json, with its code', async () => {
    expect(await run('--dry-run', '--json')).toBe(1);
    expect(JSON.parse(stdout)).toMatchObject({
      wouldBeRefusedCodes: ['RECORDS_NEVER_CHANGED'],
    });

    expect(await run('--yes', '--json')).toBe(1);
    expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'RECORDS_NEVER_CHANGED' } });
  });

  it('masks a draft, exits 3 for the others, and leaves nothing to resume', async () => {
    emails.insert(email(3, DRAFT));

    expect(await run('--dry-run')).toBeUndefined();
    const rehearsed = stdout + stderr;
    expect(rehearsed).toContain('EmailMessage: 1 record(s) to mask');
    expect(rehearsed).toContain('2 email record(s) sent or received');
    expect(rehearsed).toContain('--target ORG --objects EmailMessage --dry-run');

    expect(await run('--yes')).toBe(3);
    const said = stdout + stderr;
    expect(updated()).toEqual([email(3, DRAFT).Id]);
    expect(emails.row(email(3, DRAFT).Id)?.FromName).not.toContain('Isaure');
    expect(said).toContain('still original 2, 2 of them no one may change');
    expect(said).not.toContain('--resume');

    expect(await run('--resume', '--yes')).toBe(1);
    expect(stdout + stderr).toContain('There is nothing to resume');
    expect(stdout + stderr).not.toContain('waits');
  });
});
