import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Connection, DescribeSObjectResult } from 'jsforce';
import type { AuditAction } from '@sandforge/shared';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
// The files are real; what is written is recorded, write by write.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, writeFileSync: vi.fn(actual.writeFileSync) };
});
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { noRunToTakeUpWords } from './clone/resumeUnread.js';
import { loadOrg, makeConn } from './sfSession.js';
import { selectRows, type FakeRow } from '../src/test/fakeSoql.js';
import { homedir } from 'node:os';
import {
  datedFromItsJournal,
  journalDirOf,
  main,
  parseArgs,
  parseRunSummary,
  journalGoneWords,
  removalPlan,
  removalPlanLines,
  resumedJournalPath,
  runSummaryOfFile,
  uncertainRefusal,
  withTheJournal,
} from './sandforge-clone';
import { keepBesideItsJournal } from './clone/remove.js';
import { runOfSummary } from './removal/sweepCli.js';
import { interruptedLine, uncertainRetryAt } from './cloneTakeUp.js';
import { ForgeRunStore, memoryRunFile } from '../src/modules/forge/ForgeRunStore.js';
import { ForgeExecutor } from '../src/modules/forge/ForgeExecutor.js';
import { keepPartialSummary } from '../src/modules/forge/interruptedRun.js';
import { ForgeStops } from '../src/modules/forge/ForgeStops.js';
import { nodeRunJournal } from '../src/modules/forge/ForgeRunJournal.js';
import { commandOf, typedWord } from './invocation.js';
import { failureAnswer } from './jsonFailure.js';
import { bulkJobSeconds } from '../src/core/engine/bulkJobCost.js';
import type { InFlightJobUnderway } from '../src/modules/forge/ForgeInFlight.js';
import { appendDiskAuditEntry } from '../src/modules/audit/diskAuditTrail.js';

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const ACCOUNT = '001000000000001AAA';
const CONTACT = '003000000000001AAA';
const TARGET_ORG = '00D000000000002AAA';

/** A clone of an account from SRC to TGT, with `extra` flags. */
function argv(...extra: string[]): string[] {
  return [
    'node',
    'sandforge-clone.ts',
    '--record',
    ACCOUNT,
    '--source',
    'SRC',
    '--target',
    'TGT',
    '--skip-preflight',
    ...extra,
  ];
}

/** An object as both fake orgs describe it. */
function object(
  name: string,
  keyPrefix: string,
  fields: Array<Record<string, unknown>>,
  childRelationships: Array<Record<string, unknown>> = [],
): DescribeSObjectResult {
  return {
    name,
    keyPrefix,
    createable: true,
    recordTypeInfos: [],
    childRelationships,
    fields: [
      { name: 'Id', type: 'id', createable: false, nillable: false },
      ...fields.map((f) => ({ type: 'string', createable: true, nillable: true, ...f })),
    ].map((f) => ({ referenceTo: [], relationshipName: null, cascadeDelete: false, ...f })),
  } as unknown as DescribeSObjectResult;
}

