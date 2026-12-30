import { createHash } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import type { ForgeFilesReport } from '@sandforge/shared';
import {
  fileRequestsOf,
  countedFileRequests,
  copiedByTheRunRetried,
  copyFiles,
  fileFingerprint,
  lookupFailure,
  plannedFilesReport,
  selectFiles,
  storageShortfall,
  remainingStorageBytes,
  takeUpFilesCopiedBefore,
  type FileCopyDeps,
  type FileToCopy,
} from './FileCopier.js';
import { IdRemapper } from '../IdRemapper.js';
import type { ExecutionObjectError, InsertResult } from '../ForgeExecutor.js';
import { insertCallsIn } from '../insertCallJournal.js';
import { ForgeRunStore, memoryRunFile } from '../ForgeRunStore.js';
import { callsInFlight, reconcileInFlight } from '../ForgeInFlight.js';
import { clockLine } from '../journalClock.js';
import { selectRows, type FakeRow } from '../../../test/fakeSoql.js';

const MB = 1_048_576;

/** A fake source id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const CASE_1 = id('500', 1);
const CASE_2 = id('500', 2);
const OUTSIDE = id('500', 9);
const LIBRARY = id('058', 1);
const DOC_A = id('069', 1);
const DOC_B = id('069', 2);
const DOC_OUTSIDE = id('069', 9);

/** The source's files: two documents on the cases, one outside, and an attachment. */
function sourceFiles(): Record<string, FakeRow[]> {
  return {
    ContentDocumentLink: [
      { ContentDocumentId: DOC_A, LinkedEntityId: CASE_2, ShareType: 'V', Visibility: 'AllUsers' },
      {
        ContentDocumentId: DOC_A,
        LinkedEntityId: CASE_1,
        ShareType: 'I',
        Visibility: 'InternalUsers',
      },
      { ContentDocumentId: DOC_A, LinkedEntityId: LIBRARY, ShareType: 'I', Visibility: 'AllUsers' },
      { ContentDocumentId: DOC_B, LinkedEntityId: CASE_1, ShareType: 'V', Visibility: 'AllUsers' },
      {
        ContentDocumentId: DOC_OUTSIDE,
        LinkedEntityId: OUTSIDE,
        ShareType: 'V',
        Visibility: 'AllUsers',
      },
    ],
    ContentVersion: [
      {
        Id: id('068', 1),
        ContentDocumentId: DOC_A,
        IsLatest: false,
        Title: 'Report (draft)',
        PathOnClient: 'report.pdf',
        ContentSize: '3',
        ContentLocation: 'S',
        SharingPrivacy: 'N',
      },
      {
        Id: id('068', 2),
        ContentDocumentId: DOC_A,
        IsLatest: true,
        Title: 'Report',
        PathOnClient: 'report.pdf',
        ContentSize: '4',
        ContentLocation: 'S',
        SharingPrivacy: 'P',
      },
      {
        Id: id('068', 3),
        ContentDocumentId: DOC_B,
        IsLatest: true,
        Title: 'Scan',
        PathOnClient: 'scan.png',
        ContentSize: '5',
        ContentLocation: 'S',
        SharingPrivacy: 'N',
      },
      {
        Id: id('068', 9),
        ContentDocumentId: DOC_OUTSIDE,
        IsLatest: true,
        Title: 'Elsewhere',
        PathOnClient: 'elsewhere.txt',
        ContentSize: '6',
        ContentLocation: 'S',
        SharingPrivacy: 'N',
      },
    ],
    Attachment: [
      {
        Id: id('00P', 1),
        ParentId: CASE_2,
        Name: 'note.txt',
        ContentType: 'text/plain',
        BodyLength: '3',
        IsPrivate: true,
      },
    ],
  };
}

/** Rows as the API answers them: sizes are numbers there. */
function asAnswered(rows: FakeRow[]): Record<string, unknown>[] {
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([k, v]) =>
        k === 'ContentSize' || k === 'BodyLength' ? [k, Number(v)] : [k, v],
      ),
    ),
  );
}

/** The source as `queryRecords` reads it. */
function readerOf(tables: Record<string, FakeRow[]>) {
  return vi.fn(async (_orgId: string, soql: string) => asAnswered(selectRows(tables, soql)));
}

const SCOPE = new Map([['Case', [CASE_1, CASE_2]]]);

