import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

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

import { typedWord } from './invocation.js';
import { loadOrg } from './sfSession.js';
import { filterInWords } from '@sandforge/shared';
import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import { storageWrittenDirOf } from '../src/modules/forge/storageWritten.js';
import { openMasking } from '../src/test/openMasking.js';
import { SlicedOrg, type SlicedRow } from '../src/test/slicedOrg.js';
import { fileConfigStore } from './fileConfigStore.js';
import { main } from './sandforge-dataops';

/*
 * Several maskings of one org that stopped short, side by side: each keeps
 * where it stopped until its own line ends it, whatever else the template
 * masks meanwhile. The org holds contacts and leads, and refuses the first
 * record of each filter until it is told to take them.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** A person of the org, under the last name a filter picks. */
function person(prefix: '003' | '00Q', n: number, group: string): SlicedRow {
  return {
    Id: `${prefix}${String(n).padStart(12, '0')}AAA`,
    FirstName: `First${n}`,
    LastName: `${group} ${n}`,
    Email: `person${n}@example.com`,
    Phone: '+33 1 00 00 00 00',
    CreatedDate: '2020-01-01T00:00:00.000Z',
  };
}

const CONTACTS_A = "LastName LIKE 'GroupA%'";
const CONTACTS_B = "LastName LIKE 'GroupB%'";
const LEADS = "LastName LIKE 'Lead%'";

