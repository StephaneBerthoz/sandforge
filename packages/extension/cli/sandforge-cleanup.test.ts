import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));

/** What the target runs on the objects a test's cleanup deletes: nothing, unless the test says. */
const orgRuns = vi.hoisted(() => ({ objects: [] as unknown[] }));

// What the target runs as a cleanup deletes its records: nothing, as an org
// without flows or triggers on them answers, unless a test gives what it
// runs. The cleanup reads it before its first delete.
vi.mock('../src/modules/forge/TargetAutomationReader.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/modules/forge/TargetAutomationReader.js')>()),
  TargetAutomationReader: class {
    read(_orgId: string, objects: readonly string[]) {
      return Promise.resolve({
        objectsRead: [...objects],
        objects: orgRuns.objects,
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      });
    }
  },
}));
// What takes the mute's lease stays the real one unless a test refuses it.
vi.mock('../src/modules/dataops/dataOpsAutomation.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../src/modules/dataops/dataOpsAutomation.js')>();
  return { ...actual, holdDataOpsMute: vi.fn(actual.holdDataOpsMute) };
});
// The session stays the real one unless a test gives the org it runs against.
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(actual.loadOrg), makeConn: vi.fn(actual.makeConn) };
});

import type { Connection } from 'jsforce';
import { askSf } from '../src/core/connection/sfRun.js';
import { loadOrg, makeConn } from './sfSession.js';
import { forgetRefusedSessions } from '../src/core/connection/refusedSession.js';
import { SfSessionError } from './sfFailure.js';
import { endingSession } from './testing/endedSession.js';
import {
  cleanupExitCode,
  cleanupSoql,
  main,
  sinceClause,
  type CleanupObject,
} from './sandforge-cleanup';
import { holdDataOpsMute } from '../src/modules/dataops/dataOpsAutomation.js';
import { keepStagingMark } from '../src/modules/checkpoint/stagingMarks.js';
import { RULE_WORDS, RULE_WORDS_SAID } from '../src/test/refusalSaid.js';
import { tiedTargetOrg, type TiedTargetOrg } from '../src/test/tiedTargetOrg.js';
import { auditTrailFolderOf, diskAuditTrail } from '../src/modules/audit/diskAuditTrail.js';
import { callsOutIn } from '../src/modules/sync/callsOut.js';
import { MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import { emailNobodyDeletes } from '../src/core/removal/undeletableEmails.js';

const mockAskSf = vi.mocked(askSf);

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** A valid invocation, with `extra` flags appended. */
function argv(...extra: string[]): string[] {
  return ['node', 'sandforge-cleanup.ts', '--target', 'TGT', ...extra];
}

/** Run the CLI and return the exit code it stopped on, or the error it threw. */
async function run(args: string[]): Promise<number | undefined | Error> {
  try {
    await main(args);
    return undefined;
  } catch (err: unknown) {
    if (err instanceof ExitCalled) return err.code;
    return err as Error;
  }
}

/** Lines that call the script by a bare command name, which no install provides. */
const BARE_COMMAND_LINE = /^\s*(?:\*\s*)?sandforge-(clone|cleanup) --/;

/** This machine's audit trail, in the journal folder the tests are given. */
const trail = () => diskAuditTrail(auditTrailFolderOf(), () => undefined).read();

describe('sandforge-cleanup', () => {
  let stdout: string;
  let stderr: string;

  beforeEach(() => {
    vi.clearAllMocks();
    stdout = '';
    stderr = '';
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
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // A valid invocation stops at the org lookup.
    mockAskSf.mockImplementation(() => {
      throw new Error('sf org display reached');
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /*
   * `--since` and `--max` were only checked after `sf org display` had handed
   * over a session, and a bad alias or object name exited 1 like a failed
   * delete. Every bad flag now exits 2 before the org is contacted.
   */
  it.each([
    ['a missing --target', ['node', 'sandforge-cleanup.ts', '--since', 'today']],
    ['a --target that is not an alias', ['node', 'sandforge-cleanup.ts', '--target', 'TGT&dir']],
    ['a --since carrying a SOQL clause', argv('--since', 'today OR Id != null')],
    ['a --since of zero days', argv('--since', 'last_n_days:0')],
    ['a --max that is not a number', argv('--max', 'abc')],
    ['a --max of zero', argv('--max', '0')],
    ['a --max that is not a whole number', argv('--max', '2.5')],
    ['an --objects name that is not an API name', argv('--objects', 'Bad Name')],
  ])('exits 2 on %s before the org is loaded', async (_label, args) => {
    expect(await run(args)).toBe(2);
    expect(mockAskSf).not.toHaveBeenCalled();
    expect(stderr).not.toBe('');
  });

  it('reaches the org lookup when every flag is valid', async () => {
    const result = await run(
      argv('--since', 'last_n_days:7', '--max', '50', '--objects', 'Case,Contact', '--dry-run'),
    );

    // Said as the refusal it is, exit 1: it was thrown to the line that prints FATAL.
    expect(result).toBe(1);
    expect(stderr).toContain('sf org display reached');
    expect(mockAskSf).toHaveBeenCalledTimes(1);
  });

  it('shows the command the script is really run with', async () => {
    expect(await run(['node', 'sandforge-cleanup.ts', '--help'])).toBe(0);

    expect(stdout).toContain('pnpm exec tsx packages/extension/cli/sandforge-cleanup.ts');
    expect(stdout).toContain('pnpm build:shared');
    expect(stdout.split('\n').filter((line) => BARE_COMMAND_LINE.test(line))).toEqual([]);
  });

  it('names no bare command anywhere in the script source', () => {
    const source = readFileSync(join(__dirname, 'sandforge-cleanup.ts'), 'utf8');
    expect(source.split('\n').filter((line) => BARE_COMMAND_LINE.test(line))).toEqual([]);
  });

  describe('against an org', () => {
    let realLoadOrg: typeof loadOrg;
    let realMakeConn: typeof makeConn;
    let printed: string[];

    beforeEach(async () => {
      ({ loadOrg: realLoadOrg, makeConn: realMakeConn } =
        await vi.importActual<typeof import('./sfSession.js')>('./sfSession.js'));
      printed = [];
      vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
        printed.push(String(line));
      });
    });

    afterEach(() => {
      vi.mocked(loadOrg).mockImplementation(realLoadOrg);
      vi.mocked(makeConn).mockImplementation(realMakeConn);
    });

    it('finds the records past the first page when --max asks for more than a page holds', async () => {
      // A query answers with 2 000 records at most and a cursor to the rest:
      // asked for 3 000, the command found 2 000 and said that was all.
      const NEXT = '/services/data/v66.0/query/01g000000000001-2000';
      const cases = (from: number, count: number) =>
        Array.from({ length: count }, (_, i) => ({
          Id: `500${String(from + i).padStart(12, '0')}AAA`,
        }));
      const conn = {
        query: vi.fn(async (soql: string) =>
          soql.includes(' FROM User ')
            ? { records: [{ Id: '005000000000001AAA' }], done: true }
            : { records: cases(0, 2000), done: false, nextRecordsUrl: NEXT },
        ),
        queryMore: vi.fn().mockResolvedValue({ records: cases(2000, 1000), done: true }),
      };
      vi.mocked(loadOrg).mockResolvedValue({
        alias: 'TGT',
        username: 'user@example.com',
        instanceUrl: 'https://tgt.example.com',
        accessToken: 'token',
      });
      vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);

      expect(await run(argv('--objects', 'Case', '--max', '3000', '--dry-run'))).toBeUndefined();

      expect(conn.queryMore).toHaveBeenCalledWith(NEXT);
      expect(printed).toContain(`  ${'Case'.padEnd(40)} 3000  [dry-run]`);
    });

    it('deletes more than 200 records, 200 to a request', async () => {
      // jsforce sends every id of a delete in one request unless told it may
      // split them, and Salesforce refuses a request past 200: asked to
      // delete 450, the command printed an error and deleted none.
      const { Connection: JsforceConnection } =
        await vi.importActual<typeof import('jsforce')>('jsforce');
      const conn = new JsforceConnection({
        instanceUrl: 'https://tgt.example.com',
        accessToken: 'token',
        version: '66.0',
      });
      const ids = Array.from({ length: 450 }, (_, i) => `500${String(i).padStart(12, '0')}AAA`);
      vi.spyOn(conn, 'query').mockImplementation(((soql: string) =>
        Promise.resolve(
          soql.includes(' FROM User ')
            ? { records: [{ Id: '005000000000001AAA' }], done: true, totalSize: 1 }
            : soql.includes(' FROM Organization ')
              ? {
                  records: [{ Id: '00D000000000001AAA', IsSandbox: true }],
                  done: true,
                  totalSize: 1,
                }
              : { records: ids.map((Id) => ({ Id })), done: true, totalSize: ids.length },
        )) as never);
      const deletes: number[] = [];
      vi.spyOn(conn, 'request').mockImplementation(((request: { method: string; url: string }) => {
        const sent = new URL(request.url).searchParams.get('ids')?.split(',') ?? [];
        if (request.method !== 'DELETE' || sent.length > 200) {
          return Promise.reject(
            new Error(
              'EXCEEDED_ID_LIMIT: record limit reached. cannot submit more than 200 records into this call',
            ),
          );
        }
        deletes.push(sent.length);
        return Promise.resolve(sent.map((id) => ({ id, success: true, errors: [] })));
      }) as never);
      vi.mocked(loadOrg).mockResolvedValue({
        alias: 'TGT',
        username: 'user@example.com',
        instanceUrl: 'https://tgt.example.com',
        accessToken: 'token',
      });
      vi.mocked(makeConn).mockReturnValue(conn);

      expect(await run(argv('--objects', 'Case', '--max', '450'))).toBeUndefined();

      expect(deletes).toEqual([200, 200, 50]);
      expect(printed).toContain(`  ${'Case'.padEnd(40)} 450  deleted 450`);
    });

    it.each([
      // Broken once it was out, the call may have deleted what it sent.
      ['ECONNRESET', { unconfirmed: 50 }, 'the 50 record(s) of that call may have been deleted'],
      // Refused by the target, it deleted nothing.
      ['INVALID_FIELD: no such field', {}, 'INVALID_FIELD: no such field'],
    ])(
      'counts the records deleted before a later call failed: %s',
      async (thrown, uncertain, said) => {
        const ids = Array.from({ length: 450 }, (_, i) => `500${String(i).padStart(12, '0')}AAA`);
        const calls: number[] = [];
        const before = trail().length;
        org(
          { IsSandbox: true },
          (sent) => {
            calls.push(sent.length);
            if (calls.length === 3) throw new Error(thrown);
            return sent.map((id) => ({ id, success: true, errors: [] }));
          },
          ids,
        );

        await run(argv('--objects', 'Case', '--max', '450', '--json'));

        expect(process.exitCode).toBe(1);
        process.exitCode = undefined;
        expect(calls).toEqual([200, 200, 50]);
        const answer = JSON.parse(stdout) as { deleted: number; objects: CleanupObject[] };
        expect(answer.deleted).toBe(400);
        expect(answer.objects[0]).toMatchObject({
          found: 450,
          deleted: 400,
          failed: 0,
          ...uncertain,
        });
        expect(answer.objects[0]?.error).toContain(said);
        expect(trail().slice(before)).toMatchObject([{ objects: [{ deleted: 400 }] }]);
      },
    );

    describe('a case that holds an email nobody can delete', () => {
      const cases = [1, 2, 3, 4].map((n) => `50000000000000${n}AAA`);
      const email = '02s000000000007AAA';
      const unknown = {
        statusCode: 'UNKNOWN_EXCEPTION',
        message: 'An unknown exception has occurred.',
      };
      /** The org answers a call that takes the third case so, for every record of it. */
      const refusing = (ids: string[]) =>
        ids.map((id) =>
          ids.includes(cases[2])
            ? { id, success: false, errors: [unknown] }
            : { id, success: true, errors: [] },
        );
      const holding = (soql: string) =>
        soql.includes('FROM EmailMessage')
          ? [{ Id: email, ActivityId: '00T000000000009AAA', ParentId: cases[2] }]
          : soql.includes('FROM Task')
            ? []
            : undefined;

      it('stays alone, named with the email, and exits 3', async () => {
        const { destroyed } = org({ IsSandbox: true }, refusing, cases, holding);
        const beside: string[] = [];
        vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
          beside.push(String(line));
        });

        await run(argv('--objects', 'Case', '--json'));

        expect(process.exitCode).toBe(3);
        process.exitCode = undefined;
        expect(destroyed.mock.calls.map(([ids]) => ids)).toEqual([
          cases,
          [cases[0], cases[1], cases[3]],
          [cases[2]],
        ]);
        expect((JSON.parse(stdout) as { objects: CleanupObject[] }).objects[0]).toEqual({
          objectApiName: 'Case',
          found: 4,
          deleted: 3,
          failed: 1,
          reasons: [emailNobodyDeletes(email)],
          refusedRecords: [
            { id: cases[2], code: 'UNKNOWN_EXCEPTION', reason: emailNobodyDeletes(email) },
          ],
        });
        // The way out is the end of the sentence.
        expect(beside.join('\n')).toContain(emailNobodyDeletes(email));
      });

      it('counts what went when the call of the others breaks', async () => {
        org(
          { IsSandbox: true },
          (ids) => {
            if (ids.length === 1) throw new Error('ECONNRESET');
            return refusing(ids);
          },
          cases,
          holding,
        );

        await run(argv('--objects', 'Case', '--json'));

        expect(process.exitCode).toBe(1);
        process.exitCode = undefined;
        expect((JSON.parse(stdout) as { objects: CleanupObject[] }).objects[0]).toEqual({
          objectApiName: 'Case',
          found: 4,
          deleted: 3,
          failed: 0,
          unconfirmed: 1,
          error: 'ECONNRESET; the 1 record(s) of that call may have been deleted all the same',
        });
      });
    });

    it('says how many records it never sent once a call failed', async () => {
      const ids = Array.from({ length: 450 }, (_, i) => `500${String(i).padStart(12, '0')}AAA`);
      org(
        { IsSandbox: true },
        () => {
          throw new Error('ECONNRESET');
        },
        ids,
      );

      await run(argv('--objects', 'Case', '--max', '450', '--json'));
      process.exitCode = undefined;

      // Noted for a rewind of the org, which waits for that call to be over.
      expect(callsOutIn('00D000000000001AAA')).toMatchObject([
        { by: 'cleanup', doing: 'delete', objectApiName: 'Case', rows: 200 },
      ]);
      expect((JSON.parse(stdout) as { objects: CleanupObject[] }).objects[0]).toEqual({
        objectApiName: 'Case',
        found: 450,
        deleted: 0,
        failed: 0,
        unconfirmed: 200,
        notSent: 250,
        error:
          'ECONNRESET; the 200 record(s) of that call may have been deleted all the same; ' +
          '250 record(s) were never sent',
      });

      // The org ran that call all the same. The cleanup after it finds its
      // records in the bin, deletes the others, and leaves no call to wait for.
      stdout = '';
      const gone = new Set(ids.slice(0, 200));
      org(
        { IsSandbox: true },
        undefined,
        ids.filter((id) => !gone.has(id)),
        (soql) =>
          soql.includes('IsDeleted')
            ? ids.filter((id) => soql.includes(id)).map((Id) => ({ Id, IsDeleted: gone.has(Id) }))
            : undefined,
      );
      await run(argv('--objects', 'Case', '--max', '450', '--json', '--dry-run'));
      process.exitCode = undefined;
      expect(callsOutIn('00D000000000001AAA')).toHaveLength(1);

      stdout = '';
      await run(argv('--objects', 'Case', '--max', '450', '--json'));
      process.exitCode = undefined;
      expect((JSON.parse(stdout) as { objects: CleanupObject[] }).objects[0]).toMatchObject({
        found: 250,
        deleted: 250,
      });
      expect(callsOutIn('00D000000000001AAA')).toEqual([]);
    });

    /**
     * An org whose Organization record says `kind`, holding `cases` the user
     * created, deleting them as `destroy` answers, and what it was asked.
     */
    function org(
      kind: Record<string, unknown>,
      destroy: (ids: string[]) => unknown = (ids) =>
        ids.map((id) => ({ id, success: true, errors: [] })),
      cases: string[] = ['500000000000001AAA', '500000000000002AAA'],
      answers: (soql: string) => unknown[] | undefined = () => undefined,
    ) {
      const asked: string[] = [];
      const destroyed = vi.fn(async (ids: string[]) => destroy(ids));
      const conn = {
        query: vi.fn(async (soql: string) => {
          asked.push(soql);
          if (soql.includes(' FROM User ')) return { records: [{ Id: '005000000000001AAA' }] };
          if (soql.includes('FROM Organization')) {
            return { records: [{ Id: '00D000000000001AAA', ...kind }] };
          }
          const told = answers(soql);
          if (told) return { records: told, done: true };
          if (soql.includes('FROM Lead')) throw new Error("INVALID_TYPE: sObject type 'Lead'");
          if (soql.includes('FROM Asset')) throw new Error('REQUEST_LIMIT_EXCEEDED: TotalRequests');
          return { records: cases.map((Id) => ({ Id })), done: true };
        }),
        queryMore: vi.fn(),
        sobject: () => ({ destroy: destroyed }),
      };
      vi.mocked(loadOrg).mockResolvedValue({
        alias: 'TGT',
        username: 'user@example.com',
        instanceUrl: 'https://tgt.example.com',
        accessToken: 'token',
      });
      vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
      return { asked, destroyed };
    }

    it('deletes nothing in a production org, refused before a record is read, and exits 1', async () => {
      // The cleanup called destroy on whatever --target named.
      const { asked, destroyed } = org({
        IsSandbox: false,
        OrganizationType: 'Enterprise Edition',
      });

      expect(await run(argv('--objects', 'Case'))).toBe(1);

      expect(destroyed).not.toHaveBeenCalled();
      expect(asked.filter((soql) => !soql.includes('FROM Organization'))).toEqual([]);
      expect(stderr).toContain(
        'TGT is a production org (its Organization record says IsSandbox false, edition ' +
          'Enterprise Edition): sandforge cleanup deletes from sandboxes and Developer Edition ' +
          'orgs only. Nothing was deleted; --dry-run, which only reads, runs against it.',
      );
    });

    it('counts in a production org with --dry-run, which only reads, and exits 1: a real run would be refused', async () => {
      const { destroyed } = org({ IsSandbox: false, OrganizationType: 'Enterprise Edition' });

      expect(await run(argv('--objects', 'Case', '--dry-run'))).toBeUndefined();
      expect(process.exitCode).toBe(1);
      process.exitCode = undefined;

      expect(destroyed).not.toHaveBeenCalled();
      expect(printed).toContain(`  ${'Case'.padEnd(40)} 2  [dry-run]`);
      // It ended on "would delete 2 record(s)", where the cleanup deletes nothing.
      const verdict = printed.join('\n').split('Dry run: nothing was written to TGT.')[1] ?? '';
      expect(verdict).toMatch(
        /A real run would be refused, 1 reason:\n {2}PRODUCTION_TARGET: TGT is a production org/,
      );
    });

    it('gives a job the code its real run would be refused under, in a production org too', async () => {
      org({ IsSandbox: false, OrganizationType: 'Enterprise Edition' });

      await run(argv('--objects', 'Case', '--dry-run', '--json'));
      expect(process.exitCode).toBe(1);
      process.exitCode = undefined;

      expect(JSON.parse(stdout)).toMatchObject({
        dryRun: true,
        found: 2,
        wouldBeRefusedCodes: ['PRODUCTION_TARGET'],
        wouldBeRefused: [expect.stringMatching(/^TGT is a production org/)],
      });
    });

    it('ends its dry run on the line that deletes, last on stderr under --json', async () => {
      org({ IsSandbox: true });
      const beside: string[] = [];
      vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
        beside.push(String(line));
      });

      await run(argv('--objects', 'Case', '--dry-run', '--json'));

      expect(JSON.parse(stdout)).toMatchObject({ dryRun: true, found: 2 });
      expect(beside.slice(-4)).toEqual([
        'Dry run: nothing was written to TGT.',
        'Would delete 2 records in 1 object (Case 2).',
        'A real run would go. To run it:',
        expect.stringMatching(/ --target TGT --objects Case --json$/),
      ]);
    });

    it('selects the records created since the start of the day named, an ISO date at midnight UTC', async () => {
      // `= YESTERDAY` took yesterday's records and none of today's, and an ISO
      // date compared as a date with a dateTime field failed on every object.
      const { asked } = org({ IsSandbox: true });

      await run(argv('--objects', 'Case', '--since', '2026-10-01', '--dry-run'));
      await run(argv('--objects', 'Case', '--since', 'yesterday', '--dry-run'));

      const reads = asked.filter((soql) => soql.startsWith('SELECT Id FROM Case'));
      expect(reads).toEqual([
        // One past --max, 200 by default: it tells an object that holds more.
        "SELECT Id FROM Case WHERE CreatedDate >= 2026-10-01T00:00:00Z AND CreatedById = '005000000000001AAA' LIMIT 201",
        "SELECT Id FROM Case WHERE CreatedDate >= YESTERDAY AND CreatedById = '005000000000001AAA' LIMIT 201",
      ]);
    });

    it('exits 1 when an object could not be read, and passes over one the target does not have', async () => {
      // It printed a red line and exited 0, its records left where they were.
      org({ IsSandbox: true });

      expect(await run(argv('--objects', 'Lead,Case'))).toBeUndefined();
      expect(printed).toContain(`  ${'Lead'.padEnd(40)} -  (object not present on target)`);

      expect(await run(argv('--objects', 'Asset,Case'))).toBeUndefined();
      expect(process.exitCode).toBe(1);
      process.exitCode = undefined;
    });

    it('reads no article version, which the target deletes with its article alone, and says what does', async () => {
      const { asked } = org({ IsSandbox: true });

      await run(argv('--objects', 'Knowledge__kav', '--dry-run'));

      expect(asked.filter((soql) => soql.includes('Knowledge__kav'))).toEqual([]);
      expect(printed).toContain(
        `  ${'Knowledge__kav'.padEnd(40)} ERROR: Salesforce deletes an article version only with ` +
          'its article, which a cleanup does not. Delete what the run that wrote it created (--remove), ' +
          'or delete the article in Knowledge.',
      );
      expect(process.exitCode).toBe(1);
      process.exitCode = undefined;
    });

    describe('what the target runs as the records go', () => {
      /** An Apex trigger of Case that runs before and after its delete. */
      const caseTrigger = {
        objectApiName: 'Case',
        flows: [],
        triggers: [{ name: 'CaseTrigger', events: ['beforeDelete', 'afterDelete'] }],
      };

      afterEach(() => {
        orgRuns.objects = [];
      });

      it('names the trigger a delete fires, and deletes nothing without --accept-automation: exit 1', async () => {
        orgRuns.objects = [caseTrigger];
        const { destroyed } = org({ IsSandbox: true });

        await run(argv('--objects', 'Case'));

        expect(process.exitCode).toBe(1);
        process.exitCode = undefined;
        expect(destroyed).not.toHaveBeenCalled();
        expect(printed).toContain('  Case: before and after delete: Apex trigger CaseTrigger');
        expect(stderr).toContain(
          'TGT runs automation as this cleanup deletes its records: Case: Apex trigger ' +
            'CaseTrigger (before and after delete).',
        );
        expect(stderr).toContain('Nothing was deleted. Add --accept-automation to delete');
      });

      it('says what the target deletes along with the records goes too and runs none of its delete automation, which it does not read', async () => {
        // On a scratch org, a task deleted with its contact ran neither the
        // before delete trigger nor the before delete flow of Task, each of
        // which refused the task's own delete.
        org({ IsSandbox: true });

        await run(argv('--objects', 'Case', '--dry-run'));

        expect(printed).toContain(
          "  what TGT deletes along with them (a contact's tasks, an account's contacts) goes " +
            'too, uncounted, and runs none of its delete automation: Salesforce runs none on a ' +
            'record deleted with its parent',
        );
      });

      it('says so in its help', async () => {
        expect(await run(['node', 'sandforge-cleanup.ts', '--help'])).toBe(0);

        expect(stdout.replace(/\s+/g, ' ')).toContain(
          "What the target deletes along with the records (a contact's tasks, an account's " +
            'contacts) goes too, uncounted, and runs none of its delete automation: Salesforce ' +
            'runs none on a record deleted with its parent, so it is not read.',
        );
      });

      it("records a cleanup the target's automation stopped before its first delete as stopped, under the refusal's code", async () => {
        orgRuns.objects = [caseTrigger];
        org({ IsSandbox: true });
        const before = trail().length;

        await run(argv('--objects', 'Case'));
        process.exitCode = undefined;

        expect(
          trail()
            .slice(before)
            .map((e) => [e.action, e.outcome, e.details['code'], e.objects]),
        ).toEqual([['cleanup_delete', 'stopped', 'AUTOMATION_NOT_ACCEPTED', []]]);
      });

      it('answers --json with the refusal of its mute, met as it takes its lease: the line alone said it', async () => {
        const { destroyed } = org({ IsSandbox: true });
        const refused = {
          code: 'MUTE_FAILED',
          message: 'TGT refused the permission set of the mute.',
        };
        vi.mocked(holdDataOpsMute).mockResolvedValueOnce({ refused });

        await run(argv('--objects', 'Case', '--json'));

        expect(process.exitCode).toBe(1);
        process.exitCode = undefined;
        expect(destroyed).not.toHaveBeenCalled();
        expect(JSON.parse(stdout)).toMatchObject({ refused });
        expect(stderr).toContain('refused (MUTE_FAILED): ');
      });

      it('deletes with --accept-automation, and a dry run says a real run would be refused: exit 1', async () => {
        orgRuns.objects = [caseTrigger];
        const { destroyed } = org({ IsSandbox: true });

        await run(argv('--objects', 'Case', '--dry-run'));
        expect(process.exitCode).toBe(1);
        process.exitCode = undefined;
        expect(destroyed).not.toHaveBeenCalled();
        expect(printed.some((line) => line.includes('a real run would be refused'))).toBe(true);

        await run(argv('--objects', 'Case', '--accept-automation'));
        expect(process.exitCode).toBeUndefined();
        expect(destroyed).toHaveBeenCalledTimes(1);
      });
    });

    describe('in a sandbox the editor marks Staging', () => {
      const STAGED = '00D000000000001AAA';

      beforeEach(() => keepStagingMark(STAGED, true));
      afterEach(async () => {
        await keepStagingMark(STAGED, false);
        process.exitCode = undefined;
      });

      it('deletes nothing where nobody answers without --accept-staging, exit 1, and says so under its code', async () => {
        const { destroyed } = org({ IsSandbox: true });
        const before = trail().length;

        await run(argv('--objects', 'Case', '--json'));

        expect(process.exitCode).toBe(1);
        expect(destroyed).not.toHaveBeenCalled();
        const said =
          'TGT is a sandbox marked Staging, which may hold real data. SandForge asks before a ' +
          'cleanup deletes records there. Cleanup refused; give --accept-staging to delete the ' +
          'records it finds all the same. No record was written.';
        expect(JSON.parse(stdout)).toMatchObject({
          refused: { code: 'STAGING_UNCONFIRMED', message: said },
        });
        expect(stderr).toContain(`refused (STAGING_UNCONFIRMED): ${said}`);
        expect(
          trail()
            .slice(before)
            .map((e) => [e.outcome, e.details['code']]),
        ).toEqual([['stopped', 'STAGING_UNCONFIRMED']]);
      });

      it('says so on a dry run, which exits as the run would, and deletes with --accept-staging', async () => {
        const { destroyed } = org({ IsSandbox: true });

        await run(argv('--objects', 'Case', '--dry-run'));
        expect(process.exitCode).toBe(1);
        expect(printed.join('\n')).toContain('would be refused (STAGING_UNCONFIRMED)');
        process.exitCode = undefined;

        await run(argv('--objects', 'Case', '--dry-run', '--accept-staging'));
        expect(process.exitCode).toBeUndefined();
        expect(destroyed).not.toHaveBeenCalled();

        await run(argv('--objects', 'Case', '--accept-staging'));
        expect(process.exitCode).toBeUndefined();
        expect(destroyed).toHaveBeenCalledTimes(1);
      });

      it('asks nothing when it finds nothing to delete', async () => {
        org({ IsSandbox: true }, undefined, []);

        await run(argv('--objects', 'Case'));

        expect(process.exitCode).toBeUndefined();
        expect(stderr).not.toContain('STAGING');
      });
    });

    describe('a session the org stops taking as the cleanup reads', () => {
      /*
       * On a real org, cut after its first read: `--json` said
       * EMAILS_NOT_ACCEPTED, "Add --accept-emails to delete all the same", or,
       * with that flag, gave no `refused` at all.
       */
      const LOST = {
        code: 'SESSION_REFUSED',
        message: expect.stringContaining('sf org login web --alias TGT') as string,
      };
      /** A flow that sends one email as a case goes. */
      const emailsAsItGoes = {
        objectApiName: 'Case',
        flows: [
          {
            label: 'Case closed notice',
            apiName: 'Case_closed_notice',
            timing: 'beforeDelete',
            startsOn: 'delete',
            condition: 'read',
            permissions: [],
            messages: [{ kind: 'email', name: 'Send', limit: 'SingleEmail' }],
          },
        ],
        triggers: [],
      };

      /** {@link org} whose session ends at the first call `at` picks. */
      function cutAt(at: (call: string) => boolean) {
        const of = org({ IsSandbox: true });
        const conn = vi.mocked(makeConn)({} as never);
        vi.mocked(makeConn).mockReturnValue(endingSession(conn, at));
        return of;
      }

      /** What `--json` answered. */
      const answered = () =>
        JSON.parse(stdout) as {
          refused?: { code: string; message: string };
          alsoRefused?: Array<{ code: string }>;
          wouldBeRefused?: string[];
          wouldBeRefusedCodes?: string[];
          objects: CleanupObject[];
          deleted: number;
        };

      beforeEach(() => {
        forgetRefusedSessions();
        orgRuns.objects = [emailsAsItGoes];
      });
      afterEach(() => {
        forgetRefusedSessions();
        orgRuns.objects = [];
        process.exitCode = undefined;
      });

      const CASES_THEN_CONTACTS = ['--objects', 'Case,Contact', '--accept-automation', '--json'];
      const atContacts = (call: string): boolean => call.includes('FROM Contact');

      it('is what refuses it, before the emails the org could not be asked about: the code, the line and the audit entry', async () => {
        const { destroyed } = cutAt(atContacts);
        const before = trail().length;

        await run(argv(...CASES_THEN_CONTACTS));

        expect(process.exitCode).toBe(1);
        expect(destroyed).not.toHaveBeenCalled();
        expect(answered().refused).toEqual(LOST);
        expect(answered().alsoRefused).toEqual([
          expect.objectContaining({ code: 'EMAILS_NOT_ACCEPTED' }),
        ]);
        expect(stderr.split('\n')[0]).toMatch(/^refused \(SESSION_REFUSED\): TGT stopped taking/);
        expect(
          trail()
            .slice(before)
            .map((e) => [e.outcome, e.details['code']]),
        ).toEqual([['stopped', 'SESSION_REFUSED']]);
      });

      it('is what refuses it with every accord given, which left no reason at all', async () => {
        const { destroyed } = cutAt(atContacts);

        await run(argv(...CASES_THEN_CONTACTS, '--accept-emails'));

        expect(process.exitCode).toBe(1);
        expect(destroyed).not.toHaveBeenCalled();
        expect(answered().refused).toEqual(LOST);
        expect(answered()).not.toHaveProperty('alsoRefused');
      });

      it('is what refuses it when it ends at the first delete, nothing deleted', async () => {
        orgRuns.objects = [];
        const { destroyed } = cutAt((call) => call.startsWith('DELETE '));

        await run(argv(...CASES_THEN_CONTACTS));

        expect(process.exitCode).toBe(1);
        expect(destroyed).not.toHaveBeenCalled();
        expect(answered().refused).toEqual(LOST);
        expect(stderr).toContain('refused (SESSION_REFUSED): TGT stopped taking');
      });

      it('refuses nothing once records went: the objects say what became of theirs', async () => {
        orgRuns.objects = [];
        const { destroyed } = cutAt((call) => call === 'DELETE Contact');

        await run(argv(...CASES_THEN_CONTACTS));

        expect(process.exitCode).toBe(1);
        expect(destroyed).toHaveBeenCalledTimes(1);
        expect(answered()).not.toHaveProperty('refused');
        expect(answered().deleted).toBe(2);
        expect(answered().objects[1]?.error).toContain('Session expired');
      });

      it('leads what a dry run says a real run would be refused for', async () => {
        cutAt(atContacts);

        await run(argv(...CASES_THEN_CONTACTS, '--dry-run'));

        expect(process.exitCode).toBe(1);
        expect(answered().wouldBeRefusedCodes).toEqual(['SESSION_REFUSED', 'EMAILS_NOT_ACCEPTED']);
        expect(answered()).not.toHaveProperty('refused');
      });
    });

    it("adds its entry to this machine's audit trail, as every command that deletes does, and a dry run adds none", async () => {
      // A bulk delete from a terminal or CI was in no trail: Reports, Home,
      // the launcher and sandforge audit said nothing of it.
      org({ IsSandbox: true }, (ids) =>
        ids.map((id, i) =>
          i === 0
            ? { id, success: true, errors: [] }
            : { id, success: false, errors: [{ message: 'ENTITY_IS_LOCKED: locked' }] },
        ),
      );
      const before = trail().length;

      await run(argv('--objects', 'Lead,Case', '--dry-run'));
      await run(argv('--objects', 'Lead,Case', '--since', 'yesterday'));
      process.exitCode = undefined;

      const added = trail().slice(before);
      expect(
        added.map((e) => [
          e.action,
          e.module,
          e.outcome,
          e.surface,
          e.orgId,
          e.orgAlias,
          e.objects,
        ]),
      ).toEqual([
        [
          'cleanup_delete',
          'cleanup',
          'partial',
          'cli',
          '00D000000000001AAA',
          'TGT',
          [{ objectApiName: 'Case', created: 0, updated: 0, deleted: 1, failed: 1 }],
        ],
      ]);
      expect(added[0]?.details).toEqual({ since: 'yesterday' });
      expect(added[0]?.userId).toMatch(/^sha256:/);
      expect(JSON.stringify(added)).not.toContain('500000000000001AAA');
    });

    it('says why the target refused a delete in the words the author of its rule wrote', async () => {
      org({ IsSandbox: true }, (ids) =>
        ids.map((id) => ({ id, success: false, errors: [{ message: RULE_WORDS_SAID }] })),
      );

      await run(argv('--objects', 'Case'));
      process.exitCode = undefined;

      expect(printed.join('\n')).toContain(RULE_WORDS);
    });

    it('records a cleanup whose every delete the target refused as failed, and one that deleted all as a success', async () => {
      const refusing = org({ IsSandbox: true }, (ids) =>
        ids.map((id) => ({
          id,
          success: false,
          errors: [{ message: 'ENTITY_IS_LOCKED: locked' }],
        })),
      );
      const before = trail().length;
      await run(argv('--objects', 'Case'));
      process.exitCode = undefined;
      expect(refusing.destroyed).toHaveBeenCalledTimes(1);
      org({ IsSandbox: true });
      await run(argv('--objects', 'Case'));

      expect(
        trail()
          .slice(before)
          .map((e) => e.outcome),
      ).toEqual(['failure', 'success']);
    });

    describe('a record someone changes once the cleanup found it', () => {
      const USER = '005000000000001AAA';
      const COLLEAGUE = '005000000000002AAA';
      const ACCOUNT = '001000000000001AAA';
      const OTHER_ACCOUNT = '001000000000002AAA';
      const CONTACT = '003000000000001AAA';
      const OTHER_CONTACT = '003000000000002AAA';

      /** An org that deletes an account with its contacts, a record of which `by` edits as the accounts are found. */
      function editedBy(
        by: string,
        edited: readonly [object: string, id: string] = ['Contact', CONTACT],
      ): TiedTargetOrg {
        const target = tiedTargetOrg(USER);
        const made = new Date(Date.now() - 60 * 60_000).toISOString();
        const row = (Id: string, more: Record<string, unknown> = {}) => ({
          Id,
          CreatedById: USER,
          CreatedDate: made,
          LastModifiedDate: made,
          LastModifiedById: USER,
          ...more,
        });
        target.shape('Organization', { fields: ['Id', 'IsSandbox', 'OrganizationType'] });
        target.shape('User', { fields: ['Id', 'Username', 'UserType'] });
        target.shape('Account', {
          children: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
        });
        target.shape('Contact', { references: { AccountId: ['Account'] } });
        target.add('Organization', { Id: '00D000000000001AAA', IsSandbox: true });
        target.add(
          'User',
          { Id: USER, Username: 'user@example.com', UserType: 'Standard' },
          { Id: COLLEAGUE, Username: 'colleague@example.com', UserType: 'Standard' },
        );
        target.add('Account', row(ACCOUNT), row(OTHER_ACCOUNT));
        target.add(
          'Contact',
          row(CONTACT, { AccountId: ACCOUNT }),
          row(OTHER_CONTACT, { AccountId: OTHER_ACCOUNT }),
        );
        // The delete of a contact dates its account anew, as the user it ran as.
        target.hooks.onDestroy = (object, { AccountId }) => {
          if (object !== 'Contact') return;
          const at = new Date().toISOString();
          Object.assign(target.row('Account', String(AccountId)) ?? {}, {
            LastModifiedDate: at,
            LastModifiedById: USER,
          });
        };
        vi.mocked(loadOrg).mockResolvedValue({
          alias: 'TGT',
          username: 'user@example.com',
          instanceUrl: 'https://tgt.example.com',
          accessToken: 'token',
        });
        const { query } = target.conn;
        vi.mocked(makeConn).mockReturnValue({
          ...target.conn,
          query: async (soql: string) => {
            if (soql.includes(' FROM Account WHERE CreatedDate ')) {
              const at = new Date().toISOString();
              const answer = await query(soql);
              Object.assign(target.row(...edited) ?? {}, {
                LastModifiedDate: at,
                LastModifiedById: by,
              });
              return answer;
            }
            return query(soql);
          },
        } as unknown as Connection);
        return target;
      }

      it('is left, with the account it hangs from, said so, and exits 3', async () => {
        const target = editedBy(COLLEAGUE);

        await run(argv('--since', '2026-11-01', '--json'));

        expect(process.exitCode).toBe(3);
        process.exitCode = undefined;
        expect(target.ids('Contact')).toEqual([CONTACT]);
        expect(target.ids('Account')).toEqual([ACCOUNT]);
        const answer = JSON.parse(stdout) as { objects: CleanupObject[] };
        expect(answer).toMatchObject({ found: 4, deleted: 2, failed: 1, kept: 1 });
        expect(
          answer.objects.find(({ objectApiName }) => objectApiName === 'Contact'),
        ).toMatchObject({
          deleted: 1,
          failed: 1,
          reasons: [
            expect.stringMatching(/^Someone changed this record in the org after it was read/),
          ],
        });
      });

      it('is left when it is an account, which the delete of its contact dates anew as the user the cleanup runs as', async () => {
        const target = editedBy(COLLEAGUE, ['Account', ACCOUNT]);

        await run(argv('--since', '2026-11-01', '--json'));

        expect(process.exitCode).toBe(3);
        process.exitCode = undefined;
        expect(target.ids('Contact')).toEqual([]);
        expect(target.ids('Account')).toEqual([ACCOUNT]);
        expect(target.row('Account', ACCOUNT)?.LastModifiedById).toBe(USER);
        const answer = JSON.parse(stdout) as { objects: CleanupObject[] };
        expect(answer).toMatchObject({ found: 4, deleted: 3, failed: 1 });
        expect(
          answer.objects.find(({ objectApiName }) => objectApiName === 'Account'),
        ).toMatchObject({
          deleted: 1,
          failed: 1,
          reasons: [
            expect.stringMatching(/^Someone changed this record in the org after it was read/),
          ],
        });
      });

      it('goes when the user the cleanup runs as dated it so, which nothing tells from its own deletes', async () => {
        const target = editedBy(USER);

        await run(argv('--since', '2026-11-01', '--json'));

        expect(process.exitCode ?? 0).toBe(0);
        process.exitCode = undefined;
        expect([...target.ids('Contact'), ...target.ids('Account')]).toEqual([]);
      });
    });

    describe('a record someone changed as its delete waited to go again', () => {
      const USER = '005000000000001AAA';
      const ACCOUNT = '001000000000001AAA';
      const OTHER_ACCOUNT = '001000000000002AAA';
      const CONTACT = '003000000000001AAA';
      const OTHER_CONTACT = '003000000000002AAA';
      const CHANGED = 'This record was changed in the org before its call could go again';

      /**
       * An org that deletes an account with its contacts, the delete of the
       * first contact answered as one that went again and found it changed.
       */
      function cascading(): TiedTargetOrg {
        const target = tiedTargetOrg(USER);
        const row = (Id: string, more: Record<string, unknown> = {}) => ({
          Id,
          CreatedById: USER,
          CreatedDate: '2026-11-02T09:00:00.000+0000',
          ...more,
        });
        target.shape('Organization', { fields: ['Id', 'IsSandbox', 'OrganizationType'] });
        target.shape('User', { fields: ['Id', 'Username'] });
        target.shape('Account', {
          children: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
        });
        target.shape('Contact', { references: { AccountId: ['Account'] } });
        target.add('Organization', { Id: '00D000000000001AAA', IsSandbox: true });
        target.add('User', { Id: USER, Username: 'user@example.com' });
        target.add('Account', row(ACCOUNT), row(OTHER_ACCOUNT));
        target.add(
          'Contact',
          row(CONTACT, { AccountId: ACCOUNT }),
          row(OTHER_CONTACT, { AccountId: OTHER_ACCOUNT }),
        );
        const { sobject } = target.conn;
        vi.mocked(loadOrg).mockResolvedValue({
          alias: 'TGT',
          username: 'user@example.com',
          instanceUrl: 'https://tgt.example.com',
          accessToken: 'token',
        });
        vi.mocked(makeConn).mockReturnValue({
          ...target.conn,
          sobject: (object: string) => ({
            destroy: async (ids: string[]) => {
              const sent = ids.filter((id) => id !== CONTACT);
              const answers = await sobject(object).destroy(sent);
              const errors = [{ statusCode: 'CHANGED_SINCE_SENT', message: CHANGED }];
              return ids.map((id) =>
                id === CONTACT ? { id, success: false, errors } : answers[sent.indexOf(id)],
              );
            },
          }),
        } as unknown as Connection);
        return target;
      }

      it('keeps the account the contact hangs from, which the next delete would take it with, and exits 3', async () => {
        const target = cascading();
        const before = trail().length;

        await run(argv('--since', '2026-11-01', '--json'));

        expect(process.exitCode).toBe(3);
        process.exitCode = undefined;
        expect(target.ids('Contact')).toEqual([CONTACT]);
        expect(target.ids('Account')).toEqual([ACCOUNT]);
        const answer = JSON.parse(stdout) as { objects: CleanupObject[]; kept?: number };
        expect(answer).toMatchObject({ found: 4, deleted: 2, failed: 1, kept: 1 });
        expect(answer.objects.filter((object) => object.found > 0)).toEqual([
          {
            objectApiName: 'Contact',
            found: 2,
            deleted: 1,
            failed: 1,
            reasons: [CHANGED],
            refusedRecords: [{ id: CONTACT, code: 'CHANGED_SINCE_SENT', reason: CHANGED }],
          },
          {
            objectApiName: 'Account',
            found: 2,
            deleted: 1,
            failed: 0,
            kept: 1,
            reasons: [
              'Kept: Contact records that stay hang from them, and the org deletes such records along.',
            ],
          },
        ]);
        expect(trail().slice(before)).toMatchObject([{ outcome: 'partial' }]);
      });

      it('says so per object and at the end', async () => {
        cascading();

        await run(argv('--since', '2026-11-01'));
        process.exitCode = undefined;

        expect(printed).toContain(`  ${'Account'.padEnd(40)} 2  deleted 1  (1 kept)`);
        expect(printed.at(-1)).toMatch(/deleted 2 record\(s\), 1 refused, 1 kept in /);
      });

      it('deletes nothing more when the org would not say what the contact hangs from, and says why', async () => {
        const target = cascading();
        const { query } = target.conn;
        const made = vi.mocked(makeConn).getMockImplementation()?.({} as never) as Connection;
        vi.mocked(makeConn).mockReturnValue({
          ...made,
          query: (soql: string) =>
            soql.includes(' FROM Contact WHERE Id IN ')
              ? Promise.reject(new Error('QUERY_TIMEOUT'))
              : query(soql),
        } as unknown as Connection);

        await run(argv('--since', '2026-11-01', '--json'));

        expect(process.exitCode).toBe(3);
        process.exitCode = undefined;
        expect(target.ids('Account')).toEqual([ACCOUNT, OTHER_ACCOUNT]);
        const answer = JSON.parse(stdout) as { objects: CleanupObject[] };
        expect(answer.objects.at(-1)).toMatchObject({
          objectApiName: 'Account',
          deleted: 0,
          kept: 2,
          reasons: [expect.stringMatching(/^Kept: the org did not say .*QUERY_TIMEOUT/)],
        });
      });
    });

    it('adds no entry for a cleanup that found nothing to delete', async () => {
      org({ IsSandbox: true }, undefined, []);
      const before = trail().length;

      await run(argv('--objects', 'Case'));

      expect(trail().slice(before)).toEqual([]);
    });

    it('exits 3 when the target refused some deletes, and says per object what it found, deleted and refused with --json', async () => {
      org({ IsSandbox: true }, (ids) =>
        ids.map((id, i) =>
          i === 0
            ? { id, success: true, errors: [] }
            : { id, success: false, errors: [{ message: 'ENTITY_IS_LOCKED: locked' }] },
        ),
      );

      await run(argv('--objects', 'Case', '--json'));

      expect(process.exitCode).toBe(3);
      process.exitCode = undefined;
      expect(JSON.parse(stdout)).toMatchObject({
        tool: 'sandforge-cleanup',
        condition: 'CreatedDate >= TODAY',
        objects: [
          {
            objectApiName: 'Case',
            found: 2,
            deleted: 1,
            failed: 1,
            reasons: ['ENTITY_IS_LOCKED: locked'],
          },
        ],
        found: 2,
        deleted: 1,
        failed: 1,
      });
    });
  });

  describe('of accounts an entitlement keeps there', () => {
    const ACCOUNTS = ['001000000000001AAA', '001000000000002AAA'];
    const ENTITLEMENT = '550000000000001AAA';
    let realLoadOrg: typeof loadOrg;
    let realMakeConn: typeof makeConn;
    let printed: string[];
    let target: MemoryRemovalOrg;

    beforeEach(async () => {
      ({ loadOrg: realLoadOrg, makeConn: realMakeConn } =
        await vi.importActual<typeof import('./sfSession.js')>('./sfSession.js'));
      printed = [];
      vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
        printed.push(...String(line).split('\n'));
      });
      target = new MemoryRemovalOrg({
        Account: [
          {
            childSObject: 'Entitlement',
            field: 'AccountId',
            cascadeDelete: true,
            restrictedDelete: true,
          },
        ],
        Entitlement: [],
      });
      for (const Id of ACCOUNTS) target.add('Account', { Id });
      target.add('Entitlement', { Id: ENTITLEMENT, AccountId: ACCOUNTS[0] });
      // Made an hour before the cleanup reads them: nobody has changed them since.
      const made = new Date(Date.now() - 60 * 60_000).toISOString();
      for (const Id of ACCOUNTS) target.touch('Account', Id, made);
      target.touch('Entitlement', ENTITLEMENT, made);
      const conn = {
        query: async (soql: string) => {
          if (soql.includes(' FROM User ')) return { records: [{ Id: '005000000000001AAA' }] };
          if (soql.includes('FROM Organization')) {
            return { records: [{ Id: '00D000000000001AAA', IsSandbox: true }] };
          }
          const found = /^SELECT Id FROM (\w+) WHERE CreatedDate /.exec(soql)?.[1];
          return found !== undefined
            ? { records: target.all(found).map(({ Id }) => ({ Id })), done: true }
            : target.query(soql);
        },
        queryMore: vi.fn(),
        describe: (name: string) => target.describe(name),
        describeGlobal: () => target.describeGlobal(),
        sobject: (name: string) => ({ destroy: (ids: string[]) => target.destroy(name, ids) }),
      };
      vi.mocked(loadOrg).mockResolvedValue({
        alias: 'TGT',
        username: 'user@example.com',
        instanceUrl: 'https://tgt.example.com',
        accessToken: 'token',
      });
      vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
    });

    afterEach(() => {
      vi.mocked(loadOrg).mockImplementation(realLoadOrg);
      vi.mocked(makeConn).mockImplementation(realMakeConn);
      process.exitCode = undefined;
    });

    it('says on a dry run which the target would refuse, for what and what to do, and exits 3 as the run does', async () => {
      // It counted both accounts as records a real run would delete, exit 0.
      await run(argv('--objects', 'Account', '--dry-run'));

      expect(process.exitCode).toBe(3);
      expect(printed).toContain(
        '      1 of them TGT refuses to delete while other records depend on them: Entitlement (1 record)',
      );
      expect(printed.some((line) => line.includes('delete these first'))).toBe(true);
    });

    it.each([199, 200, 2000, 2001])(
      'exits 3 and says it in its verdict however many records hold back those it found: %i of them',
      async (many) => {
        // From 200 on it exited 0, its verdict without a word of them.
        target = new MemoryRemovalOrg({
          Contact: [{ childSObject: 'Case', field: 'ContactId', restrictedDelete: true }],
        });
        const contacts = Array.from(
          { length: Math.min(many, 200) },
          (_, at) => `003${String(at + 1).padStart(12, '0')}AAA`,
        );
        for (const Id of contacts) target.add('Contact', { Id });
        for (let at = 0; at < many; at++) {
          target.add('Case', {
            Id: `500${String(at + 1).padStart(12, '0')}AAA`,
            ContactId: contacts[at % contacts.length],
          });
        }

        await run(argv('--objects', 'Contact', '--dry-run'));

        expect(process.exitCode).toBe(3);
        expect(printed.join('\n')).toContain(
          `TGT would refuse ${contacts.length} of the Contact records while other records depend on them`,
        );
        expect(printed).toContain(
          `      ${contacts.length} of them TGT refuses to delete while other records depend on them: Case (${many} records)`,
        );
      },
    );

    it('names the refused record by its Id, says what to do, and goes through once the entitlement goes first', async () => {
      await run(argv('--objects', 'Account', '--json'));

      expect(process.exitCode).toBe(3);
      const [account] = (JSON.parse(stdout) as { objects: CleanupObject[] }).objects;
      expect(account).toMatchObject({
        deleted: 1,
        failed: 1,
        refusedRecords: [{ id: ACCOUNTS[0], code: 'DELETE_FAILED' }],
      });
      process.exitCode = undefined;

      await run(argv('--objects', 'Entitlement,Account', '--dry-run'));
      expect(process.exitCode).toBeUndefined();
      await run(argv('--objects', 'Entitlement,Account'));
      expect(process.exitCode).toBeUndefined();
      expect(target.all('Account')).toEqual([]);
    });
  });

  describe('past --max, and a refusal of sf', () => {
    let realLoadOrg: typeof loadOrg;
    let realMakeConn: typeof makeConn;
    let printed: string[];

    beforeEach(async () => {
      ({ loadOrg: realLoadOrg, makeConn: realMakeConn } =
        await vi.importActual<typeof import('./sfSession.js')>('./sfSession.js'));
      printed = [];
      vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
        printed.push(String(line));
      });
    });

    afterEach(() => {
      vi.mocked(loadOrg).mockImplementation(realLoadOrg);
      vi.mocked(makeConn).mockImplementation(realMakeConn);
    });

    /** An org holding `held` cases of the user, answering each query to its LIMIT as Salesforce does. */
    function holding(held: number) {
      const ids = Array.from({ length: held }, (_, i) => `500${String(i).padStart(12, '0')}AAA`);
      const destroyed = vi.fn(async (sent: string[]) =>
        sent.map((id) => ({ id, success: true, errors: [] })),
      );
      const conn = {
        query: vi.fn(async (soql: string) => {
          if (soql.includes(' FROM User ')) return { records: [{ Id: '005000000000001AAA' }] };
          if (soql.includes('FROM Organization')) {
            return { records: [{ Id: '00D000000000001AAA', IsSandbox: true }] };
          }
          const limit = Number(/ LIMIT (\d+)$/.exec(soql)?.[1] ?? held);
          return { records: ids.slice(0, limit).map((Id) => ({ Id })), done: true };
        }),
        queryMore: vi.fn(),
        sobject: () => ({ destroy: destroyed }),
      };
      vi.mocked(loadOrg).mockResolvedValue({
        alias: 'TGT',
        username: 'user@example.com',
        instanceUrl: 'https://tgt.example.com',
        accessToken: 'token',
      });
      vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
      return { destroyed };
    }

    it('deletes --max of them, says the rest is left, and exits 3, where it said nothing and exited 0', async () => {
      const { destroyed } = holding(5);

      await run(argv('--objects', 'Case', '--max', '3', '--json'));

      expect(process.exitCode).toBe(3);
      process.exitCode = undefined;
      expect(destroyed.mock.calls[0]?.[0]).toHaveLength(3);
      expect(JSON.parse(stdout)).toMatchObject({
        objects: [{ objectApiName: 'Case', found: 3, deleted: 3, failed: 0, pastMax: true }],
        pastMax: ['Case'],
      });
    });

    it('says so on a dry run too, and exits 3; a cleanup that found no more than --max exits 0', async () => {
      holding(5);
      await run(argv('--objects', 'Case', '--max', '3', '--dry-run'));
      expect(process.exitCode).toBe(3);
      process.exitCode = undefined;
      expect(printed).toContain(`  ${'Case'.padEnd(40)} 3  [dry-run]`);
      expect(printed).toContain(
        `  ${'Case'.padEnd(40)} more past --max 3 left: run it again, or give a higher --max`,
      );

      holding(3);
      await run(argv('--objects', 'Case', '--max', '3'));
      expect(process.exitCode).toBeUndefined();
    });

    it('says a refusal of sf without FATAL and the frames of a fault, and exits 1', async () => {
      vi.mocked(loadOrg).mockRejectedValue(
        new SfSessionError(
          'TGT',
          'sf does not know TGT: "sf alias list" names the aliases it knows; "sf org login web --alias ' +
            'TGT" adds it, with "--instance-url https://test.salesforce.com" added for a sandbox or a ' +
            'scratch org (in a CI job, "sf org login jwt" or "sf org login sfdx-url").',
        ),
      );

      expect(await run(argv('--objects', 'Case'))).toBe(1);

      expect(stderr).toBe(
        'sf does not know TGT: "sf alias list" names the aliases it knows; "sf org login web --alias ' +
          'TGT" adds it, with "--instance-url https://test.salesforce.com" added for a sandbox or a ' +
          'scratch org (in a CI job, "sf org login jwt" or "sf org login sfdx-url"). Nothing was ' +
          'read from TGT.\n',
      );
    });
  });

  it('refuses --dry-run=true, the way a pipeline writes --dry-run=$DRY_RUN, before the org is loaded', async () => {
    // Dropped without a word, it deleted for real.
    expect(await run(argv('--dry-run=true'))).toBe(2);
    expect(await run(argv('--dryrun'))).toBe(2);
    expect(mockAskSf).not.toHaveBeenCalled();
    expect(stderr).toContain('"--dry-run=true" is not read: --dry-run takes no value');
  });
});

