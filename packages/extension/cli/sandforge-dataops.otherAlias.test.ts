import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
import { BackupSetStore } from '../src/modules/dataops/slices/backupSet.js';
import { SlicedOrg, type SlicedRow } from '../src/test/slicedOrg.js';
import { fileConfigStore } from './fileConfigStore.js';
import { main as backup } from './sandforge-backup';
import { main as dataops } from './sandforge-dataops';

/*
 * What a masking keeps of its org on this machine, read again by a line that
 * names the org otherwise: the place it stopped at, its set of slices, its
 * snapshots. An org is the same under each of its aliases, and the alias of a
 * sandbox refreshed since names another one, whose records no masking reached.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const ORG = '00D000000000001AAA';
const REFRESHED = '00D000000000003AAA';
/** More than two slices of a hundred. */
const COUNT = 250;

const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const emailOf = (n: number): string => `person${n}@example.com`;

/** The contacts of the org, or of its refresh: the same people, their values in clear. */
const contacts = (): SlicedOrg =>
  new SlicedOrg(
    Array.from({ length: COUNT }, (_, i) => ({
      Id: idOf(i + 1),
      FirstName: `First${i + 1}`,
      LastName: `Last${i + 1}`,
      Email: emailOf(i + 1),
      Phone: '+33 1 00 00 00 00',
      MailingStreet: `${i + 1} rue Example`,
      MailingCity: 'Example City',
      MailingPostalCode: '75000',
      Birthdate: '1980-01-01',
      CreatedDate: '2020-01-01T00:00:00.000Z',
    })) as SlicedRow[],
  );

