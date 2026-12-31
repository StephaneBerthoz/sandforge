import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphEdge, ForgeGraphNode } from '@sandforge/shared';
import { forgeRunCreatedRecords } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecuteOptions,
  FieldInfo,
  ForgeExecutorDeps,
  ForgeProgressEvent,
  InsertResult,
} from './ForgeExecutor.js';
import { ForgeFilesRefusedError, type FileBodyObject } from './stages/FileCopier.js';
import { insertFile } from './fileTransfer.js';
import { ForgeTargetLostError } from './targetWatch.js';
import { ForgeRunStore, memoryRunFile, type RunFile } from './ForgeRunStore.js';
import { callsInFlight } from './ForgeInFlight.js';
import { partialSummaryOf } from './interruptedRun.js';
import { finishedRunStatus } from './runResult.js';
import { memoryJournalKey } from './journalKey.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const MB = 1_048_576;

/** A fake id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ACCOUNT = id('001', 1);
const KEY_CONTACT = id('003', 1);
const OTHER_CONTACT = id('003', 2);
const ELSEWHERE_ACCOUNT = id('001', 9);
const DOCUMENT = id('069', 1);
const ELSEWHERE_DOCUMENT = id('069', 9);
const ATTACHMENT = id('00P', 1);

const idField: FieldInfo = { name: 'Id', queryable: true, createable: false, isReference: false };
const text = (name: string): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  isReference: false,
});
const lookup = (name: string, target: string): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  isReference: true,
  referenceTo: [target],
  nillable: true,
});

const FIELDS: Record<string, FieldInfo[]> = {
  Account: [idField, text('Name')],
  Contact: [idField, text('LastName'), lookup('AccountId', 'Account')],
};

function node(objectApiName: string): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 2,
    fieldCount: 3,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 2,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  };
}

const EDGE: ForgeGraphEdge = {
  sourceObject: 'Account',
  targetObject: 'Contact',
  relationshipName: 'Contacts',
  type: 'lookup',
};

const GRAPH: ForgeGraph = {
  nodes: [node('Account'), node('Contact')],
  edges: [EDGE],
  totalRecords: 4,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/** An account with two contacts, a file on the account and the key contact, an attachment. */
function sourceTables(): Record<string, FakeRow[]> {
  return {
    Account: [
      { Id: ACCOUNT, Name: 'Root' },
      { Id: ELSEWHERE_ACCOUNT, Name: 'Elsewhere' },
    ],
    Contact: [
      { Id: KEY_CONTACT, LastName: 'Key', AccountId: ACCOUNT },
      { Id: OTHER_CONTACT, LastName: 'Other', AccountId: ACCOUNT },
    ],
    ContentDocumentLink: [
      {
        ContentDocumentId: DOCUMENT,
        LinkedEntityId: ACCOUNT,
        ShareType: 'I',
        Visibility: 'AllUsers',
      },
      {
        ContentDocumentId: DOCUMENT,
        LinkedEntityId: KEY_CONTACT,
        ShareType: 'V',
        Visibility: 'AllUsers',
      },
      {
        ContentDocumentId: ELSEWHERE_DOCUMENT,
        LinkedEntityId: ELSEWHERE_ACCOUNT,
        ShareType: 'V',
        Visibility: 'AllUsers',
      },
    ],
    ContentVersion: [
      {
        Id: id('068', 1),
        ContentDocumentId: DOCUMENT,
        IsLatest: true,
        Title: 'Contract',
        PathOnClient: 'contract.pdf',
        ContentSize: '4',
        ContentLocation: 'S',
        SharingPrivacy: 'N',
      },
      {
        Id: id('068', 9),
        ContentDocumentId: ELSEWHERE_DOCUMENT,
        IsLatest: true,
        Title: 'Elsewhere',
        PathOnClient: 'elsewhere.pdf',
        ContentSize: '4',
        ContentLocation: 'S',
        SharingPrivacy: 'N',
      },
    ],
    Attachment: [
      {
        Id: ATTACHMENT,
        ParentId: OTHER_CONTACT,
        Name: 'note.txt',
        ContentType: 'text/plain',
        BodyLength: '3',
        IsPrivate: false,
      },
    ],
  };
}

/** Rows as the API answers them: sizes are numbers there. */
function answered(rows: FakeRow[]): Record<string, unknown>[] {
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([k, v]) =>
        k === 'ContentSize' || k === 'BodyLength' ? [k, Number(v)] : [k, v],
      ),
    ),
  );
}

/** Key prefixes of what the target creates. */
const TARGET_PREFIX: Record<string, string> = {
  Account: '001',
  Contact: '003',
  ContentVersion: '068',
  ContentDocument: '069',
  Attachment: '00P',
  ContentDocumentLink: '06A',
};

/**
 * A source org holding the tables above, and a target that gives each record
 * it creates an id of its object and a name to read it by: the contact named
 * Key is `Contact:Key`, the first file written `ContentVersion:1` and its
 * document `ContentDocument:1`. Every write is logged in the order it reached
 * the target.
 */
