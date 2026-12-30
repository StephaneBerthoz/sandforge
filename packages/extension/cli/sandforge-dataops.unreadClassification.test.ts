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
import { noFieldClassified } from '../src/test/noFieldClassified.js';
import { oneObjectHeld } from '../src/test/oneObjectHeld.js';
import { SlicedOrg, type SlicedRow } from '../src/test/slicedOrg.js';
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
  /** The fields the org classifies as personal; undefined, it does not say. */
  let classified: string[] | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    classified = undefined;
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
          FirstName: 'First',
          LastName: 'Quist',
          Email: 'person1@example.com',
          Phone: '+33 1 00 00 00 00',
          Badge__c: 'B-1077',
          CreatedDate: '2020-01-01T00:00:00.000Z',
        },
      ],
      { fields: ['Id', 'FirstName', 'LastName', 'Email', 'Phone', 'Badge__c', 'CreatedDate'] },
    );
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.connection,
      tooling: {
        query: async () => {
          if (classified === undefined) throw new Error(REFUSED);
          return {
            done: true,
            records: classified.map((QualifiedApiName) => ({
              EntityDefinition: { QualifiedApiName: 'Contact' },
              QualifiedApiName,
              ComplianceGroup: 'PII',
            })),
          };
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
    process.exitCode = undefined;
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

  describe('naming no object, the search for the others the org classifies refused', () => {
    const ALL = ['anonymize', '--org', 'ORG', '--anonymize-everything'];
    const SAID = `ORG did not say which of its other objects hold a field its admin alone classified as personal in Setup (${REFUSED})`;
    const WAY = 'or name the object to mask, one a run: --object <Object>. Nothing was masked.';

    /** The org of one object, which lists `names` and says the classification of each asked by name. */
    function orgOf(objectApiName: string, row: SlicedRow): void {
      org = new SlicedOrg([row], { objectApiName, fields: Object.keys(row) });
      vi.mocked(getJsforceConnection).mockResolvedValue({
        ...oneObjectHeld(org, ['Contact', 'Patient__c']),
        tooling: {
          query: async (soql: string) => {
            if (soql.includes('!= null')) throw new Error(REFUSED);
            return noFieldClassified(soql);
          },
        },
      } as never);
    }

    it('refuses the run and its dry run, and an object accepted lets neither through: exit 1', async () => {
      orgOf('Contact', org.rows[0]);
      for (const words of [[], [ACCEPT, 'Contact']]) {
        stdout = stderr = '';
        expect(await run(...ALL, ...words, '--json')).toBe(1);
        expect(stderr).toContain('refused (CLASSIFICATION_UNREAD): ');
        expect(stderr).toContain(SAID);
        expect(stderr).toContain(WAY);
        expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'CLASSIFICATION_UNREAD' } });
      }
      stdout = '';
      expect(await run(...ALL, '--dry-run')).toBe(1);
      expect(stdout).toContain(`  a run would be refused: ${SAID}`);
      expect(updates()).toEqual([]);

      expect(await run(...LINE, '--yes')).toBeUndefined();
      expect(org.rows[0].LastName).not.toBe('Quist');
    });

    it('refuses it so when no object the templates mask holds a record, which it took for nothing to mask', async () => {
      orgOf('Patient__c', { Id: 'a01000000000001AAA', Badge__c: 'B-1077' });
      expect(await run(...ALL, '--dry-run')).toBe(1);
      expect(stdout).toContain(`  a run would be refused: ${SAID}`);
      stdout = stderr = '';
      expect(await run(...ALL, '--yes', '--json')).toBe(1);
      expect(stderr).toContain(SAID);
      expect(stdout + stderr).not.toContain('Nothing to mask');
      expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'CLASSIFICATION_UNREAD' } });
      expect(updates()).toEqual([]);
    });
  });

  describe('with written rules, which read no classification', () => {
    const WRITTEN = [
      ...['anonymize', '--org', 'ORG', '--object', 'Contact'],
      ...['--template', 'tpl-sandbox-scrub'],
    ];
    const FIRST = '  this list is not whole for Contact (INSUFFICIENT_ACCESS: ';

    it('refuses nothing, and ends its dry run on 3: the list of what they leave is not whole', async () => {
      expect(await run(...WRITTEN, '--dry-run')).toBe(3);
      expect(stdout + stderr).not.toContain('CLASSIFICATION_UNREAD');
      const lines = stdout.split('\n');
      const at = lines.findIndex((line) => line.startsWith(FIRST));
      expect(at).toBeGreaterThan(-1);
      expect(lines[at + 1]).toContain('personal fields no rule of the template masks');
      expect(stdout).not.toContain('Badge__c');
    });

    it('ends it on 0 once the org says its classification, the field it names listed', async () => {
      classified = ['Badge__c'];
      expect(await run(...WRITTEN, '--dry-run')).toBeUndefined();
      expect(stdout).not.toContain('is not whole');
      expect(stdout).toContain('    Contact.Badge__c: ');
    });

    it('masks, the run reading no list', async () => {
      expect(await run(...WRITTEN, '--yes')).toBeUndefined();
      expect(org.rows[0].LastName).not.toBe('Quist');
    });
  });
});