describe('selectFiles', () => {
  it('takes the latest version of each document linked to a record in scope, and the attachments under them', async () => {
    const selection = await selectFiles({
      scope: SCOPE,
      sourceOrgId: 'src',
      maxFileBytes: MB,
      queryRecords: readerOf(sourceFiles()),
    });

    expect(selection.files.map((f) => [f.objectApiName, f.sourceId, f.body.id, f.bytes])).toEqual([
      ['ContentDocument', DOC_A, id('068', 2), 4],
      ['ContentDocument', DOC_B, id('068', 3), 5],
      ['Attachment', id('00P', 1), id('00P', 1), 3],
    ]);
    expect(selection.leftOut).toEqual([]);
    expect(selection.errors).toEqual([]);
  });

  it('leaves out a file linked only to records outside the scope, and the library a file sits in', async () => {
    const selection = await selectFiles({
      scope: SCOPE,
      sourceOrgId: 'src',
      maxFileBytes: MB,
      queryRecords: readerOf(sourceFiles()),
    });

    expect(selection.files.some((f) => f.sourceId === DOC_OUTSIDE)).toBe(false);
    const report = selection.files.find((f) => f.sourceId === DOC_A);
    // Hung on the two cases, in the order the run read them, never on the library.
    expect(report?.hosts).toEqual([
      { id: CASE_1, shareType: 'I', visibility: 'InternalUsers' },
      { id: CASE_2, shareType: 'V', visibility: 'AllUsers' },
    ]);
  });

  it('writes a file private to its owner as private, and names it as the source does', async () => {
    const selection = await selectFiles({
      scope: SCOPE,
      sourceOrgId: 'src',
      maxFileBytes: MB,
      queryRecords: readerOf(sourceFiles()),
    });

    expect(selection.files.map((f) => f.fields)).toEqual([
      { Title: 'Report', PathOnClient: 'report.pdf', SharingPrivacy: 'P' },
      { Title: 'Scan', PathOnClient: 'scan.png' },
      { Name: 'note.txt', ContentType: 'text/plain', IsPrivate: true },
    ]);
  });

  it('leaves out and lists a file over the cap and one kept outside Salesforce, never cutting one', async () => {
    const tables = sourceFiles();
    tables.ContentVersion[2] = { ...tables.ContentVersion[2], ContentSize: String(2 * MB) };
    tables.ContentVersion[1] = { ...tables.ContentVersion[1], ContentLocation: 'E' };

    const selection = await selectFiles({
      scope: SCOPE,
      sourceOrgId: 'src',
      maxFileBytes: MB,
      queryRecords: readerOf(tables),
    });

    expect(selection.files.map((f) => f.sourceId)).toEqual([id('00P', 1)]);
    expect(selection.leftOut).toEqual([
      {
        objectApiName: 'ContentDocument',
        sourceId: DOC_A,
        name: 'Report',
        bytes: 4,
        reason: 'external',
      },
      {
        objectApiName: 'ContentDocument',
        sourceId: DOC_B,
        name: 'Scan',
        bytes: 2 * MB,
        reason: 'too-large',
      },
    ]);
  });

  it('reads nothing when the run read no record', async () => {
    const queryRecords = readerOf(sourceFiles());

    const selection = await selectFiles({
      scope: new Map(),
      sourceOrgId: 'src',
      maxFileBytes: MB,
      queryRecords,
    });

    expect(selection.files).toEqual([]);
    expect(queryRecords).not.toHaveBeenCalled();
  });

  it('reports a read the source refused, beside what the other reads found', async () => {
    const tables = sourceFiles();
    const queryRecords = vi.fn(async (_orgId: string, soql: string) => {
      if (soql.includes('FROM Attachment')) throw new Error('INVALID_TYPE: sObject type');
      return asAnswered(selectRows(tables, soql));
    });

    const selection = await selectFiles({
      scope: SCOPE,
      sourceOrgId: 'src',
      maxFileBytes: MB,
      queryRecords,
    });

    expect(selection.files.map((f) => f.objectApiName)).toEqual([
      'ContentDocument',
      'ContentDocument',
    ]);
    expect(selection.errors).toEqual([
      expect.objectContaining({
        objectApiName: 'Attachment',
        stage: 'query',
        samples: [expect.objectContaining({ messages: ['INVALID_TYPE: sObject type'] })],
      }),
    ]);
  });
});

describe('lookupFailure', () => {
  it('says nothing when every lookup answered', async () => {
    const selection = await selectFiles({
      scope: SCOPE,
      sourceOrgId: 'src',
      maxFileBytes: MB,
      queryRecords: readerOf(sourceFiles()),
    });

    expect(lookupFailure(selection)).toBeNull();
  });

  it('says what each lookup that failed answered', async () => {
    const queryRecords = vi.fn(async (_orgId: string, soql: string) => {
      if (soql.includes('FROM Attachment')) throw new Error('INVALID_TYPE: sObject type');
      throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
    });

    const selection = await selectFiles({
      scope: SCOPE,
      sourceOrgId: 'src',
      maxFileBytes: MB,
      queryRecords,
    });

    expect(lookupFailure(selection)).toBe(
      'The files of the records to clone could not all be looked up in the source ' +
        '(QUERY_TIMEOUT: Your query request was running for too long.; ' +
        'INVALID_TYPE: sObject type). Run it again, or leave the files out.',
    );
  });

  it('says an answer two lookups gave once', async () => {
    const tables = sourceFiles();
    const queryRecords = vi.fn(async (_orgId: string, soql: string) => {
      if (soql.includes('FROM ContentDocumentLink')) return asAnswered(selectRows(tables, soql));
      throw new Error('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.');
    });

    const selection = await selectFiles({
      scope: SCOPE,
      sourceOrgId: 'src',
      maxFileBytes: MB,
      queryRecords,
    });

    expect(selection.errors).toHaveLength(2);
    expect(lookupFailure(selection)).toBe(
      'The files of the records to clone could not all be looked up in the source ' +
        '(REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.). ' +
        'Run it again, or leave the files out.',
    );
  });
});

