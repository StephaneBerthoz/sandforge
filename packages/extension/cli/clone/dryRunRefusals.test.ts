import { describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import {
  filesDryRunRefusals,
  notRolledBackJson,
  typeCloneTarget,
  typeDryRunCloneTarget,
} from './dryRunRefusals.js';
import { RehearsalNotRolledBackError } from '../../src/modules/forge/rehearsal/rehearse.js';
import { productionRefusal } from './remove.js';
import { failureAnswer } from '../jsonFailure.js';
import { refusalOfDryRun, refusalOfSummary } from '../runRefused.js';
import { untypedTargetRefusal } from '../targetKind.js';
import {
  bytesOf,
  filesRunError,
  lookupFailure,
  plannedFilesReport,
  storageShortfall,
  type FileSelection,
  type FileToCopy,
} from '../../src/modules/forge/stages/FileCopier.js';

/** An org whose Organization record says `row`, its edition `edition`. */
function orgSaying(row: { IsSandbox?: boolean } | undefined, edition?: string): Connection {
  return {
    query: async (soql: string) => {
      if (soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1') {
        return { records: row === undefined ? [] : [{ Id: '00D000000000001AAA', ...row }] };
      }
      if (soql === 'SELECT OrganizationType FROM Organization LIMIT 1') {
        return { records: [edition === undefined ? {} : { OrganizationType: edition }] };
      }
      throw new Error(`unexpected query: ${soql}`);
    },
  } as unknown as Connection;
}

/** What `typeOrg` throws of an org that gives no Organization record. */
const NO_RECORD = 'The org gave no Organization record: whether it is a sandbox cannot be told.';

/** What a clone is refused with, as Seed and Sync say it of their own targets. */
const CLONE_WRITES = { tool: 'sandforge clone', action: 'write', readOnly: '--dry-run' } as const;

/** The words a clone is refused in, on TGT, an org that gives no Organization record. */
const UNTOLD =
  `TGT did not say what org it is (${NO_RECORD}), and sandforge clone writes to no org it ` +
  'cannot tell from a production one. Nothing was written.';

/** Thrown in place of `process.exit`, as the process ends where it is called. */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/**
 * Run `act` to its end or to its exit: the code it exited with, what it said
 * on stderr, and what it gave when it did not exit.
 */
async function exitOf<T>(
  act: () => Promise<T>,
): Promise<{ code: number | undefined; stderr: string[]; value?: T }> {
  const stderr: string[] = [];
  const exit = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
    throw new Exited(typeof code === 'number' ? code : undefined);
  });
  const write = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    stderr.push(String(chunk));
    return true;
  });
  try {
    return { code: undefined, stderr, value: await act() };
  } catch (err: unknown) {
    if (err instanceof Exited) return { code: err.code, stderr };
    throw err;
  } finally {
    exit.mockRestore();
    write.mockRestore();
  }
}

