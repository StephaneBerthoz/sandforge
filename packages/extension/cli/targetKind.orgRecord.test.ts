import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * An org signed in to as a user without View Setup and Configuration: it takes
 * the session and says who the user is, and answers a read of its Organization
 * record as Salesforce does, `INVALID_TYPE`, "sObject type 'Organization' is
 * not supported." Each command that types the org it is given ends on the
 * permission that is missing, under `ORG_UNTYPED`, never on those words alone.
 */

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(async (alias: string) => ({
    alias,
    username: 'reader@example.com',
    instanceUrl: 'https://example.my.salesforce.com',
    accessToken: 'not-a-token',
  })),
  makeConn: vi.fn(() => recordRefused()),
}));
vi.mock('../src/core/connection/proxiedConnection.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/proxiedConnection.js')>()),
  proxiedConnection: vi.fn(async () => recordRefused()),
}));

import { main as backup } from './sandforge-backup.js';
import { main as checkpoint } from './sandforge-checkpoint.js';
import { main as compare } from './sandforge-compare.js';
import { main as dataops } from './sandforge-dataops.js';
import { main as empty } from './sandforge-empty.js';
import { main as frozen } from './sandforge-frozen.js';
import { main as monitor } from './sandforge-monitor.js';
import { failureAnswer } from './jsonFailure.js';

/** The org's connection, for such a user. */
function recordRefused() {
  return {
    limitInfo: undefined,
    identity: async () => ({
      user_id: '005000000000001AAA',
      username: 'reader@example.com',
      display_name: 'Reader',
    }),
    query: async (soql: string) => {
      if (!/\bFROM Organization\b/.test(soql)) return { totalSize: 0, done: true, records: [] };
      throw Object.assign(new Error("sObject type 'Organization' is not supported."), {
        name: 'INVALID_TYPE',
        errorCode: 'INVALID_TYPE',
      });
    },
  };
}

const WORDS =
  "UAT would not show its Organization record (sObject type 'Organization' is not supported.): " +
  'reading it takes the View Setup and Configuration permission, which the user SandForge ' +
  'connects as lacks: give it to them, or connect as a user who has it.';

describe('a command given an org whose user may not read its Organization record', () => {
  let dir: string;
  let stdout: string;
  let stderr: string;
  let journal: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-org-record-'));
    journal = process.env.SANDFORGE_JOURNAL_DIR;
    process.env.SANDFORGE_JOURNAL_DIR = join(dir, 'journal');
    stdout = '';
    stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    process.exitCode = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    if (journal === undefined) delete process.env.SANDFORGE_JOURNAL_DIR;
    else process.env.SANDFORGE_JOURNAL_DIR = journal;
    rmSync(dir, { recursive: true, force: true });
  });

  /** What `run` ends on, as its script prints it, and the answer its `--json` gives as it exits. */
  async function endOf(tool: string, run: () => Promise<void>) {
    const err = await run().then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    const said = `${stderr}${err instanceof Error ? `${err.message}\n` : ''}`;
    return { said, refused: failureAnswer({ tool, exitCode: 1, stderr: said }).refused };
  }

  it.each([
    ['sandforge-backup', backup, ['--org', 'UAT', '--object', 'Account', '--store', 'FOLDER']],
    [
      'sandforge-dataops',
      dataops,
      [
        ...['anonymize', '--org', 'UAT', '--object', 'Contact', '--template', 'tpl-gdpr-standard'],
        ...['--dry-run', '--store', 'FOLDER'],
      ],
    ],
    [
      'sandforge-dataops',
      dataops,
      ['verify', '--org', 'UAT', '--backup', 'backup-1', '--store', 'FOLDER'],
    ],
    ['sandforge-monitor', monitor, ['--org', 'UAT', '--store', 'FOLDER']],
    ['sandforge-compare', compare, ['--source', 'UAT', '--target', 'QA', '--store', 'FOLDER']],
    [
      'sandforge-frozen',
      frozen,
      ['load', '--config', 'CONFIG', '--target', 'UAT', '--dry-run', '--sas-dir', 'FOLDER'],
    ],
  ] as const)(
    '%s, line %#: names View Setup and Configuration, under ORG_UNTYPED',
    async (tool, main, line) => {
      const config = join(dir, 'frozen.json');
      writeFileSync(config, JSON.stringify({ rootObject: 'Account' }));
      const typed: Record<string, string> = { FOLDER: join(dir, 'kept'), CONFIG: config };

      const { said, refused } = await endOf(tool, () =>
        main(['node', `${tool}.ts`, ...line.map((word) => typed[word] ?? word)]),
      );

      expect(said).toContain(WORDS);
      expect(refused).toEqual({ code: 'ORG_UNTYPED', message: WORDS });
    },
  );

  it.each([
    [
      'sandforge-empty',
      () =>
        empty(
          [
            'node',
            'sandforge-empty.ts',
            '--target',
            'UAT',
            '--objects',
            'Case',
            '--dry-run',
            '--json',
          ],
          {
            locksDir: join(dir, 'locks'),
            journalRoot: join(dir, 'journal', 'empty'),
            checkpointRoot: join(dir, 'checkpoints'),
          },
        ),
    ],
    [
      'sandforge-checkpoint',
      () =>
        checkpoint(
          [
            ...['node', 'sandforge-checkpoint.ts', 'take', '--org', 'UAT', '--name', 'before'],
            ...['--store', join(dir, 'checkpoints'), '--json'],
          ],
          { locksDir: join(dir, 'locks') },
        ),
    ],
  ])('%s: the same words and code, never that the org could not be reached', async (_tool, run) => {
    await run().catch(() => undefined);

    const answer = JSON.parse(stdout) as Record<
      'refused' | 'refusal',
      { code: string; message: string } | undefined
    >;
    const refused = answer.refused ?? answer.refusal;
    expect(refused?.code).toBe('ORG_UNTYPED');
    expect(refused?.message).toContain(WORDS);
    expect(refused?.message).not.toContain('could not be reached');
    expect(stderr).toContain(WORDS);
  });
});
