import { describe, expect, it } from 'vitest';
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

    await expect(
      typeDryRunCloneTarget(orgSaying(undefined), 'TGT', (line) => said.push(line)),
    ).rejects.toThrow(
      'The org gave no Organization record: whether it is a sandbox cannot be told.',
    );
    expect(said).toEqual([]);
  });
});

describe('typeCloneTarget', () => {
  it('notes an org it cannot type under ORG_UNTYPED, for the answer the run exits with to say it', async () => {
    const thrown = await typeCloneTarget(orgSaying(undefined)).catch((err: unknown) => err);

    // As the clone's last lines say an error thrown out of its main.
    const said = `FATAL: ${(thrown as Error).stack ?? String(thrown)}\n`;
    expect(failureAnswer({ tool: 'sandforge-clone', exitCode: 1, stderr: said }).refused).toEqual({
      code: 'ORG_UNTYPED',
      message: 'The org gave no Organization record: whether it is a sandbox cannot be told.',
    });
  });

  it('gives the org as typeOrg types it', async () => {
    expect(await typeCloneTarget(orgSaying({ IsSandbox: true }))).toEqual({
      id: '00D000000000001AAA',
      sandbox: true,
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
