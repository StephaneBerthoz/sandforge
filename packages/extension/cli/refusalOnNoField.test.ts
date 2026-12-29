/**
 * A record a validation rule of the target refuses for its email address, the
 * rule's error at the top of the page, through the commands that write into an
 * org by a module of their own: the command, its writer and its module, over
 * an org that refuses every form of an address (`ruledContactsOrg.ts`).
 * Nothing in the refusal names a field: a command that does not hand its
 * module the reads of the target leaves the record out.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';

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
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({
    read: async () => ({ objectsRead: ['Contact'], objects: [], bypassGrants: [], unread: [] }),
  })),
}));

import { RuledContactsOrg } from '../src/test/ruledContactsOrg.js';
import { JOURNAL_DIR_VARIABLE } from './journalDir.js';
import { main as seed } from './sandforge-seed.js';
import { main as sync } from './sandforge-sync.js';
import { makeConn } from './sfSession.js';

describe('a record a rule refuses for its address with its error at the top of the page', () => {
  let dir: string;
  let source: RuledContactsOrg;
  let target: RuledContactsOrg;
  let stdout: string;
  let stderr: string;
  const home = process.env[JOURNAL_DIR_VARIABLE];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-refusal-on-no-field-'));
    process.env[JOURNAL_DIR_VARIABLE] = join(dir, 'home');
    source = new RuledContactsOrg([
      { Id: '003000000000001AAA', LastName: 'Doe', Email: 'jane@acme.com' },
    ]);
    target = new RuledContactsOrg();
    vi.mocked(makeConn).mockImplementation(
      (org) =>
        ((org as { alias?: string }).alias === 'SRC'
          ? source.connection
          : target.connection) as unknown as Connection,
    );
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
  });

  afterEach(() => {
    process.exitCode = undefined;
    if (home === undefined) delete process.env[JOURNAL_DIR_VARIABLE];
    else process.env[JOURNAL_DIR_VARIABLE] = home;
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  /** The contact went under two addresses no one has, then without one, once the rule was read. */
  const wentInWithoutItsAddress = (): void => {
    expect({ exit: process.exitCode, stderr }).toMatchObject({ exit: undefined });
    expect(target.sent.map((row) => row['Email'])).toEqual([
      expect.stringMatching(/\.(?:invalid|example)$/),
      expect.stringMatching(/\.test$/),
      undefined,
    ]);
    expect(target.contacts).toHaveLength(1);
    expect(target.contacts[0]?.['Email'] ?? null).toBeNull();
    expect(target.rules.asked).toEqual([
      expect.stringContaining("EntityDefinition.QualifiedApiName IN ('Contact')"),
      expect.stringMatching(/^SELECT Metadata FROM ValidationRule WHERE Id = /),
    ]);
    expect(stdout).not.toContain('jane@acme.com');
  };

  it('goes in without it by sandforge seed', async () => {
    const file = join(dir, 'contacts.sandforge-seed.json');
    writeFileSync(
      file,
      JSON.stringify({
        name: 'contacts',
        strategy: 'faker',
        objects: [
          {
            objectApiName: 'Contact',
            recordCount: 1,
            insertOrder: 0,
            excludedFields: [],
            fieldRules: [
              { fieldApiName: 'LastName', ruleType: 'static', config: { staticValue: 'Doe' } },
              {
                fieldApiName: 'Email',
                ruleType: 'static',
                config: { staticValue: 'jane@acme.com' },
              },
            ],
          },
        ],
      }),
    );

    await seed(['node', 'sandforge-seed.ts', '--target', 'TGT', '--template-file', file, '--json']);

    wentInWithoutItsAddress();
  });

  it('goes in without it by sandforge sync', async () => {
    await sync([
      'node',
      'sandforge-sync.ts',
      ...['--source', 'SRC', '--target', 'TGT', '--object', 'Contact', '--json'],
    ]);

    wentInWithoutItsAddress();
  });
});