describe('storageShortfall', () => {
  it('lets files through that fit in what the target has left', () => {
    expect(storageShortfall(10 * MB, 10 * MB)).toBeNull();
  });

  it('says what the files take and what the target has left when they do not fit', () => {
    expect(storageShortfall(12 * MB, 10 * MB)).toBe(
      'The files to copy take 12 MB and the target has 10 MB of file storage left. ' +
        'Lower the largest file copied, or leave the files out.',
    );
  });

  it('reads the storage left in MB, as /limits gives it', async () => {
    await expect(
      remainingStorageBytes({ remainingFileStorageMB: async () => 3 }, 'tgt'),
    ).resolves.toBe(3 * MB);
    await expect(
      remainingStorageBytes({ remainingFileStorageMB: async () => Number.NaN }, 'tgt'),
    ).rejects.toThrow('did not say how much file storage');
  });
});

describe('copyFiles', () => {
  /** A file's content as the source holds it: `bytes` letters, base64-encoded. */
  const contentOf = (bytes: number): string => Buffer.from('x'.repeat(bytes)).toString('base64');

  function file(overrides: Partial<FileToCopy> = {}): FileToCopy {
    return {
      objectApiName: 'ContentDocument',
      sourceId: DOC_A,
      body: { objectApiName: 'ContentVersion', id: id('068', 2) },
      name: 'Report',
      bytes: 4,
      hosts: [
        { id: CASE_1, shareType: 'I', visibility: 'InternalUsers' },
        { id: CASE_2, shareType: 'V', visibility: 'AllUsers' },
      ],
      fields: { Title: 'Report', PathOnClient: 'report.pdf' },
      ...overrides,
    };
  }

  /** The target: every file written is a new version of a new document. */
  function targetDeps(overrides: Partial<FileCopyDeps> = {}) {
    let written = 0;
    const deps = {
      queryRecords: vi.fn(async (_orgId: string, soql: string) => {
        const versionId = /Id = '(\w+)'/.exec(soql)?.[1] ?? '';
        return [{ ContentDocumentId: `069NEW${versionId.slice(-3)}` }];
      }),
      readFileBody: vi.fn(async (_orgId: string, _object: string, _id: string) => contentOf(4)),
      insertFile: vi.fn(async (): Promise<InsertResult> => ({
        id: `068NEW${String(++written).padStart(3, '0')}`,
        success: true,
        errors: [],
      })),
      insertRecords: vi.fn(async (_orgId: string, _object: string, records: unknown[]) =>
        records.map((_, i) => ({ id: `06ANEW${i}`, success: true, errors: [] })),
      ),
      remainingFileStorageMB: vi.fn(async () => 100),
      ...overrides,
    };
    return deps;
  }

  function emptyReport(): ForgeFilesReport {
    return plannedFilesReport({ files: [file()], leftOut: [], errors: [] }, MB);
  }

  /** The two cases created by the run. */
  function createdCases(): IdRemapper {
    const remapper = new IdRemapper();
    remapper.add(CASE_1, '500NEW1', 'Case');
    remapper.add(CASE_2, '500NEW2', 'Case');
    return remapper;
  }

  async function run(
    files: FileToCopy[],
    deps: ReturnType<typeof targetDeps>,
    remapper = createdCases(),
    report = emptyReport(),
    errors: ExecutionObjectError[] = [],
    refusedAccess?: Map<string, string>,
  ) {
    const failures = await copyFiles({
      files,
      sourceOrgId: 'src',
      targetOrgId: 'tgt',
      remapper,
      deps,
      report,
      errors,
      waitIfPaused: async () => undefined,
      onProgress: () => undefined,
      ...(refusedAccess ? { refusedAccess } : {}),
    });
    return { failures, remapper, report, errors };
  }

  it('keeps the version the target created before it asks for its document, and keeps it when the document cannot be read back', async () => {
    const asked: string[] = [];
    const remapper = createdCases();
    const deps = targetDeps({
      queryRecords: vi.fn(async () => {
        asked.push(`version kept as ${String(remapper.get(DOC_A))}`);
        throw new Error('The target did not answer.');
      }),
    });

    const { errors } = await run([file()], deps, remapper);

    expect(asked).toEqual(['version kept as 068NEW001']);
    expect(remapper.createdByObject()).toEqual(
      expect.arrayContaining([{ objectApiName: 'ContentVersion', sourceIds: [DOC_A] }]),
    );
    expect(errors[0]?.samples[0]?.messages[0]).toContain(
      'the run keeps the version, which a removal of the run deletes with its document',
    );
  });

  it('publishes a file on the record the run created and links it to the other records in scope', async () => {
    const deps = targetDeps();

    const { report } = await run([file()], deps);

    expect(deps.readFileBody).toHaveBeenCalledWith('src', 'ContentVersion', id('068', 2));
    expect(deps.insertFile).toHaveBeenCalledWith('tgt', 'ContentVersion', {
      Title: 'Report',
      PathOnClient: 'report.pdf',
      VersionData: contentOf(4),
      FirstPublishLocationId: '500NEW1',
    });
    expect(deps.insertRecords).toHaveBeenCalledWith('tgt', 'ContentDocumentLink', [
      {
        ContentDocumentId: '069NEW001',
        LinkedEntityId: '500NEW2',
        ShareType: 'V',
        Visibility: 'AllUsers',
      },
    ]);
    expect(report.objects).toEqual([
      { objectApiName: 'ContentDocument', planned: 1, plannedBytes: 4, copied: 1, failed: 0 },
    ]);
    expect(report.links).toBe(1);
  });

  it('links a file on more records than one call takes in as many calls as it needs, those of the others lost with one', async () => {
    const remapper = new IdRemapper();
    const hosts = Array.from({ length: 402 }, (_, i) => id('500', i + 1));
    for (const host of hosts) remapper.add(host, `NEW${host}`, 'Case');
    const sizes: number[] = [];
    const deps = targetDeps({
      insertRecords: vi.fn(async (_orgId: string, _object: string, links: unknown[]) => {
        sizes.push(links.length);
        // As the org answers a call of more, and as a call that failed throws.
        if (links.length > 200 || sizes.length === 2) throw new Error('EXCEEDED_ID_LIMIT');
        return links.map((_, i) => ({ id: `06ANEW${i}`, success: true, errors: [] }));
      }),
    });

    const { report, errors } = await run(
      [file({ hosts: hosts.map((host) => ({ id: host })) })],
      deps,
      remapper,
    );

    // Published on the first, linked to the 401 others.
    expect(sizes).toEqual([200, 200, 1]);
    expect(report.links).toBe(201);
    expect(errors[0]).toMatchObject({ objectApiName: 'ContentDocumentLink', failedCount: 200 });
  });

  describe('how a file is shared on the record it is published on', () => {
    /** The link the target made on its own, showing the file to `visibility`. */
    const publishedAs = (visibility: string, shareType: string) =>
      vi.fn(async (_orgId: string, soql: string) =>
        soql.includes('FROM ContentDocumentLink')
          ? [{ Id: '06ATGT1', ShareType: shareType, Visibility: visibility }]
          : [{ ContentDocumentId: '069NEW001' }],
      );

    it('is set to what the source says, where the target chose otherwise', async () => {
      const updateRecords = vi.fn(async () => [{ id: '06ATGT1', success: true, errors: [] }]);
      const deps = targetDeps({ queryRecords: publishedAs('AllUsers', 'V'), updateRecords });

      const { failures, errors } = await run([file()], deps);

      expect(deps.queryRecords).toHaveBeenLastCalledWith(
        'tgt',
        'SELECT Id, ShareType, Visibility FROM ContentDocumentLink ' +
          "WHERE ContentDocumentId = '069NEW001' AND LinkedEntityId = '500NEW1'",
      );
      expect(updateRecords.mock.calls).toEqual([
        ['tgt', 'ContentDocumentLink', [{ Id: '06ATGT1', Visibility: 'InternalUsers' }]],
        ['tgt', 'ContentDocumentLink', [{ Id: '06ATGT1', ShareType: 'I' }]],
      ]);
      expect(failures).toBe(0);
      expect(errors).toEqual([]);
    });

    it('is asked once of a run that copies its files in two calls, when the target refuses it for the kind of record', async () => {
      const updateRecords = vi.fn(async () => [
        { id: '', success: false, errors: ['The sharing type cannot be updated for this link'] },
      ]);
      const ofTheRun = new Map<string, string>();
      const asIs = { queryRecords: publishedAs('InternalUsers', 'V'), updateRecords };
      const notes = async (refusedAccess?: Map<string, string>) => {
        const call = [undefined, undefined, undefined, refusedAccess] as const;
        const { errors } = await run([file()], targetDeps(asIs), ...call);
        return errors.map(({ samples }) => samples[0]?.messages[0]);
      };

      const first = await notes(ofTheRun);
      expect(await notes(ofTheRun)).toEqual(first);
      expect(first).toEqual([expect.stringContaining('sharing type cannot be updated')]);
      expect(updateRecords).toHaveBeenCalledTimes(1);
      await notes();
      expect(updateRecords).toHaveBeenCalledTimes(2);
    });

    it('is a note apart from the links refused when the target keeps its own', async () => {
      const updateRecords = vi.fn(async () => [
        { id: '', success: false, errors: ['INVALID_FIELD: not for this file'] },
      ]);
      // The link to the second record is refused as well: a record not written.
      const insertRecords = vi.fn(async () => [
        { id: '', success: false, errors: ['INSUFFICIENT_ACCESS'] },
      ]);

      const { report, errors, failures } = await run(
        [file()],
        targetDeps({ queryRecords: publishedAs('AllUsers', 'I'), updateRecords, insertRecords }),
      );

      expect(report.objects[0]).toMatchObject({ copied: 1, failed: 0 });
      expect(failures).toBe(1);
      expect(errors).toMatchObject([
        {
          objectApiName: 'ContentDocumentLink',
          stage: 'scope',
          failedCount: 0,
          attemptedCount: 0,
          samples: [{ recordSummary: 'Report' }],
        },
        { objectApiName: 'ContentDocumentLink', stage: 'insert', failedCount: 1 },
      ]);
      expect(errors[0]?.samples[0]?.messages[0]).toContain('INVALID_FIELD: not for this file');
    });
  });

  describe('the requests they send the target', () => {
    /** A target that shares each file otherwise than the source, and how many requests it was sent. */
    function counting() {
      let requests = 0;
      const answers = (count: number) =>
        Array.from({ length: count }, () => ({ id: 'x', success: true, errors: [] }));
      const deps = targetDeps({
        queryRecords: vi.fn(async (_orgId: string, soql: string) => {
          requests++;
          return soql.includes('FROM ContentDocumentLink')
            ? [{ Id: '06ATGT1', ShareType: 'C', Visibility: 'SharedUsers' }]
            : [{ ContentDocumentId: '069NEW001' }];
        }),
        updateRecords: vi.fn(async () => {
          requests++;
          return answers(1);
        }),
        insertRecords: vi.fn(async (_orgId: string, _object: string, records: unknown[]) => {
          requests += Math.ceil(records.length / 200);
          return answers(records.length);
        }),
      });
      const inserted = () => requests + vi.mocked(deps.insertFile).mock.calls.length;
      return { deps, sent: inserted };
    }
    const shared = (n: number, hosts: FileToCopy['hosts']): FileToCopy =>
      file({ sourceId: id('069', 100 + n), hosts });
    const onCase = (n: number) => ({
      id: id('500', 1_000 + n),
      shareType: 'V',
      visibility: 'AllUsers',
    });
    const attachment = file({
      objectApiName: 'Attachment',
      sourceId: id('00P', 1),
      body: { objectApiName: 'Attachment', id: id('00P', 1) },
      hosts: [{ id: CASE_1 }],
    });

    it('are at most those announced for ten files shared otherwise than the target shares them', async () => {
      const files = Array.from({ length: 10 }, (_, n) => shared(n, file().hosts));
      const { deps, sent } = counting();

      await run(files, deps);

      // The insert, two reads back, two updates of the sharing and the link.
      expect(sent()).toBe(10 * 6);
      expect(fileRequestsOf(files)).toBe(sent());
      expect(countedFileRequests({ count: 10 })).toBe(sent());
    });

    it('are at most those announced for attachments, versions, copies to link and files on many records', async () => {
      const remapper = createdCases();
      for (let n = 0; n < 402; n++) remapper.add(onCase(n).id, `500MANY${n}`, 'Case');
      const into = { documentId: '069HELD', linked: ['500NEW1'] };
      const files = [
        attachment,
        shared(1, [file().hosts[0]!]),
        shared(
          2,
          Array.from({ length: 402 }, (_, n) => onCase(n)),
        ),
        { ...shared(3, file().hosts), into },
        { ...shared(4, file().hosts), into: { ...into, unchanged: true } },
        { ...shared(5, [file().hosts[0]!]), into: { ...into, unchanged: true } },
      ];
      const { deps, sent } = counting();

      await run(files, deps, remapper);

      expect(sent()).toBe(1 + 5 + (5 + 3) + 2 + 1 + 0);
      expect(fileRequestsOf(files, (sourceId) => remapper.get(sourceId))).toBe(sent());
      // Which records a copy is linked to not known, it may be linked to them all.
      expect(fileRequestsOf(files)).toBe(sent() + 1);
    });

    it('are those of the links alone for a file handed again with the records of another object', () => {
      const one = shared(1, file().hosts);
      expect(fileRequestsOf([one, one])).toBe(6 + 1);
    });

    it('are one an attachment of the files counted and not read', () => {
      expect(countedFileRequests({ count: 10, attachments: 4 })).toBe(6 * 6 + 4);
      expect(countedFileRequests({ count: 0 })).toBe(0);
    });
  });

  it('counts a copied file under the object whose removal takes it whole', async () => {
    // Its document: deleting a document deletes its versions and its links,
    // and a version cannot be deleted on its own.
    const deps = targetDeps();

    const { remapper } = await run([file()], deps);

    expect(remapper.createdByObject()).toContainEqual({
      objectApiName: 'ContentDocument',
      sourceIds: [DOC_A],
    });
    expect(remapper.get(DOC_A)).toBe('069NEW001');
  });

  it('writes an attachment under its remapped parent', async () => {
    const deps = targetDeps({ readFileBody: vi.fn(async () => contentOf(3)) });
    const attachment = file({
      objectApiName: 'Attachment',
      sourceId: id('00P', 1),
      body: { objectApiName: 'Attachment', id: id('00P', 1) },
      name: 'note.txt',
      bytes: 3,
      hosts: [{ id: CASE_2 }],
      fields: { Name: 'note.txt', ContentType: 'text/plain', IsPrivate: true },
    });

    const { remapper } = await run([attachment], deps);

    expect(deps.insertFile).toHaveBeenCalledWith('tgt', 'Attachment', {
      Name: 'note.txt',
      ContentType: 'text/plain',
      IsPrivate: true,
      Body: contentOf(3),
      ParentId: '500NEW2',
    });
    expect(remapper.createdByObject()).toContainEqual({
      objectApiName: 'Attachment',
      sourceIds: [id('00P', 1)],
    });
    expect(deps.insertRecords).not.toHaveBeenCalled();
  });

  it('leaves out a file whose records the run did not create', async () => {
    const deps = targetDeps();
    const remapper = new IdRemapper();
    // The target already held both cases: linked to, never created.
    remapper.addExisting(CASE_1, '500OLD1', 'Case');
    remapper.addExisting(CASE_2, '500OLD2', 'Case');

    const { report } = await run([file()], deps, remapper);

    expect(deps.readFileBody).not.toHaveBeenCalled();
    expect(deps.insertFile).not.toHaveBeenCalled();
    expect(report.leftOut).toEqual([
      {
        objectApiName: 'ContentDocument',
        sourceId: DOC_A,
        name: 'Report',
        bytes: 4,
        reason: 'record-not-created',
      },
    ]);
  });

  it('publishes a file on the next record the run created when the first was only linked', async () => {
    const deps = targetDeps();
    const remapper = new IdRemapper();
    remapper.addExisting(CASE_1, '500OLD1', 'Case');
    remapper.add(CASE_2, '500NEW2', 'Case');

    await run([file()], deps, remapper);

    expect(deps.insertFile).toHaveBeenCalledWith(
      'tgt',
      'ContentVersion',
      expect.objectContaining({ FirstPublishLocationId: '500NEW2' }),
    );
    expect(deps.insertRecords).not.toHaveBeenCalled();
  });

  it('writes nothing of a file that did not come back whole', async () => {
    const deps = targetDeps({ readFileBody: vi.fn(async () => contentOf(3)) });

    const { failures, report, errors } = await run([file()], deps);

    expect(deps.insertFile).not.toHaveBeenCalled();
    expect(failures).toBe(1);
    expect(report.objects[0]).toMatchObject({ copied: 0, failed: 1 });
    expect(errors[0].samples[0].messages[0]).toBe(
      'Read 3 bytes of the 4 the source reports: the file was not written.',
    );
  });

  it('reports a file the target refused and goes on with the next', async () => {
    const insertFile = vi
      .fn<FileCopyDeps['insertFile']>()
      .mockResolvedValueOnce({
        id: '',
        success: false,
        errors: ['STORAGE_LIMIT_EXCEEDED: storage limit exceeded'],
      })
      .mockResolvedValueOnce({ id: '068NEW002', success: true, errors: [] });
    const deps = targetDeps({ insertFile });
    const second = file({
      sourceId: DOC_B,
      body: { objectApiName: 'ContentVersion', id: id('068', 3) },
    });

    const { failures, errors, remapper } = await run([file(), second], deps);

    expect(failures).toBe(1);
    expect(errors).toEqual([
      {
        objectApiName: 'ContentDocument',
        stage: 'insert',
        failedCount: 1,
        attemptedCount: 2,
        samples: [
          {
            recordSummary: 'Report (4 B)',
            messages: ['STORAGE_LIMIT_EXCEEDED: storage limit exceeded'],
          },
        ],
      },
    ]);
    expect(remapper.get(DOC_B)).toBe('069NEW002');
    expect(remapper.get(DOC_A)).toBeUndefined();
  });

  it('counts what each stage lost out of everything it tried, not out of its failures alone', async () => {
    // Four files on the two cases: the second is not read, the third is
    // refused, and the fourth is copied with its link refused.
    const files = [1, 2, 3, 4].map((n) =>
      file({
        sourceId: id('069', n),
        body: { objectApiName: 'ContentVersion', id: id('068', n) },
        name: `Report ${n}`,
        fields: { Title: `Report ${n}`, PathOnClient: 'report.pdf' },
      }),
    );
    const readFileBody = vi.fn(async (_orgId: string, _object: string, versionId: string) => {
      if (versionId === id('068', 2)) throw new Error('UNKNOWN_EXCEPTION: read failed');
      return contentOf(4);
    });
    const insertFile = vi.fn(
      async (
        _orgId: string,
        _object: string,
        record: Record<string, unknown>,
      ): Promise<InsertResult> =>
        record['Title'] === 'Report 3'
          ? { id: '', success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: refused'] }
          : { id: `068NEW${String(record['Title']).slice(-1)}`, success: true, errors: [] },
    );
    let linkCalls = 0;
    const insertRecords = vi.fn(
      async (_orgId: string, _object: string, records: unknown[]): Promise<InsertResult[]> =>
        records.map((_, i) =>
          ++linkCalls === 2
            ? { id: '', success: false, errors: ['INSUFFICIENT_ACCESS: link refused'] }
            : { id: `06ANEW${i}`, success: true, errors: [] },
        ),
    );
    const deps = targetDeps({ readFileBody, insertFile, insertRecords });
    const report = plannedFilesReport({ files, leftOut: [], errors: [] }, MB);

    const { failures, errors } = await run(files, deps, createdCases(), report);

    expect(failures).toBe(3);
    expect(
      errors.map((e) => `[${e.stage}] ${e.objectApiName} ${e.failedCount}/${e.attemptedCount}`),
    ).toEqual([
      '[query] ContentDocument 1/4',
      '[insert] ContentDocument 1/3',
      '[insert] ContentDocumentLink 1/2',
    ]);
    expect(report.objects).toEqual([
      { objectApiName: 'ContentDocument', planned: 4, plannedBytes: 16, copied: 2, failed: 2 },
    ]);
    expect(report.links).toBe(1);
  });

  it('stops before the next file once the run is stopped, keeping what it copied', async () => {
    const deps = targetDeps();
    let calls = 0;
    const waitIfPaused = async (): Promise<void> => {
      if (++calls > 1) throw new Error('aborted');
    };
    const second = file({
      sourceId: DOC_B,
      body: { objectApiName: 'ContentVersion', id: id('068', 3) },
    });
    const remapper = createdCases();
    const report = emptyReport();

    await expect(
      copyFiles({
        files: [file(), second],
        sourceOrgId: 'src',
        targetOrgId: 'tgt',
        remapper,
        deps,
        report,
        errors: [],
        waitIfPaused,
        onProgress: () => undefined,
      }),
    ).rejects.toThrow('aborted');

    expect(deps.insertFile).toHaveBeenCalledTimes(1);
    expect(remapper.get(DOC_A)).toBe('069NEW001');
    expect(report.objects[0].copied).toBe(1);
  });

  describe("in a run's journal", () => {
    const HEAD = `${JSON.stringify({ run: { journalId: 'j', targetOrgId: 'tgt', startedAt: '2026-10-20T10:00:00.000Z' } })}\n`;
    /** The version the target created, as the org gives its id. */
    const VERSION = id('068', 40);
    /** A content no fingerprint or line of the journal may hold. */
    const CONTENT = Buffer.from('the content of the file').toString('base64');

    /** A journal with the run's two cases in it, and the remapper the stage writes through. */
    function journal() {
      const disk = memoryRunFile(HEAD);
      const store = ForgeRunStore.open(disk);
      store.beginPart(new Date());
      const remapper = new IdRemapper(store);
      remapper.add(CASE_1, id('500', 41), 'Case');
      remapper.add(CASE_2, id('500', 42), 'Case');
      return { disk, store, remapper };
    }

    const bytes = Buffer.byteLength('the content of the file');

    it('keeps the insert of a file before it goes, by what the target reads back of it and never its content, and closes it once the file is registered', async () => {
      const { disk, store, remapper } = journal();
      const deps = targetDeps({
        readFileBody: vi.fn(async () => CONTENT),
        insertFile: vi.fn(async () => ({ id: VERSION, success: true, errors: [] })),
      });

      await copyFiles({
        files: [file({ bytes })],
        sourceOrgId: 'src',
        targetOrgId: 'tgt',
        remapper,
        deps,
        report: emptyReport(),
        errors: [],
        waitIfPaused: async () => undefined,
        onProgress: () => undefined,
        calls: insertCallsIn(store),
      });
      store.flush();

      const lines = disk
        .text()
        .split('\n')
        .filter((line) => line.startsWith('["x"') || line.startsWith('["a"'));
      expect(lines.map((line) => String((JSON.parse(line) as unknown[])[0]))).toEqual(['x', 'a']);
      expect(JSON.parse(lines[0] ?? '[]')).toEqual([
        'x',
        expect.any(String),
        'ContentVersion',
        expect.any(String),
        ['Checksum', 'ContentSize', 'Title'],
        [[DOC_A, expect.stringMatching(/^[0-9a-z]{14}$/)]],
        [],
      ]);
      expect(disk.text()).not.toContain(CONTENT);
      expect(callsInFlight(disk)).toBe(0);
    });

    it('finds in the target a file whose answer was lost, by its title, checksum and size, and a run taken up links to it instead of copying it again', async () => {
      const { disk, store, remapper } = journal();
      const deps = targetDeps({
        readFileBody: vi.fn(async () => CONTENT),
        insertFile: vi.fn(async (): Promise<InsertResult> => {
          throw new Error('socket hang up');
        }),
      });
      await copyFiles({
        files: [file({ bytes })],
        sourceOrgId: 'src',
        targetOrgId: 'tgt',
        remapper,
        deps,
        report: emptyReport(),
        errors: [],
        waitIfPaused: async () => undefined,
        onProgress: () => undefined,
        calls: insertCallsIn(store),
      });
      store.flush();
      expect(callsInFlight(disk)).toBe(1);

      // What the org holds of the version it wrote: the MD5 of its content as
      // its checksum, its size, its title.
      const checksum = createHash('md5').update(Buffer.from(CONTENT, 'base64')).digest('hex');
      const CreatedDate = new Date().toISOString();
      disk.append(`${clockLine({ at: CreatedDate, ahead: 0 })}\n`);
      const held = { CreatedDate, Checksum: checksum, ContentSize: bytes };
      const reconciled = await reconcileInFlight(disk, {
        queryPages: (soql) =>
          (async function* page() {
            expect(soql).toMatch(
              /^SELECT Id, CreatedDate, Checksum, ContentSize, Title FROM ContentVersion /,
            );
            yield [
              // Another version the run's user created meanwhile, of another file.
              { Id: id('068', 41), Title: 'Other', ...held },
              { Id: VERSION, Title: 'Report', ...held },
            ];
          })(),
        userId: async () => id('005', 1),
        fieldsOf: async () => [{ name: 'Title', type: 'string' }],
      });
      expect(reconciled.found).toEqual([{ objectApiName: 'ContentVersion', rows: 1 }]);

      const resumed = ForgeRunStore.open(disk);
      resumed.beginPart(new Date());
      expect(resumed.mapping(DOC_A)).toMatchObject({
        kind: 'created',
        targetId: VERSION,
        objectApiName: 'ContentVersion',
        earlier: true,
      });
      // The part that takes the run up reads its document back and links it.
      const taken = await takeUpFilesCopiedBefore({
        files: [file({ bytes })],
        targetOrgId: 'tgt',
        copiedBefore: (sourceId) => {
          const mapping = resumed.mapping(sourceId);
          return mapping?.objectApiName
            ? { objectApiName: mapping.objectApiName, targetId: mapping.targetId }
            : undefined;
        },
        queryRecords: async (_org, soql) =>
          soql.startsWith('SELECT Id, ContentDocumentId FROM ContentVersion')
            ? [{ Id: VERSION, ContentDocumentId: id('069', 40) }]
            : [],
      });
      expect(taken.files[0]?.into).toEqual({
        documentId: id('069', 40),
        linked: [],
        unchanged: true,
      });
    });

    it('fingerprints an attachment by its name, its size and the record it goes under', () => {
      expect(
        fileFingerprint(
          {
            body: { objectApiName: 'Attachment', id: id('00P', 1) },
            name: 'notes.txt',
            bytes: 12,
            fields: { Name: 'notes.txt', IsPrivate: false },
          },
          CONTENT,
          id('500', 41),
        ),
      ).toEqual({ Name: 'notes.txt', BodyLength: 12, ParentId: id('500', 41) });
    });
  });
});

describe('copiedByTheRunRetried', () => {
  it('says what each copy is by its id, and nothing of a file the run retried did not copy', () => {
    const copies = new Map([
      [DOC_A, id('069', 401)],
      [DOC_B, id('068', 402)],
      [id('00P', 1), id('00P', 403)],
    ]);
    const before = {
      byTheRunRetried: (sourceId: string) => copies.has(sourceId),
      get: (sourceId: string) => copies.get(sourceId),
    };

    expect(
      [DOC_A, DOC_B, id('00P', 1), DOC_OUTSIDE].map(
        (sourceId) => copiedByTheRunRetried(before, sourceId)?.objectApiName,
      ),
    ).toEqual(['ContentDocument', 'ContentVersion', 'Attachment', undefined]);
  });
});

describe('takeUpFilesCopiedBefore', () => {
  const VERSION = id('068', 7);
  const DOCUMENT = id('069', 7);

  function file(sourceId: string, objectApiName: 'ContentDocument' | 'Attachment'): FileToCopy {
    return {
      objectApiName,
      sourceId,
      body:
        objectApiName === 'Attachment'
          ? { objectApiName: 'Attachment', id: sourceId }
          : { objectApiName: 'ContentVersion', id: id('068', 1) },
      name: sourceId,
      bytes: 4,
      hosts: [{ id: CASE_1 }, { id: CASE_2 }],
      fields: {},
    };
  }

  it('reads back the document of a version kept alone, links each copy to what it lacks, and copies the rest', async () => {
    const queryRecords = vi.fn(async (_org: string, soql: string) => {
      if (soql.startsWith('SELECT Id, ContentDocumentId FROM ContentVersion')) {
        return [{ Id: VERSION, ContentDocumentId: DOCUMENT }];
      }
      return [{ ContentDocumentId: DOCUMENT, LinkedEntityId: '500NEW1' }];
    });
    const attachment = id('00P', 1);
    const taken = await takeUpFilesCopiedBefore({
      files: [
        file(DOC_A, 'ContentDocument'),
        file(DOC_B, 'ContentDocument'),
        file(attachment, 'Attachment'),
      ],
      targetOrgId: 'tgt',
      copiedBefore: (sourceId) =>
        sourceId === DOC_A
          ? { objectApiName: 'ContentVersion', targetId: VERSION }
          : sourceId === attachment
            ? { objectApiName: 'Attachment', targetId: id('00P', 9) }
            : undefined,
      queryRecords,
    });

    expect(taken.errors).toEqual([]);
    expect(taken.files.map((f) => [f.sourceId, f.into])).toEqual([
      [DOC_A, { documentId: DOCUMENT, linked: ['500NEW1'], unchanged: true }],
      [DOC_B, undefined],
    ]);
  });

  it('neither copies again nor links a version whose document still cannot be read back', async () => {
    const taken = await takeUpFilesCopiedBefore({
      files: [file(DOC_A, 'ContentDocument')],
      targetOrgId: 'tgt',
      copiedBefore: () => ({ objectApiName: 'ContentVersion', targetId: VERSION }),
      queryRecords: vi.fn(async () => {
        throw new Error('The target did not answer.');
      }),
    });

    expect(taken.files).toEqual([]);
    expect(taken.errors[0]?.samples[0]?.messages[0]).toContain(
      `Copied as ContentVersion ${VERSION} by the run this one is built on, and its document ` +
        'still cannot be read back (The target did not answer.)',
    );
  });
});