function fakeOrgs(storageLeftMB = 100) {
  const tables = sourceTables();
  const writes: string[] = [];
  const sent: Array<{ object: string; record: Record<string, unknown> }> = [];
  const names = new Map<string, string>();
  const documents = new Map<string, string>();
  let next = 500;
  let files = 0;
  const create = (object: string, name: string): string => {
    const created = id(TARGET_PREFIX[object], ++next);
    names.set(created, `${object}:${name}`);
    return created;
  };
  const deps = {
    describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? [idField]),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      if (org === 'src') return answered(selectRows(tables, soql));
      const versionId = /FROM ContentVersion WHERE Id = '([^']+)'/.exec(soql)?.[1];
      if (!versionId) return [];
      const document =
        documents.get(versionId) ??
        create('ContentDocument', (names.get(versionId) ?? '').split(':')[1]);
      documents.set(versionId, document);
      return [{ ContentDocumentId: document }];
    }),
    insertRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) => {
      writes.push(`insert ${object}`);
      sent.push(...rows.map((record) => ({ object, record })));
      return rows.map((row) => ({
        id: create(object, String(row['Name'] ?? row['LastName'] ?? names.size)),
        success: true,
        errors: [],
      }));
    }),
    readFileBody: vi.fn(async (_org: string, object: string, recordId: string) => {
      const size = object === 'Attachment' ? 3 : 4;
      return Buffer.from(recordId.slice(0, size)).toString('base64');
    }),
    insertFile: vi.fn(
      async (
        _org: string,
        object: string,
        record: Record<string, unknown>,
      ): Promise<InsertResult> => {
        writes.push(`file ${object}`);
        sent.push({ object, record });
        return { id: create(object, String(++files)), success: true, errors: [] };
      },
    ),
    remainingFileStorageMB: vi.fn(async () => storageLeftMB),
  } satisfies ForgeExecutorDeps;
  /** A value the target was sent or answered, by the name of the record it is the id of. */
  const named = (value: unknown): unknown =>
    typeof value === 'string' ? (names.get(value) ?? value) : value;
  const readable = (record: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(record).map(([k, v]) => [k, named(v)]));
  return { deps, writes, sent, named, readable };
}

const SCOPED: ExecuteOptions = { rootRecordId: ACCOUNT, rootObjectApiName: 'Account' };
const FILES = { maxFileBytes: 10 * MB };