const DESCRIBES: Record<string, DescribeSObjectResult> = {
  Account: object(
    'Account',
    '001',
    [{ name: 'Name' }],
    [{ childSObject: 'Contact', field: 'AccountId', relationshipName: 'Contacts' }],
  ),
  Contact: object('Contact', '003', [
    { name: 'LastName' },
    { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
  ]),
};

const ROWS: Record<string, FakeRow[]> = {
  Account: [{ Id: ACCOUNT, Name: 'Example' }],
  Contact: [{ Id: CONTACT, LastName: 'Key', AccountId: ACCOUNT }],
};

/** A flow of the target that runs before an account is deleted. */
const ACCOUNT_GUARD = {
  ApiName: 'Account_Guard',
  Label: 'Account guard',
  TriggerType: 'RecordBeforeDelete',
  RecordTriggerType: 'Delete',
  TriggerObjectOrEvent: { QualifiedApiName: 'Account' },
  ActiveVersionId: null,
};

/** The user the fake orgs' connections are of. */
const RUN_USER = '005000000000001AAA';

/** The machine's clock as these tests pin it, whatever it says. */
const PINNED = Date.parse('2026-11-09T10:15:05.000Z');

/** The clock of the machine, kept to put it back. */
const MACHINE_DATE = Date;

/**
 * Run `fn` on the clock pinned at {@link PINNED}, set back by 1.25 s at its
 * `at`-th read, as WSL set the machine's clock back by 1.25 s every 31 s or
 * so; never set back at 0, nor at an `at` past its last read. Gives how many
 * times it was read.
 */
async function onAClockSetBackAt(at: number, fn: () => Promise<void>): Promise<number> {
  let reads = 0;
  let now = PINNED;
  const read = (): number => {
    reads++;
    if (reads === at) now -= 1_250;
    return now;
  };
  class SetBack extends MACHINE_DATE {
    constructor(...given: [] | [string | number | Date]) {
      if (given.length === 0) super(read());
      else super(given[0]);
    }

    static now(): number {
      return read();
    }
  }
  vi.stubGlobal('Date', SetBack);
  try {
    await fn();
  } finally {
    vi.stubGlobal('Date', MACHINE_DATE);
  }
  return reads;
}

/**
 * An org holding an account and its contact, a sandbox, running nothing on
 * insert; `flows` are its record-triggered flows. `onCreate` is told of each
 * object written, before its rows are created; `afterCreate` once they are,
 * before the call is answered. What it created is read back as created by
 * {@link RUN_USER}, with `alsoHeld`'s records beside it.
 */
function fakeOrg(
  flows: unknown[] = [],
  onCreate: (name: string) => void = () => {},
  orgId: string = TARGET_ORG,
  onQuery: (soql: string) => void = () => {},
  afterCreate: (name: string) => void = () => {},
  alsoHeld: Record<string, Array<Record<string, unknown>>> = {},
) {
  const written: string[] = [];
  /** What the org created, per object, each record with its id. */
  const created: Record<string, Array<Record<string, unknown>>> = {};
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const conn = {
    sobject: (name: string) => ({
      describe: async () => DESCRIBES[name],
      create: async (records: Array<Record<string, unknown>>) => {
        onCreate(name);
        written.push(name);
        const answers = records.map((record, i) => {
          const id = `${DESCRIBES[name].keyPrefix}00000000090${i}AAA`;
          const CreatedDate = new Date().toISOString();
          (created[name] ??= []).push({ CreatedDate, ...record, Id: id });
          return { id, success: true, errors: [] };
        });
        afterCreate(name);
        return answers;
      },
    }),
    identity: async () => ({ user_id: RUN_USER }),
    describe: async (name: string) => DESCRIBES[name],
    soap: { getServerTimestamp: async () => ({ timestamp: new Date().toISOString() }) },
    describeGlobal: async () => ({
      sobjects: Object.values(DESCRIBES).map(({ name, keyPrefix }) => ({ name, keyPrefix })),
    }),
    query: async (soql: string) => {
      onQuery(soql);
      if (soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1') {
        return page([{ Id: orgId, IsSandbox: true }]);
      }
      if (soql.includes(" ProcessType = 'Workflow'")) return page([]);
      if (soql.includes(' FROM FlowDefinitionView ')) return page(flows);
      if (soql.includes(' FROM DuplicateRule ')) return page([]);
      if (soql.includes(' FROM UserSetupEntityAccess ')) return page([]);
      if (soql.includes(' FROM RecordType ')) return page([]);
      const counted = /^SELECT COUNT\(\) FROM (\w+)$/.exec(soql);
      if (counted) return { totalSize: (ROWS[counted[1]] ?? []).length, done: true, records: [] };
      // The dates the run reads back of what it wrote.
      if (/ FROM (Account|Contact) WHERE Id IN /.test(soql) && soql.includes('CreatedDate')) {
        return page([]);
      }
      // What the run's user created as the run went, read back field by field.
      const byUser = /^SELECT (.+?) FROM (\w+) WHERE CreatedById = /.exec(soql);
      if (byUser) {
        const fields = byUser[1].split(', ');
        const held = [...(created[byUser[2]] ?? []), ...(alsoHeld[byUser[2]] ?? [])];
        return page(
          held.map((record) => Object.fromEntries(fields.map((f) => [f, record[f] ?? null]))),
        );
      }
      return page(selectRows(ROWS, soql));
    },
    queryMore: async () => page([]),
    tooling: {
      query: async () => page([]),
      queryMore: async () => page([]),
    },
    request: async () => ({}),
    metadata: { read: async () => [] },
  };
  return { conn: conn as unknown as Connection, written, created };
}

describe('sandforge-clone --summary', () => {
  let dir: string;
  let printed: string[];
  let stdout: string;
  let stderr: string;
  let orgs: Record<'SRC' | 'TGT', ReturnType<typeof fakeOrg>>;

  /** The two fake orgs answering for the aliases of `argv`. */
  function withOrgs(target = fakeOrg()): void {
    orgs = { SRC: fakeOrg(), TGT: target };
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: '',
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
      accessToken: 'token',
    }));
    vi.mocked(makeConn).mockImplementation((org) => orgs[org.alias as 'SRC' | 'TGT'].conn);
  }

  /** Run the command; the exit code it stopped on, if it stopped on one. */
  async function run(args: string[]): Promise<number | undefined> {
    try {
      await main(args);
      return undefined;
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
  }

  /** The documents written to `path`, write by write, through the file renamed over it. */
  const writesOf = (path: string): Array<Record<string, unknown>> =>
    vi
      .mocked(writeFileSync)
      .mock.calls.filter(([written]) => written === `${path}.${process.pid}.tmp`)
      .map(([, content]) => JSON.parse(String(content)) as Record<string, unknown>);

  /** The objects a summary says the run created, by name. */
  const createdIn = (document: Record<string, unknown>): string[] =>
    (
      (document.result as { createdByObject: Array<{ objectApiName: string }> }).createdByObject ??
      []
    ).map((o) => o.objectApiName);

  beforeEach(() => {
    vi.mocked(writeFileSync).mockClear();
    dir = mkdtempSync(join(tmpdir(), 'sandforge-clone-summary-'));
    // A machine of its own: the clones of the other tests would be runs beside its calls.
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'kept'));
    printed = [];
    stdout = '';
    stderr = '';
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      printed.push(String(line));
    });
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      printed.push(String(line));
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('the flag', () => {
    it('takes the file to write the summary to', () => {
      const path = join(dir, 'clone-summary.json');
      expect(parseArgs(argv('--summary', path)).summary).toBe(path);
      expect(parseArgs(argv()).summary).toBeUndefined();
    });

    it('refuses a file already there, which may be the summary of an earlier run', () => {
      const path = join(dir, 'clone-summary.json');
      writeFileSync(path, '{}', 'utf8');

      expect(() => parseArgs(argv('--summary', path))).toThrow(ExitCalled);
      expect(stderr).toContain(`--summary ${path} exists, and is not overwritten`);
      expect(readFileSync(path, 'utf8')).toBe('{}');
    });

    it('refuses no file, and a run that creates nothing to delete', () => {
      expect(() => parseArgs(argv('--summary'))).toThrow(ExitCalled);
      expect(stderr).toContain('--summary wants a value. Nothing was run.');

      const path = join(dir, 'clone-summary.json');
      for (const flag of ['--list-objects', '--rehearse']) {
        stderr = '';
        expect(() => parseArgs(argv('--summary', path, flag))).toThrow(ExitCalled);
        expect(stderr).toBe(`--summary does not go with ${flag}.\n`);
      }
    });
  });

  it('writes the summary as the run goes: after each object it ended, then whole once it ends', async () => {
    // On the machine's clock, the summary said what that clock did: under
    // WSL it went back by 1.25 s now and then, and a run across it — likelier
    // the more loaded the machine, the longer the run — wrote elapsedMs below
    // none, which parseRunSummary refused: the way this test failed under
    // load. Pinned, the run reads the same clock every time; a clock set back
    // is the next test's.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(PINNED);
    withOrgs();
    const path = join(dir, 'clone-summary.json');

    expect(await run(argv('--summary', path, '--json'))).toBeUndefined();

    const writes = writesOf(path);
    expect(writes.map((document) => [createdIn(document), document.running])).toEqual([
      [['Account'], true],
      [['Account', 'Contact'], true],
      [['Account', 'Contact'], undefined],
    ]);
    // The file the run leaves is the summary --json printed, which --remove reads.
    const kept = readFileSync(path, 'utf8');
    expect(JSON.parse(kept)).toEqual(JSON.parse(stdout));
    expect(existsSync(`${path}.${process.pid}.tmp`)).toBe(false);
    const read = parseRunSummary(kept);
    expect('summary' in read && removalPlan(read.summary).map((o) => o.objectApiName)).toEqual([
      'Contact',
      'Account',
    ]);
  });

  it('writes a summary --remove reads although the machine’s clock was set back during the run, whichever read of it the run was at', async () => {
    // Under WSL the clock was set back by 1.25 s every 31 s or so: a run
    // across one wrote a negative elapsedMs, and --remove refused the
    // summary the run had just written ("elapsedMs: Too small"). Set back at
    // each of the run's reads of the clock in turn, from its start to its end.
    const clone = async (at: number): Promise<void> => {
      withOrgs();
      stdout = '';
      const path = join(dir, `clone-summary-${at}.json`);

      expect(
        await run(argv('--summary', path, '--json')),
        `set back at read ${at}`,
      ).toBeUndefined();

      const writes = writesOf(path);
      expect(writes, `set back at read ${at}`).toHaveLength(3);
      // Killed after any object, the run leaves one --remove takes back.
      for (const document of writes) {
        const read = parseRunSummary(JSON.stringify(document));
        expect('summary' in read ? 'read' : read.refusal, `set back at read ${at}`).toBe('read');
      }
      const kept = readFileSync(path, 'utf8');
      expect(JSON.parse(kept)).toEqual(JSON.parse(stdout));
      expect((JSON.parse(kept) as Record<string, unknown>).elapsedMs).toBe(0);
      const read = parseRunSummary(kept);
      expect(
        'summary' in read ? removalPlan(read.summary).map((o) => o.objectApiName) : read,
        `set back at read ${at}`,
      ).toEqual(['Contact', 'Account']);
    };

    const reads = await onAClockSetBackAt(0, () => clone(0));

    // A run reads the clock as it starts, as it writes and as it ends.
    expect(reads).toBeGreaterThan(2);
    for (let at = 1; at <= reads; at++) await onAClockSetBackAt(at, () => clone(at));
  });

  it('stops on Ctrl-C between two objects, writes what the run created by then, and exits 130', async () => {
    const once = vi.spyOn(process, 'once');
    const listening = process.listenerCount('SIGINT');
    // Ctrl-C as the account is written: the contact is never sent.
    withOrgs(
      fakeOrg([], (name) => {
        if (name !== 'Account') return;
        const interrupt = once.mock.calls.find(([event]) => event === 'SIGINT')?.[1];
        (interrupt as () => void)();
      }),
    );
    const path = join(dir, 'clone-summary.json');

    expect(await run(argv('--summary', path))).toBe(130);

    expect(orgs.TGT.written).toEqual(['Account']);
    const kept = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    expect(kept.interrupted).toBe(true);
    // How it ended, where a script reads it of any other run.
    expect(kept.result).toMatchObject({ status: 'partial' });
    expect(printed).toContain('\nstatus:  partial');
    expect(createdIn(kept)).toEqual(['Account']);
    expect(stderr).toContain(
      'interrupted: the clone stops after the call under way, and says what it created ' +
        '(Ctrl-C again ends it at once)\n',
    );
    expect(printed).toContain(interruptedLine(path, String(kept.journal)));
    expect(process.listenerCount('SIGINT')).toBe(listening);
    // What --remove takes back: the account the run had created.
    const read = parseRunSummary(readFileSync(path, 'utf8'));
    expect('summary' in read && removalPlan(read.summary)).toEqual([
      { objectApiName: 'Account', ids: ['001000000000900AAA'] },
    ]);
  });

  it('ends as its work did when the stop comes once its last write is through: exit 0, and nothing interrupted', async () => {
    const once = vi.spyOn(process, 'once');
    const listening = process.listenerCount('SIGTERM');
    const heard: number[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      printed.push(String(line));
      if (!String(line).startsWith('status:')) return;
      // Still heard as the summary is printed: a signal then ended the process.
      heard.push(process.listenerCount('SIGTERM') - listening);
      const stop = once.mock.calls.find(([event]) => event === 'SIGTERM')?.[1];
      (stop as () => void)();
    });
    withOrgs();
    const path = join(dir, 'clone-summary.json');

    expect(await run(argv('--summary', path))).toBeUndefined();

    expect(heard).toEqual([2]);
    expect(stderr).toContain('interrupted: the clone is over, and the command ends once it has');
    const kept = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    expect(kept.interrupted).toBeUndefined();
    expect(createdIn(kept)).toEqual(['Account', 'Contact']);
    expect(printed).toContain('status:  success');
    expect(printed).toContain(
      'the stop cut nothing of the clone short: it ends as it would have without it',
    );
    expect(process.listenerCount('SIGTERM')).toBe(listening);
  });

  it('stops on a SIGTERM, as Jenkins sends on abort or timeout, as on Ctrl-C, and exits 143', async () => {
    // Killed outright, the clone printed no summary, and the journal alone
    // said what it had created.
    const once = vi.spyOn(process, 'once');
    const listening = process.listenerCount('SIGTERM');
    withOrgs(
      fakeOrg([], (name) => {
        if (name !== 'Account') return;
        const stop = once.mock.calls.find(([event]) => event === 'SIGTERM')?.[1];
        (stop as () => void)();
      }),
    );
    const path = join(dir, 'clone-summary.json');

    expect(await run(argv('--summary', path))).toBe(143);

    // A CI job cancelled, or a closed terminal: nobody is there to press Ctrl-C.
    expect(stderr).toContain(
      'interrupted: the clone stops after the call under way, and says what it created ' +
        '(a second signal ends it at once)\n',
    );
    expect(stderr).not.toContain('Ctrl-C again');
    expect(orgs.TGT.written).toEqual(['Account']);
    const kept = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    expect(kept.interrupted).toBe(true);
    expect(createdIn(kept)).toEqual(['Account']);
    expect(process.listenerCount('SIGTERM')).toBe(listening);
  });

  it('says what a clone an error ended had written, object by object, and what deletes it, on stderr and in its answer', async () => {
    // Its journal was named as the run began, then the error under its stack:
    // neither how much was in the target, nor what deleted it. Why is said
    // last, on one line, where the answer reads it.
    withOrgs();
    const execute = ForgeExecutor.prototype.execute;
    vi.spyOn(ForgeExecutor.prototype, 'execute').mockImplementation(async function (
      this: ForgeExecutor,
      ...args: Parameters<ForgeExecutor['execute']>
    ) {
      const done = await execute.apply(this, args);
      const failed = new Error('SRC stopped answering');
      keepPartialSummary(failed, done);
      throw failed;
    });
    const path = join(dir, 'clone-summary.json');

    expect(await run(argv('--json', '--summary', path))).toBe(1);

    const said = printed.join('\n');
    expect(printed.at(-1)).toBe('failed: SRC stopped answering');
    expect(said).not.toMatch(/FATAL|\n\s+at /);
    expect(said).toMatch(/Account.*\n(?:.*\n)*.*the clone stopped on an error; what it created/);
    expect(said).toContain(`--remove ${typedWord(path)} deletes it; the same line with --resume `);
    const answer = failureAnswer({ tool: 'sandforge-clone', exitCode: 1, stderr: said });
    expect(answer.refused.code).toBe('FAILED');
    expect(answer).toMatchObject({
      error: 'SRC stopped answering',
      result: { status: 'failure', successCount: 2 },
      journal: expect.any(String),
    });
    expect(createdIn(answer)).toEqual(['Account', 'Contact']);
    // The answer saved is what --remove reads, as the summary beside it is.
    const read = parseRunSummary(JSON.stringify(answer));
    expect('summary' in read && removalPlan(read.summary).map((o) => o.objectApiName)).toEqual([
      'Contact',
      'Account',
    ]);
  });

  it('refuses --dry-run=true, the way a pipeline writes --dry-run=$DRY_RUN, before any org is reached', async () => {
    // Dropped without a word, the clone wrote for real.
    withOrgs();
    vi.mocked(loadOrg).mockClear();

    expect(await run(argv('--dry-run=true'))).toBe(2);
    expect(await run(argv('--dryrun'))).toBe(2);

    expect(loadOrg).not.toHaveBeenCalled();
    expect(stderr).toContain('"--dry-run=true" is not read: --dry-run takes no value');
  });

  describe('--remap-csv', () => {
    it('refuses a file already there, outside the working directory or not a .csv, before any org is reached', async () => {
      // Checked once every record was written: the run wrote, then failed
      // without its summary on stdout.
      withOrgs();
      vi.spyOn(process, 'cwd').mockReturnValue(dir);
      vi.mocked(loadOrg).mockClear();
      const existing = join(dir, 'remap.csv');
      writeFileSync(existing, 'sourceId,targetId\n', 'utf8');

      expect(await run(argv('--remap-csv', existing))).toBe(2);
      expect(stderr).toContain(`--remap-csv refuses to overwrite existing file: "${existing}"`);
      expect(await run(argv('--remap-csv', join(dir, '..', 'escape.csv')))).toBe(2);
      expect(stderr).toContain('--remap-csv must stay inside cwd');
      expect(await run(argv('--remap-csv', join(dir, 'remap.txt')))).toBe(2);
      expect(stderr).toContain('--remap-csv must use a .csv extension');

      expect(loadOrg).not.toHaveBeenCalled();
      expect(orgs.TGT.written).toEqual([]);
    });

    it('keeps the summary before the table is written, and says so when a file took its place meanwhile', async () => {
      const csv = join(dir, 'remap.csv');
      vi.spyOn(process, 'cwd').mockReturnValue(dir);
      // A file made at the table's path while the run wrote.
      withOrgs(
        fakeOrg([], (name) => {
          if (name === 'Contact') writeFileSync(csv, 'theirs\n', 'utf8');
        }),
      );
      const path = join(dir, 'clone-summary.json');

      expect(await run(argv('--summary', path, '--remap-csv', csv, '--json'))).toBe(1);

      expect(readFileSync(csv, 'utf8')).toBe('theirs\n');
      const kept = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
      expect(kept.running).toBeUndefined();
      expect(createdIn(kept)).toEqual(['Account', 'Contact']);
      expect(JSON.parse(stdout)).toEqual(kept);
      expect(stderr).toContain('--remap-csv refuses to overwrite existing file');
    });

    it('is left to the run by a dry run, whose last line gives it as typed', async () => {
      // Written empty by the dry run, the file had the run it was for refused.
      const csv = join(dir, 'remap.csv');
      vi.spyOn(process, 'cwd').mockReturnValue(dir);
      withOrgs();

      expect(await run(argv('--remap-csv', csv, '--dry-run'))).toBeUndefined();

      expect(existsSync(csv)).toBe(false);
      expect(printed.join('\n')).toContain('a dry run gives no id');
      const toRun = printed.join('\n').split('To run it:')[1];
      expect(toRun).toContain(`--remap-csv ${typedWord(csv)}`);

      expect(await run(argv('--remap-csv', csv))).toBeUndefined();
      expect(readFileSync(csv, 'utf8')).toContain(`"${ACCOUNT}","001000000000900AAA"`);
    });

    it('writes the table of the ids the run gave', async () => {
      const csv = join(dir, 'remap.csv');
      vi.spyOn(process, 'cwd').mockReturnValue(dir);
      withOrgs();

      expect(await run(argv('--remap-csv', csv))).toBeUndefined();

      expect(readFileSync(csv, 'utf8')).toContain(`"${ACCOUNT}","001000000000900AAA"`);
    });
  });

  it('prints what an interrupted run created as the --json summary, which --remove reads without --summary', async () => {
    const once = vi.spyOn(process, 'once');
    withOrgs(
      fakeOrg([], (name) => {
        if (name !== 'Account') return;
        (once.mock.calls.find(([event]) => event === 'SIGINT')?.[1] as () => void)();
      }),
    );

    expect(await run(argv('--json'))).toBe(130);

    const printedSummary = JSON.parse(stdout) as Record<string, unknown>;
    expect(printedSummary.interrupted).toBe(true);
    expect(printedSummary.result).toMatchObject({ status: 'partial' });
    expect('summary' in parseRunSummary(stdout)).toBe(true);
    expect(printed).toContain(interruptedLine(undefined, String(printedSummary.journal)));
  });

  describe('a run the target refused records of', () => {
    /**
     * A target that refuses every contact as a real org refused a clone's
     * opportunity team member, whose user the clone does not carry: in its
     * words, the account going in.
     */
    function refusingContacts(): ReturnType<typeof fakeOrg> {
      const target = fakeOrg();
      const sobject = target.conn.sobject.bind(target.conn);
      (target.conn as unknown as { sobject: (name: string) => unknown }).sobject = (name) => {
        const real = sobject(name) as unknown as Record<string, unknown>;
        if (name !== 'Contact') return real;
        return {
          ...real,
          create: async (records: unknown[]) =>
            records.map(() => ({
              success: false,
              errors: [
                {
                  statusCode: 'REQUIRED_FIELD_MISSING',
                  message: 'Required fields are missing: [UserId]',
                  fields: ['UserId'],
                },
              ],
            })),
        };
      };
      return target;
    }

    it('ends partial, says so on its first line and under result.status, and exits 0', async () => {
      withOrgs(refusingContacts());

      expect(await run(argv('--json'))).toBeUndefined();

      const document = JSON.parse(stdout) as { result: Record<string, unknown> };
      expect(document.result.successCount).toBe(1);
      expect(document.result.failedCount).toBe(1);
      expect(document.result.status).toBe('partial');
      expect(stderr).not.toContain('status:');

      stdout = '';
      printed = [];
      withOrgs(refusingContacts());
      expect(await run(argv())).toBeUndefined();
      expect(printed).toContain('status:  partial');
      expect(printed.indexOf('status:  partial')).toBeLessThan(printed.indexOf('success: 1'));
    });

    it('exits 3 with --fail-on-partial, as Sync and Seed do', async () => {
      withOrgs(refusingContacts());

      expect(await run(argv('--json', '--fail-on-partial'))).toBe(3);

      expect((JSON.parse(stdout) as { result: { status: string } }).result.status).toBe('partial');
    });

    it('says success of a run the target refused nothing of, and exits 0 with --fail-on-partial', async () => {
      withOrgs();

      expect(await run(argv('--json', '--fail-on-partial'))).toBeUndefined();

      expect((JSON.parse(stdout) as { result: { status: string } }).result.status).toBe('success');
    });

    it('keeps the status out of the summary a run writes as it goes, which is no end', async () => {
      withOrgs(refusingContacts());
      const path = join(dir, 'clone-summary.json');

      expect(await run(argv('--summary', path, '--json'))).toBeUndefined();

      const writes = writesOf(path);
      expect(
        writes.map((document) => [
          document.running,
          (document.result as { status?: string }).status,
        ]),
      ).toEqual([
        [true, undefined],
        [true, undefined],
        [undefined, 'partial'],
      ]);
    });
  });

  it('says before the run what may refuse a removal of its records, and gives it under removalRisks', async () => {
    withOrgs(fakeOrg([ACCOUNT_GUARD]));

    expect(await run(argv('--dry-run', '--json'))).toBeUndefined();

    const said = printed.indexOf(
      "reversibility: a removal of this run's records (--remove) may be refused in TGT:",
    );
    expect(said).toBeGreaterThan(-1);
    expect(printed[said + 1]).toBe(
      '  Account: flow "Account guard" runs before a record is deleted, and can refuse the delete',
    );
    expect(said).toBeLessThan(printed.indexOf('record-type mapping…'));
    expect((JSON.parse(stdout) as { removalRisks: unknown }).removalRisks).toEqual([
      { objectApiName: 'Account', kind: 'flow', name: 'Account guard' },
    ]);
  });

  it('names the removal an environment runs, its destroy or a replace, where its reader takes no --remove', async () => {
    // Relayed by sandforge-env, the line named "(--remove)": the clone's own
    // removal, which the environment's reader runs as a destroy or a replace.
    withOrgs(fakeOrg([ACCOUNT_GUARD]));
    vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge env plan');
    try {
      expect(await run(argv('--dry-run', '--json'))).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }

    expect(printed).toContain(
      "reversibility: a removal of this run's records (destroy, or a replace) may be refused in TGT:",
    );
    expect(printed.join('\n')).not.toContain('--remove');
  });

  it('says the Apex triggers it could not read as not known, instead of finding none on a delete', async () => {
    // A Standard User may not read ApexTrigger: the line said "no Apex trigger
    // on one" under the line saying the triggers could not be read.
    const target = fakeOrg();
    const tooling = (target.conn as unknown as { tooling: { query: (soql: string) => unknown } })
      .tooling;
    tooling.query = async (soql: string) => {
      if (soql.includes(' FROM ApexTrigger ')) {
        throw new Error("INVALID_TYPE: sObject type 'ApexTrigger' is not supported.");
      }
      return { totalSize: 0, done: true, records: [] };
    };
    withOrgs(target);

    expect(await run(argv('--dry-run', '--json'))).toBe(1);

    const said = printed.findIndex((line) => line.startsWith('reversibility:'));
    expect(printed.slice(said, said + 2)).toEqual([
      "reversibility: nothing found in TGT that refuses a removal of this run's records in what " +
        'could be read (no flow before a delete, no record that locks past Draft)',
      '  the Apex triggers could not be read: whether one refuses the removal is not known',
    ]);
  });

  it('says in plain words that the target does not tell a Standard User its data storage', async () => {
    // Its `/limits` list the daily requests and emails and no DataStorageMB:
    // the write gate printed the schema's issues as the reason, a JSON dump.
    const target = fakeOrg();
    (target.conn as unknown as { request: () => Promise<unknown> }).request = async () => ({
      DailyApiRequests: { Max: 5_000_000, Remaining: 4_998_432 },
      SingleEmail: { Max: 5_000, Remaining: 5_000 },
    });
    withOrgs(target);

    expect(await run(argv('--dry-run', '--json'))).toBeUndefined();

    expect(printed).toContain(
      '  the data storage TGT has left could not be read (the org does not tell this user its ' +
        'data storage): whether the records fit is not known',
    );
  });

  describe('Ctrl-C, through the stop the panel’s Stop takes', () => {
    /** The entries `--audit` kept in `path`. */
    const entriesOf = (path: string): Array<Record<string, unknown>> => {
      const kept = JSON.parse(readFileSync(path, 'utf8')) as Record<string, { value: string }>;
      return JSON.parse(kept['audit:trail'].value) as Array<Record<string, unknown>>;
    };
    /** Ctrl-C, as the process hears it: the clone's own handler, once it listens. */
    const pressCtrlC = (once: { mock: { calls: unknown[][] } }): void => {
      const interrupt = once.mock.calls.find(([event]) => event === 'SIGINT')?.[1];
      if (typeof interrupt !== 'function') throw new Error('the clone does not hear Ctrl-C yet');
      (interrupt as () => void)();
    };

    it('records a clone stopped before its executor had it as the panel records a run stopped before it started, and writes nothing', async () => {
      const once = vi.spyOn(process, 'once');
      // Ctrl-C as the target's record types are read, before anything is written.
      withOrgs(
        fakeOrg(
          [],
          () => {},
          TARGET_ORG,
          (soql) => {
            if (soql.includes(' FROM RecordType ')) pressCtrlC(once);
          },
        ),
      );
      const auditPath = join(dir, 'audit.json');
      const path = join(dir, 'clone-summary.json');
      const listening = process.listenerCount('SIGINT');

      expect(await run(argv('--audit', auditPath, '--summary', path))).toBe(130);

      expect(orgs.TGT.written).toEqual([]);
      expect(entriesOf(auditPath)).toEqual([
        expect.objectContaining({
          action: 'forge_execute',
          outcome: 'stopped',
          objects: [],
          details: { code: 'ABORTED_BEFORE_START' },
        }),
      ]);
      expect(printed).toContain('interrupted: the clone stopped before it wrote anything');
      // No journal was begun, and no summary: nothing to take back.
      expect(printed.some((line) => line.startsWith('journal: '))).toBe(false);
      expect(existsSync(path)).toBe(false);
      // The clone let Ctrl-C go as it ended.
      expect(process.listenerCount('SIGINT')).toBe(listening);
    });

    it('records a clone stopped part way as the panel records a run it stopped, its journal told so for --resume', async () => {
      const once = vi.spyOn(process, 'once');
      const stop = vi.spyOn(ForgeStops.prototype, 'stop');
      withOrgs(
        fakeOrg([], (name) => {
          if (name === 'Account') pressCtrlC(once);
        }),
      );
      const auditPath = join(dir, 'audit.json');
      const path = join(dir, 'clone-summary.json');

      expect(await run(argv('--audit', auditPath, '--summary', path))).toBe(130);

      // The id-less stop the panel's Stop sends with one run under way.
      expect(stop).toHaveBeenCalledTimes(1);
      expect(stop.mock.calls[0][0]).toBeUndefined();
      expect(orgs.TGT.written).toEqual(['Account']);
      const [entry, ...more] = entriesOf(auditPath);
      expect(more).toEqual([]);
      expect(entry).toMatchObject({ action: 'forge_execute', outcome: 'cancelled' });
      expect(entry.objects).toEqual([
        expect.objectContaining({ objectApiName: 'Account', created: 1, failed: 0 }),
      ]);
      const journal = String(
        (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>).journal,
      );
      const journals = nodeRunJournal(String(process.env['SANDFORGE_JOURNAL_DIR']));
      expect(await journals.lastEndAt(journal)).toMatchObject({ status: 'cancelled' });
    });
  });

  describe('the journal, and taking a run up from it (--resume)', () => {
    /** The document a summary file holds. */
    const documentOf = (path: string): Record<string, unknown> =>
      JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;

    it('keeps the journal of a run that writes, says where, and names it and its part in the summary', async () => {
      withOrgs();
      const path = join(dir, 'clone-summary.json');

      expect(await run(argv('--summary', path))).toBeUndefined();

      const document = documentOf(path);
      const journal = String(document.journal);
      expect(
        journal.startsWith(join(String(process.env['SANDFORGE_JOURNAL_DIR']), 'forge-runs')),
      ).toBe(true);
      expect(document.part).toBe(0);
      expect(printed).toContain(
        `journal: ${journal} (--resume ${typedWord(journal)} takes the run up if it stops)`,
      );
      const journals = nodeRunJournal(String(process.env['SANDFORGE_JOURNAL_DIR']));
      expect(await journals.lastEndAt(journal)).toMatchObject({ status: 'success' });
      // A dry run keeps none.
      expect(await run(argv('--dry-run', '--summary', join(dir, 'dry.json')))).toBeUndefined();
      expect(documentOf(join(dir, 'dry.json')).journal).toBeUndefined();
    });

    it('takes a run Ctrl-C stopped up where it stopped: what it wrote linked to, the rest written, both removed from the journal', async () => {
      const once = vi.spyOn(process, 'once');
      let stopOnAccount = true;
      withOrgs(
        fakeOrg([], (name) => {
          if (name !== 'Account' || !stopOnAccount) return;
          (once.mock.calls.find(([event]) => event === 'SIGINT')?.[1] as () => void)();
        }),
      );
      const first = join(dir, 'first.json');
      expect(await run(argv('--summary', first))).toBe(130);
      expect(orgs.TGT.written).toEqual(['Account']);
      const journal = String(documentOf(first).journal);

      stopOnAccount = false;
      const second = join(dir, 'second.json');
      expect(await run(argv('--summary', second, '--resume', journal))).toBeUndefined();

      // The account was not written again: the contact alone, under it.
      expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
      const resumed = documentOf(second);
      expect(resumed.journal).toBe(journal);
      expect(resumed.part).toBe(1);
      expect(createdIn(resumed)).toEqual(['Contact']);
      expect((resumed.result as { linkedCount: number }).linkedCount).toBe(1);
      expect(printed).toContain(`taking up the run of ${journal}`);
      // The journal says every part: what both created, as one run.
      const whole = await runSummaryOfFile(journal, readFileSync(journal, 'utf8'), 'TGT');
      expect('summary' in whole && removalPlan(whole.summary)).toEqual([
        { objectApiName: 'Contact', ids: ['003000000000900AAA'] },
        { objectApiName: 'Account', ids: ['001000000000900AAA'] },
      ]);
    });

    it('keeps the journal of a clone Ctrl-C stopped while its first call was out, which --remove finds the record of', async () => {
      const once = vi.spyOn(process, 'once');
      withOrgs(
        fakeOrg(
          [],
          () => {},
          TARGET_ORG,
          () => {},
          () => {
            (once.mock.calls.find(([event]) => event === 'SIGINT')?.[1] as () => void)();
            throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
          },
        ),
      );
      const path = join(dir, 'stopped.json');

      expect(await run(argv('--summary', path))).toBe(130);

      const document = documentOf(path);
      expect(
        (document.result as { mayHaveBeenWritten: unknown[] }).mayHaveBeenWritten,
      ).toHaveLength(1);
      expect(existsSync(String(document.journal))).toBe(true);
      printed = [];
      await run(['node', 'sandforge-clone.ts', '--remove', path, '--target', 'TGT', '--preview']);
      expect(printed.join('\n')).toContain('found in TGT');
      expect(printed.join('\n')).toContain('1 Account');
    });

    describe('once a removal ran on it', () => {
      /** What the stopped run created: its account. */
      const WRITTEN = '001000000000900AAA';
      const SPAN = {
        first: '2026-11-09T10:20:00.000Z',
        last: '2026-11-09T10:20:09.000Z',
        userId: RUN_USER,
      };

      /** A clone Ctrl-C stopped once its account was written, and its journal. */
      async function stoppedOnItsAccount(): Promise<string> {
        const once = vi.spyOn(process, 'once');
        let stop = true;
        withOrgs(
          fakeOrg([], (name) => {
            if (name !== 'Account' || !stop) return;
            stop = false;
            (once.mock.calls.find(([event]) => event === 'SIGINT')?.[1] as () => void)();
          }),
        );
        const first = join(dir, 'first.json');
        expect(await run(argv('--summary', first))).toBe(130);
        return String(documentOf(first).journal);
      }

      /** What `--remove` of the summary keeps beside the run's journal, once it took `gone`. */
      const removed = async (
        journal: string,
        gone: string[],
        stamps: Record<string, string> = {},
      ): Promise<void> => {
        const file = join(dir, 'first.removals.json');
        const taken = { stamps, span: SPAN, gone, lastRemoval: undefined };
        expect(await keepBesideItsJournal(journal, file, taken)).toBeUndefined();
      };

      it('refuses to take it up: the contact would go under an account that is gone, and the same clone without --resume writes both', async () => {
        const journal = await stoppedOnItsAccount();
        await removed(journal, [WRITTEN]);

        expect(await run(argv('--resume', journal))).toBe(1);

        expect(stderr).toContain(
          `refused (RESUME_UNAVAILABLE): --resume ${journal}: a removal deleted records this run ` +
            `had created (it ended ${SPAN.last}), and the records the run had still to write may ` +
            'belong under them. Clone again without --resume, which writes them all. Nothing was ' +
            'written.',
        );
        expect(orgs.TGT.written).toEqual(['Account']);
        expect(await run(argv())).toBeUndefined();
        expect(orgs.TGT.written).toEqual(['Account', 'Account', 'Contact']);
      });

      it('asks for the rest of the run to be taken back first when the removal left some', async () => {
        const journal = await stoppedOnItsAccount();
        const store = nodeRunJournal(String(process.env['SANDFORGE_JOURNAL_DIR'])).open(
          basename(journal).replace(/\.ndjson$/, ''),
        );
        store.setMapping('created', '003000000000002AAA', '003000000000902AAA', 'Contact');
        store.close();
        await removed(journal, ['003000000000902AAA']);

        expect(await run(argv('--resume', journal))).toBe(1);

        expect(stderr).toContain(
          `Delete what is left of the run with --remove ${typedWord(journal)}, then clone again ` +
            'without --resume, which writes them all.',
        );
      });

      it('takes it up when the removal took none of its records', async () => {
        const journal = await stoppedOnItsAccount();
        await removed(journal, [], { [WRITTEN]: SPAN.last });

        expect(await run(argv('--resume', journal))).toBeUndefined();

        expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
      });

      it('does not take it up when what a removal took cannot be read', async () => {
        const journal = await stoppedOnItsAccount();
        writeFileSync(`${journal}.removals.json`, 'not a record of removals');

        expect(await run(argv('--resume', journal))).toBe(1);

        expect(stderr).toContain(
          `refused (RESUME_UNAVAILABLE): --resume ${journal}: ${journal}.removals.json is not the ` +
            'record of removals sandforge clone keeps there',
        );
        expect(orgs.TGT.written).toEqual(['Account']);
      });
    });

    it('takes a muted run up muted, though --resume is given without --mute-automation', async () => {
      const once = vi.spyOn(process, 'once');
      let stopOnAccount = true;
      withOrgs(
        fakeOrg([], (name) => {
          if (name !== 'Account' || !stopOnAccount) return;
          (once.mock.calls.find(([event]) => event === 'SIGINT')?.[1] as () => void)();
        }),
      );
      const first = join(dir, 'first.json');
      expect(await run(argv('--summary', first, '--mute-automation'))).toBe(130);
      const journal = String(documentOf(first).journal);
      const journals = nodeRunJournal(String(process.env['SANDFORGE_JOURNAL_DIR']));
      expect((await journals.headAt(journal))?.resume?.muteAutomation).toBe(true);

      stopOnAccount = false;
      printed.length = 0;
      expect(
        await run(argv('--summary', join(dir, 'second.json'), '--resume', journal)),
      ).toBeUndefined();

      expect(printed).toContain('  mute: the run taken up was muted, and so is this part of it');
      expect(printed.some((line) => line.startsWith('  mute: '))).toBe(true);
    });

    it('takes a run that copies files up copying them, though --resume is given without --files', async () => {
      const once = vi.spyOn(process, 'once');
      let stopOnAccount = true;
      withOrgs(
        fakeOrg([], (name) => {
          if (name !== 'Account' || !stopOnAccount) return;
          (once.mock.calls.find(([event]) => event === 'SIGINT')?.[1] as () => void)();
        }),
      );
      const first = join(dir, 'first.json');
      expect(await run(argv('--summary', first, '--files', '--max-file-size', '5'))).toBe(130);
      const journal = String(documentOf(first).journal);
      const journals = nodeRunJournal(String(process.env['SANDFORGE_JOURNAL_DIR']));
      expect((await journals.headAt(journal))?.resume?.files).toEqual({
        maxFileSizeMB: 5,
        acceptedAsIs: false,
      });

      stopOnAccount = false;
      // Given otherwise than the run began, the resume is refused, by its code.
      expect(await run(argv('--resume', journal, '--files', '--max-file-size', '9'))).toBe(1);
      expect(stderr).toContain('refused (RESUME_CHANGED): The clone is set up otherwise');
      expect(stderr).toContain(
        `--remove ${typedWord(journal)}, and run the clone again as it is now`,
      );
      expect(orgs.TGT.written).toEqual(['Account']);

      printed.length = 0;
      const second = join(dir, 'second.json');
      // Refused as set up otherwise, the run could only be taken up by
      // giving --files again; the journal now says it.
      expect(await run(argv('--summary', second, '--resume', journal))).toBeUndefined();

      expect(printed).toContain('files: copied as the run taken up was begun, with --files');
      expect(printed.some((line) => line.includes('REAL, FILES)'))).toBe(true);
      expect(documentOf(second).files).toBe(true);
      expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
    });

    it('takes up by its run id a run whose process was killed, its journal left with no end', async () => {
      withOrgs();
      const path = join(dir, 'clone-summary.json');
      expect(await run(argv('--summary', path))).toBeUndefined();
      const journal = String(documentOf(path).journal);
      // The end the run wrote, taken off as a killed process never wrote it.
      writeFileSync(
        journal,
        readFileSync(journal, 'utf8')
          .split('\n')
          .filter((line) => !line.startsWith('{"end"'))
          .join('\n'),
      );
      rmSync(journal.replace(/\.ndjson$/, '.end.json'));
      const runId =
        journal
          .split(/[\\/]/)
          .pop()
          ?.replace(/\.ndjson$/, '') ?? '';

      expect(
        await run(argv('--summary', join(dir, 'again.json'), '--resume', runId)),
      ).toBeUndefined();

      // Everything was written by the first part: linked to, nothing written again.
      expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
      expect(
        (documentOf(join(dir, 'again.json')).result as { linkedCount: number }).linkedCount,
      ).toBe(2);
    });

    describe('a run whose insert call was under way when it stopped: the org wrote it, its answer was lost', () => {
      /** Whether the connection breaks once the org has written the contact. */
      let breaks = true;
      /** The connection broken once the org has written the contact: the call may have written it. */
      const brokenAfterTheContact = (name: string): void => {
        if (name !== 'Contact' || !breaks) return;
        throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      };

      beforeEach(() => {
        breaks = true;
        vi.useFakeTimers({ toFake: ['Date'] });
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      /** Eleven minutes go by, on this machine and in the orgs: no call of before still runs. */
      const elevenMinutesPass = (): void => {
        vi.setSystemTime(Date.now() + 11 * 60_000);
      };

      /**
       * The journal of the run `summary` names, as a process killed during
       * that call leaves it: no end, the call's answer never kept. The
       * connection is whole again.
       */
      const killedDuringTheCall = (summary: string): string => {
        const journal = String(documentOf(summary).journal);
        writeFileSync(
          journal,
          readFileSync(journal, 'utf8')
            .split('\n')
            .filter((line) => !line.startsWith('{"end"'))
            .join('\n'),
        );
        rmSync(journal.replace(/\.ndjson$/, '.end.json'));
        breaks = false;
        return journal;
      };

      it('finds the contact in the target before it is taken up, and writes it no second time', async () => {
        withOrgs(
          fakeOrg(
            [],
            () => {},
            TARGET_ORG,
            () => {},
            brokenAfterTheContact,
          ),
        );
        const first = join(dir, 'first.json');
        await run(argv('--summary', first));
        expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
        const journal = killedDuringTheCall(first);
        expect(readFileSync(journal, 'utf8')).toMatch(/^\["x",/m);

        const second = join(dir, 'second.json');
        expect(await run(argv('--summary', second, '--resume', journal))).toBeUndefined();

        expect(printed).toContain(
          '  found in TGT, kept as written by the run and not written again: 1 Contact',
        );
        // Nothing written again: the account and the contact are the first part's.
        expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
        expect((documentOf(second).result as { linkedCount: number }).linkedCount).toBe(2);
        // The journal, every part of it, takes both back.
        const whole = await runSummaryOfFile(journal, readFileSync(journal, 'utf8'), 'TGT');
        expect('summary' in whole && removalPlan(whole.summary)).toEqual([
          { objectApiName: 'Contact', ids: ['003000000000900AAA'] },
          { objectApiName: 'Account', ids: ['001000000000900AAA'] },
        ]);
      });

      describe('and other commands ran on the org around it', () => {
        /**
         * The clone killed in its first call, the account's: the network went
         * once the org had written it, with whatever was on its way back.
         */
        const killedInItsFirstCall = async (): Promise<{ journal: string; sent: number }> => {
          let gone = false;
          const answers = (): void => {
            if (gone) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
          };
          const target = fakeOrg(
            [],
            answers,
            TARGET_ORG,
            () => {},
            (name) => {
              gone = breaks && name === 'Account';
              answers();
            },
          );
          const { soap } = target.conn as unknown as {
            soap: { getServerTimestamp: () => Promise<{ timestamp: string }> };
          };
          soap.getServerTimestamp = async () => {
            const timestamp = new Date().toISOString();
            await new Promise((resolve) => setImmediate(resolve));
            answers();
            return { timestamp };
          };
          withOrgs(target);
          const first = join(dir, 'first.json');
          const sent = Date.now();
          await run(argv('--summary', first));
          expect(orgs.TGT.written).toEqual(['Account']);
          gone = false;
          return { journal: killedDuringTheCall(first), sent };
        };

        /** A run the trail alone names, that ended well: what it wrote to, from when to when. */
        const ran = (action: AuditAction, from: number, to: number, ...names: string[]): void =>
          appendDiskAuditEntry(
            join(String(process.env['SANDFORGE_JOURNAL_DIR']), 'audit'),
            {
              id: `${action}-${String(from)}`,
              action,
              module: 'checkpoint',
              orgId: TARGET_ORG,
              operationId: `${action}-${String(from)}`,
              outcome: 'success',
              objects: names.map((objectApiName) => ({
                objectApiName,
                created: 1,
                updated: 0,
                deleted: 0,
                failed: 0,
              })),
              details: { startedAt: new Date(from).toISOString() },
              timestamp: new Date(to).toISOString(),
            },
            'cli',
          );
        const MINUTE = 60_000;

        it('knows the record of its call, which they began after or say they did not write', async () => {
          const { journal, sent } = await killedInItsFirstCall();
          ran('checkpoint_undo', sent - MINUTE, sent + MINUTE, 'EmailMessage', 'Task');
          ran('checkpoint_rewind', sent + 2 * MINUTE, sent + 3 * MINUTE, 'EmailMessage', 'Task');
          ran('frozen_load', sent + 4 * MINUTE, sent + 5 * MINUTE, 'Account');
          elevenMinutesPass();

          expect(await run(argv('--resume', journal))).toBeUndefined();

          expect(printed).toContain(
            '  found in TGT, kept as written by the run and not written again: 1 Account',
          );
          expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
        });

        it('names the record one of them may have written, and what to do of it that leaves no double', async () => {
          const { journal, sent } = await killedInItsFirstCall();
          ran('frozen_load', sent - MINUTE, sent + MINUTE, 'Account');
          const its = '001000000000900AAA';

          // As soon as the run stopped: the record is there, and is not said to be missing.
          vi.setSystemTime(sent + 9_000);
          expect(await run(argv('--resume', journal))).toBe(1);
          expect(stderr).toContain(
            'TGT holds record(s) of the same values, which nothing says the call wrote: ' +
              `1 Account (${its}); it shows none of the other rows yet. Written again now`,
          );
          expect(stderr).not.toContain('shows none of these rows');

          stderr = '';
          elevenMinutesPass();
          expect(await run(argv('--resume', journal))).toBe(1);
          expect(stderr).toContain(
            `Look at the record(s) of the same values in TGT: Account ${its}. Those the run's ` +
              'calls made: delete them there, then run the same --resume again, which writes ' +
              'their rows.',
          );
          expect(orgs.TGT.written).toEqual(['Account']);

          orgs.TGT.created.Account = [];
          expect(await run(argv('--resume', journal))).toBeUndefined();
          expect(orgs.TGT.written).toEqual(['Account', 'Account', 'Contact']);
        });
      });

      /*
       * Killed one second after it sent ten contacts, the target holding the
       * call on a lock, the clone taken up at once found none, wrote them
       * again, exit 0, and the target wrote the first ten 45 seconds later.
       */
      describe('and the org is still running it', () => {
        /** The target, its call of the contact out, the contact not there yet; `lands` is the org ending it. */
        const killedAtOnce = async (): Promise<{ journal: string; lands: () => void }> => {
          withOrgs(
            fakeOrg(
              [],
              () => {},
              TARGET_ORG,
              () => {},
              brokenAfterTheContact,
            ),
          );
          const first = join(dir, 'first.json');
          await run(argv('--summary', first));
          const journal = killedDuringTheCall(first);
          const { created } = orgs.TGT;
          const late = created.Contact;
          created.Contact = [];
          return { journal, lands: () => void (created.Contact = late) };
        };

        it('writes nothing, says when the same line may go, and finds the contact then', async () => {
          const { journal, lands } = await killedAtOnce();
          const kept = readFileSync(journal, 'utf8');

          stdout = '';
          expect(await run(argv('--json', '--resume', journal))).toBe(1);

          const { refused } = JSON.parse(stdout) as {
            refused: { code: string; message: string; retryAt?: string };
          };
          expect(refused.code).toBe('RESUME_UNCERTAIN');
          expect(refused.message).toContain('1 Contact row(s) went in a call sent at ');
          expect(refused.message).toContain('which TGT may still be running');
          const inMs = Date.parse(String(refused.retryAt)) - Date.now();
          expect(inMs).toBeGreaterThan(9 * 60_000);
          expect(inMs).toBeLessThanOrEqual(10 * 60_000 + 1_000);
          expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
          // Its call is still one to look for.
          expect(readFileSync(journal, 'utf8')).toBe(kept);

          lands();
          vi.setSystemTime(Date.parse(String(refused.retryAt)));
          const second = join(dir, 'second.json');
          expect(await run(argv('--summary', second, '--resume', journal))).toBeUndefined();
          expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
          expect((documentOf(second).result as { linkedCount: number }).linkedCount).toBe(2);
        });

        it('writes the contact once the call is over and the target has none', async () => {
          const { journal } = await killedAtOnce();
          elevenMinutesPass();

          expect(await run(argv('--resume', journal))).toBeUndefined();

          expect(orgs.TGT.written).toEqual(['Account', 'Contact', 'Contact']);
        });

        it('writes it no sooner with --write-uncertain, which is for the rows no wait settles', async () => {
          const { journal } = await killedAtOnce();

          expect(await run(argv('--resume', journal, '--write-uncertain'))).toBe(1);

          expect(stderr).toContain('--write-uncertain writes them no sooner');
          expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
        });

        it('waits on a terminal, and goes on as soon as the contact is there', async () => {
          const { journal, lands } = await killedAtOnce();
          const isTty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
          Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
          vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
          try {
            const taken = run(argv('--resume', journal));
            await vi.waitFor(() =>
              expect(printed.join('\n')).toContain('  waiting: TGT may still be running'),
            );
            lands();
            await vi.advanceTimersByTimeAsync(15_000);
            vi.useRealTimers();
            expect(await taken).toBeUndefined();
          } finally {
            if (isTty) Object.defineProperty(process.stdin, 'isTTY', isTty);
            else Reflect.deleteProperty(process.stdin, 'isTTY');
          }

          expect(printed).toContain(
            '  found in TGT, kept as written by the run and not written again: 1 Contact',
          );
          expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
        });
      });

      it('stops before it writes when the target holds records it cannot tell from the call, unless told to write them', async () => {
        // A contact like the one the call sent, created by the same user since.
        const twin = { Id: '003000000000777AAA', LastName: 'Key', AccountId: '001000000000900AAA' };
        withOrgs(
          fakeOrg(
            [],
            () => {},
            TARGET_ORG,
            () => {},
            brokenAfterTheContact,
            { Contact: [twin] },
          ),
        );
        const first = join(dir, 'first.json');
        await run(argv('--summary', first));
        const journal = killedDuringTheCall(first);
        elevenMinutesPass();

        expect(await run(argv('--resume', journal))).toBe(1);
        expect(stderr).toContain(
          'refused (RESUME_UNCERTAIN): 1 row(s) may already be in TGT (1 Contact)',
        );
        expect(stderr).toContain('--write-uncertain');
        expect(orgs.TGT.written).toEqual(['Account', 'Contact']);

        expect(await run(argv('--resume', journal, '--write-uncertain'))).toBeUndefined();
        expect(orgs.TGT.written).toEqual(['Account', 'Contact', 'Contact']);
      });

      it('names the Bulk API job the run left open, its state, what it processed and when to take it up again, and no record the target holds', () => {
        // Run for real: a resume a few minutes after its run was killed found
        // the job the run had opened `Open`, 0 rows processed, and said the
        // target held records it could not tell from the rows. It held none.
        const JOB = '750000000000001AAA';

        const said = uncertainRefusal(
          {
            calls: 1,
            found: [],
            notFound: [],
            uncertain: [{ objectApiName: 'Case', rows: 2522 }],
            unread: [],
            underway: [
              {
                objectApiName: 'Case',
                jobId: JOB,
                rows: 2522,
                state: 'Open',
                processed: 0,
                openUntil: '2026-11-13T15:49:00.000Z',
                graceLeftMs: 46 * 60_000 + 10_000,
              },
            ],
          },
          'TGT',
        );

        expect(said).toBe(
          '2522 row(s) may already be in TGT (2522 Case), sent by insert calls the run had under ' +
            'way when it stopped, their answer never kept. 2522 of them went in Bulk API job ' +
            `${JOB} (Case), which TGT holds Open, 0 row(s) processed: the run stopped before it ` +
            'closed it, and closed, it would still write them. Nothing was written. Run the same ' +
            '--resume again from 2026-11-13T15:49:00.000Z, in about 47 minute(s): it aborts job ' +
            `${JOB} if it is open still, then writes its rows.`,
        );
        expect(said).not.toContain('cannot tell');
        expect(said).not.toContain('--write-uncertain');
      });

      it('says each row under what became of it: in the job, or kept out of it and never sent', () => {
        const said = uncertainRefusal(
          {
            calls: 1,
            found: [],
            notFound: [{ objectApiName: 'FeedItem', rows: 1270 }],
            keptOutOfJobs: [{ objectApiName: 'FeedItem', rows: 1270 }],
            uncertain: [{ objectApiName: 'FeedItem', rows: 2206 }],
            unread: [],
            underway: [
              {
                objectApiName: 'FeedItem',
                jobId: '750000000000001AAA',
                rows: 2206,
                state: 'InProgress',
                processed: 0,
              },
            ],
          },
          'TGT',
        );

        expect(said).toBe(
          '2206 row(s) may already be in TGT (2206 FeedItem), sent by insert calls the run had ' +
            'under way when it stopped, their answer never kept. 2206 of them went in Bulk API ' +
            'job 750000000000001AAA (FeedItem), which TGT holds InProgress, 0 row(s) processed: ' +
            'TGT writes it to its end whatever became of the run. 1270 more row(s) of those ' +
            "calls (1270 FeedItem) were never sent: their values are the same as another row's, " +
            'which kept them out of the job. The target holds none of them, and the resume ' +
            'writes them. Nothing was written. Run the same --resume again once job ' +
            '750000000000001AAA has ended: it reads what the job wrote, row by row.',
        );
      });

      it('names the run of this machine that may have written the records it cannot tell', () => {
        const alike = [
          {
            objectApiName: 'Contact',
            ids: ['003000000000007AAA', '003000000000008AAA'],
            runs: [
              {
                action: 'forge_execute',
                from: '2026-10-20T10:02:00.000Z',
                to: '2026-10-20T10:04:00.000Z',
              },
            ],
          },
        ];
        const uncertain = [{ objectApiName: 'Contact', rows: 2 }];
        const found = { calls: 1, found: [], notFound: [], uncertain, unread: [] };

        expect(uncertainRefusal({ ...found, alike }, 'TGT')).toContain(
          'Another run of this machine may have written 2 Contact record(s) of the same values: ' +
            'a clone, from 2026-10-20 10:02 UTC to 2026-10-20 10:04 UTC. If it did, the calls ' +
            'wrote none of those. Nothing was written.',
        );
        expect(uncertainRefusal(found, 'TGT')).not.toContain('Another run');
      });

      it('names the file to put back when the key its rows are printed under is not beside the journal', () => {
        const uncertain = [{ objectApiName: 'Contact', rows: 2 }];
        const found = { calls: 1, found: [], notFound: [], uncertain, unread: [] };
        const keyMissing = '/runs/forge-runs/run.key.json';

        expect(uncertainRefusal({ ...found, keyMissing }, 'TGT')).toContain(
          'Put /runs/forge-runs/run.key.json back where the run kept it, then resume the run again. ' +
            'Nothing was written.',
        );
        expect(uncertainRefusal(found, 'TGT')).not.toContain('key');
      });

      it('gives the missing key as the only reason for the rows of a job that ended, whose values nothing compared', () => {
        const rows = [{ objectApiName: 'Contact', rows: 3 }];
        const found = {
          calls: 1,
          found: [],
          notFound: [],
          uncertain: rows,
          unread: [],
          ofEndedJobs: rows,
          unattributed: rows,
        };
        const otherwise = 'wrote records whose values are not what the run sent';

        const said = uncertainRefusal(
          { ...found, keyMissing: '/runs/forge-runs/run.key.json' },
          'TGT',
        );
        expect(said).toContain('their answer never kept. The key file that lets SandForge ');
        expect(said).not.toContain(otherwise);
        // With the key, every value was compared: no other reason is left.
        expect(uncertainRefusal(found, 'TGT')).toContain(
          `3 of them went in a Bulk API job that ${otherwise}`,
        );
      });

      it('says a job the org is still writing, and to take the run up once it has ended', () => {
        const said = uncertainRefusal(
          {
            calls: 1,
            found: [],
            notFound: [],
            uncertain: [{ objectApiName: 'Case', rows: 2522 }],
            unread: [],
            underway: [
              {
                objectApiName: 'Case',
                jobId: '750000000000001AAA',
                rows: 2522,
                state: 'InProgress',
                processed: 800,
              },
            ],
          },
          'TGT',
        );

        expect(said).toContain('which TGT holds InProgress, 800 row(s) processed');
        expect(said).toContain(
          'Run the same --resume again once job 750000000000001AAA has ended: it reads what the ' +
            'job wrote, row by row.',
        );
      });

      it('says when the same resume may go: the end of an open job’s hour, the time a running job’s rows left take', () => {
        const NOW = Date.parse('2026-11-13T15:03:00.000Z');
        const open = {
          objectApiName: 'Case',
          jobId: '750000000000001AAA',
          rows: 2522,
          state: 'Open',
          processed: 0,
          openUntil: '2026-11-13T15:49:00.000Z',
          graceLeftMs: 46 * 60_000,
        };
        const running = {
          objectApiName: 'Task',
          jobId: '750000000000002AAA',
          rows: 3000,
          state: 'InProgress',
          processed: 600,
        };
        const of = (underway: InFlightJobUnderway[]) => ({
          calls: underway.length,
          found: [],
          notFound: [],
          uncertain: underway.map(({ objectApiName, rows }) => ({ objectApiName, rows })),
          unread: [],
          underway,
        });

        // An open job: from the end of its hour, when a resume aborts it.
        expect(uncertainRetryAt(of([open]), NOW)).toBe('2026-11-13T15:49:00.000Z');
        // A job the org writes: once its 2400 rows left have had their time,
        // as a job that saves records is priced, its wait in the org first.
        const later = uncertainRetryAt(of([running]), NOW);
        expect(Date.parse(String(later)) - NOW).toBe(
          Math.ceil(bulkJobSeconds(2400, 'save') * 1000),
        );
        expect(Date.parse(String(later))).toBeGreaterThan(NOW + 40_000);
        // Both: the later of the two.
        expect(uncertainRetryAt(of([open, running]), NOW)).toBe('2026-11-13T15:49:00.000Z');
        // An open job whose end the org's date does not say: by its hour left, else none.
        const unsaid = { ...open, openUntil: undefined };
        expect(uncertainRetryAt(of([unsaid]), NOW)).toBe('2026-11-13T15:49:00.000Z');
        expect(uncertainRetryAt(of([{ ...unsaid, graceLeftMs: undefined }]), NOW)).toBeUndefined();
      });

      it('says no time to resume when waiting is not all it takes, or no job is under way', () => {
        const NOW = Date.parse('2026-11-13T15:03:00.000Z');
        const job = {
          objectApiName: 'Case',
          jobId: '750000000000001AAA',
          rows: 10,
          state: 'Open',
          openUntil: '2026-11-13T15:49:00.000Z',
        };
        // A row the target may hold that no job under way sent: looked at, or
        // written with --write-uncertain, whenever the resume goes.
        expect(
          uncertainRetryAt(
            {
              calls: 2,
              found: [],
              notFound: [],
              uncertain: [
                { objectApiName: 'Case', rows: 10 },
                { objectApiName: 'Contact', rows: 1 },
              ],
              unread: [],
              underway: [job],
            },
            NOW,
          ),
        ).toBeUndefined();
        expect(
          uncertainRetryAt(
            {
              calls: 1,
              found: [],
              notFound: [],
              uncertain: [{ objectApiName: 'Contact', rows: 1 }],
              unread: [],
            },
            NOW,
          ),
        ).toBeUndefined();
      });

      it('gives with --json when the same resume may go, the job the run left under way still running', async () => {
        // An agent relaying the refusal read the time to try again out of a
        // sentence, or not at all.
        const JOB = '750000000000001AAA';
        withOrgs(
          fakeOrg(
            [],
            () => {},
            TARGET_ORG,
            () => {},
            brokenAfterTheContact,
          ),
        );
        const first = join(dir, 'first.json');
        await run(argv('--summary', first));
        const journal = killedDuringTheCall(first);
        // The contact's call went as a Bulk API job, which the org still writes.
        const lines = readFileSync(journal, 'utf8').split('\n');
        const sent = lines.findIndex(
          (line) => line.startsWith('["x",') && line.includes('"Contact"'),
        );
        const callId = (JSON.parse(lines[sent]) as string[])[1];
        lines.splice(sent + 1, 0, JSON.stringify(['j', callId, JOB]));
        writeFileSync(journal, lines.join('\n'));
        const check = vi.fn(async () => ({
          id: JOB,
          state: 'InProgress',
          numberRecordsProcessed: 0,
        }));
        Object.assign(orgs.TGT.conn, { bulk2: { job: () => ({ check, abort: vi.fn() }) } });
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-11-13T15:03:00.000Z'));
        try {
          stdout = '';
          expect(await run(argv('--resume', journal, '--json'))).toBe(1);
        } finally {
          vi.useRealTimers();
        }

        const refused = (
          JSON.parse(stdout) as { refused: { code: string; message: string; retryAt?: string } }
        ).refused;
        expect(refused.code).toBe('RESUME_UNCERTAIN');
        expect(refused.message).toContain(
          `Bulk API job ${JOB} (Contact), which TGT holds InProgress`,
        );
        expect(refused.retryAt).toBe(
          new Date(
            Date.parse('2026-11-13T15:03:00.000Z') + Math.ceil(bulkJobSeconds(1, 'save') * 1000),
          ).toISOString(),
        );
        expect(check).toHaveBeenCalled();
        expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
      });

      it('says rows the journal cannot tell apart apart from rows the target may hold, and the ways on for those', () => {
        const said = uncertainRefusal(
          {
            calls: 2,
            found: [],
            notFound: [],
            uncertain: [
              { objectApiName: 'Case', rows: 2522 },
              { objectApiName: 'Contact', rows: 1 },
            ],
            unread: [],
            untold: [{ objectApiName: 'Case', rows: 2522 }],
            ofEndedJobs: [{ objectApiName: 'Case', rows: 2522 }],
          },
          'TGT',
        );

        expect(said).toContain(
          '2522 of them went in a Bulk API job that wrote records the journal cannot tell apart, ' +
            'several rows under one fingerprint: none of those records is linked to a row, and ' +
            'each is kept as written by the run, for --remove to delete.',
        );
        expect(said).toContain(
          '1 of them went in calls whose records TGT holds and the resume cannot tell from them, ' +
            'or could not read.',
        );
        expect(said).toContain('--write-uncertain');
      });

      it('takes --write-uncertain with --resume alone', () => {
        expect(() => parseArgs(argv('--write-uncertain'))).toThrow(ExitCalled);
        expect(stderr).toContain('--write-uncertain goes with --resume');
        expect(parseArgs(argv('--resume', 'some-run', '--write-uncertain')).writeUncertain).toBe(
          true,
        );
      });
    });

    it('refuses to take up a run that ended, one of another org, and one set up otherwise', async () => {
      withOrgs();
      const path = join(dir, 'clone-summary.json');
      expect(await run(argv('--summary', path))).toBeUndefined();
      const journal = String(documentOf(path).journal);

      // Refused before a row is read, each by its code: no command line to
      // give otherwise, as exit 2 said.
      expect(await run(argv('--resume', journal))).toBe(1);
      expect(stderr).toContain(
        'refused (RESUME_UNAVAILABLE): --resume ' +
          `${journal}: the run ended, and there is nothing of it to take up.`,
      );

      // Its end taken off: as a run that stopped.
      rmSync(journal.replace(/\.ndjson$/, '.end.json'));
      writeFileSync(
        journal,
        readFileSync(journal, 'utf8')
          .split('\n')
          .filter((line) => !line.startsWith('{"end"'))
          .join('\n'),
      );
      stderr = '';
      expect(await run(argv('--resume', journal, '--exclude', 'Contact.LastName'))).toBe(1);
      expect(stderr).toContain('refused (RESUME_CHANGED): The clone is set up otherwise');
      expect(stderr).toContain('than the run to take up: --exclude differs. Give the same');

      stderr = '';
      withOrgs(fakeOrg([], () => {}, '00D000000000003AAA'));
      expect(await run(argv('--resume', journal))).toBe(1);
      expect(stderr).toContain(
        'refused (RESUME_TARGET_CHANGED): TGT is not the org the run to take up wrote to',
      );
      expect(orgs.TGT.written).toEqual([]);

      // Of the panel, into that org: registered under the Id a refresh replaced.
      const [head = '', ...rest] = readFileSync(journal, 'utf8').split('\n');
      const { run: kept, ...others } = JSON.parse(head) as {
        run: { targetOrgId: string; resume: Record<string, unknown> };
      };
      const answered = { ...kept.resume, targetSalesforceOrgId: '00D000000000003AAA' };
      const ofThePanel = { ...others, run: { ...kept, resume: answered } };
      writeFileSync(journal, [JSON.stringify(ofThePanel), ...rest].join('\n'));
      stderr = '';
      await run(argv('--resume', journal));
      expect(stderr).not.toContain('RESUME_TARGET_CHANGED');
    });

    /*
     * The journal's path, printed bare in the commands to type, split at its
     * space: `--resume` and `--remove` were given the folder's first word.
     */
    it('names the journal in the commands it prints as the shell reads it back, its folder named with a space', async () => {
      const journalDir = process.env['SANDFORGE_JOURNAL_DIR'];
      process.env['SANDFORGE_JOURNAL_DIR'] = join(dir, 'my runs');
      try {
        withOrgs();
        const path = join(dir, 'clone-summary.json');
        expect(await run(argv('--summary', path))).toBeUndefined();
        const journal = String(documentOf(path).journal);
        expect(typedWord(journal)).not.toBe(journal);
        expect(printed).toContain(
          `journal: ${journal} (--resume ${typedWord(journal)} takes the run up if it stops)`,
        );

        // Its end taken off: as a run that stopped, set up otherwise.
        rmSync(journal.replace(/\.ndjson$/, '.end.json'));
        const lines = readFileSync(journal, 'utf8').split('\n');
        writeFileSync(journal, lines.filter((line) => !line.startsWith('{"end"')).join('\n'));
        expect(await run(argv('--resume', journal, '--exclude', 'Contact.LastName'))).toBe(1);
        expect(stderr).toContain(
          `--remove ${typedWord(journal)}, and run the clone again as it is now`,
        );

        // A head that does not say how its run was set up.
        const [head = '', ...rest] = readFileSync(journal, 'utf8').split('\n');
        const parsed = JSON.parse(head) as { run: Record<string, unknown> };
        delete parsed.run['resume'];
        writeFileSync(journal, [JSON.stringify(parsed), ...rest].join('\n'));
        stderr = '';
        expect(await run(argv('--resume', journal))).toBe(1);
        expect(stderr).toContain(`--remove ${typedWord(journal)} deletes what it wrote`);
      } finally {
        process.env['SANDFORGE_JOURNAL_DIR'] = journalDir;
      }
      const summary = join(dir, 'my summaries', 'clone.json');
      // Its journal let go, nothing takes it up.
      expect(interruptedLine(summary, undefined)).toMatch(/ deletes it$/);
      expect(interruptedLine(summary, undefined)).toContain(
        `--remove ${typedWord(summary)} deletes it`,
      );
    });

    it('keeps its journals in SANDFORGE_JOURNAL_DIR, or in the home directory, and reads a run id in them', () => {
      expect(journalDirOf({ SANDFORGE_JOURNAL_DIR: dir })).toBe(dir);
      expect(journalDirOf({})).toBe(join(homedir(), '.sandforge'));
      const journals = nodeRunJournal(dir);
      expect(resumedJournalPath('sandforge-clone-run', journals)).toBe(
        join(dir, 'forge-runs', 'sandforge-clone-run.ndjson'),
      );
      expect(resumedJournalPath(join(dir, 'kept.ndjson'), journals)).toBe(join(dir, 'kept.ndjson'));
    });

    it('takes a run up by its summary too, and reads any other file as the journal it is said to be', () => {
      const journals = nodeRunJournal(dir);
      const file = join(dir, 'clone.json');
      const [account, target] = ['001000000000001AAA', '001000000000901AAA'];
      const summary = {
        tool: 'sandforge-clone',
        version: 1,
        source: 'SRC',
        target: 'TGT',
        dryRun: false,
        elapsedMs: 10,
        journal: join(dir, 'kept.ndjson'),
        part: 0,
        result: {
          remapTable: { [account]: target },
          existingSourceIds: [],
          updatedSourceIds: [],
          createdByObject: [{ objectApiName: 'Account', sourceIds: [account] }],
        },
      };
      writeFileSync(file, JSON.stringify(summary), 'utf8');
      expect(resumedJournalPath(file, journals)).toBe(summary.journal);
      expect(runOfSummary(file)?.heard.records.get(account)).toEqual({
        kind: 'created',
        targetId: target,
      });

      // A summary that names no journal, a file of anything else, and none at all.
      writeFileSync(file, JSON.stringify({ ...summary, journal: undefined }), 'utf8');
      expect(resumedJournalPath(file, journals)).toBe(file);
      writeFileSync(file, '{"run":{}}', 'utf8');
      expect(resumedJournalPath(file, journals)).toBe(file);
      expect(runOfSummary(join(dir, 'none.json'))).toBeUndefined();
    });

    it('takes a bare name for a file of the folder the command runs in, before a run id nothing is kept of', async () => {
      const journals = nodeRunJournal(join(dir, 'kept'));
      const file = join(dir, 'c2.json');
      writeFileSync(file, '{"tool":"sandforge-clone","version":7}', 'utf8');
      vi.spyOn(process, 'cwd').mockReturnValue(dir);

      // Named as a run id would be, it was looked for among the journals, and said to be none.
      expect(resumedJournalPath('c2.json', journals)).toBe(file);
      expect(await noRunToTakeUpWords(journals, resumedJournalPath('c2.json', journals))).toMatch(
        /^--resume \S+c2\.json (?!names no journal).+Every run that writes says its journal/,
      );
      expect(resumedJournalPath('c3.json', journals)).toBe(journals.pathOf('c3.json'));

      // A run id stays one, whatever the folder holds: a file of its log, or a folder.
      mkdirSync(join(dir, 'kept', 'forge-runs'), { recursive: true });
      for (const id of ['sandforge-clone-run', 'sandforge-clone-other']) {
        writeFileSync(join(dir, id), 'the log of the run\n', 'utf8');
        if (id === 'sandforge-clone-run') writeFileSync(journals.pathOf(id), '', 'utf8');
      }
      expect(resumedJournalPath('sandforge-clone-run', journals)).toBe(
        journals.pathOf('sandforge-clone-run'),
      );
      expect(resumedJournalPath('sandforge-clone-other', journals)).toBe(
        join(dir, 'sandforge-clone-other'),
      );
      expect(resumedJournalPath('kept', journals)).toBe(journals.pathOf('kept'));
    });

    it('hands the run its journal, and keeps the ids there past 50 000 records', () => {
      const store = ForgeRunStore.open(memoryRunFile());
      expect(withTheJournal({ stream: { ceiling: 10 } }, store).stream).toEqual({
        ceiling: 10,
        store,
        summaryBound: 50_000,
      });
      expect(withTheJournal({ stream: { ceiling: 10 } }, undefined)).toEqual({
        stream: { ceiling: 10 },
      });
    });

    it('refuses --resume with nothing to take up, and with a run that writes nothing', () => {
      expect(() => parseArgs(argv('--resume'))).toThrow(ExitCalled);
      expect(stderr).toContain('--resume wants a value. Nothing was run.');
      for (const flag of ['--dry-run', '--rehearse', '--list-objects']) {
        stderr = '';
        expect(() => parseArgs(argv('--resume', 'run-1', flag))).toThrow(ExitCalled);
        expect(stderr).toBe(`--resume takes a run up and writes: it does not go with ${flag}.\n`);
      }
      expect(parseArgs(argv('--resume', 'run-1')).resume).toBe('run-1');
    });

    it('reads from the journal the ids a summary past its bound leaves there', async () => {
      withOrgs();
      const path = join(dir, 'clone-summary.json');
      expect(await run(argv('--summary', path))).toBeUndefined();
      const document = documentOf(path);
      const result = document.result as Record<string, unknown>;
      // As a run past the bound writes it: the counts, and no id.
      const bounded = {
        ...document,
        result: {
          ...result,
          remapInJournal: true,
          remapTable: {},
          existingSourceIds: [],
          updatedSourceIds: [],
          createdByObject: [],
        },
      };
      const read = await runSummaryOfFile(path, JSON.stringify(bounded), 'TGT');
      expect('summary' in read && removalPlan(read.summary)).toEqual([
        { objectApiName: 'Contact', ids: ['003000000000900AAA'] },
        { objectApiName: 'Account', ids: ['001000000000900AAA'] },
      ]);
      const unnamed = await runSummaryOfFile(
        path,
        JSON.stringify({ ...bounded, journal: undefined }),
        'TGT',
      );
      // What still takes the run back is said: the checkpoint before it, or
      // emptying its objects.
      expect(unnamed).toEqual({
        refusal:
          'keeps the ids of its records in a journal it does not name. ' + journalGoneWords('TGT'),
      });
    });

    it('takes the ids of a summary from its journal whenever it is there: the journal is written call by call', async () => {
      withOrgs();
      const path = join(dir, 'clone-summary.json');
      expect(await run(argv('--summary', path))).toBeUndefined();
      const document = documentOf(path);
      const result = document.result as Record<string, unknown>;
      // As a killed run of whole tables leaves it: what it said when its last
      // object ended, short of what the journal holds.
      const behind = {
        ...document,
        running: true,
        result: {
          ...result,
          remapTable: { [ACCOUNT]: '001000000000900AAA' },
          existingSourceIds: [],
          updatedSourceIds: [],
          createdByObject: [{ objectApiName: 'Account', sourceIds: [ACCOUNT] }],
        },
      };
      const read = await runSummaryOfFile(path, JSON.stringify(behind), 'TGT');
      expect('summary' in read && removalPlan(read.summary)).toEqual([
        { objectApiName: 'Contact', ids: ['003000000000900AAA'] },
        { objectApiName: 'Account', ids: ['001000000000900AAA'] },
      ]);
      // The journal gone, the summary's own ids stand.
      rmSync(String(document.journal));
      const alone = await runSummaryOfFile(path, JSON.stringify(behind), 'TGT');
      expect('summary' in alone && removalPlan(alone.summary)).toEqual([
        { objectApiName: 'Account', ids: ['001000000000900AAA'] },
      ]);
    });

    it('dates a summary taken from its journal alone by its first and last records, as the target dated them', async () => {
      withOrgs();
      const path = join(dir, 'clone-summary.json');
      expect(await run(argv('--summary', path))).toBeUndefined();
      const journal = String(documentOf(path).journal);
      const read = await runSummaryOfFile(journal, readFileSync(journal, 'utf8'), 'TGT');
      if (!('summary' in read)) throw new Error('no summary');
      expect(read.summary.result.writtenBetween).toBeUndefined();
      const asked: string[] = [];
      const [first, last] = [
        new Date().toISOString(),
        new Date(Date.now() + 270_000).toISOString(),
      ];
      const created: Record<string, string> = {
        '001000000000900AAA': first,
        '003000000000900AAA': last,
      };
      const conn = {
        query: async (soql: string) => {
          asked.push(soql);
          const id = /Id = '(\w+)'/.exec(soql)?.[1] ?? '';
          return { totalSize: 1, done: true, records: [{ CreatedDate: created[id] }] };
        },
      } as unknown as Connection;

      const dated = await datedFromItsJournal(conn, read.summary);

      expect(dated.result.writtenBetween).toEqual({
        first,
        last,
        // As the journal kept the target's clock beside this machine's.
        stoppedAheadMs: expect.any(Number),
        stoppedAt: expect.any(String),
      });
      expect(asked).toEqual([
        "SELECT CreatedDate FROM Account WHERE Id = '001000000000900AAA'",
        "SELECT CreatedDate FROM Contact WHERE Id = '003000000000900AAA'",
      ]);
      // A summary that says its window keeps it.
      expect(await datedFromItsJournal(conn, dated)).toBe(dated);
    });

    it('says of what the platform wrote with the run’s records that it goes with them, and keeps the user the run wrote as', async () => {
      // Live (GC17 D7), a removal of a whole-org clone's journal said "10
      // record(s) the target already held, which the run linked to or wrote
      // over, stay" of the contacts the platform wrote with its person
      // accounts, which went with them.
      const journalDir = mkdtempSync(join(tmpdir(), 'sandforge-clone-persons-'));
      try {
        const journals = nodeRunJournal(journalDir);
        await journals.begin(
          'persons',
          '00D000000000001AAA',
          new Date('2026-10-20T10:00:00.000Z'),
          undefined,
          '005000000000001AAA',
        );
        const store = journals.open('persons');
        store.beginPart(new Date('2026-10-20T10:00:00.000Z'));
        store.setMapping('created', '001000000000001AAA', '001000000000901AAA', 'Account');
        store.setMapping('existing', '003000000000001AAA', '003000000000901AAA', 'Contact');
        store.withTheirRecord('003000000000001AAA');
        store.close();
        const file = journals.pathOf('persons');

        const read = await runSummaryOfFile(file, readFileSync(file, 'utf8'), 'TGT', journals);
        if (!('summary' in read)) throw new Error(read.refusal);

        expect(read.summary.result.withTheirRecordSourceIds).toEqual(['003000000000001AAA']);
        expect(read.summary.result.runUserId).toBe('005000000000001AAA');
        expect(
          removalPlanLines(read.summary, removalPlan(read.summary), {
            target: 'TGT',
            includeChanged: false,
          }),
        ).toContain(
          '0 record(s) the target already held, which the run linked to or wrote over, stay',
        );
      } finally {
        rmSync(journalDir, { recursive: true, force: true });
      }
    });

    it.each<[string, unknown[], string | undefined]>([
      [
        'its last call, when no line says it ended',
        [
          { part: { n: 0, startedAt: '2026-10-20T10:00:00.000Z' } },
          ['x', '0.1', 'Account', '2026-10-20T10:00:03.000Z', ['Name'], [[ACCOUNT, 'f']], []],
        ],
        '2026-10-20T10:00:03.000Z',
      ],
      [
        'its last call, when a window found it interrupted hours later',
        [
          { part: { n: 0, startedAt: '2026-10-20T10:00:00.000Z' } },
          ['x', '0.1', 'Account', '2026-10-20T10:00:03.000Z', ['Name'], [[ACCOUNT, 'f']], []],
          { end: { status: 'interrupted', forgeId: 'run#0', at: '2026-10-20T14:00:00.000Z' } },
        ],
        '2026-10-20T10:00:03.000Z',
      ],
      [
        'its last call, whatever a removal kept there of the calls it was killed during',
        [
          { part: { n: 0, startedAt: '2026-10-20T10:00:00.000Z' } },
          ['x', '0.1', 'Account', '2026-10-20T10:00:03.000Z', ['Name'], [[ACCOUNT, 'f']], []],
          ['j', '0.1', '750000000000001AAA'],
          [
            'd',
            '0.1',
            '750000000000001AAA',
            '2026-10-20T10:08:00.000Z',
            '2026-10-20T10:08:00.000Z',
          ],
          ['c', ACCOUNT, '001000000000901AAA', 'Account', 'found'],
          ['a', '0.1'],
        ],
        '2026-10-20T10:00:03.000Z',
      ],
      [
        'its end, when it has one',
        [
          { part: { n: 0, startedAt: '2026-10-20T10:00:00.000Z' } },
          { end: { status: 'success', forgeId: 'run#0', at: '2026-10-20T10:00:09.000Z' } },
        ],
        '2026-10-20T10:00:09.000Z',
      ],
      [
        'its start, when it kept no time of its calls',
        [['c', ACCOUNT, '001000000000901AAA', 'Account']],
        '2026-10-20T10:00:00.000Z',
      ],
      ['nothing, when no date of it reads', [], undefined],
    ])(
      'dates the end of a run it takes back from its journal by %s, never by when the file was last written',
      async (_what, lines, finishedAt) => {
        const journalDir = mkdtempSync(join(tmpdir(), 'sandforge-clone-dated-'));
        try {
          const file = join(journalDir, 'run.ndjson');
          const startedAt = lines.length > 0 ? '2026-10-20T10:00:00.000Z' : 'some time';
          const head = { run: { journalId: 'run', targetOrgId: TARGET_ORG, startedAt } };
          writeFileSync(file, [head, ...lines].map((l) => `${JSON.stringify(l)}\n`).join(''));
          const last = lines.at(-1);
          if (typeof last === 'object' && last !== null && 'end' in last) {
            writeFileSync(join(journalDir, 'run.end.json'), `${JSON.stringify(last)}\n`);
          }

          const read = await runSummaryOfFile(file, readFileSync(file, 'utf8'), 'TGT');

          if (!('summary' in read)) throw new Error(read.refusal);
          expect(read.summary.finishedAt).toBe(finishedAt);
          expect(read.summary.elapsedMs).toBe(
            finishedAt ? Date.parse(finishedAt) - Date.parse(startedAt) : 0,
          );
        } finally {
          rmSync(journalDir, { recursive: true, force: true });
        }
      },
    );

    it('dates it from the recycle bin once a removal took every record it names', async () => {
      // Live (GC17 D8), `--sweep-list` of the journal once the run was removed
      // said "The target did not date this run's writes" and exited 3.
      withOrgs();
      const path = join(dir, 'clone-summary.json');
      expect(await run(argv('--summary', path))).toBeUndefined();
      const journal = String(documentOf(path).journal);
      const read = await runSummaryOfFile(journal, readFileSync(journal, 'utf8'), 'TGT');
      if (!('summary' in read)) throw new Error('no summary');
      const [first, last] = [
        new Date().toISOString(),
        new Date(Date.now() + 270_000).toISOString(),
      ];
      const created: Record<string, string> = {
        '001000000000900AAA': first,
        '003000000000900AAA': last,
      };
      const asked: Array<{ soql: string; scanAll: boolean }> = [];
      const conn = {
        query: async (soql: string, options?: { scanAll?: boolean }) => {
          asked.push({ soql, scanAll: options?.scanAll === true });
          const id = /Id = '(\w+)'/.exec(soql)?.[1] ?? '';
          // Deleted: only a read of the recycle bin finds them.
          const records = options?.scanAll ? [{ CreatedDate: created[id] }] : [];
          return { totalSize: records.length, done: true, records };
        },
      } as unknown as Connection;

      const dated = await datedFromItsJournal(conn, read.summary);

      expect(dated.result.writtenBetween).toEqual({
        first,
        last,
        // As the journal kept the target's clock beside this machine's.
        stoppedAheadMs: expect.any(Number),
        stoppedAt: expect.any(String),
      });
      // The org first: the recycle bin only once it dates nothing.
      expect(asked.map(({ scanAll }) => scanAll)).toEqual([false, true, true]);
    });
  });

  describe('what a dry run ends on', () => {
    /** The words of the line the verdict gives to run, after its command. */
    const lineToRun = (): string[] => {
      const line = printed.at(-1) ?? '';
      expect(line.startsWith(`  ${commandOf('clone')} `)).toBe(true);
      return line.slice(commandOf('clone').length + 3).split(' ');
    };

    it('says nothing was written, what a real run would write, and the line that runs it', async () => {
      withOrgs();

      expect(await run(argv('--dry-run'))).toBeUndefined();

      expect(printed.slice(-4)).toEqual([
        'Dry run: nothing was written to TGT.',
        'Would write 2 records in 2 objects (Account 1, Contact 1).',
        'A real run would go. To run it:',
        `  ${commandOf('clone')} --record ${ACCOUNT} --source SRC --target TGT --skip-preflight`,
      ]);
      // The line reads as the dry run's, but for the dry run itself.
      expect(parseArgs(['node', 'sandforge-clone.ts', ...lineToRun()])).toEqual({
        ...parseArgs(argv('--dry-run')),
        dryRun: false,
      });
      expect(orgs.TGT.written).toEqual([]);
    });

    it('says it last on stderr under --json, stdout holding the summary alone', async () => {
      withOrgs();

      expect(await run(argv('--dry-run', '--json'))).toBeUndefined();

      expect(JSON.parse(stdout)).toMatchObject({ dryRun: true });
      expect(lineToRun()).toEqual(argv('--json').slice(2));
    });

    it('leaves the summary its dry run wrote out of the line, which a run would refuse to write over', async () => {
      withOrgs();
      const path = join(dir, 'dry.json');

      expect(await run(argv('--dry-run', '--summary', path))).toBeUndefined();

      expect(existsSync(path)).toBe(true);
      expect(printed.at(-2)).toBe(
        `  ${commandOf('clone')} --record ${ACCOUNT} --source SRC --target TGT --skip-preflight`,
      );
      expect(printed.at(-1)).toMatch(/^ {2}--summary left out: this dry run wrote its file/);
    });

    it('gives no line to run when a real run would be refused, but each reason under its code', async () => {
      const target = fakeOrg();
      const conn = target.conn as unknown as { query: (soql: string) => Promise<unknown> };
      const query = conn.query;
      // A production org, which a dry run reads and a real run is refused.
      conn.query = async (soql) =>
        soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1'
          ? { totalSize: 1, done: true, records: [{ Id: TARGET_ORG, IsSandbox: false }] }
          : query(soql);
      withOrgs(target);

      await run(argv('--dry-run'));

      const at = printed.indexOf('Dry run: nothing was written to TGT.');
      expect(at).toBeGreaterThan(-1);
      expect(printed.slice(at + 2)).toEqual([
        'A real run would be refused, 1 reason:',
        expect.stringMatching(/^ {2}PRODUCTION_TARGET: /),
      ]);
      expect(printed.join('\n')).not.toContain('To run it');
    });
  });
});