describe('typeDryRunCloneTarget', () => {
  it('reads a sandbox as one, and says nothing a real run would be refused for', async () => {
    const said: string[] = [];

    const typed = await typeDryRunCloneTarget(orgSaying({ IsSandbox: true }), 'TGT', (line) =>
      said.push(line),
    );

    expect(typed).toEqual({ org: { id: '00D000000000001AAA', sandbox: true } });
    expect(said).toEqual([]);
  });

  it('lets a Developer Edition through, as the real run does', async () => {
    const said: string[] = [];

    const typed = await typeDryRunCloneTarget(
      orgSaying({ IsSandbox: false }, 'Developer Edition'),
      'TGT',
      (line) => said.push(line),
    );

    expect(typed.production).toBeUndefined();
    expect(said).toEqual([]);
  });

  it('names the refusal a real run meets on a production org, in the real run’s words and under its code', async () => {
    const said: string[] = [];

    const typed = await typeDryRunCloneTarget(
      orgSaying({ IsSandbox: false }, 'Enterprise Edition'),
      'TGT',
      (line) => said.push(line),
    );

    const words = productionRefusal('TGT', typed.org, 'clone');
    expect(words).toBe(
      'TGT is a production org (its Organization record says IsSandbox false, edition ' +
        'Enterprise Edition): sandforge clone writes to sandboxes and Developer Edition orgs ' +
        'only. Nothing was written; --dry-run, which only reads, runs against it.',
    );
    expect(typed.production).toEqual({ code: 'PRODUCTION_TARGET', message: words });
    expect(said).toEqual([`  a real run would be refused (PRODUCTION_TARGET): ${words}`]);
  });

  it('takes an org that says no edition for a production org, as the real run does', async () => {
    const typed = await typeDryRunCloneTarget(orgSaying({ IsSandbox: false }), 'TGT', () => {});

    expect(typed.production?.message).toContain('IsSandbox false, and no edition');
  });

  it('ends on what the real run ends on when the target will not say what it is', async () => {
    const said: string[] = [];

    const ended = await exitOf(() =>
      typeDryRunCloneTarget(orgSaying(undefined), 'TGT', (line) => said.push(line)),
    );

    expect(ended).toEqual({ code: 1, stderr: [`refused (ORG_UNTYPED): ${UNTOLD}\n`] });
    expect(said).toEqual([]);
  });
});