describe('ForgeExecutor, copying the files of the records it clones', () => {
  it('writes the files after the records they hang on, published on the record the run created', async () => {
    const { deps, writes, sent, readable } = fakeOrgs();

    const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...SCOPED,
      files: FILES,
    });

    expect(writes).toEqual([
      'insert Account',
      'insert Contact',
      'file ContentVersion',
      'insert ContentDocumentLink',
      'file Attachment',
    ]);
    expect(
      sent
        .filter((s) => s.object !== 'Account' && s.object !== 'Contact')
        .map((s) => ({ object: s.object, record: readable(s.record) })),
    ).toEqual([
      {
        object: 'ContentVersion',
        record: {
          Title: 'Contract',
          PathOnClient: 'contract.pdf',
          VersionData: Buffer.from(id('068', 1).slice(0, 4)).toString('base64'),
          FirstPublishLocationId: 'Account:Root',
        },
      },
      {
        object: 'ContentDocumentLink',
        record: {
          ContentDocumentId: 'ContentDocument:1',
          LinkedEntityId: 'Contact:Key',
          ShareType: 'V',
          Visibility: 'AllUsers',
        },
      },
      {
        object: 'Attachment',
        record: {
          Name: 'note.txt',
          ContentType: 'text/plain',
          IsPrivate: false,
          Body: Buffer.from(ATTACHMENT.slice(0, 3)).toString('base64'),
          ParentId: 'Contact:Other',
        },
      },
    ]);
    expect(summary.files).toEqual({
      maxFileBytes: 10 * MB,
      objects: [
        { objectApiName: 'ContentDocument', planned: 1, plannedBytes: 4, copied: 1, failed: 0 },
        { objectApiName: 'Attachment', planned: 1, plannedBytes: 3, copied: 1, failed: 0 },
      ],
      links: 1,
      leftOut: [],
      remainingStorageBytes: 100 * MB,
    });
  });

  it('counts the files it created among the records removing the run takes, and takes them first', async () => {
    const { deps, named } = fakeOrgs();

    const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...SCOPED,
      files: FILES,
    });

    expect(summary.remapByObject).toEqual([
      { objectApiName: 'Account', created: 1, linked: 0 },
      { objectApiName: 'Contact', created: 2, linked: 0 },
      { objectApiName: 'ContentDocument', created: 1, linked: 0 },
      { objectApiName: 'Attachment', created: 1, linked: 0 },
    ]);
    const plan = forgeRunCreatedRecords({
      idRemapTable: summary.remapTable,
      idRemapExisting: summary.existingSourceIds,
      idRemapCreated: summary.createdByObject,
    });
    expect(plan.map((o) => [o.objectApiName, o.ids.map(named)])).toEqual([
      ['Attachment', ['Attachment:2']],
      ['ContentDocument', ['ContentDocument:1']],
      ['Contact', ['Contact:Other', 'Contact:Key']],
      ['Account', ['Account:Root']],
    ]);
  });

  it('reads no file when the run is not asked to copy them', async () => {
    const { deps, writes } = fakeOrgs();

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      SCOPED,
    );

    const soql = deps.queryRecords.mock.calls.map((c) => c[1]).join('\n');
    expect(soql).not.toContain('ContentDocumentLink');
    expect(soql).not.toContain('FROM Attachment');
    expect(writes).toEqual(['insert Account', 'insert Contact']);
    expect(summary.files).toBeUndefined();
  });

  describe('while the run anonymizes', () => {
    const anonymization = { fields: { Contact: ['LastName'] }, methods: {} };

    it('refuses the run before reading anything unless the files were accepted as they are', async () => {
      const { deps } = fakeOrgs();

      const run = new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
        ...SCOPED,
        anonymization,
        files: FILES,
      });

      await expect(run).rejects.toBeInstanceOf(ForgeFilesRefusedError);
      await expect(run).rejects.toMatchObject({ code: 'FILES_NOT_ACCEPTED' });
      await expect(run).rejects.toThrow('copied as they are');
      expect(deps.queryRecords).not.toHaveBeenCalled();
      expect(deps.insertRecords).not.toHaveBeenCalled();
    });

    it('copies the files as they are once they were accepted so', async () => {
      const { deps, writes } = fakeOrgs();

      const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
        ...SCOPED,
        anonymization,
        files: { ...FILES, acceptedAsIs: true },
      });

      expect(writes).toContain('file ContentVersion');
      expect(summary.files?.objects.map((o) => o.copied)).toEqual([1, 1]);
    });
  });

  it('writes nothing at all when the files do not fit in what the target has left', async () => {
    const { deps } = fakeOrgs(0);

    const run = new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...SCOPED,
      files: FILES,
    });

    await expect(run).rejects.toBeInstanceOf(ForgeFilesRefusedError);
    // Its code, which the command's line and its --json summary name.
    await expect(run).rejects.toMatchObject({ code: 'FILE_STORAGE_EXCEEDED' });
    await expect(run).rejects.toThrow(
      'The files to copy take 7 B and the target has 0 B of file storage left.',
    );
    expect(deps.insertRecords).not.toHaveBeenCalled();
    expect(deps.insertFile).not.toHaveBeenCalled();
  });

  it('says in its refusal what the files take and what the target has left, for the panel to word', async () => {
    // Said in a sentence alone, the refusal reached the page in English, with
    // no number it could put in the panel's language.
    const { deps } = fakeOrgs(-2);

    const run = new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...SCOPED,
      files: FILES,
    });

    await expect(run).rejects.toMatchObject({
      code: 'FILE_STORAGE_EXCEEDED',
      storage: { neededBytes: 7, remainingBytes: -2 * 1_048_576 },
    });
  });

  describe('when the files of its records could not be looked up', () => {
    const TIMEOUT = 'QUERY_TIMEOUT: Your query request was running for too long.';

    /** The source failing the lookups that read `from`, answering everything else. */
    function failing(from: string) {
      const orgs = fakeOrgs();
      const answer = orgs.deps.queryRecords.getMockImplementation()!;
      orgs.deps.queryRecords.mockImplementation(async (org: string, soql: string) => {
        if (org === 'src' && soql.includes(from)) throw new Error(TIMEOUT);
        return answer(org, soql);
      });
      return orgs;
    }

    it.each([
      ['links', 'FROM ContentDocumentLink'],
      ['versions', 'FROM ContentVersion'],
      ['attachments', 'FROM Attachment'],
    ])('writes nothing and says why when the %s lookup failed', async (_lookup, from) => {
      // Written all the same, the records went to the target without the
      // files the lookup hid, and the run read as a success whose files said
      // there was none to copy.
      const { deps } = failing(from);

      const run = new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
        ...SCOPED,
        files: FILES,
      });

      await expect(run).rejects.toBeInstanceOf(ForgeFilesRefusedError);
      await expect(run).rejects.toMatchObject({ code: 'FILES_UNREAD' });
      await expect(run).rejects.toThrow(
        `The files of the records to clone could not all be looked up in the source (${TIMEOUT}). ` +
          'Run it again, or leave the files out. Nothing was written.',
      );
      expect(deps.insertRecords).not.toHaveBeenCalled();
      expect(deps.insertFile).not.toHaveBeenCalled();
    });

    it('lists on a dry run the lookup that failed beside the files it found, without stopping it', async () => {
      const { deps } = failing('FROM Attachment');

      const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
        ...SCOPED,
        dryRun: true,
        files: FILES,
      });

      expect(summary.errors).toContainEqual(
        expect.objectContaining({
          objectApiName: 'Attachment',
          stage: 'query',
          samples: [expect.objectContaining({ messages: [TIMEOUT] })],
        }),
      );
      expect(summary.files?.wouldCopy?.map((f) => f.sourceId)).toEqual([DOCUMENT]);
      expect(summary.files?.lookupFailure).toBe(
        `The files of the records to clone could not all be looked up in the source (${TIMEOUT}). ` +
          'Run it again, or leave the files out.',
      );
    });

    it('says on a dry run whose every lookup failed why it found no file, as a real run would stop on it', async () => {
      // Its files read "none to copy", as if the records had none, while the
      // real run was refused for the same failure.
      const { deps } = failing('FROM ContentDocumentLink');
      const answer = deps.queryRecords.getMockImplementation()!;
      deps.queryRecords.mockImplementation(async (org: string, soql: string) => {
        if (org === 'src' && soql.includes('FROM Attachment')) throw new Error(TIMEOUT);
        return answer(org, soql);
      });

      const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
        ...SCOPED,
        dryRun: true,
        files: FILES,
      });

      expect(summary.files?.objects).toEqual([]);
      expect(summary.files?.lookupFailure).toBe(
        `The files of the records to clone could not all be looked up in the source (${TIMEOUT}). ` +
          'Run it again, or leave the files out.',
      );
    });
  });

  it('checks the files of a full-table run against the target before its first write', async () => {
    // A full-table run writes each object as soon as it has read it; asked
    // to copy files, it reads everything first so nothing is written before
    // the files are measured.
    const { deps } = fakeOrgs(0);
    const tables = sourceTables();
    deps.queryRecords.mockImplementation(async (org: string, soql: string) => {
      if (org !== 'src') return [];
      const object = /FROM (\w+)/.exec(soql)?.[1] ?? '';
      return /WHERE/.test(soql) ? answered(selectRows(tables, soql)) : answered(tables[object]);
    });

    const run = new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      files: FILES,
    });

    await expect(run).rejects.toBeInstanceOf(ForgeFilesRefusedError);
    expect(deps.insertRecords).not.toHaveBeenCalled();
  });

  it('copies no file of a record it maps by name instead of cloning', async () => {
    // Business hours are matched to the target's own by name: the run clones
    // none, so it has no record to hang their files on, and reads none.
    const { deps } = fakeOrgs();
    const tables = sourceTables();
    const HOURS = id('01m', 1);
    tables.BusinessHours = [{ Id: HOURS, Name: 'Default' }];
    tables.ContentDocumentLink.push({
      ContentDocumentId: id('069', 5),
      LinkedEntityId: HOURS,
      ShareType: 'V',
      Visibility: 'AllUsers',
    });
    tables.ContentVersion.push({
      Id: id('068', 5),
      ContentDocumentId: id('069', 5),
      IsLatest: true,
      Title: 'Opening times',
      PathOnClient: 'hours.pdf',
      ContentSize: '4',
      ContentLocation: 'S',
      SharingPrivacy: 'N',
    });
    deps.queryRecords.mockImplementation(async (org: string, soql: string) => {
      if (org !== 'src') return [];
      const object = /FROM (\w+)/.exec(soql)?.[1] ?? '';
      return /WHERE/.test(soql) ? answered(selectRows(tables, soql)) : answered(tables[object]);
    });
    const graph: ForgeGraph = { ...GRAPH, nodes: [...GRAPH.nodes, node('BusinessHours')] };

    const summary = await new ForgeExecutor(deps).execute(graph, 'src', 'tgt', () => undefined, {
      files: FILES,
    });

    const listed = [
      ...(summary.files?.leftOut ?? []).map((f) => f.sourceId),
      ...deps.readFileBody.mock.calls.map((c) => c[2]),
    ];
    expect(listed).not.toContain(id('069', 5));
    expect(listed).not.toContain(id('068', 5));
    expect(deps.readFileBody.mock.calls.map((c) => c[2])).toContain(id('068', 1));
  });

  it('writes the contacts of an account it failed to write without a lookup at it, in a full-table run', async () => {
    // Copying files, a full-table run reads everything before it writes, and
    // its write pass already wrote a child an optional parent failed for — with
    // the source id kept, as a run of whole tables keeps ids: the contacts
    // named in the target an account the run never created.
    const { deps, sent } = fakeOrgs();
    const tables = sourceTables();
    const answer = deps.queryRecords.getMockImplementation()!;
    deps.queryRecords.mockImplementation(async (org: string, soql: string) => {
      const whole = /^SELECT .+ FROM (\w+)$/.exec(soql);
      return org === 'src' && whole ? answered(tables[whole[1]] ?? []) : answer(org, soql);
    });
    // Every account refused; the contacts written as before.
    const insertRecords: ForgeExecutorDeps['insertRecords'] = async (org, object, rows) =>
      object === 'Account'
        ? rows.map(() => ({
            id: '',
            success: false,
            errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: refused'],
          }))
        : deps.insertRecords(org, object, rows);
    const updateRecords: NonNullable<ForgeExecutorDeps['updateRecords']> = async (_o, _n, rows) =>
      rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] }));

    const summary = await new ForgeExecutor({ ...deps, insertRecords, updateRecords }).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      { files: FILES },
    );

    const contacts = sent.filter((s) => s.object === 'Contact').map((s) => s.record);
    expect(contacts).toEqual([{ LastName: 'Key' }, { LastName: 'Other' }]);
    const pass2 = summary.errors.find((e) => e.objectApiName === '__pass2__');
    expect(pass2?.failedCount).toBe(2);
    expect(pass2?.samples[0].messages[0]).toContain("'AccountId'");
  });

  it('lists on a dry run the files it would copy and their size, and writes nothing', async () => {
    const { deps, writes } = fakeOrgs();
    const events: ForgeProgressEvent[] = [];

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      (e) => events.push(e),
      { ...SCOPED, dryRun: true, files: FILES },
    );

    expect(writes).toEqual([]);
    expect(deps.readFileBody).not.toHaveBeenCalled();
    expect(events.map((e) => e.message)).toEqual(
      expect.arrayContaining([
        '[dry-run] ContentDocument: 1 file would be copied (4 B)',
        '[dry-run] Attachment: 1 attachment would be copied (3 B)',
      ]),
    );
    expect(summary.files?.objects).toEqual([
      { objectApiName: 'ContentDocument', planned: 1, plannedBytes: 4, copied: 0, failed: 0 },
      { objectApiName: 'Attachment', planned: 1, plannedBytes: 3, copied: 0, failed: 0 },
    ]);
    expect(summary.files?.wouldCopy).toEqual([
      { objectApiName: 'ContentDocument', sourceId: DOCUMENT, name: 'Contract', bytes: 4 },
      { objectApiName: 'Attachment', sourceId: ATTACHMENT, name: 'note.txt', bytes: 3 },
    ]);
    expect(summary.files?.lookupFailure).toBeUndefined();
  });

  it('tells its gate what copying its files sends the target, on a dry run as on a run, and sends no more', async () => {
    const told: Array<number | undefined> = [];
    const run = async (options: ExecuteOptions) => {
      const { deps } = fakeOrgs();
      const updateRecords = vi.fn(async (_org: string, _object: string, rows: unknown[]) =>
        rows.map(() => ({ id: '', success: true, errors: [] })),
      );
      await new ForgeExecutor({ ...deps, updateRecords }).execute(
        GRAPH,
        'src',
        'tgt',
        () => undefined,
        {
          ...SCOPED,
          ...options,
          beforeWrite: async ({ fileRequests }) => void told.push(fileRequests),
        },
      );
      const ofFiles = [...deps.queryRecords.mock.calls, ...deps.insertRecords.mock.calls].filter(
        ([org, asked]) =>
          org === 'tgt' &&
          /Content(Version|DocumentLink)|FROM (ContentDocument|Attachment)/.test(asked),
      );
      return ofFiles.length + deps.insertFile.mock.calls.length;
    };

    expect(await run({ dryRun: true, files: FILES })).toBe(0);
    const sent = await run({ files: FILES });
    await run({});

    // The contract: its insert, two reads back, two updates at most, and the
    // link to the contact; the note: its insert. Then when the target dated
    // them, a read of the documents and one of the attachments.
    expect(told).toEqual([6 + 1 + 2, 6 + 1 + 2, undefined]);
    expect(sent).toBeGreaterThan(4);
    expect(sent).toBeLessThanOrEqual(9);
  });

  it('says on a dry run that the files would not fit, without stopping it', async () => {
    const { deps } = fakeOrgs(0);

    const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...SCOPED,
      dryRun: true,
      files: FILES,
    });

    expect(summary.errors).toContainEqual({
      objectApiName: '__files__',
      stage: 'scope',
      failedCount: 0,
      attemptedCount: 0,
      samples: [
        {
          recordSummary: '(files)',
          messages: [
            'The files to copy take 7 B and the target has 0 B of file storage left. ' +
              'Lower the largest file copied, or leave the files out.',
          ],
        },
      ],
    });
  });

  it('refuses a run asked to copy files that has no way to move one', async () => {
    const { deps } = fakeOrgs();
    const unwired: ForgeExecutorDeps = {
      describeFields: deps.describeFields,
      queryRecords: deps.queryRecords,
      insertRecords: deps.insertRecords,
    };

    await expect(
      new ForgeExecutor(unwired).execute(GRAPH, 'src', 'tgt', () => undefined, {
        ...SCOPED,
        files: FILES,
      }),
    ).rejects.toThrow('This session cannot copy files');
    expect(deps.queryRecords).not.toHaveBeenCalled();
  });

  it('counts a file the target refused as failed, so the run does not read as a success', async () => {
    const { deps } = fakeOrgs();
    deps.insertFile.mockResolvedValueOnce({
      id: '',
      success: false,
      errors: ['STORAGE_LIMIT_EXCEEDED: storage limit exceeded'],
    });

    const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...SCOPED,
      files: FILES,
    });

    expect(summary.failedCount).toBe(1);
    expect(finishedRunStatus(summary)).toBe('partial');
    expect(summary.errors.find((e) => e.objectApiName === 'ContentDocument')?.stage).toBe('insert');
  });

  it('copies on a retry the files of the rows it writes, and none of a row the run it retries wrote', async () => {
    // The account and the key contact went in with the run retried, and the
    // contract on them with it: copied again, it would be there twice.
    const contract = id('069', 401);
    const { deps, writes, sent, readable } = fakeOrgs();
    const holdingTheContract: ForgeExecutorDeps = {
      ...deps,
      queryRecords: async (org, soql) =>
        org === 'tgt' && soql.includes('FROM ContentDocumentLink')
          ? [id('001', 401), id('003', 401)].map((host) => ({
              ContentDocumentId: contract,
              LinkedEntityId: host,
            }))
          : deps.queryRecords(org, soql),
    };

    await new ForgeExecutor(holdingTheContract).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...SCOPED,
      files: FILES,
      writtenBefore: {
        [ACCOUNT]: id('001', 401),
        [KEY_CONTACT]: id('003', 401),
        [DOCUMENT]: contract,
      },
    });

    expect(writes).toEqual(['insert Contact', 'file Attachment']);
    expect(readable(sent[0].record)).toEqual({ LastName: 'Other', AccountId: id('001', 401) });
  });
});

