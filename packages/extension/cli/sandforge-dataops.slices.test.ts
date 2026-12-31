import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { noFieldClassified } from '../src/test/noFieldClassified.js';

// What the org runs as a masking or a restore writes its records: nothing,
// as an org without flows or triggers on them answers. The gate reads it
// before every write.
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
import { SlicedOrg, type SlicedOrgOptions, type SlicedRow } from '../src/test/slicedOrg.js';
import { fileConfigStore } from './fileConfigStore.js';
import { typedWord } from './invocation.js';
import { filesUnder } from './testing/filesUnder.js';
import { AnonymizationTemplateStore } from '../src/modules/dataops/AnonymizationTemplateStore.js';
import { BackupSetStore } from '../src/modules/dataops/slices/backupSet.js';
import { UNLISTED_KEY } from '../src/modules/dataops/unlistedBackups.js';
import {
  main,
  maskingInterruptedLine,
  maskingQuestion,
  parseArgs,
  sliceRefusals,
  sliceSetLines,
  slicePlanLines,
} from './sandforge-dataops';
import { slicesNamed } from './backupStore';
import { markDataChange } from '../src/modules/checkpoint/dataChangeMarks.js';
import { defaultCheckpointStoreRoot } from '../src/modules/checkpoint/OrgCheckpointStore.js';

/*
 * The command line of a masking in slices: `--slices`, `--max-requests`,
 * `--resume` of a set with the key kept in the store, `--abandon`, and
 * `--restore <set> --slice`, against an org that pages and refuses as the
 * org does (`SlicedOrg`).
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** A command line, as `process.argv` hands it over. */
function argv(...args: string[]): string[] {
  return ['node', 'sandforge-dataops.ts', ...args];
}

/** The `n`-th contact id: ordered by the org as by its number. */
function idOf(n: number): string {
  return `003${String(n).padStart(12, '0')}`;
}

/**
 * `count` contacts, created long before any run. The first and the last
 * share an address: masked in two slices, by two processes, they get one
 * digest only when the run's key is kept between them.
 */
function contactsOf(count: number): SlicedRow[] {
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    return {
      Id: idOf(n),
      FirstName: `First${n}`,
      LastName: `Last${n}`,
      Email: n === 1 || n === count ? 'shared@example.com' : `person${n}@example.com`,
      Phone: `+33 1 00 00 ${String(n % 100).padStart(2, '0')}`,
      MailingStreet: `${n} rue Example`,
      MailingCity: 'Example City',
      MailingPostalCode: '75000',
      Birthdate: '1980-01-01',
      Department: 'Unmasked',
      CreatedDate: '2020-01-01T00:00:00.000Z',
    } as SlicedRow;
  });
}

/** What the org says it is, as the extension's typing query reads it. */
function orgIs(edition: string, sandbox = false): void {
  validateConnection.mockResolvedValue({
    userId: '005000000000001AAA',
    username: 'user@example.com',
    displayName: 'User',
    orgId: '00D000000000001AAA',
    orgName: 'Example',
    orgType: edition,
    isSandbox: sandbox,
  });
}