describe('a masking whose org is named by another alias', () => {
  let said: string;
  let store: string;
  /** The org each alias reaches. */
  let reached: Record<string, { organizationId: string; org: SlicedOrg }>;

  beforeEach(() => {
    vi.clearAllMocks();
    store = mkdtempSync(join(tmpdir(), 'sandforge-dataops-other-alias-'));
    process.exitCode = undefined;
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
    const heard = (chunk: string | Uint8Array): boolean => {
      said += String(chunk);
      return true;
    };
    vi.spyOn(process.stdout, 'write').mockImplementation(heard);
    vi.spyOn(process.stderr, 'write').mockImplementation(heard);
    const one = { organizationId: ORG, org: contacts() };
    reached = { uat: one, 'uat-bis': one };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    rmSync(store, { recursive: true, force: true });
  });

  /** Run `command` on the org `alias` reaches, and give the exit code it ended on. */
  async function run(
    command: (argv: string[]) => Promise<void>,
    alias: string,
    ...line: string[]
  ): Promise<number | undefined> {
    const { organizationId, org } = reached[alias]!;
    vi.mocked(loadOrg).mockResolvedValue({
      alias,
      username: 'user@example.com',
      instanceUrl: 'https://org.example.com',
      accessToken: 'token',
    });
    validateConnection.mockResolvedValue({
      userId: '005000000000001AAA',
      username: 'user@example.com',
      displayName: 'User',
      orgId: organizationId,
      orgName: 'Example',
      orgType: 'Enterprise Edition',
      isSandbox: true,
    });
    const conn = org.connection as { query: (...asked: unknown[]) => Promise<unknown> };
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...conn,
      query: async (soql: string, options?: unknown) =>
        soql === 'SELECT Id FROM Organization'
          ? { records: [{ Id: organizationId }], done: true, totalSize: 1 }
          : conn.query(soql, options),
    } as never);
    said = '';
    process.exitCode = undefined;
    try {
      await command(['node', 'command.ts', ...line, '--org', alias, '--store', store]);
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
    return typeof process.exitCode === 'number' ? process.exitCode : undefined;
  }

  const mask = (alias: string, ...more: string[]): Promise<number | undefined> =>
    run(
      dataops,
      alias,
      ...['anonymize', '--object', 'Contact', '--template', 'tpl-ccpa-california', ...more],
    );

  /** The contacts of `alias` whose email is the one they had before any masking. */
  const inClear = (alias: string): number[] =>
    Array.from({ length: COUNT }, (_, i) => i + 1).filter(
      (n) => reached[alias]!.org.row(idOf(n))?.Email === emailOf(n),
    );

  /** A masking of every contact that left the third, the org refusing it, and the run it names. */
  async function stopped(alias: string): Promise<string> {
    const { org } = reached[alias]!;
    org.refuse.set(idOf(3), 'Not changed.');
    expect(await mask(alias, '--yes'), said).toBe(3);
    org.refuse.clear();
    expect(inClear(alias)).toEqual([3]);
    const id = config()
      .getKeysByPrefix('backup:')
      .map((key) => /^backup:(.+)-snapshot$/.exec(key)?.[1])
      .find((run) => run !== undefined);
    if (id === undefined) throw new Error('the run kept no snapshot');
    return id;
  }

  /** A masking in slices of a hundred that left the third contact, its set open. */
  async function stoppedInSlices(alias: string): Promise<string> {
    const { org } = reached[alias]!;
    org.refuse.set(idOf(3), 'Not changed.');
    expect(await mask(alias, '--slices', '--max-records', '100', '--yes'), said).toBe(3);
    org.refuse.clear();
    const [set] = sets();
    expect(set?.state).toBe('open');
    expect(inClear(alias)).toEqual([3]);
    return set!.setId;
  }

  const config = () => fileConfigStore(join(store, 'snapshots.json'));
  const sets = () => new BackupSetStore(config()).list();

  it('is resumed where it stopped, no record masked twice', async () => {
    await stopped('uat');
    const masked = reached['uat']!.org.row(idOf(1))?.Email;

    expect(await mask('uat-bis', '--resume', '--yes')).toBeUndefined();

    expect(inClear('uat')).toEqual([]);
    expect(reached['uat']!.org.row(idOf(1))?.Email).toBe(masked);
    // Nothing of it waits any more, under either alias.
    expect(await mask('uat', '--resume', '--yes')).toBe(1);
    expect(said).toContain('There is nothing to resume');
  });

  it('is given up by its run, and listed until then', async () => {
    const id = await stopped('uat');

    expect(await mask('uat-bis', '--dry-run', '--resume')).toBeUndefined();
    expect(await run(dataops, 'uat-bis', 'anonymize', '--abandon', 'nothing-here', '--yes')).toBe(
      1,
    );
    expect(said).toContain(`--abandon ${id}`);

    expect(await run(dataops, 'uat-bis', 'anonymize', '--abandon', id, '--yes')).toBeUndefined();
    expect(said).toContain(`Masking run ${id} on uat-bis`);
    expect(await mask('uat', '--resume', '--yes')).toBe(1);
  });

  it('refuses a new run while its set of slices is open, as it does under the alias it began with', async () => {
    await stoppedInSlices('uat');
    const before = inClear('uat');

    expect(await mask('uat-bis', '--slices', '--max-records', '100', '--yes')).toBe(1);
    expect(said).toContain('still open');
    expect(inClear('uat')).toEqual(before);

    expect(await mask('uat-bis', '--slices', '--resume', '--yes')).toBeUndefined();
    expect(inClear('uat')).toEqual([]);
    expect(sets().map(({ state }) => state)).toEqual(['done']);
  });

  it('has its set of slices given up by its id', async () => {
    const setId = await stoppedInSlices('uat');

    expect(await run(dataops, 'uat-bis', 'anonymize', '--abandon', setId, '--yes')).toBeUndefined();

    expect(sets()[0]?.state).toBe('abandoned');
    expect(await run(dataops, 'uat-bis', 'anonymize', '--abandon', setId, '--yes')).toBe(1);
    expect(said).toContain(`Set ${setId} is not open (abandoned)`);
  });

  it.each([
    ['sandforge dataops', dataops, ['anonymize']],
    ['sandforge backup', backup, []],
  ])('has its values put back by %s, and its snapshot deleted', async (_name, command, words) => {
    expect(await mask('uat', '--yes'), said).toBeUndefined();
    expect(inClear('uat')).toEqual([]);
    const [key] = config().getKeysByPrefix('backup:');
    const id = key!.slice('backup:'.length);

    expect(
      await run(command, 'uat-bis', ...words, '--restore', id, '--yes', '--accept-automation'),
    ).toBeUndefined();
    expect(inClear('uat')).toHaveLength(COUNT);

    // A deletion reads the store alone, and nothing there says which org the alias names.
    expect(await run(backup, 'uat-bis', '--delete', id)).toBe(1);
    expect(said).toContain(`${id} was taken of uat: give --org uat`);
    expect(await run(backup, 'uat', '--delete', id)).toBeUndefined();
    expect(config().getKeysByPrefix('backup:')).toEqual([]);
  });

  it('is verified against the values its run kept', async () => {
    expect(await mask('uat', '--yes')).toBeUndefined();
    const [key] = config().getKeysByPrefix('backup:');
    const id = key!.slice('backup:'.length);

    expect(await run(dataops, 'uat-bis', 'verify', '--backup', id)).toBeUndefined();
    expect(said).toContain('No value left');
  });

  describe('once the alias names another org, its sandbox refreshed', () => {
    /** The sandbox refreshed: another org, its contacts in clear again. */
    const refresh = (): void => {
      reached['uat'] = { organizationId: REFRESHED, org: contacts() };
    };

    it('is not resumed there, where it would leave in clear what it had masked before', async () => {
      const id = await stopped('uat');
      refresh();

      expect(await mask('uat', '--resume', '--yes')).toBe(1);
      expect(said).toContain(`run ${id} masked org ${ORG}, and uat is org ${REFRESHED}`);
      // Nor does the list of what waits name a line that would be refused.
      expect(said).toContain('it masked another org, a sandbox refreshed since');
      expect(said).not.toMatch(/--resume$/m);
      expect(inClear('uat')).toHaveLength(COUNT);

      // The line it names masks every record.
      expect(await mask('uat', '--yes')).toBeUndefined();
      expect(inClear('uat')).toEqual([]);
      // The org it was of, reached by another alias, keeps its own.
      expect(await mask('uat-bis', '--resume', '--yes')).toBeUndefined();
      expect(inClear('uat-bis')).toEqual([]);
    });

    it('has its set of slices refused too, and given up for a run to go', async () => {
      const setId = await stoppedInSlices('uat');
      refresh();
      const slices = ['--slices', '--max-records', '100', '--yes'];

      expect(await mask('uat', ...slices, '--resume')).toBe(1);
      expect(said).toContain(`set ${setId} masked org ${ORG}, and uat is org ${REFRESHED}`);
      expect(inClear('uat')).toHaveLength(COUNT);

      expect(await run(dataops, 'uat', 'anonymize', '--abandon', setId, '--yes')).toBeUndefined();
      expect(await mask('uat', ...slices)).toBeUndefined();
      expect(inClear('uat')).toEqual([]);
    });
  });
});