describe('what --since selects', () => {
  it('reads each period from its start, this week as this week', () => {
    expect(sinceClause('today')).toBe('TODAY');
    expect(sinceClause('YESTERDAY')).toBe('YESTERDAY');
    expect(sinceClause('this_week')).toBe('THIS_WEEK');
    expect(sinceClause('last_week')).toBe('LAST_WEEK');
    expect(sinceClause('last_n_days:7')).toBe('LAST_N_DAYS:7');
    expect(sinceClause('2026-10-01')).toBe('2026-10-01T00:00:00Z');
  });

  it('refuses a day the calendar has not, and anything that is not a period it names', () => {
    for (const since of ['2026-02-30', '2026-13-01', 'last_n_days:1.5', 'TODAY OR Id != null']) {
      expect(() => sinceClause(since)).toThrow(/Invalid --since/);
    }
  });

  it('builds the query on CreatedDate from that start', () => {
    expect(cleanupSoql('Case', 'THIS_WEEK', '005000000000001AAA', 50)).toBe(
      "SELECT Id FROM Case WHERE CreatedDate >= THIS_WEEK AND CreatedById = '005000000000001AAA' LIMIT 50",
    );
  });

  it('exits 3 on a record kept for one that stays under it', () => {
    const kept = { objectApiName: 'Account', found: 1, deleted: 0, failed: 0, kept: 1 };
    expect(cleanupExitCode([kept])).toBe(3);
  });

  it('exits 3 on an activated order, which the target refuses to delete', () => {
    const activated = { objectApiName: 'Order', found: 2, deleted: 0, failed: 0, activated: 1 };
    expect(cleanupExitCode([activated])).toBe(3);
  });

  it('ends on the worst of its objects: one not read, then deletes refused', () => {
    const done = { objectApiName: 'Case', found: 1, deleted: 1, failed: 0 };
    expect(cleanupExitCode([done])).toBe(0);
    expect(cleanupExitCode([done, { ...done, failed: 1 }])).toBe(3);
    expect(
      cleanupExitCode([
        { ...done, failed: 1 },
        { ...done, error: 'boom' },
      ]),
    ).toBe(1);
  });
});