describe('ForgeExecutor, built on a run that did not copy every file', () => {
  /**
   * The orgs above, with what a part taking a run up reads of the files the
   * run copied: the documents of its versions, and their links — the record
   * each was published on, and those linked to it since.
   */
  function takenUpOrgs() {
    const orgs = fakeOrgs();
    const published = new Map<string, unknown>();
    const query = orgs.deps.queryRecords;
    const insertFile = orgs.deps.insertFile;
    const documentOfVersion = async (version: string): Promise<unknown> => {
      const [row] = await query(
        'tgt',
        `SELECT ContentDocumentId FROM ContentVersion WHERE Id = '${version}'`,
      );
      return row?.['ContentDocumentId'];
    };
    const deps: ForgeExecutorDeps = {
      ...orgs.deps,
      insertFile: async (org, object, record) => {
        const written = await insertFile(org, object, record);
        published.set(written.id, record['FirstPublishLocationId']);
        return written;
      },
      queryRecords: async (org, soql) => {
        const versions = /FROM ContentVersion WHERE Id IN \((.+)\)$/.exec(soql)?.[1];
        if (org === 'tgt' && versions) {
          const ids = versions.split(', ').map((quoted) => quoted.slice(1, -1));
          return Promise.all(
            ids.map(async (version) => ({
              Id: version,
              ContentDocumentId: await documentOfVersion(version),
            })),
          );
        }
        if (org === 'tgt' && /FROM ContentDocumentLink WHERE ContentDocumentId IN/.test(soql)) {
          const links: Array<Record<string, unknown>> = [];
          for (const [version, record] of published) {
            links.push({
              ContentDocumentId: await documentOfVersion(version),
              LinkedEntityId: record,
            });
          }
          for (const { object, record } of orgs.sent) {
            if (object === 'ContentDocumentLink') links.push({ ...record });
          }
          return links;
        }
        return query(org, soql);
      },
    };
    return { ...orgs, deps };
  }

  it("keeps each file's insert in the run's journal before it goes, closed once the file is registered", async () => {
    const { deps } = fakeOrgs();
    const disk = memoryRunFile();
    const store = ForgeRunStore.open(disk);

    await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...SCOPED,
      files: FILES,
      stream: { store },
    });
    store.close();

    const sent = disk
      .text()
      .split('\n')
      .filter((line) => line.startsWith('["x"'))
      .map((line) => JSON.parse(line) as unknown[]);
    expect(sent.map((line) => line[2])).toEqual([
      'Account',
      'Contact',
      'ContentVersion',
      'Attachment',
    ]);
    expect(sent.find((line) => line[2] === 'ContentVersion')?.[4]).toEqual([
      'Checksum',
      'ContentSize',
      'Title',
    ]);
    expect(callsInFlight(memoryRunFile(disk.text()))).toBe(0);
  });

  it('reads back the document of the file it copied before its document was read, never copies it again, and copies the rest onto the records that run wrote', async () => {
    const orgs = takenUpOrgs();
    const disk = memoryRunFile();
    let killed = false;
    const journal: RunFile = {
      size: () => disk.size(),
      append: (text) => {
        if (!killed) disk.append(text);
      },
      read: (offset, length) => disk.read(offset, length),
      close: () => {},
      key: memoryJournalKey(),
    };
    const killedDeps: ForgeExecutorDeps = {
      ...orgs.deps,
      // Killed as it asks the target for the document of the version it has
      // just written: nothing more reaches the journal.
      queryRecords: async (org, soql) => {
        if (org === 'tgt' && /FROM ContentVersion WHERE Id = '/.test(soql)) {
          killed = true;
          return new Promise<never>(() => {});
        }
        return orgs.deps.queryRecords(org, soql);
      },
    };
    void new ForgeExecutor(killedDeps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...SCOPED,
      files: FILES,
      stream: { store: ForgeRunStore.open(journal) },
    });
    await vi.waitUntil(() => killed);
    expect(orgs.writes).toEqual(['insert Account', 'insert Contact', 'file ContentVersion']);

    const store = ForgeRunStore.open(memoryRunFile(disk.text()));
    const resumed = await new ForgeExecutor(orgs.deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      { ...SCOPED, files: FILES, stream: { store } },
    );
    store.close();

    // The file is linked to the contact it lacked, the attachment copied onto
    // the contact the killed run wrote, and nothing else written again.
    expect(orgs.writes.slice(3)).toEqual(['insert ContentDocumentLink', 'file Attachment']);
    expect(orgs.readable(orgs.sent[orgs.sent.length - 2].record)).toEqual({
      ContentDocumentId: 'ContentDocument:1',
      LinkedEntityId: 'Contact:Key',
      ShareType: 'V',
      Visibility: 'AllUsers',
    });
    expect(resumed.failedCount).toBe(0);
    expect(resumed.files?.leftOut).toEqual([]);
    // The file stays the killed run's, as its journal names it: its version,
    // which a removal of that run takes with its document.
    expect(resumed.createdByObject.map((created) => created.objectApiName)).toEqual(['Attachment']);
    expect(orgs.named(resumed.remapTable[DOCUMENT])).toBe('ContentVersion:1');
  });

  describe('retrying it', () => {
    const options: ExecuteOptions = { ...SCOPED, files: FILES };
    const run = (deps: ForgeExecutorDeps, more: ExecuteOptions = {}) =>
      new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
        ...options,
        ...more,
      });

    it.each([false, true])(
      'copies the file it could not download, and none it copied (journal: %s)',
      async (journal) => {
        const orgs = takenUpOrgs();
        const { readFileBody } = orgs.deps;
        orgs.deps.readFileBody = async (org, object, recordId) => {
          if (object === 'Attachment') throw new Error('ECONNRESET');
          return (await readFileBody?.(org, object, recordId)) ?? '';
        };
        const first = await run(orgs.deps);
        expect(finishedRunStatus(first)).toBe('partial');
        orgs.deps.readFileBody = readFileBody;
        orgs.writes.length = 0;

        const second = await run(orgs.deps, {
          writtenBefore: first.remapTable,
          ...(journal ? { stream: { store: ForgeRunStore.open(memoryRunFile()) } } : {}),
        });

        expect(orgs.writes).toEqual(['file Attachment']);
        expect(orgs.readable(orgs.sent[orgs.sent.length - 1].record)).toMatchObject({
          Name: 'note.txt',
          ParentId: 'Contact:Other',
        });
        expect(second.files?.objects).toEqual([
          { objectApiName: 'Attachment', planned: 1, plannedBytes: 3, copied: 1, failed: 0 },
        ]);
        expect(finishedRunStatus(second)).toBe('success');
      },
    );

    it('copies every file when it was stopped before the first, and a dry run lists them', async () => {
      const orgs = takenUpOrgs();
      const { insertRecords } = orgs.deps;
      const executor = new ForgeExecutor(orgs.deps);
      orgs.deps.insertRecords = async (org, object, rows) => {
        if (object === 'Contact') executor.abort();
        return insertRecords(org, object, rows);
      };
      const first = await executor
        .execute(GRAPH, 'src', 'tgt', () => undefined, options)
        .catch((err: unknown) => partialSummaryOf(err));
      orgs.deps.insertRecords = insertRecords;
      expect(orgs.writes).toEqual(['insert Account', 'insert Contact']);
      orgs.writes.length = 0;
      const writtenBefore = first?.remapTable;

      const dry = await run(orgs.deps, { writtenBefore, dryRun: true });
      expect(orgs.writes).toEqual([]);
      expect(dry.files?.wouldCopy?.map(({ name }) => name)).toEqual(['Contract', 'note.txt']);

      const second = await run(orgs.deps, { writtenBefore });
      expect(orgs.writes).toEqual([
        'file ContentVersion',
        'insert ContentDocumentLink',
        'file Attachment',
      ]);
      expect(second.files?.leftOut).toEqual([]);
      expect(finishedRunStatus(second)).toBe('success');
    });

    it('links the file it copied to the record it was refused, rather than copy it again', async () => {
      const orgs = takenUpOrgs();
      const { insertRecords } = orgs.deps;
      orgs.deps.insertRecords = async (org, object, rows) => {
        const results = await insertRecords(org, object, rows);
        return rows.map((row, at) =>
          row['LastName'] === 'Key' ? { id: '', success: false, errors: ['NO'] } : results[at],
        );
      };
      const first = await run(orgs.deps);
      orgs.deps.insertRecords = insertRecords;
      orgs.writes.length = 0;

      await run(orgs.deps, { writtenBefore: first.remapTable });

      expect(orgs.writes).toEqual(['insert Contact', 'insert ContentDocumentLink']);
      expect(orgs.readable(orgs.sent[orgs.sent.length - 1].record)).toMatchObject({
        ContentDocumentId: 'ContentDocument:1',
        LinkedEntityId: 'Contact:Key',
      });
    });

    it('copies none onto a record it only linked to', async () => {
      const orgs = takenUpOrgs();

      await run(orgs.deps, {
        writtenBefore: {
          [ACCOUNT]: id('001', 401),
          [KEY_CONTACT]: id('003', 401),
          [OTHER_CONTACT]: id('003', 402),
        },
        retried: { linkedOnly: [ACCOUNT, KEY_CONTACT, OTHER_CONTACT] },
      });

      expect(orgs.writes).toEqual([]);
    });
  });

  it('counts a file whose insert was never answered among what the target may hold', async () => {
    const { deps } = fakeOrgs();
    deps.insertFile.mockRejectedValueOnce(
      Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
    );

    const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...SCOPED,
      files: FILES,
    });

    expect(summary.failedCount).toBe(1);
    expect(summary.mayHaveBeenWritten).toEqual([
      { objectApiName: 'ContentVersion', sourceIds: [DOCUMENT] },
    ]);
  });
});

