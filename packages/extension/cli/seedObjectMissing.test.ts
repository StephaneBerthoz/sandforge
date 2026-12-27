import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failureAnswer } from './jsonFailure.js';
import { OBJECT_NOT_FOUND, describedOrNamed } from './seedObjectMissing.js';
import { makeConn } from './sfSession.js';
import { main } from './sandforge-seed.js';

const ASSET = {
  name: 'Asset',
  createable: true,
  recordTypeInfos: [],
  fields: [
    { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
    { name: 'Name', type: 'string', createable: true, nillable: false, length: 80 },
  ].map((f) => ({ referenceTo: [], defaultedOnCreate: false, picklistValues: [], ...f })),
};

/** What jsforce throws of an object the org does not show its user. */
function notFound(): Error {
  return Object.assign(new Error('The requested resource does not exist'), {
    name: 'NOT_FOUND',
    errorCode: 'NOT_FOUND',
  });
}

const REFUSED =
  'refused (OBJECT_NOT_FOUND): TGT has no Contcat object this seed can see: check its API name ' +
  "(a custom object's ends in __c, its package's prefix first), that the package it comes from " +
  'is installed, and that the user this seed runs as has access to it. Nothing was written.';

describe('describedOrNamed', () => {
  it('gives what the org describes, and any other failure as it came', async () => {
    expect(await describedOrNamed('TGT', 'Asset', async () => ASSET)).toBe(ASSET);

    const session = Object.assign(new Error('Session expired or invalid'), {
      errorCode: 'INVALID_SESSION_ID',
    });
    await expect(describedOrNamed('TGT', 'Asset', () => Promise.reject(session))).rejects.toBe(
      session,
    );
  });

  it('names the object, the org and what to check, under its code', async () => {
    await expect(
      describedOrNamed('TGT', 'Contcat', () => Promise.reject(notFound())),
    ).rejects.toThrow(REFUSED);
  });
});

describe('a seed of an object its org does not have', () => {
  let folder: string;
  let stdout: string[];
  let created: string[];

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'seed-object-missing-'));
    stdout = [];
    created = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdout.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
    const describeOf = async (name: string) => {
      if (name !== ASSET.name) throw notFound();
      return ASSET;
    };
    vi.mocked(makeConn).mockReturnValue({
      sobject: (name: string) => ({
        describe: () => describeOf(name),
        create: async (sent: unknown[]) => {
          created.push(name);
          return sent.map((_, i) => ({
            success: true,
            id: `02i${String(i).padStart(12, '0')}AAA`,
          }));
        },
      }),
      describe: describeOf,
      describeGlobal: async () => ({ sobjects: [{ name: ASSET.name, createable: true }] }),
      query: async (soql: string) =>
        page(
          soql.includes('FROM Organization') ? [{ Id: '00D000000000002AAA', IsSandbox: true }] : [],
        ),
      tooling: { query: async () => page([]) },
      request: async () => ({}),
    } as unknown as Connection);
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
    rmSync(folder, { recursive: true, force: true });
  });

  const seed = (...line: string[]) =>
    main(['node', 'sandforge-seed.ts', '--target', 'TGT', ...line, '--locale', 'en_US']);

  /** A template file of an object the org lacks, then one it has. */
  function templateFile(): string {
    const file = join(folder, 'template.json');
    writeFileSync(
      file,
      JSON.stringify({
        name: 'Two objects',
        description: '',
        strategy: 'faker',
        objects: ['Contcat', 'Asset'].map((objectApiName, insertOrder) => ({
          objectApiName,
          recordCount: 2,
          insertOrder,
          excludedFields: [],
          fieldRules: [
            {
              fieldApiName: 'Name',
              fieldType: 'string',
              ruleType: 'static',
              config: { staticValue: 'x' },
            },
          ],
        })),
        tags: [],
      }),
    );
    return file;
  }

  it.each([[['--dry-run']], [['--dry-run', '--json']], [[]], [['--json']]])(
    'names an --object the org lacks, the org and what to check, nothing written (%j)',
    async (flags) => {
      // It ended on "The requested resource does not exist", dry run or not.
      const ended = seed('--object', 'Asset:2', '--object', 'Contcat:5', ...flags);
      await expect(ended).rejects.toThrow(REFUSED);
      expect(created).toEqual([]);
      // What `--json` answers of a command that ended on that line.
      if (flags.includes('--json')) expect(stdout).toEqual([]);
      const stderr = `${await ended.catch((err: Error) => err.message)}\n`;
      expect(failureAnswer({ tool: 'sandforge-seed', exitCode: 1, stderr })).toEqual({
        tool: 'sandforge-seed',
        exitCode: 1,
        refused: {
          code: OBJECT_NOT_FOUND,
          message: REFUSED.slice('refused (OBJECT_NOT_FOUND): '.length),
        },
      });
    },
  );

  it('names one a template file gives a record type', async () => {
    const line = ['--template-file', templateFile(), '--record-type', 'Contcat=Partner'];
    await expect(seed(...line, '--dry-run')).rejects.toThrow(REFUSED);
    await expect(seed(...line)).rejects.toThrow(REFUSED);
    expect(created).toEqual([]);
  });

  it('leaves out one a template file names alone, saying what to check, and writes the rest', async () => {
    const file = templateFile();
    await seed('--template-file', file, '--dry-run', '--json');
    await seed('--template-file', file, '--json');

    const summaries = stdout.map(
      (text) =>
        JSON.parse(text) as {
          result: { status: string; objectResults: Array<{ errors: string[] }> };
        },
    );
    expect(summaries).toHaveLength(2);
    for (const { result } of summaries) {
      expect(result.status).toBe('partial');
      expect(result.objectResults[0]?.errors).toEqual([
        "Skipped: this org has no Contcat object (check its API name (a custom object's ends in " +
          "__c, its package's prefix first), that the package it comes from is installed, and " +
          'that the user this seed runs as has access to it).',
      ]);
    }
    expect(created).toEqual(['Asset']);
  });
});