describe('typeCloneTarget', () => {
  it('refuses an org it cannot type on its line, under ORG_UNTYPED, exit 1, in the words Seed and Sync say', async () => {
    const ended = await exitOf(() => typeCloneTarget(orgSaying(undefined), 'TGT'));

    // It went on out of the clone's main, which said "FATAL:" and the stack.
    expect(ended).toEqual({ code: 1, stderr: [`refused (ORG_UNTYPED): ${UNTOLD}\n`] });
    expect(UNTOLD).toBe(untypedTargetRefusal('TGT', new Error(NO_RECORD), CLONE_WRITES));
    // The answer the run exits with under --json reads its code on that line.
    expect(
      failureAnswer({ tool: 'sandforge-clone', exitCode: 1, stderr: ended.stderr.join('') })
        .refused,
    ).toEqual({ code: 'ORG_UNTYPED', message: UNTOLD });
  });

  it.each([
    ['a dry run', true],
    ['a run', false],
  ])(
    'answers %s under --json as a run refused before its first read, its orgs named',
    async (_, dryRun) => {
      const stdout: string[] = [];
      const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
        stdout.push(String(chunk));
        return true;
      });
      const asked = { json: true, source: 'SRC', dryRun, elapsedMs: () => 12 };
      try {
        const ended = await exitOf<unknown>(() =>
          dryRun
            ? typeDryRunCloneTarget(orgSaying(undefined), 'TGT', () => {}, asked)
            : typeCloneTarget(orgSaying(undefined), 'TGT', asked),
        );
        expect(ended.code).toBe(1);
        // Asked for no JSON, stdout is left as it was.
        await exitOf(() => typeCloneTarget(orgSaying(undefined), 'TGT', { ...asked, json: false }));
      } finally {
        write.mockRestore();
      }

      expect(stdout).toHaveLength(1);
      const answer: unknown = JSON.parse(stdout.join(''));
      expect(answer).toEqual({
        tool: 'sandforge-clone',
        source: 'SRC',
        target: 'TGT',
        dryRun,
        exitCode: 1,
        refused: { code: 'ORG_UNTYPED', message: UNTOLD },
        elapsedMs: 12,
      });
      // Read back as Seed's and Sync's refused summaries are.
      const read = dryRun ? refusalOfDryRun : refusalOfSummary;
      expect(read(answer, 'sandforge-clone')?.code).toBe('ORG_UNTYPED');
    },
  );

  it('says what lifts the refusal: a session signed in again, an org that answers, the right to read the record', async () => {
    const refusedBy = async (err: Error) =>
      exitOf(() =>
        typeCloneTarget(
          {
            query: async () => {
              throw err;
            },
          } as unknown as Connection,
          'TGT',
        ),
      );
    const session = Object.assign(new Error('Session expired or invalid'), {
      errorCode: 'INVALID_SESSION_ID',
    });
    const network = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), {
      code: 'ECONNREFUSED',
    });
    const access = new Error('INSUFFICIENT_ACCESS: the user cannot read Organization');

    for (const err of [session, network, access]) {
      const ended = await refusedBy(err);
      expect(ended.code).toBe(1);
      expect(ended.stderr).toEqual([
        `refused (ORG_UNTYPED): ${untypedTargetRefusal('TGT', err, CLONE_WRITES)}\n`,
      ]);
    }
    expect((await refusedBy(session)).stderr[0]).toContain('"sf org login web --alias TGT"');
    expect((await refusedBy(network)).stderr[0]).toContain(
      'Run the command again once it answers.',
    );
    expect((await refusedBy(access)).stderr[0]).toContain('View Setup and Configuration');
  });

  it('says a reason of several lines on one line, which the answer of its exit reads under ORG_UNTYPED', async () => {
    // What jsforce says of an org that answers a page of HTML: deleted,
    // refreshed or under maintenance (`HttpApi`, `http-api.js`).
    const html = Object.assign(
      new Error(
        'HTTP response contains html content.\nCheck that the org exists and can be reached.\n\n' +
          'HTTP status code: 404.\nREST API Status Codes and Error Responses:\n' +
          'https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/errorcodes.htm' +
          '\n\nSee `error.data` for the full html response.',
      ),
      { errorCode: 'ERROR_HTTP_404' },
    );
    const ended = await exitOf(() =>
      typeCloneTarget(
        {
          query: async () => {
            throw html;
          },
        } as unknown as Connection,
        'TGT',
      ),
    );
    const message =
      'TGT did not say what org it is (HTTP response contains html content. Check that the org ' +
      'exists and can be reached. HTTP status code: 404. REST API Status Codes and Error ' +
      'Responses: https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/' +
      'errorcodes.htm See `error.data` for the full html response.), and sandforge clone ' +
      'writes to no org it cannot tell from a production one. Nothing was written.';

    expect(ended).toEqual({ code: 1, stderr: [`refused (ORG_UNTYPED): ${message}\n`] });
    // Read on eight lines, the last one taken for the reason, it was FAILED.
    // The line alone says it: no refusal noted is read.
    expect(
      failureAnswer({ tool: 'sandforge-clone', exitCode: 1, stderr: ended.stderr.join('') }, [])
        .refused,
    ).toEqual({ code: 'ORG_UNTYPED', message });
  });

  it('gives the org as typeOrg types it, and says nothing', async () => {
    const ended = await exitOf(() => typeCloneTarget(orgSaying({ IsSandbox: true }), 'TGT'));

    expect(ended).toEqual({
      code: undefined,
      stderr: [],
      value: { id: '00D000000000001AAA', sandbox: true },
    });
  });
});

/** A file of `bytes` under `objectApiName`, hung on one account. */
function fileOf(objectApiName: 'ContentDocument' | 'Attachment', bytes: number): FileToCopy {
  return {
    objectApiName,
    sourceId: objectApiName === 'Attachment' ? '00P000000000001AAA' : '069000000000001AAA',
    body:
      objectApiName === 'Attachment'
        ? { objectApiName: 'Attachment', id: '00P000000000001AAA' }
        : { objectApiName: 'ContentVersion', id: '068000000000001AAA' },
    name: 'spec.pdf',
    bytes,
    hosts: [],
    fields: {},
  };
}

/** Three files over two objects: 1 000, 2 000 and 500 bytes. */
const SELECTION: FileSelection = {
  files: [
    fileOf('ContentDocument', 1_000),
    fileOf('ContentDocument', 2_000),
    fileOf('Attachment', 500),
  ],
  leftOut: [],
  errors: [],
};

