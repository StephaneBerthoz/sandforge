/**
 * A masking killed outright on the command line, then the same line with
 * `--resume --dry-run` and `--resume` in a new process over the same store.
 * The run that is killed is an update that never answers, its `main` left
 * waiting: an exception would run the `finally` a SIGKILL skips. Its own
 * file, as the run left waiting keeps its Ctrl-C listeners for the rest of
 * the process.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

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
    validateConnection = async () => ({
      userId: '005000000000001AAA',
      username: 'user@example.com',
      displayName: 'User',
      orgId: '00D000000000001AAA',
      orgName: 'Example',
      orgType: 'Developer Edition',
      isSandbox: false,
    });
  },
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

import { loadOrg } from './sfSession.js';
import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import { CallsOut } from '../src/modules/sync/callsOut.js';
import { filesUnder } from './testing/filesUnder.js';
import { main } from './sandforge-dataops';

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** The fields of a contact the GDPR template masks. */
const CONTACT_FIELDS = [
  'Id',
  'FirstName',
  'LastName',
  'Email',
  'Phone',
  'MailingStreet',
  'MailingCity',
  'MailingPostalCode',
  'CreatedDate',
];

/** `count` contacts, ordered by the org as by their number. */
function contactsOf(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, i) => ({
    Id: `003${String(i + 1).padStart(12, '0')}`,
    FirstName: `First${i + 1}`,
    LastName: `Last${i + 1}`,
    Email: `person${i + 1}@example.com`,
    Phone: `+33 1 00 00 ${String((i + 1) % 100).padStart(2, '0')}`,
    MailingStreet: `${i + 1} rue Example`,
    MailingCity: 'Example City',
    MailingPostalCode: '75000',
    // Long before any run.
    CreatedDate: '2026-01-05T09:00:00.000+0000',
  }));
}

/**
 * An org of contacts read and written the way Salesforce does. The update
 * numbered `hangOn`, from 1, is taken whole and never answered; or, `held`,
 * waits on a lock, and is run once `run` is called.
 */
