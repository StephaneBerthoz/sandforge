import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({
    read: async () => ({ objectsRead: [], objects: [], unread: [] }),
  })),
}));

import { makeConn } from './sfSession.js';
import { main } from './sandforge-seed.js';

/*
 * A seed of contacts into a sandbox whose trigger refuses, for a Salesforce
 * limit, every call of more than 100 records, run through the command line:
 * the seed cuts its calls and writes every record, and says how under the
 * object's notes, never among its errors. Run for real, the note was the one
 * error of a seed that wrote every record (`recordsFailed 0`, `errors.length
 * 1`), and an agent counting the errors counted it.
 */

/** What the sandbox answers each record of a call its trigger refused for the limit. */
const LIMIT_REFUSAL = {
  statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
  message: 'Ledger_Trigger: System.LimitException: Too many SOQL queries: 101',
  fields: [],
};

const field = (name: string, type = 'string') => ({
  name,
  type,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  nillable: true,
  length: 80,
  referenceTo: [],
  defaultedOnCreate: false,
  picklistValues: [],
});

/** A sandbox whose trigger on contacts refuses every call of more than 100 records. */
function limitedSandbox() {
  let made = 0;
  const calls: number[] = [];
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const describe = async (objectApiName: string) => ({
    name: objectApiName,
    createable: true,
    recordTypeInfos: [],
    fields: [field('Id', 'id'), field('LastName')],
  });
  const conn = {
    sobject: (objectApiName: string) => ({
      describe: () => describe(objectApiName),
      create: async (records: Array<Record<string, unknown>>) => {
        calls.push(records.length);
        if (records.length > 100) {
          return records.map(() => ({ success: false, errors: [LIMIT_REFUSAL] }));
        }
        return records.map(() => ({
          success: true,
          id: `003${String(++made).padStart(12, '0')}AAA`,
        }));
      },
    }),
    describe,
    describeGlobal: async () => ({ sobjects: [{ name: 'Contact', createable: true }] }),
    query: async (soql: string) =>
      soql.includes('FROM Organization')
        ? page([{ Id: '00D000000000002AAA', IsSandbox: true }])
        : page([]),
    tooling: { query: async () => page([]) },
    request: async () => ({
      DataStorageMB: { Max: 200, Remaining: 150 },
      SingleEmail: { Max: 5_000, Remaining: 5_000 },
      DailyApiRequests: { Max: 15_000, Remaining: 15_000 },
    }),
  };
  vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
  return { calls, written: () => made };
}

const TEMPLATE = {
  name: 'Contacts',
  description: '',
  strategy: 'faker',
  objects: [
    {
      objectApiName: 'Contact',
      recordCount: 150,
      fieldRules: [
        { fieldApiName: 'LastName', ruleType: 'static', config: { staticValue: 'Doe' } },
      ],
      excludedFields: [],
      insertOrder: 0,
    },
  ],
  relations: [],
  tags: [],
};

let journal: string;
let journalBefore: string | undefined;
let dir: string;
let stdout: string[];

beforeEach(() => {
  journalBefore = process.env['SANDFORGE_JOURNAL_DIR'];
  journal = mkdtempSync(join(tmpdir(), 'sandforge-seed-notes-journal-'));
  process.env['SANDFORGE_JOURNAL_DIR'] = journal;
  dir = mkdtempSync(join(tmpdir(), 'sandforge-seed-notes-'));
  stdout = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdout.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(() => {
  process.env['SANDFORGE_JOURNAL_DIR'] = journalBefore;
  rmSync(journal, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

/** The command line, the template written to a file of its own. */
function line(...extra: string[]): string[] {
  const file = join(dir, 'contacts.json');
  writeFileSync(file, JSON.stringify(TEMPLATE));
  return ['node', 'sandforge-seed.ts', '--target', 'TGT', '--template-file', file, ...extra];
}

describe('sandforge-seed, a seed a limit made cut its calls', () => {
  it('says how under the object, after its counts, and counts no failure', async () => {
    const sandbox = limitedSandbox();
    await main(line('--seed', '7'));

    const out = stdout.join('');
    expect(sandbox.written()).toBe(150);
    expect(sandbox.calls[0]).toBe(150);
    expect(out).toMatch(
      /\n {2}Contact: 150 created, 0 failed\n {6}Contact: Ledger_Trigger hit Too many SOQL queries on a call of 150: sent \d+ at a time/,
    );
    expect(out).toContain('status:  success');
  });

  it('gives the note under notes in --json, errors empty', async () => {
    limitedSandbox();
    await main(line('--seed', '7', '--json'));

    const answer = JSON.parse(stdout.join('')) as {
      result: {
        status: string;
        objectResults: Array<{ recordsFailed: number; errors: string[]; notes?: string[] }>;
      };
    };
    expect(answer.result.status).toBe('success');
    const [contact] = answer.result.objectResults;
    expect(contact?.recordsFailed).toBe(0);
    expect(contact?.errors).toEqual([]);
    expect(contact?.notes).toEqual([
      expect.stringMatching(
        /^Contact: Ledger_Trigger hit Too many SOQL queries on a call of 150: sent \d+ at a time/,
      ),
    ]);
  });
});