describe('filesDryRunRefusals', () => {
  it('weighs the files as the real run weighs them, to the byte', () => {
    // The report the dry run's result carries, made as the executor makes it.
    const needed = bytesOf(SELECTION.files);
    const fits = plannedFilesReport(SELECTION, 10_000, needed);
    const short = plannedFilesReport(SELECTION, 10_000, needed - 1);

    expect(filesDryRunRefusals({ files: fits, errors: [] }, () => {})).toEqual([]);
    expect(filesDryRunRefusals({ files: short, errors: [] }, () => {})).toEqual([
      {
        code: 'FILE_STORAGE_EXCEEDED',
        message: `${storageShortfall(needed, needed - 1)} Nothing was written.`,
      },
    ]);
  });

  it('says each refusal on its line, its code named', () => {
    const said: string[] = [];

    const [refusal] = filesDryRunRefusals(
      { files: plannedFilesReport(SELECTION, 10_000, 0), errors: [] },
      (line) => said.push(line),
    );

    expect(said).toEqual([
      `  a real run would be refused (FILE_STORAGE_EXCEEDED): ${refusal!.message}`,
    ]);
  });

  it('names files it could not all look up in the source, in the words the real run stops on', () => {
    const unread: FileSelection = {
      files: [],
      leftOut: [],
      errors: [
        {
          objectApiName: 'ContentDocument',
          stage: 'query',
          failedCount: 0,
          attemptedCount: 0,
          samples: [
            { recordSummary: '(links of the records in scope)', messages: ['QUERY_TIMEOUT'] },
          ],
        },
      ],
    };
    const files = { ...plannedFilesReport(unread, 10_000), lookupFailure: lookupFailure(unread)! };

    expect(filesDryRunRefusals({ files, errors: unread.errors }, () => {})).toEqual([
      { code: 'FILES_UNREAD', message: `${lookupFailure(unread)} Nothing was written.` },
    ]);
  });

  it('names a file storage it could not read, with the reason the run gave', () => {
    const reason =
      'The file storage the target has left could not be read (socket hang up), so the files ' +
      'could not be checked against it.';

    expect(
      filesDryRunRefusals(
        { files: plannedFilesReport(SELECTION, 10_000), errors: [filesRunError(reason)] },
        () => {},
      ),
    ).toEqual([{ code: 'FILE_STORAGE_UNREAD', message: `${reason} Nothing was written.` }]);
  });

  it('names nothing of a run that copies no file, or of one with no file to copy', () => {
    const none = { files: [], leftOut: [], errors: [] };

    expect(filesDryRunRefusals({ errors: [] }, () => {})).toEqual([]);
    expect(
      filesDryRunRefusals({ files: plannedFilesReport(none, 10_000), errors: [] }, () => {}),
    ).toEqual([]);
  });
});

describe('notRolledBackJson', () => {
  it('answers the records a committed call left by their ids, under the rehearsal, its code under error', () => {
    const err = new RehearsalNotRolledBackError(
      ['001000000000001AAA', '003000000000002AAA'],
      [
        { objectApiName: 'Account', created: 1 },
        { objectApiName: 'Contact', created: 1 },
      ],
    );

    const answer = JSON.parse(
      notRolledBackJson({ tool: 'sandforge-clone', action: 'rehearse', target: 'TGT' }, err, 12),
    ) as Record<string, unknown>;

    expect(answer).toEqual({
      tool: 'sandforge-clone',
      action: 'rehearse',
      target: 'TGT',
      rehearsal: {
        notRolledBack: {
          ids: ['001000000000001AAA', '003000000000002AAA'],
          objects: [
            { objectApiName: 'Account', created: 1 },
            { objectApiName: 'Contact', created: 1 },
          ],
        },
      },
      error: 'REHEARSAL_NOT_ROLLED_BACK',
      elapsedMs: 12,
    });
  });
});
