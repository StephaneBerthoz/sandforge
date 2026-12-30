import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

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

import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import { SlicedOrg } from '../src/test/slicedOrg.js';
import { loadOrg } from './sfSession.js';
import { main, parseArgs } from './sandforge-dataops';

/*
 * `sandforge dataops anonymize --anonymize-everything` in an org that does not
 * say how it classifies the fields of an object: refused before it writes, its
 * dry run says so, and it goes once the object is accepted by name.
 */

class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** What an org answers for the whole statement when the user may not read Setup. */
const REFUSED = 'INSUFFICIENT_ACCESS: insufficient access rights on object id';

const argv = (...args: string[]): string[] => ['node', 'sandforge-dataops.ts', ...args];

const LINE = ['anonymize', '--org', 'ORG', '--object', 'Contact', '--anonymize-everything'];
const ACCEPT = '--accept-unread-classification';

describe('sandforge-dataops --accept-unread-classification', () => {
  let stdout: string;
  let stderr: string;
  let store: string;
  let org: SlicedOrg;

  beforeEach(() => {
    vi.clearAllMocks();
    stdout = '';
    stderr = '';
    store = mkdtempSync(join(tmpdir(), 'sandforge-dataops-unread-'));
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
    org = new SlicedOrg(
      [
        {
          Id: '003000000000001AAA',
          LastName: 'Quist',
          Email: 'person1@example.com',
          Badge__c: 'B-1077',
          CreatedDate: '2020-01-01T00:00:00.000Z',
        },
      ],
      { fields: ['Id', 'LastName', 'Email', 'Badge__c', 'CreatedDate'] },
    );
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.connection,
      tooling: {
        query: async () => {
          throw new Error(REFUSED);
        },
      },
    } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    rmSync(store, { recursive: true, force: true });
  });

  async function run(...args: string[]): Promise<number | undefined> {
    try {
      await main(argv(...args, '--store', store));
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
    return typeof process.exitCode === 'number' ? process.exitCode : undefined;
  }

  function refuse(...args: string[]): { code: number | undefined; message: string } {
    try {
      parseArgs(argv(...args));
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return { code: err.code, message: stderr };
      throw err;
    }
    return { code: undefined, message: stderr };
  }

  const updates = () => org.journal.filter(({ kind }) => kind === 'update');

  it('reads the objects by name, and refuses the flag with a restore or an abandon', () => {
    expect(parseArgs(argv(...LINE, ACCEPT, 'Contact,Lead')).acceptUnreadClassification).toEqual([
      'Contact',
      'Lead',
    ]);
    expect(refuse(...LINE, ACCEPT, 'every thing')).toMatchObject({ code: 2 });
    const restore = ['anonymize', '--org', 'ORG', '--restore', 'snap', ACCEPT, 'Contact'];
    expect(refuse(...restore)).toMatchObject({
      code: 2,
      message: expect.stringContaining(`drop ${ACCEPT}`) as string,
    });
    expect(refuse(...LINE, '--abandon', ACCEPT, 'Contact').code).toBe(2);
  });

  it('refuses the run before it asks or writes, and names the object and the flag: exit 1', async () => {
    expect(await run(...LINE, '--json')).toBe(1);

    expect(stderr).toContain(
      `ORG did not say how it classifies in Setup the fields of Contact (${REFUSED})`,
    );
    expect(stderr).toContain(`${ACCEPT} Contact. Nothing was masked.`);
    expect(stderr).toContain('refused (CLASSIFICATION_UNREAD): ');
    expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'CLASSIFICATION_UNREAD' } });
    expect(updates()).toEqual([]);
  });

  it('says in a dry run that a run would be refused: exit 1', async () => {
    expect(await run(...LINE, '--dry-run')).toBe(1);
    expect(stdout).toContain(
      '  a run would be refused: ORG did not say how it classifies in Setup the fields of Contact',
    );
    stdout = '';
    expect(await run(...LINE, '--dry-run', '--json')).toBe(1);
    expect(JSON.parse(stdout)).toMatchObject({ wouldBeRefusedCodes: ['CLASSIFICATION_UNREAD'] });
  });

  it('masks what it recognizes once the object is accepted, and its dry run says it would', async () => {
    expect(await run(...LINE, '--dry-run', ACCEPT, 'contact')).toBeUndefined();
    expect(await run(...LINE, '--yes', ACCEPT, 'contact')).toBeUndefined();
    expect(stdout).toContain('Contact: how the org classifies its fields was not read');
    expect(org.rows[0].LastName).not.toBe('Quist');
    expect(org.rows[0].Badge__c).toBe('B-1077');
  });

  it('asks nothing of written rules, which read no classification', async () => {
    const written = ['anonymize', '--org', 'ORG', '--object', 'Contact'];
    await run(...written, '--template', 'tpl-sandbox-scrub', '--dry-run');
    expect(stdout + stderr).not.toContain('CLASSIFICATION_UNREAD');
    expect(stdout + stderr).not.toContain('did not say how it classifies');
  });
});