describe('sandforge-dataops in slices', () => {
  let stdout: string;
  let stderr: string;
  let store: string;

  beforeEach(() => {
    vi.clearAllMocks();
    stdout = '';
    stderr = '';
    store = mkdtempSync(join(tmpdir(), 'sandforge-dataops-slices-'));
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
    orgIs('Developer Edition');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    rmSync(store, { recursive: true, force: true });
  });

  /** Run a parse that is meant to be refused, and report the exit. */
  function refuse(...args: string[]): { code: number | undefined; message: string } {
    try {
      parseArgs(argv(...args));
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return { code: err.code, message: stderr };
      throw err;
    }
    return { code: undefined, message: stderr };
  }

  /** Run the command against `org`, and the exit code it ended on; what it printed is kept apart. */
  async function run(org: SlicedOrg, ...args: string[]): Promise<number | undefined> {
    stdout = '';
    stderr = '';
    process.exitCode = undefined;
    // It classifies no field in Setup.
    const tooling = { query: async (soql: string) => noFieldClassified(soql) };
    vi.mocked(getJsforceConnection).mockResolvedValue(
      Object.assign(org.connection, { tooling }) as never,
    );
    try {
      await main(argv(...args, '--store', store));
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
    return typeof process.exitCode === 'number' ? process.exitCode : undefined;
  }

  /** The line of a run in slices of 100 contacts, every argument given after it. */
  const line = (...more: string[]): string[] => [
    'anonymize',
    '--org',
    'ORG',
    '--object',
    'Contact',
    '--template',
    'tpl-ccpa-california',
    '--max-records',
    '100',
    ...more,
  ];

  /** The sets the store keeps. */
  const sets = () => new BackupSetStore(fileConfigStore(join(store, 'snapshots.json'))).list();

  /** The keys the store keeps of sets left open. */
  const keys = (): string[] =>
    existsSync(join(store, 'keys')) ? readdirSync(join(store, 'keys')) : [];

  describe('parseArgs', () => {
    it('reads a run in slices and its bound on requests', () => {
      expect(parseArgs(argv(...line('--slices', '--max-requests', '5000')))).toMatchObject({
        mode: 'run',
        slices: true,
        maxRequests: 5000,
        maxRecords: 100,
      });
      expect(parseArgs(argv(...line())).slices).toBe(false);
    });

    it('refuses a bound on requests without --slices, which a run of the whole object has nothing to stop between', () => {
      const { code, message } = refuse(...line('--max-requests', '5000'));
      expect(code).toBe(2);
      expect(message).toContain('--max-requests bounds a run in slices: give it with --slices.');
    });

    it.each(['0', 'all', '1e6', '1000000001'])('refuses --max-requests %s', (value) => {
      const { code, message } = refuse(...line('--slices', '--max-requests', value));
      expect(code).toBe(2);
      expect(message).toContain('Not a number of requests');
    });

    it('reads the slices a restore puts back, given once or again, and refuses --slice without --restore', () => {
      expect(
        parseArgs(
          argv('anonymize', '--org', 'O', '--restore', 'set-1', '--slice', '3', '--slice', '1,3'),
        ),
      ).toMatchObject({ mode: 'restore', restoreId: 'set-1', restoreSlices: [1, 3] });
      const { code, message } = refuse(...line('--slice', '2'));
      expect(code).toBe(2);
      expect(message).toContain('--slice goes with --restore');
    });

    it.each(['0', 'two', '1,', '1;2'])('refuses --slice %s', (value) => {
      expect(() => slicesNamed([value])).toThrow(ExitCalled);
      expect(stderr).toContain("Not a slice's number");
    });

    it('reads a set given up, with the line that left it open, and refuses what a run would be bounded or rehearsed by', () => {
      expect(parseArgs(argv(...line('--slices', '--abandon', '--yes')))).toMatchObject({
        mode: 'abandon',
      });
      for (const flag of [
        ['--dry-run'],
        ['--resume'],
        ['--max-requests', '10'],
        ['--accept-other-masking'],
      ]) {
        stderr = '';
        const { code, message } = refuse(...line('--slices', '--abandon', ...flag));
        expect(code).toBe(2);
        expect(message).toContain('--abandon gives a run up and masks nothing: drop');
      }
    });

    it('reads the set --abandon names, alone, and refuses it with the rules of a run, which it needs none of', () => {
      expect(parseArgs(argv('anonymize', '--org', 'O', '--abandon', 'set-1'))).toMatchObject({
        mode: 'abandon',
        abandonId: 'set-1',
      });
      for (const flag of [
        ['--template', 'tpl-ccpa-california'],
        ['--rules', 'rules.json'],
        ['--object', 'Contact'],
      ]) {
        stderr = '';
        const { code, message } = refuse('anonymize', '--org', 'O', '--abandon', 'set-1', ...flag);
        expect(code).toBe(2);
        expect(message).toContain(
          `--abandon set-1 names the run or the set itself: drop ${flag[0]}.`,
        );
      }
    });

    it('refuses a restore given what only a run takes', () => {
      for (const flag of [
        ['--slices'],
        ['--max-requests', '10'],
        ['--abandon'],
        ['--accept-other-masking'],
      ]) {
        stderr = '';
        const { code, message } = refuse('anonymize', '--org', 'O', '--restore', 's', ...flag);
        expect(code).toBe(2);
        expect(message).toContain('--restore puts a snapshot back as it is: drop');
      }
    });

    it('names its new flags in its help', () => {
      expect(refuse('--help').code).toBe(0);
      for (const flag of ['--slices', '--max-requests <n>', '--abandon', '--slice <k[,k]>']) {
        expect(stdout).toContain(flag);
      }
      expect(stdout).toContain('--slices masks in slices of this size');
    });
  });

  describe('against an org', () => {
    it('says in a dry run the slices and the plan of a run in slices, and writes nothing: exit 0', async () => {
      const org = new SlicedOrg(contactsOf(250));

      const code = await run(org, ...line('--slices', '--dry-run'));

      expect(code).toBeUndefined();
      expect(stdout).toContain(
        '    slices: 3 of up to 100 records, each backed up just before it is masked',
      );
      expect(stdout).toContain('  a run in slices:');
      expect(stdout).toMatch(
        / {4}requests: about \d+ \(snapshots \d+, updates 3, reads \d+\) of 4900000 the org has left today: fits/,
      );
      expect(stdout).toContain(
        '    Bulk API batches: none (the run writes over REST, 200 records a call)',
      );
      expect(stdout).toContain(`    disk: about `);
      expect(stdout).toContain(` in ${store} (`);
      expect(stdout).not.toContain('a run would be refused');
      expect(org.journal.some((call) => call.kind === 'update')).toBe(false);
      expect(sets()).toEqual([]);
    });

    it('masks every record in slices, each backed up first, names the set and the line that puts it back, and leaves no key: exit 0', async () => {
      const org = new SlicedOrg(contactsOf(250));

      const code = await run(org, ...line('--slices', '--yes'));

      expect(code).toBeUndefined();
      expect(
        org.rows.every(
          (row) => row.Email !== 'shared@example.com' && !String(row.Email).startsWith('person'),
        ),
      ).toBe(true);
      const [set] = sets();
      expect(set).toMatchObject({ state: 'done', size: 100 });
      expect(stdout).toContain(
        `set ${set?.setId} (done): 3 of 3 slice(s) gone through: 250 record(s) masked; up to 100 ` +
          'records a slice',
      );
      expect(stdout).toMatch(
        / {2}slice 1 {2}Contact +gone through +100 record\(s\) {2}masked 100 {2}refused 0 {2}deleted since 0 {2}snapshot \S+-s0001/,
      );
      expect(stdout).toMatch(/ {2}slice 3 {2}Contact +gone through +50 record\(s\)/);
      expect(stdout).toContain(
        `pnpm exec tsx packages/extension/cli/sandforge-dataops.ts anonymize --org ORG --restore ${set?.setId} --store ${typedWord(store)}`,
      );
      // The set is done: its key is gone with it.
      expect(keys()).toEqual([]);
    });

    it('stops between two slices on --max-requests, keeps the key in the store for its owner alone, and a resume in another process masks the rest with it: exit 3, then 0', async () => {
      const org = new SlicedOrg(contactsOf(250));

      const stopped = await run(org, ...line('--slices', '--max-requests', '11', '--yes'));

      expect(stopped).toBe(3);
      expect(stdout).toContain('Stopped between slices');
      const [open] = sets();
      expect(open?.state).toBe('open');
      const first = org.row(idOf(1));
      const last = org.row(idOf(250));
      expect(first?.Email).not.toBe('shared@example.com');
      expect(last?.Email).toBe('shared@example.com');
      // The run's key, kept for the set, readable by its owner alone.
      expect(keys()).toEqual([`${open?.setId}.key`]);
      if (process.platform !== 'win32') {
        expect(statSync(join(store, 'keys', `${open?.setId}.key`)).mode & 0o777).toBe(0o600);
      }

      // Another process: a handler of its own, which draws another key.
      const resumed = await run(org, ...line('--slices', '--resume', '--yes'));

      expect(resumed).toBeUndefined();
      expect(sets()[0]?.state).toBe('done');
      // The same address, masked in two processes, has one digest.
      expect(org.row(idOf(250))?.Email).toBe(first?.Email);
      expect(keys()).toEqual([]);
    });

    it('leaves open a run whose count of what came meanwhile the org refuses, its verification incomplete, and a resume ends it: exit 3, then 0', async () => {
      let refuses = true;
      let updates = 0;
      const org = new SlicedOrg(contactsOf(250), {
        afterUpdate: () => updates++,
        beforeQuery: (soql) => {
          if (refuses && updates >= 3 && soql.startsWith('SELECT COUNT()')) {
            throw new Error('QUERY_TIMEOUT: running for too long');
          }
        },
      });

      expect(await run(org, ...line('--slices', '--yes', '--verify'))).toBe(3);

      expect(stdout).toContain('could not be read for Contact (QUERY_TIMEOUT');
      expect(stdout).toContain('The same line with --resume counts them again');
      expect(stdout).toContain('not counted: the Contact records created during the run');
      expect(stdout).toContain('Incomplete: no value was found left');
      expect(stdout).not.toContain('No value left');
      expect(sets()[0]?.state).toBe('open');

      refuses = false;
      const updatesBefore = updates;
      expect(await run(org, ...line('--slices', '--resume', '--yes', '--verify'))).toBeUndefined();
      expect(updates).toBe(updatesBefore);
      expect(stdout).toContain('No value left');
      expect(sets()[0]?.state).toBe('done');
    });

    it('stops a resume before it writes a slice whose backup file is gone: exit 1, and --abandon, then the line without --resume, masks every record', async () => {
      const org = new SlicedOrg(contactsOf(250));
      org.refuse.set(idOf(7), 'Blocked by a validation rule');
      expect(await run(org, ...line('--slices', '--yes'))).toBe(3);
      org.refuse.clear();
      const setId = String(sets()[0]?.setId);
      const file = readdirSync(join(store, 'backups')).find((name) =>
        name.startsWith(`${setId}-s0001__Contact`),
      );
      rmSync(join(store, 'backups', String(file)));
      const updates = org.journal.filter((call) => call.kind === 'update').length;
      stdout = '';

      expect(await run(org, ...line('--slices', '--resume', '--yes', '--json'))).toBe(1);

      expect(stdout + stderr).toContain('SNAPSHOT_DAMAGED');
      expect(stdout + stderr).toContain('slice 1 of Contact');
      expect(stdout + stderr).toContain('Give the set up (--abandon)');
      expect(org.journal.filter((call) => call.kind === 'update')).toHaveLength(updates);
      expect(org.row(idOf(7))?.Email).toBe('person7@example.com');

      expect(await run(org, ...line('--abandon', '--yes'))).toBeUndefined();
      expect(await run(org, ...line('--slices', '--yes'))).toBeUndefined();
      expect(org.row(idOf(7))?.Email).not.toBe('person7@example.com');
    });

    it('says in the dry run of a resume, and of a new run, that the backup of the slice it stopped in is gone, as the resume then does', async () => {
      const org = new SlicedOrg(contactsOf(250));
      org.refuse.set(idOf(7), 'Blocked by a validation rule');
      expect(await run(org, ...line('--slices', '--yes'))).toBe(3);
      org.refuse.clear();
      const setId = String(sets()[0]?.setId);
      const file = readdirSync(join(store, 'backups')).find((name) =>
        name.startsWith(`${setId}-s0001__Contact`),
      );
      rmSync(join(store, 'backups', String(file)));
      const would = (): { codes?: string[]; words: string } => {
        const answer = JSON.parse(stdout) as {
          wouldBeRefused?: string[];
          wouldBeRefusedCodes?: string[];
        };
        return { codes: answer.wouldBeRefusedCodes, words: String(answer.wouldBeRefused) };
      };

      expect(await run(org, ...line('--slices', '--resume', '--dry-run', '--json'))).toBe(1);
      expect(would().codes).toEqual(['SNAPSHOT_DAMAGED']);
      expect(would().words).toContain('slice 1 of Contact');
      expect(would().words).toContain('Give the set up (--abandon)');

      // The way out it names is the one that works: a resume would be refused too.
      await run(org, ...line('--slices', '--dry-run', '--json'));
      expect(would().codes).toEqual(['SLICE_RUN_OPEN']);
      expect(would().words).toContain('No resume carries it on');
      expect(would().words).toContain('Give the set up (--abandon)');
      expect(would().words).not.toContain('with --resume masks the rest');

      const updates = org.journal.filter((call) => call.kind === 'update').length;
      expect(await run(org, ...line('--slices', '--resume', '--yes', '--json'))).toBe(1);
      expect((JSON.parse(stdout) as { refused?: { code?: string } }).refused?.code).toBe(
        'SNAPSHOT_DAMAGED',
      );
      expect(org.journal.filter((call) => call.kind === 'update')).toHaveLength(updates);
    });

    it('leaves the store as it is in a dry run, whatever its age, and says what a run would first delete, which the run then does, and the set left open, which it carries on', async () => {
      const org = new SlicedOrg(contactsOf(250));
      expect(await run(org, ...line('--slices', '--max-requests', '11', '--yes'))).toBe(3);
      const setId = sets()[0]!.setId;
      expect(keys()).toEqual([`${setId}.key`]);
      // Forty days on, in a store whose retention has been in force for a year,
      // with the file of a snapshot whose command was killed as it took it, noted
      // before its first record, and a snapshot of a run that ended.
      const DAY = 24 * 60 * 60_000;
      const fortyDaysAgo = new Date(Date.now() - 40 * DAY).toISOString();
      const kept = join(store, 'snapshots.json');
      const aged = readFileSync(kept, 'utf8').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (at) =>
        new Date(Date.parse(at) - 40 * DAY).toISOString(),
      );
      writeFileSync(kept, aged);
      const listed = fileConfigStore(kept);
      listed.set('backupRetention:since', new Date(Date.now() - 365 * DAY).toISOString());
      listed.set(`${UNLISTED_KEY}lost`, fortyDaysAgo);
      listed.set(
        'backup:ended-snapshot',
        { operationId: 'ended-snapshot', orgId: 'ORG', objects: [], timestamp: fortyDaysAgo },
        'backups',
      );
      const lost = join(store, 'backups', 'lost__Contact.ndjson');
      writeFileSync(lost, '{}\n');
      utimesSync(lost, (Date.now() - 40 * DAY) / 1000, (Date.now() - 40 * DAY) / 1000);
      const before = filesUnder(store);
      const would =
        /a run would first delete snapshot (\S+), taken \S+: past the retention of 30 day\(s\) \(--max-age-days, 0 keeps them all\); a dry run deletes nothing/;
      const wouldStay = new RegExp(
        `^set ${setId}, taken \\S+, is past the retention of 30 day\\(s\\) \\(--max-age-days\\) and would stay: `,
        'm',
      );

      // The resume finds its set, whatever its age.
      expect(await run(org, ...line('--slices', '--resume', '--dry-run'))).toBeUndefined();
      expect(would.exec(stderr)?.[1]).toBe('ended-snapshot');
      expect(stderr).toMatch(wouldStay);
      expect(stdout).toContain('a resume carries on run');
      expect(stdout + stderr).not.toMatch(/\bDeleted\b|\bdeleted snapshot/);
      expect(filesUnder(store)).toEqual(before);

      const forever = ['--max-age-days', '0'];
      expect(
        await run(org, ...line('--slices', '--resume', '--dry-run', ...forever)),
      ).toBeUndefined();
      expect(stdout).toContain('a resume carries on run');
      expect(stderr).toBe('');
      expect(filesUnder(store)).toEqual(before);

      // The run applies the retention, less the set it carries on to its end.
      expect(await run(org, ...line('--slices', '--resume', '--yes'))).toBeUndefined();
      expect(stderr).toMatch(/^deleted snapshot ended-snapshot, taken /m);
      expect(stderr).not.toContain(`deleted snapshot ${setId}`);
      expect(sets().map((set) => [set.setId, set.state])).toEqual([[setId, 'done']]);
      expect(keys()).toEqual([]);
      expect(existsSync(lost)).toBe(false);
    });

    it("refuses a new run while a set of the template is open, in the handler's words, naming --resume and --abandon: exit 1, nothing masked", async () => {
      const org = new SlicedOrg(contactsOf(250));
      expect(await run(org, ...line('--slices', '--max-requests', '11', '--yes'))).toBe(3);
      const updates = org.journal.filter((call) => call.kind === 'update').length;

      const code = await run(org, ...line('--slices', '--yes'));

      expect(code).toBe(1);
      expect(stdout + stderr).toContain('A masking run of this template in slices is still open');
      expect(stdout + stderr).toContain(
        'Resume it (the same line with --resume), or give it up (--abandon)',
      );
      expect(stderr).toMatch(/^refused \(SLICE_RUN_OPEN\): A masking run of this template/m);
      expect(org.journal.filter((call) => call.kind === 'update')).toHaveLength(updates);

      // Under `refused`, as a refusal before the question is: its code was in `posted` alone.
      stdout = '';
      stderr = '';
      expect(await run(org, ...line('--slices', '--yes', '--json'))).toBe(1);
      const refusal = (JSON.parse(stdout) as { refused?: { code: string; message: string } })
        .refused;
      expect(refusal?.code).toBe('SLICE_RUN_OPEN');
      expect(refusal?.message).toContain('is still open');
      expect(stderr).toMatch(/^refused \(SLICE_RUN_OPEN\): /m);
      expect(stderr.match(/is still open/g)).toHaveLength(1);

      // A dry run says it too, and exits 1.
      expect(await run(org, ...line('--slices', '--dry-run'))).toBe(1);
      expect(stdout).toContain(
        `  a run would be refused: set ${sets()[0]?.setId} of this template is still open on the org`,
      );
      // Under its code too, which said nothing of it where a pipeline reads why.
      stdout = '';
      expect(await run(org, ...line('--slices', '--dry-run', '--json'))).toBe(1);
      const said = JSON.parse(stdout) as {
        wouldBeRefused?: string[];
        wouldBeRefusedCodes?: string[];
      };
      expect(said.wouldBeRefusedCodes).toEqual(['SLICE_RUN_OPEN']);
      expect(said.wouldBeRefused?.[0]).toContain('is still open on the org');
    });

    it('says in a dry run that a run would be refused over an encrypted field its user reads masked, as the run is: exit 1', async () => {
      const org = new SlicedOrg(contactsOf(5), { encryptedUnseen: ['Phone'] });

      expect(await run(org, ...line('--dry-run'))).toBe(1);
      expect(stdout).toContain('a run would be refused: Nothing was masked: the user');
      expect(stdout).toContain('reads Contact.Phone masked');
      expect(stdout).toContain('Give that user View Encrypted Data');
      stdout = '';
      expect(await run(org, ...line('--dry-run', '--json'))).toBe(1);
      expect(JSON.parse(stdout)).toMatchObject({ wouldBeRefusedCodes: ['SNAPSHOT_NOT_TAKEN'] });

      // The run the dry run stands for, refused as it said.
      stdout = '';
      stderr = '';
      expect(await run(org, ...line('--yes'))).toBe(1);
      expect(stdout + stderr).toContain('reads Contact.Phone masked');
      expect(org.journal.some((call) => call.kind === 'update')).toBe(false);
    });

    it.each<[string, string, SlicedOrgOptions]>([
      ['an object the org will not count', 'COUNT_FAILED', { countTimesOut: true }],
      ['an object it counts and will not read', 'SNAPSHOT_NOT_TAKEN', { timeoutAbove: 2 }],
      [
        'a field it does not show the user',
        'MASKING_FIELDS_UNSEEN',
        { fields: Object.keys(contactsOf(1)[0]!).filter((field) => field !== 'Phone') },
      ],
    ])(
      'refuses a run under the code its dry run gave, for %s: exit 1',
      async (_, code, options) => {
        const org = new SlicedOrg(contactsOf(5), options);

        expect(await run(org, ...line('--dry-run', '--json'))).toBe(1);
        expect(JSON.parse(stdout)).toMatchObject({ wouldBeRefusedCodes: [code] });

        expect(await run(org, ...line('--yes', '--json'))).toBe(1);
        const said = JSON.parse(stdout) as {
          refused?: { code: string };
          posted: Array<{ type: string; payload: { code?: string } }>;
        };
        const error = said.posted.find((message) => message.type === 'dataops:error');
        expect(said.refused?.code ?? error?.payload.code).toBe(code);
        expect(org.journal.some((call) => call.kind === 'update')).toBe(false);
      },
    );

    it('says no slice masked of a set whose every record a rule of the org refuses: exit 3', async () => {
      const org = new SlicedOrg(contactsOf(250), { rule: () => 'Ask the data team first' });

      const code = await run(org, ...line('--slices', '--yes'));

      expect(code).toBe(3);
      expect(stdout).toContain(
        '3 of 3 slice(s) gone through: 0 record(s) masked, 250 refused, still holding their values',
      );
      expect(stdout).toMatch(/ {2}slice 1 {2}Contact +gone through +100 record\(s\) {2}masked 0 /);
      expect(stdout + stderr).not.toContain('slice(s) masked');
      // What its --json says of a slice is as it was.
      expect(sets()[0]?.objects[0]?.slices.map((slice) => slice.state)).toEqual([
        'masked',
        'masked',
        'masked',
      ]);

      // Left open, for its resume to send them again: a new run is refused in the same words.
      expect(await run(org, ...line('--slices', '--yes'))).toBe(1);
      expect(stdout + stderr).toContain('gone through: 0 record(s) masked, 250 refused');
      expect(await run(org, ...line('--slices', '--abandon', '--yes'))).toBeUndefined();
      expect(stdout).toContain('given up: nothing more is masked. It had 3 of 3 slice(s) gone');
    });

    it('gives up a set left open: nothing more masked, its key gone, its slices kept to restore, and a new run goes: exit 0', async () => {
      const org = new SlicedOrg(contactsOf(250));
      expect(await run(org, ...line('--slices', '--max-requests', '11', '--yes'))).toBe(3);
      const updates = org.journal.filter((call) => call.kind === 'update').length;

      const code = await run(org, ...line('--slices', '--abandon', '--yes'));

      expect(code).toBeUndefined();
      const [set] = sets();
      expect(set?.state).toBe('abandoned');
      expect(stdout).toContain(`Set ${set?.setId} given up: nothing more is masked.`);
      expect(stdout).toContain(`--restore ${set?.setId}`);
      expect(keys()).toEqual([]);
      expect(org.journal.filter((call) => call.kind === 'update')).toHaveLength(updates);

      // Nothing open: giving up again is refused, and a new run is not.
      expect(await run(org, ...line('--abandon', '--yes'))).toBe(1);
      expect(stdout + stderr).toContain('there is nothing to give up');
      expect(await run(org, ...line('--slices', '--yes'))).toBeUndefined();
    });

    describe('of a rules file edited since', () => {
      let file: string;
      /** The line of a run in slices of the file's rules. */
      const ofFile = (...more: string[]): string[] => [
        ...['anonymize', '--org', 'ORG', '--object', 'Contact', '--rules', file],
        ...['--max-records', '100', ...more],
      ];
      const write = (...fields: string[]): void =>
        writeFileSync(
          file,
          JSON.stringify({
            name: 'Ours',
            rules: fields.map((field) => ({ fieldPattern: `Contact.${field}`, ruleType: 'hash' })),
          }),
        );
      /** The templates the store keeps, by name. */
      const saved = (): string[] =>
        new AnonymizationTemplateStore(fileConfigStore(join(store, 'snapshots.json')))
          .list()
          .map((t) => t.name);

      /** A run of the file stopped after its first slice, the file edited since. */
      async function leftOpen(): Promise<SlicedOrg> {
        file = join(store, 'ours.json');
        write('Email');
        const org = new SlicedOrg(contactsOf(250));
        expect(await run(org, ...ofFile('--slices', '--max-requests', '11', '--yes'))).toBe(3);
        expect(sets()[0]?.state).toBe('open');
        write('Email', 'Phone');
        return org;
      }

      it('stops a run on it, masks nothing, saves no second template, and names what gives the set up: exit 1', async () => {
        const org = await leftOpen();
        const updates = org.journal.filter((call) => call.kind === 'update').length;

        expect(await run(org, ...ofFile('--slices', '--yes'))).toBe(1);

        const setId = sets()[0]?.setId;
        expect(stdout + stderr).toContain(`"Ours" was not deleted: set ${setId}`);
        expect(stdout + stderr).toContain(`--abandon ${setId}`);
        expect(saved()).toEqual(['Ours']);
        expect(org.journal.filter((call) => call.kind === 'update')).toHaveLength(updates);

        // A dry run says it too, and exits 1.
        expect(await run(org, ...ofFile('--slices', '--dry-run'))).toBe(1);
        expect(stdout + stderr).toContain('a run would be refused');

        // The way out: the set named alone, then the same line masks all.
        expect(
          await run(org, 'anonymize', '--org', 'ORG', '--abandon', String(setId), '--yes'),
        ).toBeUndefined();
        expect(sets()[0]?.state).toBe('abandoned');
        expect(await run(org, ...ofFile('--slices', '--yes'))).toBeUndefined();
        expect(saved()).toEqual(['Ours']);
      });

      it('gives its set up with the line that left it open, whatever its rules are now', async () => {
        const org = await leftOpen();

        expect(await run(org, ...ofFile('--abandon', '--yes'))).toBeUndefined();

        expect(sets()[0]?.state).toBe('abandoned');
        expect(stdout).toContain(`Set ${sets()[0]?.setId} given up`);
        expect(saved()).toEqual(['Ours']);
      });

      it('gives up the set of the rules saved, not one of a template that ships since under their name', async () => {
        const org = await leftOpen();
        // The name the store gave the rules before a template took it.
        const templates = new AnonymizationTemplateStore(
          fileConfigStore(join(store, 'snapshots.json')),
        );
        const [ours] = templates.list();
        templates.save({ ...ours!, name: 'GDPR Standard' });
        writeFileSync(
          file,
          JSON.stringify({
            name: 'GDPR Standard',
            rules: [{ fieldPattern: 'Contact.Phone', ruleType: 'hash' }],
          }),
        );

        expect(await run(org, ...ofFile('--abandon', '--yes'))).toBeUndefined();

        expect(sets()[0]?.state).toBe('abandoned');
        expect(stdout).toContain(`Set ${sets()[0]?.setId} given up`);
      });

      it('says that no such set is open, or that a set ended already: exit 1', async () => {
        const org = new SlicedOrg(contactsOf(5));
        expect(await run(org, 'anonymize', '--org', 'ORG', '--abandon', 'nope', '--yes')).toBe(1);
        expect(stdout + stderr).toContain('This store keeps no masking run or set "nope" of ORG');

        expect(await run(org, ...line('--slices', '--yes'))).toBeUndefined();
        const setId = String(sets()[0]?.setId);
        expect(await run(org, 'anonymize', '--org', 'ORG', '--abandon', setId, '--yes')).toBe(1);
        expect(stdout + stderr).toContain(`Set ${setId} is not open`);
      });
    });

    it('puts back one slice of a set with --slice, then the rest with the set alone, every value as it was', async () => {
      const rows = contactsOf(250);
      const before = rows.map((row) => ({ ...row }));
      const org = new SlicedOrg(rows);
      expect(await run(org, ...line('--slices', '--yes'))).toBeUndefined();
      const setId = sets()[0]?.setId ?? '';

      const one = await run(
        org,
        'anonymize',
        '--org',
        'ORG',
        '--restore',
        setId,
        '--slice',
        '2',
        '--yes',
      );

      expect(one).toBeUndefined();
      expect(stdout).toMatch(/ {2}slice 2 {2}Contact {2}put back 100 {2}refused 0 {2}unchanged 0/);
      expect(org.row(idOf(150))?.Email).toBe('person150@example.com');
      expect(org.row(idOf(50))?.Email).not.toBe('person50@example.com');

      const rest = await run(org, 'anonymize', '--org', 'ORG', '--restore', setId, '--yes');

      expect(rest).toBeUndefined();
      expect(stdout).toMatch(/ {2}slice 1 {2}Contact {2}put back 100/);
      expect(stdout).toContain('  slice 2  Contact  put back before, not read again');
      expect(stdout).toMatch(/ {2}slice 3 {2}Contact {2}put back 50/);
      for (const row of before) {
        expect(org.row(row.Id)).toMatchObject({
          Email: row.Email,
          Phone: row.Phone,
          LastName: row.LastName,
        });
      }
    });

    it('asks before it puts a set back, naming the slices and their records', async () => {
      const org = new SlicedOrg(contactsOf(250));
      expect(await run(org, ...line('--slices', '--yes'))).toBeUndefined();
      const setId = sets()[0]?.setId ?? '';

      // No terminal to answer: the question is asked, and nothing written.
      const code = await run(
        org,
        'anonymize',
        '--org',
        'ORG',
        '--restore',
        setId,
        '--slice',
        '1,3',
      );

      expect(code).toBe(2);
      expect(stderr).toContain(
        `Put back into ORG the values set ${setId} (slice(s) 1, 3, of 3) holds? 150 record(s) of Contact will have those fields written over.`,
      );
    });
  });

  describe('a restore of a set whose backups are partly gone', () => {
    /** A set of three slices masked whole, whose files of the slices named are then removed. */
    async function maskedWithout(...gone: number[]): Promise<{ org: SlicedOrg; setId: string }> {
      const org = new SlicedOrg(contactsOf(250));
      expect(await run(org, ...line('--slices', '--yes'))).toBeUndefined();
      const setId = sets()[0]!.setId;
      for (const index of gone) removeSlice(setId, index);
      return { org, setId };
    }

    const removeSlice = (setId: string, index: number): void =>
      rmSync(join(store, 'backups', `${setId}-s000${index}__Contact.ndjson`));

    const restore = (org: SlicedOrg, id: string, ...more: string[]) =>
      run(org, 'anonymize', '--org', 'ORG', '--restore', id, ...more, '--yes');

    it('names the slice that is gone and those still there, and never the line that deletes the set', async () => {
      const { org, setId } = await maskedWithout(2);

      expect(await restore(org, setId, '--slice', '2')).toBe(1);

      expect(stderr).toContain('refused (BACKUP_RECORDS_GONE)');
      expect(stderr).toContain(
        `The records of slice 2 of set ${setId} are no longer on this machine: nothing here can ` +
          'put it back. Nothing was written. Those of slices 1, 3 are still here: ' +
          `--restore ${setId} --slice 1,3 puts them back.`,
      );
      expect(stderr).not.toContain('--delete');

      // The line it names, played.
      expect(await restore(org, setId, '--slice', '1,3')).toBeUndefined();
      expect(org.row(idOf(50))?.Email).toBe('person50@example.com');
      expect(org.row(idOf(249))?.Email).toBe('person249@example.com');
    });

    it('says of a second restore that the slices it can put back were put back already', async () => {
      const { org, setId } = await maskedWithout(3);
      expect(await restore(org, setId)).toBe(3);
      expect(org.row(idOf(150))?.Email).toBe('person150@example.com');

      expect(await restore(org, setId)).toBe(1);

      expect(stderr).toContain(`The records of slice 3 of set ${setId} are no longer on this`);
      expect(stderr).toContain(
        'Those of slices 1, 2 are still here, put back already: ' +
          `--restore ${setId} --slice 1,2 puts them back again.`,
      );
      expect(stderr).not.toContain('--delete');
      expect(await restore(org, setId, '--slice', '1,2')).toBeUndefined();
    });

    it("judges a slice's own snapshot with its set, and names the set to delete once nothing of it is left", async () => {
      const { org, setId } = await maskedWithout(2);

      expect(await restore(org, `${setId}-s0002`)).toBe(1);
      expect(stderr).toContain(`--restore ${setId} --slice 1,3 puts them back.`);
      expect(stderr).not.toContain('--delete');

      removeSlice(setId, 1);
      removeSlice(setId, 3);
      expect(await restore(org, `${setId}-s0002`)).toBe(1);
      expect(stderr).toContain(
        `The records of ${setId} are no longer on this machine: there is nothing to put back.`,
      );
      expect(stderr).toContain(`--delete ${setId} --store ${typedWord(store)} takes it off`);
    });

    it('names what gives the run up first, of a set whose masking stopped part way', async () => {
      const org = new SlicedOrg(contactsOf(250));
      expect(await run(org, ...line('--slices', '--max-requests', '15', '--yes'))).toBe(3);
      const setId = sets()[0]!.setId;
      const taken = sets()[0]!
        .objects.flatMap((o) => o.slices)
        .map((slice) => slice.index);
      expect(taken).toEqual([1, 2]);
      removeSlice(setId, 2);

      expect(await restore(org, setId, '--slice', '2')).toBe(1);
      expect(stderr).toContain(
        'Those of slice 1 are still here: once its masking run, which stopped part way, is given ' +
          `up (sandforge dataops anonymize --abandon ${setId}), --restore ${setId} --slice 1 ` +
          'puts it back.',
      );

      expect(
        await run(org, 'anonymize', '--org', 'ORG', '--abandon', setId, '--yes'),
      ).toBeUndefined();
      expect(await restore(org, setId, '--slice', '1')).toBeUndefined();
      expect(org.row(idOf(50))?.Email).toBe('person50@example.com');
    });
  });

  describe('a restore of a copy kept before a subject erasure', () => {
    afterEach(() => {
      rmSync(defaultCheckpointStoreRoot(), { recursive: true, force: true });
    });

    /** What the panel's erasure (Delete) of `id` leaves: the row in the bin, and its line kept. */
    async function erase(org: SlicedOrg, id: string): Promise<void> {
      org.delete(id);
      await markDataChange(
        '00D000000000001AAA',
        { kind: 'erased', objects: ['Contact'] },
        { now: new Date(Date.now() + 60_000) },
      );
    }

    it('is refused, exit 1, before the org is read or written, unless --accept-erased', async () => {
      // Run for real: --restore of the snapshot a run kept, once the panel
      // had erased a contact, brought the person back from the recycle bin,
      // "Restored Contact (5/5)", exit 0.
      const rows = contactsOf(5);
      const org = new SlicedOrg(rows);
      expect(await run(org, ...line('--yes'))).toBeUndefined();
      const snapshotId = /snapshot (\S+): 5 record\(s\)/.exec(stdout)?.[1] ?? '';
      await erase(org, idOf(2));
      const calls = org.journal.length;

      const restore = ['anonymize', '--org', 'ORG', '--restore', snapshotId, '--yes'];
      expect(await run(org, ...restore, '--json')).toBe(1);

      expect(stderr).toContain(
        "refused (RESTORE_PREDATES_ERASURE): DataOps erased a person's records from ORG " +
          '(Contact) on ',
      );
      expect(stderr).toContain(
        'Restore refused; give --accept-erased to restore all the same. Nothing was written.',
      );
      expect(JSON.parse(stdout)).toMatchObject({
        command: 'restore',
        refusal: { code: 'RESTORE_PREDATES_ERASURE', erasedSince: { objects: ['Contact'] } },
      });
      expect(org.journal.slice(calls)).toEqual([]);
      expect(org.bin.map((row) => row.Id)).toEqual([idOf(2)]);

      expect(await run(org, ...restore, '--accept-erased')).toBeUndefined();
      expect(org.bin).toEqual([]);
      expect(org.row(idOf(2))).toMatchObject({ Email: 'person2@example.com' });
    });

    it('refuses the restore of a set begun before the erasure the same way', async () => {
      const org = new SlicedOrg(contactsOf(150));
      expect(await run(org, ...line('--slices', '--yes'))).toBeUndefined();
      const setId = sets()[0]?.setId ?? '';
      await erase(org, idOf(120));

      expect(await run(org, 'anonymize', '--org', 'ORG', '--restore', setId, '--yes')).toBe(1);
      expect(stderr).toContain('refused (RESTORE_PREDATES_ERASURE)');
      expect(org.bin.map((row) => row.Id)).toEqual([idOf(120)]);
    });

    it('takes --accept-erased with --restore alone, exit 2', () => {
      const { code, message } = refuse(...line('--accept-erased'));
      expect(code).toBe(2);
      expect(message).toContain('--accept-erased goes with --restore.');
    });
  });

  describe('what it says', () => {
    it('asks a run in slices what each slice means, and how many go today when the org is short', () => {
      const coverage = {
        type: 'dataops:anonymize:coverage:response',
        payload: {
          objects: [
            {
              objectApiName: 'Contact',
              count: 3_412_877,
              slicePlan: { objectApiName: 'Contact', size: 1_000_000, slices: 4 },
            },
          ],
          plan: {
            requests: 20_000,
            parts: { snapshots: 1_710, updates: 17_065, reads: 1_225 },
            bulkBatches: 0,
            diskBytes: 1,
            seconds: 1,
            apiBudget: { verdict: 'exceeds', remaining: 10_000, max: 15_000 },
          },
        },
      };
      expect(
        maskingQuestion(
          { mode: 'run', org: 'TGT', slices: true },
          'GDPR Standard',
          'Contact',
          coverage,
          false,
        ),
      ).toBe(
        'Mask 3412877 record(s) of Contact in TGT with GDPR Standard, in 4 slice(s)? Each slice ' +
          'is backed up just before it is masked; if one cannot be backed up whole, the run stops ' +
          'there and the slices before it stay masked with their backups. The org has 10000 ' +
          'requests left today, enough for about 2 of them: the run stops between two slices, ' +
          'and the same line with --resume masks the rest.',
      );
    });

    it('says the plan of a run in slices: requests against the day, no Bulk API batch, the disk and the time', () => {
      expect(
        slicePlanLines(
          {
            requests: 18_900,
            parts: { snapshots: 1_710, updates: 17_065, reads: 125 },
            bulkBatches: 0,
            diskBytes: 1.2 * 1024 ** 3,
            diskFree: 412 * 1024 ** 3,
            seconds: 3 * 3600 + 600,
            apiBudget: { verdict: 'fits', remaining: 4_861_233, max: 5_000_000 },
          },
          4,
          '/home/dev/.sandforge/backups',
        ),
      ).toEqual([
        '  a run in slices:',
        '    requests: about 18900 (snapshots 1710, updates 17065, reads 125) of 4861233 the org has left today: fits',
        '    Bulk API batches: none (the run writes over REST, 200 records a call)',
        '    disk: about 1.2 GB in /home/dev/.sandforge/backups (412 GB free)',
        '    time: about 3h 10min',
      ]);
    });

    it('says a run in slices would be refused for more slices than a set holds, and for a disk too short', () => {
      expect(
        sliceRefusals(
          {
            objects: [
              {
                objectApiName: 'Task',
                count: 300_000,
                slicePlan: { objectApiName: 'Task', size: 100, slices: 3_000 },
              },
            ],
            plan: {
              requests: 1,
              parts: { snapshots: 1, updates: 0, reads: 0 },
              bulkBatches: 0,
              diskBytes: 1_000,
              diskFree: 1_000,
              seconds: 1,
              apiBudget: { verdict: 'fits' },
            },
          },
          true,
        ),
      ).toEqual([
        {
          code: 'SLICES_EXCEEDED',
          message:
            'Task would take 3000 slices of 100 records, more than the 2000 a set holds: give ' +
            '--max-records up to 1000000, or narrow the run with --where',
        },
        {
          code: 'SLICE_DISK_SHORT',
          message:
            "the slices' snapshots take about 1.1 KB, and the store has 1000 bytes free: give " +
            '--store a folder on another disk, delete the backups no longer needed, or keep ' +
            'backups fewer days (--max-age-days)',
        },
      ]);
    });

    it('names the set a Ctrl-C left, and the line that puts its slices back', () => {
      expect(maskingInterruptedLine('set-1')).toContain('--restore set-1 puts their values back');
      expect(maskingInterruptedLine('set-1')).toContain(
        'the same line with --resume masks the rest',
      );
      expect(maskingInterruptedLine()).toContain('the snapshot puts their values back (--restore)');
    });

    it('says a slice of rows created during the run, and no restore line for a set of no slice', () => {
      const restore = (id: string): string => `restore ${id}`;
      const lines = sliceSetLines(
        {
          setId: 'set-1',
          size: 100,
          state: 'open',
          objects: [
            {
              objectApiName: 'Contact',
              slices: [
                {
                  index: 1,
                  objectApiName: 'Contact',
                  snapshotId: 'set-1-s0001',
                  rows: 1,
                  masked: 1,
                  keepAValue: 1,
                  refused: 0,
                  deletedSince: 0,
                  nothingToMask: 0,
                  state: 'masked',
                  late: true,
                },
              ],
            },
          ],
          lateRecords: 2,
          requestsSpent: 7,
          slicesLeft: true,
        },
        restore,
      );
      expect(lines[1]).toContain('created during the run');
      expect(lines[1]).toContain('masked 1, 1 of them in part  refused 0');
      expect(lines).toContain(
        '  2 record(s) created during the run in a range a slice masked, or past its last: no ' +
          'snapshot holds them, and they keep their values',
      );
      expect(lines.at(-1)).toBe('  restore set-1');
      expect(
        sliceSetLines(
          {
            setId: 'set-2',
            size: 100,
            state: 'open',
            objects: [],
            lateRecords: 0,
            requestsSpent: 0,
            slicesLeft: true,
          },
          restore,
        ),
      ).not.toContain('  restore set-2');
    });
  });
});