describe('ForgeExecutor, a target no call reaches as it copies files', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout'] }));
  afterEach(() => void vi.useRealTimers());

  /**
   * The orgs above, their files written by the insert the panel and the
   * command line send (`insertFile`), whose first `refused` calls find no
   * address for the target.
   */
  function orgsOutOfReach(refused: number) {
    const orgs = fakeOrgs();
    const write = orgs.deps.insertFile;
    let calls = 0;
    const deps: ForgeExecutorDeps = {
      ...orgs.deps,
      insertFile: (org, object, record) =>
        insertFile(
          {
            request: async ({ url, body }) => {
              calls++;
              if (calls <= refused) {
                throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
              }
              return write(org, String(url.split('/').pop()), JSON.parse(String(body)));
            },
          },
          object as FileBodyObject,
          record,
        ),
    };
    return { ...orgs, deps, calls: () => calls };
  }

  it('waits for it as it does for a row, says so, and copies every file', async () => {
    const orgs = orgsOutOfReach(3);
    const said: string[] = [];

    const running = new ForgeExecutor(orgs.deps).execute(
      GRAPH,
      'src',
      'tgt',
      ({ message }) => {
        if (message.startsWith('[waiting] ')) said.push(message);
      },
      { ...SCOPED, files: FILES },
    );
    await vi.runAllTimersAsync();
    const summary = await running;

    expect(said).toHaveLength(3);
    expect(said[0]).toMatch(
      /^\[waiting\] Files: a call never reached the target \(getaddrinfo ENOTFOUND\)\. Sent again in [12] s \(1 of 3\)\.$/,
    );
    expect(summary.failedCount).toBe(0);
    expect(orgs.writes.filter((write) => write.startsWith('file '))).toEqual([
      'file ContentVersion',
      'file Attachment',
    ]);
    expect(orgs.calls()).toBe(5);
  });

  it('stops once it is given up on, and the part that takes the run up copies the files left', async () => {
    const orgs = orgsOutOfReach(4);
    const disk = memoryRunFile();
    const store = ForgeRunStore.open(disk);
    const options: ExecuteOptions = { ...SCOPED, files: FILES };

    const running = new ForgeExecutor(orgs.deps)
      .execute(GRAPH, 'src', 'tgt', () => undefined, { ...options, stream: { store } })
      .catch((err: unknown) => err);
    await vi.runAllTimersAsync();
    expect(await running).toBeInstanceOf(ForgeTargetLostError);
    store.close();
    // The first file four times, and none after it.
    expect(orgs.calls()).toBe(4);
    expect(orgs.writes).toEqual(['insert Account', 'insert Contact']);

    const again = ForgeRunStore.open(memoryRunFile(disk.text()));
    const taking = new ForgeExecutor(orgs.deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...options,
      stream: { store: again },
    });
    await vi.runAllTimersAsync();
    const resumed = await taking;
    again.close();

    expect(resumed.failedCount).toBe(0);
    expect(orgs.writes.slice(2)).toEqual([
      'file ContentVersion',
      'insert ContentDocumentLink',
      'file Attachment',
    ]);
  });
});