describe('sandforge-dataops with several maskings stopped on one org', () => {
  let stdout: string;
  let stderr: string;
  let store: string;
  let contacts: SlicedOrg;
  let leads: SlicedOrg;

  beforeEach(() => {
    vi.clearAllMocks();
    store = mkdtempSync(join(tmpdir(), 'sandforge-dataops-several-'));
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
    contacts = new SlicedOrg([
      person('003', 1, 'GroupA'),
      person('003', 2, 'GroupA'),
      person('003', 3, 'GroupB'),
      person('003', 4, 'GroupB'),
    ]);
    leads = new SlicedOrg([person('00Q', 1, 'Lead'), person('00Q', 2, 'Lead')], {
      objectApiName: 'Lead',
    });
    const ofContacts = contacts.connection as Record<string, (...args: unknown[]) => unknown>;
    const ofLeads = leads.connection as Record<string, (...args: unknown[]) => unknown>;
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...ofContacts,
      query: (soql: string, options?: unknown) =>
        (/ FROM Lead\b/.test(soql) ? ofLeads : ofContacts).query(soql, options),
      describe: (name: string) => (name === 'Lead' ? ofLeads : ofContacts).describe(name),
      sobject: (name: string) => (name === 'Lead' ? ofLeads : ofContacts).sobject(name),
      tooling: { query: async (soql: string) => noFieldClassified(soql) },
    } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    rmSync(store, { recursive: true, force: true });
  });

  /** Run `anonymize` over the org with `line`, and the exit code it ended on. */
  async function run(...line: string[]): Promise<number | undefined> {
    stdout = '';
    stderr = '';
    process.exitCode = undefined;
    const asked = ['anonymize', '--org', 'ORG', ...line, '--store', store];
    try {
      await main(['node', 'sandforge-dataops.ts', ...asked]);
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
    return typeof process.exitCode === 'number' ? process.exitCode : undefined;
  }

  /** The line over an object and a filter, the personal fields recognized masked. */
  const over = (object: string, where: string, ...more: string[]): string[] => [
    '--object',
    object,
    '--where',
    where,
    '--anonymize-everything',
    ...more,
  ];

  /** A masking of the contacts of a group that stops: its first contact refused by the org. */
  async function stopped(where: string, id: string): Promise<void> {
    contacts.refuse.set(id, 'Not changed.');
    expect(await run(...over('Contact', where, '--yes'))).toBe(3);
    contacts.refuse.clear();
  }

  const FIRST_A = person('003', 1, 'GroupA');
  const FIRST_B = person('003', 3, 'GroupB');

  it('resumes the masking that stopped after another object was masked with the same template', async () => {
    await stopped(CONTACTS_A, FIRST_A.Id);

    expect(await run(...over('Lead', LEADS, '--yes'))).toBeUndefined();
    expect(leads.rows.map((row) => String(row.LastName)).join()).not.toContain('Lead');

    expect(await run(...over('Contact', CONTACTS_A, '--resume', '--yes'))).toBeUndefined();
    expect(contacts.row(FIRST_A.Id)?.Email).not.toBe(FIRST_A.Email);
    expect(contacts.row(FIRST_B.Id)?.Email).toBe(FIRST_B.Email);
  });

  it('gives up the masking that stopped after another object was masked with the same template', async () => {
    await stopped(CONTACTS_A, FIRST_A.Id);
    expect(await run(...over('Lead', LEADS, '--yes'))).toBeUndefined();

    expect(await run(...over('Contact', CONTACTS_A, '--abandon', '--yes'))).toBeUndefined();
    expect(stdout + stderr).toMatch(/Masking run \S+ on ORG, ended at \S+, is given up/);
  });

  it('resumes the masking that stopped after another filter of the same object was masked', async () => {
    await stopped(CONTACTS_A, FIRST_A.Id);
    expect(await run(...over('Contact', CONTACTS_B, '--yes'))).toBeUndefined();

    expect(await run(...over('Contact', CONTACTS_A, '--resume', '--yes'))).toBeUndefined();
    expect(contacts.row(FIRST_A.Id)?.Email).not.toBe(FIRST_A.Email);
  });

  it('keeps two maskings that stopped side by side, each resumed by its own line', async () => {
    await stopped(CONTACTS_A, FIRST_A.Id);
    await stopped(CONTACTS_B, FIRST_B.Id);

    expect(await run(...over('Contact', CONTACTS_A, '--resume', '--yes'))).toBeUndefined();
    expect(contacts.row(FIRST_A.Id)?.Email).not.toBe(FIRST_A.Email);
    expect(contacts.row(FIRST_B.Id)?.Email).toBe(FIRST_B.Email);
    expect(await run(...over('Contact', CONTACTS_B, '--resume', '--yes'))).toBeUndefined();
    expect(contacts.row(FIRST_B.Id)?.Email).not.toBe(FIRST_B.Email);
  });

  it('gives up none of several when the line names none, and lists each with its lines', async () => {
    await stopped(CONTACTS_A, FIRST_A.Id);
    await stopped(CONTACTS_B, FIRST_B.Id);

    expect(await run('--anonymize-everything', '--abandon', '--yes')).toBe(1);

    const said = stdout + stderr;
    expect(said).toContain('2 maskings of this template ended with something left on ORG');
    expect(said).toContain('Nothing was given up.');
    expect(said).toContain('2 maskings of ORG ended with something left, and wait:');
    const lines = said.split('\n').filter((line) => /--abandon \S+/.test(line));
    const ids = lines.flatMap((line) => /--abandon (cli-\S+)/.exec(line)?.[1] ?? []);
    expect(new Set(ids).size).toBe(2);

    // The line it gives for one ends that one, and no other.
    expect(await run('--abandon', ids[0], '--yes')).toBeUndefined();
    expect(stdout + stderr).toContain(`Masking run ${ids[0]} on ORG`);
    expect(await run(...over('Contact', CONTACTS_A, '--resume', '--yes'))).toBeUndefined();
    expect(contacts.row(FIRST_A.Id)?.Email).not.toBe(FIRST_A.Email);
    expect(contacts.row(FIRST_B.Id)?.Email).toBe(FIRST_B.Email);
  });

  it('says, as a run ends and as a resume finds nothing, which maskings wait and the line of each', async () => {
    await stopped(CONTACTS_A, FIRST_A.Id);

    expect(await run(...over('Lead', LEADS, '--yes'))).toBeUndefined();
    expect(stdout).toContain('Another masking of ORG ended with something left, and waits:');
    expect(stdout).toContain('1 record(s) left');
    expect(stdout).toContain(`--object Contact --where ${typedWord(CONTACTS_A)} --store`);

    expect(await run(...over('Contact', CONTACTS_B, '--resume', '--yes'))).toBe(1);
    const said = stdout + stderr;
    expect(said).toContain('There is nothing to resume');
    expect(said).toContain('Another masking of ORG ended with something left, and waits:');
  });

  describe('while a set of slices of the leads is masked in another terminal', () => {
    /** Where the run of the other terminal noted itself. */
    const note = join(storageWrittenDirOf(), '00D000000000001.ndjson');

    /** Open the set of that run, which a process alive that is not this one writes. */
    const goingOn = (): void => {
      openMasking(fileConfigStore(join(store, 'snapshots.json')), store, {
        orgId: 'ORG',
        organizationId: '00D000000000001AAA',
        objectApiName: 'Lead',
        field: 'Email',
        lastId: '00Q000000000001AAA',
        lastActivityAt: new Date().toISOString(),
      });
      mkdirSync(storageWrittenDirOf(), { recursive: true });
      writeFileSync(
        note,
        `${JSON.stringify({
          at: new Date().toISOString(),
          begunMB: 0,
          run: 'set-1',
          pid: process.ppid,
          host: hostname(),
          action: 'anonymize_execute',
          side: 'terminal',
        })}\n`,
      );
    };

    afterEach(() => {
      rmSync(note, { force: true });
    });

    it('refuses to give it up, and names it as no other, nor as one that stopped', async () => {
      goingOn();

      expect(await run('--abandon', 'set-1', '--yes')).toBe(1);

      const said = stdout + stderr;
      expect(said).toContain('Masking run set-1 is still going on');
      expect(said).not.toContain('stopped before');
      expect(said).not.toMatch(/another masking/i);
    });

    it('lists it apart from the one that waits, which alone has lines to end it', async () => {
      await stopped(CONTACTS_A, FIRST_A.Id);
      goingOn();

      expect(await run('--abandon', 'nothing-here', '--yes')).toBe(1);

      const said = stdout + stderr;
      expect(said).toMatch(
        /Another masking of ORG ended with something left, and waits:\n {2}run \S+, ended/,
      );
      expect(said).toMatch(
        /A masking of ORG goes on in another process:\n {2}set set-1 goes on: Lead/,
      );
      expect(said).not.toContain('--abandon set-1');
    });
  });

  it('ends the masking that stopped with a run of every record of its object, and says it', async () => {
    await stopped(CONTACTS_A, FIRST_A.Id);

    expect(await run('--object', 'Contact', '--anonymize-everything', '--yes')).toBeUndefined();

    expect(stdout).toMatch(
      /It masked every record run \S+ \(Contact, held to a filter, .*\) had left/,
    );
    expect(stdout).toContain('that one is given up, with nothing left to resume.');
    expect(await run(...over('Contact', CONTACTS_A, '--resume', '--yes'))).toBe(1);
    expect(stdout + stderr).toContain('There is nothing to resume');
  });

  /*
   * What version 1.95.1 left on the machine, as its command line wrote it over
   * this test's org: `stopped`, its contacts of group A masked but the first,
   * which the org refused; `killed`, its process gone during its first call.
   */
  describe.each(['stopped', 'killed'])('of a masking 1.95.1 left %s', (left) => {
    const KEPT = resolve(__dirname, '../src/test/kept1951');

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-31T12:00:00.000Z') });
      cpSync(join(KEPT, left), store, { recursive: true });
      const journals = join(store, 'masking-journal');
      const day = new Date('2026-12-29T17:53:19.001Z');
      for (const name of existsSync(journals) ? readdirSync(journals) : []) {
        utimesSync(join(journals, name), day, day);
      }
      if (left === 'stopped') Object.assign(contacts.row('003000000000002AAA') ?? {}, MASKED);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** What the second contact of group A holds once 1.95.1 masked it. */
    const MASKED = { FirstName: 'Ada', LastName: 'GroupA masked', Email: 'ada@example.invalid' };

    /** What is kept of where the maskings of the store stopped, by its keys and its journals. */
    const kept = (): string[] => {
      const keys = Object.keys(
        JSON.parse(readFileSync(join(store, 'snapshots.json'), 'utf8')) as object,
      );
      const journals = join(store, 'masking-journal');
      return [
        ...keys.filter((key) => /^anonymization:(checkpoint|writing)/.test(key)),
        ...(existsSync(journals) ? readdirSync(journals) : []),
      ];
    };

    it('resumes it by its own line, and leaves nothing of it', async () => {
      expect(kept()).not.toEqual([]);

      expect(await run(...over('Contact', CONTACTS_A, '--resume', '--yes'))).toBeUndefined();

      expect(contacts.row(FIRST_A.Id)?.Email).not.toBe(FIRST_A.Email);
      expect(contacts.row('003000000000002AAA')?.Email).not.toBe('person2@example.com');
      if (left === 'stopped') expect(contacts.row('003000000000002AAA')).toMatchObject(MASKED);
      expect(contacts.row(FIRST_B.Id)?.Email).toBe(FIRST_B.Email);
      expect(kept()).toEqual([]);
    });

    it('resumes it after the same template masked another object, and another filter that stopped', async () => {
      expect(await run(...over('Lead', LEADS, '--yes'))).toBeUndefined();
      // The one refused a record had read every other; the one killed had stopped.
      const how = left === 'stopped' ? 'ended with something left' : 'stopped before its end';
      expect(stdout).toContain(`Another masking of ORG ${how}, and waits:`);
      expect(stdout).toContain(
        `Contact where ${filterInWords(CONTACTS_A)}, with Recognized personal fields`,
      );
      // Whole on the line that takes it up alone, refused under any other filter.
      expect(stdout.split('\n').filter((line) => line.includes('GroupA%'))).toEqual([
        expect.stringMatching(/^ {4}to mask the rest: .*--resume$/),
      ]);
      await stopped(CONTACTS_B, FIRST_B.Id);

      expect(await run(...over('Contact', CONTACTS_A, '--resume', '--yes'))).toBeUndefined();
      expect(contacts.row(FIRST_A.Id)?.Email).not.toBe(FIRST_A.Email);
      expect(contacts.row(FIRST_B.Id)?.Email).toBe(FIRST_B.Email);
      expect(await run(...over('Contact', CONTACTS_B, '--resume', '--yes'))).toBeUndefined();
      expect(contacts.row(FIRST_B.Id)?.Email).not.toBe(FIRST_B.Email);
      expect(kept()).toEqual([]);
    });

    it('gives it up by its own line, and by the template alone', async () => {
      expect(await run(...over('Contact', CONTACTS_B, '--abandon', '--yes'))).toBe(1);
      expect(kept()).not.toEqual([]);

      expect(await run(...over('Contact', CONTACTS_A, '--abandon', '--yes'))).toBeUndefined();
      expect(kept()).toEqual([]);

      rmSync(store, { recursive: true, force: true });
      cpSync(join(KEPT, left), store, { recursive: true });
      expect(await run('--anonymize-everything', '--abandon', '--yes')).toBeUndefined();
      expect(kept()).toEqual([]);
    });
  });
});
