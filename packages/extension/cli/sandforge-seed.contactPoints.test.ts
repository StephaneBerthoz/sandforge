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

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeConn } from './sfSession.js';
import { main } from './sandforge-seed.js';
import { JOURNAL_DIR_VARIABLE } from './journalDir.js';
import { RELAYED_BY_VARIABLE } from './scriptRunner.js';
import { readSeedDryRun, seedDryRunCount } from './env/kinds/seed.js';

/*
 * A template that fixes an email or a phone number: written as typed, a
 * hundred contacts had one person's address, whom the target's flows wrote
 * to a hundred times. The run writes ones that reach nobody, its dry run and
 * its summary say so, and --keep-contact-points writes them as they stand.
 */

const CONTACT = {
  name: 'Contact',
  createable: true,
  recordTypeInfos: [],
  fields: [
    { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
    { name: 'LastName', type: 'string', createable: true, nillable: false, length: 80 },
    { name: 'Email', type: 'email', createable: true, nillable: true, length: 80 },
  ].map((f) => ({ referenceTo: [], defaultedOnCreate: false, picklistValues: [], ...f })),
};

const TEMPLATE = {
  name: 'contacts',
  strategy: 'faker',
  objects: [
    {
      objectApiName: 'Contact',
      recordCount: 3,
      insertOrder: 0,
      excludedFields: [],
      fieldRules: [
        { fieldApiName: 'LastName', ruleType: 'static', config: { staticValue: 'Doe' } },
        { fieldApiName: 'Email', ruleType: 'static', config: { staticValue: 'jane@acme.com' } },
      ],
    },
  ],
};

/** A sandbox that takes every contact it is sent, and keeps them. */
function fakeOrg() {
  const sent: Array<Record<string, unknown>> = [];
  let made = 0;
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const conn = {
    sobject: () => ({
      describe: async () => CONTACT,
      create: async (records: Array<Record<string, unknown>>) => {
        sent.push(...records);
        return records.map(() => ({
          success: true,
          id: `003${String(made++).padStart(12, '0')}AAA`,
        }));
      },
    }),
    describe: async () => CONTACT,
    describeGlobal: async () => ({ sobjects: [{ name: 'Contact', createable: true }] }),
    query: async (soql: string) =>
      soql.includes('FROM Organization')
        ? page([{ Id: '00D000000000002AAA', IsSandbox: true }])
        : page([]),
    tooling: { query: async () => page([]) },
    request: async () => ({}),
  };
  vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
  return { sent };
}

describe('a seed from the command line of a template that fixes an email', () => {
  let dir: string;
  let stdout: string;
  let file: string;
  const home = process.env[JOURNAL_DIR_VARIABLE];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-seed-contact-points-'));
    process.env[JOURNAL_DIR_VARIABLE] = join(dir, 'home');
    file = join(dir, 'contacts.sandforge-seed.json');
    writeFileSync(file, JSON.stringify(TEMPLATE));
    stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    process.exitCode = undefined;
    if (home === undefined) delete process.env[JOURNAL_DIR_VARIABLE];
    else process.env[JOURNAL_DIR_VARIABLE] = home;
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  const argv = (...extra: string[]): string[] => [
    'node',
    'sandforge-seed.ts',
    '--target',
    'TGT',
    '--template-file',
    file,
    ...extra,
  ];

  const objectOf = (json: string) =>
    (
      JSON.parse(json) as {
        result: {
          objectResults: Array<{ contactPointsReplaced?: unknown; notes?: string[] }>;
        };
      }
    ).result.objectResults[0];

  it('writes an address that reaches nobody, and the summary names the field', async () => {
    const org = fakeOrg();

    await main(argv('--json'));

    expect(org.sent.map((contact) => contact.Email)).toEqual([
      'jane@acme.example',
      'jane@acme.example',
      'jane@acme.example',
    ]);
    expect(objectOf(stdout)?.contactPointsReplaced).toEqual([{ field: 'Email', kind: 'email' }]);
    expect(stdout).not.toContain('jane@acme.com');
  });

  it('says on its dry run which field it would replace, and how to keep it', async () => {
    const org = fakeOrg();

    await main(argv('--dry-run'));

    expect(org.sent).toEqual([]);
    expect(stdout).toContain('Email: the template sets email addresses someone may be reached at');
    expect(stdout).toContain('--keep-contact-points');
  });

  it('tells the reader of an environment, who gives it no flag, the key of the file', async () => {
    fakeOrg();
    const before = process.env[RELAYED_BY_VARIABLE];
    process.env[RELAYED_BY_VARIABLE] = 'sandforge env';
    try {
      await main(argv('--dry-run', '--json'));
    } finally {
      if (before === undefined) delete process.env[RELAYED_BY_VARIABLE];
      else process.env[RELAYED_BY_VARIABLE] = before;
    }

    expect(objectOf(stdout)?.notes).toEqual([
      'Email: the file sets email addresses someone may be reached at; the records get ones that ' +
        'reach nobody in their place. To write them as the file holds them, set ' +
        'keepContactPoints: true on the resource.',
    ]);
    // And the plan says it, its object named, from the dry run's answer.
    expect(seedDryRunCount(readSeedDryRun(stdout)).notes).toEqual([
      expect.stringMatching(/^Contact: Email: the file sets email addresses .* on the resource\.$/),
    ]);
  });

  it('writes the address as typed with --keep-contact-points, which its run file keeps for the check', async () => {
    const org = fakeOrg();

    await main(argv('--json', '--keep-contact-points'));

    expect(org.sent[0]?.Email).toBe('jane@acme.com');
    expect(objectOf(stdout)).not.toHaveProperty('contactPointsReplaced');
    const { runFile } = JSON.parse(stdout) as { runFile: string };
    expect(readFileSync(runFile, 'utf8')).toContain('"keepContactPoints":true');
  });
});