function orgOf(rows: Array<Record<string, unknown>>, hangOn: number, held = false) {
  let sentOff: () => void = () => undefined;
  const hung = new Promise<void>((resolve) => {
    sentOff = resolve;
  });
  const kept = (soql: string): Array<Record<string, unknown>> => {
    const after = /\bId > '(\w+)'/.exec(soql)?.[1];
    const inList = /\bId IN \(([^)]*)\)/.exec(soql)?.[1];
    const ids = inList?.split(',').map((id) => id.trim().replace(/'/g, ''));
    const since = /\bCreatedDate >= (\S+)/.exec(soql)?.[1];
    return rows.filter(
      (r) =>
        (since === undefined || Date.parse(String(r.CreatedDate)) >= Date.parse(since)) &&
        (after === undefined || String(r.Id) > after) &&
        (ids === undefined || ids.includes(String(r.Id))),
    );
  };
  const query = vi.fn(async (soql: string) => {
    if (soql === 'SELECT Id FROM Organization') {
      return { records: [{ Id: '00D000000000001AAA' }], done: true, totalSize: 1 };
    }
    if (soql.includes('IsDeleted = true')) return { records: [], done: true, totalSize: 0 };
    if (soql.startsWith('SELECT COUNT() ')) {
      return { records: [], done: true, totalSize: kept(soql).length };
    }
    const fields = /^SELECT (.+?) FROM /.exec(soql)?.[1].split(', ') ?? [];
    const unknown = fields.find((f) => !CONTACT_FIELDS.includes(f));
    if (unknown !== undefined) {
      throw new Error(`INVALID_FIELD: No such column '${unknown}' on entity 'Contact'.`);
    }
    const limit = Number(/\bLIMIT (\d+)/.exec(soql)?.[1] ?? rows.length);
    const records = kept(soql)
      .slice(0, limit)
      .map((r) => Object.fromEntries(fields.map((f) => [f, r[f]])));
    return { records, done: true, totalSize: records.length };
  });
  const write = (batch: Array<Record<string, unknown>>) =>
    batch.map((sent) => {
      Object.assign(rows.find((r) => r.Id === sent.Id) ?? {}, sent);
      return { success: true, id: sent.Id };
    });
  let run: () => void = () => undefined;
  const update = vi.fn(async (batch: Array<Record<string, unknown>>) => {
    if (update.mock.calls.length !== hangOn) return write(batch);
    run = () => void write(batch);
    if (!held) run();
    sentOff();
    return new Promise<never>(() => undefined);
  });
  vi.mocked(getJsforceConnection).mockResolvedValue({
    query,
    queryMore: vi.fn(),
    describe: vi.fn().mockResolvedValue({
      name: 'Contact',
      label: 'Contact',
      createable: true,
      updateable: true,
      deletable: true,
      queryable: true,
      fields: CONTACT_FIELDS.map((name) => ({
        name,
        label: name,
        type: name === 'Id' ? 'id' : 'string',
        createable: name !== 'Id' && name !== 'CreatedDate',
        updateable: name !== 'Id' && name !== 'CreatedDate',
        permissionable: name !== 'Id' && name !== 'CreatedDate',
      })),
      recordTypeInfos: [],
      childRelationships: [],
    }),
    sobject: vi.fn(() => ({ update, upsert: update })),
    soap: { undelete: vi.fn(async () => []) },
  } as never);
  return { update, query, hung, run: () => run() };
}

describe('sandforge-dataops anonymize, killed outright and resumed', () => {
  let stdout: string;
  let stderr: string;
  let store: string;

  beforeEach(() => {
    stdout = '';
    stderr = '';
    store = mkdtempSync(join(tmpdir(), 'sandforge dataops-killed-'));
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
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    rmSync(store, { recursive: true, force: true });
  });

  const LINE = [
    'anonymize',
    '--org',
    'ORG',
    '--object',
    'Contact',
    '--template',
    'tpl-gdpr-standard',
  ];

  /** Run the command to its end, and the exit code it ended on. */
  async function run(...args: string[]): Promise<number | undefined> {
    try {
      await main(['node', 'sandforge-dataops.ts', ...args, '--store', store]);
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
    return typeof process.exitCode === 'number' ? process.exitCode : undefined;
  }

  it('says with --resume --dry-run what the resume reads back and masks, writes nothing, and --resume masks the rest once', async () => {
    const rows = contactsOf(600);
    const { update, hung } = orgOf(rows, 2);
    // Killed while its second update waits: no Ctrl-C, no end.
    void main(['node', 'sandforge-dataops.ts', ...LINE, '--yes', '--store', store]).catch(
      () => undefined,
    );
    await hung;
    const original = (n: number): string => `person${n}@example.com`;
    expect(rows.filter((r, i) => r.Email === original(i + 1))).toHaveLength(200);
    const landed = rows.slice(200, 400).map((r) => ({ ...r }));
    stdout = '';
    stderr = '';
    const before = filesUnder(store);

    expect(await run(...LINE, '--resume', '--dry-run')).toBeUndefined();

    // The journal of the run killed among them, read for where it stopped.
    expect(filesUnder(store)).toEqual(before);
    // Read back by Id as it says: the org took the call whole.
    expect(stdout).toContain(
      '  Contact: reads back by Id the 200 record(s) of the call it stopped during, whose ' +
        'answer never came: 200 of them hold what the call sent, and are not written again; ' +
        'masks the 200 record(s) past where it stopped',
    );
    expect(stdout).toContain('a dry run writes nothing');
    // Said as the journal is taken for where the run stopped; nothing on stderr.
    expect(stdout).toMatch(
      /\[INFO\] dataops:anonymize: masking run \S+ of tpl-gdpr-standard on ORG stopped without ending: where it got is kept from its journal/,
    );
    expect(stderr).toBe('');
    expect(update).toHaveBeenCalledTimes(2);

    const sentBefore = update.mock.calls.length;
    stdout = '';
    expect(await run(...LINE, '--resume', '--yes')).toBeUndefined();

    // The same number after the resume as before it.
    expect(stdout).toContain(
      'Anonymization completed: 400 records processed. 200 of the 200 record(s) read back by Id ' +
        'already held what the call had sent, and were not written again.',
    );
    expect(stdout).toMatch(
      /\n {2}Contact +counted 400 {2}masked 400 {2}refused 0 {2}still original 0 {2}already held 200\n/,
    );

    const sentNow = update.mock.calls
      .slice(sentBefore)
      .flatMap(([batch]) => batch.map((r: Record<string, unknown>) => r.Id));
    expect(sentNow).toEqual(rows.slice(400).map((r) => r.Id));
    expect(rows.slice(200, 400)).toEqual(landed);
    expect(rows.filter((r, i) => r.Email === original(i + 1))).toEqual([]);
  });

  it('restores nothing with --restore while the org may still be masking the records of the call, and every value once it has', async () => {
    const rows = contactsOf(600);
    const before = rows.map((r) => ({ ...r }));
    const { update, hung, run: orgRuns } = orgOf(rows, 2, true);
    void main(['node', 'sandforge-dataops.ts', ...LINE, '--yes', '--store', store]).catch(
      () => undefined,
    );
    await hung;
    const kept = JSON.parse(readFileSync(join(store, 'snapshots.json'), 'utf8')) as object;
    const [snapshot] = Object.keys(kept).filter((key) => /^backup:[^:]+$/.test(key));
    const restore = [
      'anonymize',
      '--org',
      'ORG',
      '--restore',
      snapshot.slice(7),
      '--yes',
      '--json',
    ];

    // Given up or not, the run is not what the org waits for.
    for (const giveUp of [false, true]) {
      process.exitCode = undefined;
      if (giveUp) expect(await run(...LINE, '--abandon', '--yes')).toBeUndefined();
      stdout = '';
      expect(await run(...restore)).toBe(1);
      expect(stdout).toContain('RESTORE_CALL_UNDERWAY');
      const { refused } = JSON.parse(stdout) as { refused: Record<string, unknown> };
      expect(refused).toMatchObject({ code: 'RESTORE_CALL_UNDERWAY' });
      // The date its sentence gives a person, for a script to wait for.
      expect(refused.message).toMatch(/200 Contact record\(s\): .*ask again from /);
      expect(refused.message).toContain(`ask again from ${String(refused.retryAt)},`);
    }
    expect(update).toHaveBeenCalledTimes(2);

    orgRuns();
    process.exitCode = undefined;
    expect(await run(...restore)).toBeUndefined();
    expect(rows).toEqual(before);
  });

  it('names the flag that says another run’s job the org cannot be asked about has ended, and restores once it is given', async () => {
    const rows = contactsOf(20);
    const before = rows.map((r) => ({ ...r }));
    orgOf(rows, 0);
    expect(await run(...LINE, '--yes')).toBeUndefined();
    const kept = JSON.parse(readFileSync(join(store, 'snapshots.json'), 'utf8')) as object;
    const [snapshot] = Object.keys(kept).filter((key) => /^backup:[^:]+$/.test(key));
    const restore = ['anonymize', '--org', 'ORG', '--restore', snapshot.slice(7), '--yes'];
    const job = '750000000000001AAA';
    const left = new CallsOut({ orgId: '00D000000000001AAA', runId: 'sync-1', by: 'sync' });
    left.goes({ doing: 'update', objectApiName: 'Contact', rows: 20 });
    left.opened('Contact', job);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60 * 60_000 });
    onTestFinished(() => void vi.useRealTimers());

    process.exitCode = undefined;
    stdout = '';
    stderr = '';
    expect(await run(...restore)).toBe(1);
    expect(stdout + stderr).toContain('RESTORE_CALL_UNDERWAY');
    expect(stdout + stderr).toContain(`--accept-unread-job ${job} says so to every command`);

    process.exitCode = undefined;
    expect(await run(...restore, '--accept-unread-job', job)).toBeUndefined();
    expect(rows).toEqual(before);

    expect(await run(...LINE, '--yes', '--accept-unread-job', job)).toBe(2);
    expect(stderr).toContain('--accept-unread-job goes with --restore.');
  });

  it('says as it is given up how many records the call it was killed during may still mask, until when, and that a restore asked from then gives them back', async () => {
    const rows = contactsOf(600);
    const before = rows.map((r) => ({ ...r }));
    const { hung, run: orgRuns } = orgOf(rows, 2, true);
    const sentAt = Date.now();
    void main(['node', 'sandforge-dataops.ts', ...LINE, '--yes', '--store', store]).catch(
      () => undefined,
    );
    await hung;
    stdout = '';
    stderr = '';
    const said =
      /But the call it stopped during got no answer: until (\S+Z), the org may still mask the 200 record\(s\) it was sent\. A restore of its backup, asked from then on, puts their values back\./;

    // Asked before, and nothing given up where nobody answers.
    expect(await run(...LINE, '--abandon')).toBe(2);
    expect(stdout + stderr).toMatch(said);
    process.exitCode = undefined;
    stdout = '';
    expect(await run(...LINE, '--abandon', '--yes', '--json')).toBeUndefined();
    const { posted } = JSON.parse(stdout) as {
      posted: Array<{ type: string; payload: Record<string, unknown> }>;
    };
    const result = posted.find(({ type }) => type === 'dataops:anonymize:response')?.payload as {
      message: string;
      unanswered: { records: number; until: string };
    };
    expect(result.message).toMatch(said);
    const { records, until } = result.unanswered;
    expect(records).toBe(200);
    expect(said.exec(result.message)?.[1]).toBe(until);
    const left = Date.parse(until) - sentAt;
    expect(left).toBeGreaterThanOrEqual(10 * 60_000);
    expect(left).toBeLessThan(11 * 60_000);

    // The org runs the call after all, and the restore it names gives them back.
    orgRuns();
    expect(rows[200].Email).not.toBe(before[200].Email);
    const kept = JSON.parse(readFileSync(join(store, 'snapshots.json'), 'utf8')) as object;
    const [snapshot] = Object.keys(kept).filter((key) => /^backup:[^:]+$/.test(key));
    expect(result.message).toContain(`--restore ${snapshot.slice(7)}`);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(until) });
    try {
      const restore = ['--org', 'ORG', '--restore', snapshot.slice(7), '--yes'];
      expect(await run('anonymize', ...restore)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
    expect(rows).toEqual(before);
  });

  it('resumes a run whose journal does not read from what the machine still holds of it, says so, and masks every record again', async () => {
    const rows = contactsOf(600);
    const { update, hung } = orgOf(rows, 2);
    void main(['node', 'sandforge-dataops.ts', ...LINE, '--yes', '--store', store]).catch(
      () => undefined,
    );
    await hung;
    const original = (n: number): string => `person${n}@example.com`;
    const [name] = readdirSync(join(store, 'masking-journal'));
    writeFileSync(join(store, 'masking-journal', name), 'not a journal\n');
    const madeAgain =
      'what the run kept does not say whole where it stopped: made again from what this ' +
      'machine still holds of it, and records it may have masked past there are masked again';
    stdout = '';
    stderr = '';

    expect(await run(...LINE, '--resume', '--dry-run')).toBeUndefined();
    expect(stdout).toMatch(/a resume carries on run \S+, which stopped after \S+:\n/);
    expect(stdout).toContain(`:\n  ${madeAgain}\n`);
    expect(stdout).toContain('  Contact: masks the 600 record(s) past where it stopped');
    expect(update).toHaveBeenCalledTimes(2);

    stdout = '';
    expect(await run(...LINE, '--resume', '--yes')).toBeUndefined();
    expect(stdout).toContain(madeAgain);
    expect(stdout).toContain('Anonymization completed: 600 records processed.');
    expect(stderr).toBe('');
    expect(rows.filter((r, i) => r.Email === original(i + 1))).toEqual([]);

    // Ended: a resume finds nothing more to carry on.
    expect(await run(...LINE, '--resume', '--yes')).toBe(1);
    expect(stderr).toContain('There is nothing to resume: no run of this template');
  });
});
