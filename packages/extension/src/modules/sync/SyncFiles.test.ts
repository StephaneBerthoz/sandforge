import { describe, it, expect, vi } from 'vitest';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import {
  emptyFilesOutcome,
  filesSummaryLine,
  orgFileCopyDeps,
  planRunFiles,
  readFileMap,
  SYNC_FILE_MAP_MAX,
  SyncFilesRefusedError,
  type FileCopyOrg,
  type SyncCopiedFile,
  type SyncFileDeps,
  type SyncFileMapLoad,
} from './SyncFiles';
import type { FileCopyDeps } from '../forge/stages/FileCopier';

const MB = 1_048_576;

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

function copied(overrides: Partial<SyncCopiedFile> = {}): SyncCopiedFile {
  return {
    sourceOrgId: 'src',
    targetOrgId: 'tgt',
    objectApiName: 'Account',
    kind: 'document',
    sourceId: fakeId('069', 1),
    targetId: fakeId('069', 9),
    sourceVersionId: fakeId('068', 1),
    linked: [],
    copiedAt: '2026-10-13T09:00:00.000Z',
    ...overrides,
  };
}

describe('readFileMap', () => {
  it('reads nothing stored as no file copied yet', () => {
    expect(readFileMap(undefined)).toEqual({ kind: 'none' });
  });

  it('reads a stored record of copied files', () => {
    expect(readFileMap({ version: 1, entries: [copied()] })).toEqual({
      kind: 'stored',
      map: { version: 1, entries: [copied()] },
    });
  });

  it('reads an id that is not a record id as unreadable, never half used', () => {
    expect(
      readFileMap({ version: 1, entries: [copied({ targetId: "x' OR Id != '" })] }),
    ).toMatchObject({ kind: 'unreadable', issue: expect.stringContaining('entries.0.targetId') });
  });
});

describe('planRunFiles — refusals before anything is written', () => {
  const account: SyncObjectConfig = {
    objectApiName: 'Account',
    operation: 'upsert',
    externalIdField: 'Ext_Id__c',
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: 200,
    insertOrder: 0,
  };
  const config = { id: 'cfg', sourceOrgId: 'src', targetOrgId: 'tgt' } as SyncConfig;
  const option = { maxFileSizeMB: 10, maxRunMB: 100 };

  function deps(load: SyncFileMapLoad | null, copy: Partial<FileCopyDeps> = {}): SyncFileDeps {
    return {
      copy: {
        queryRecords: vi.fn(async () => []),
        readFileBody: vi.fn(),
        insertFile: vi.fn(),
        insertRecords: vi.fn(),
        remainingFileStorageMB: vi.fn(async () => 20),
        ...copy,
      },
      sourceIds: vi.fn(async () => [fakeId('001', 1)]),
      store: { load: () => load, record: vi.fn() },
    };
  }

  it('refuses a configuration that is not saved, reading nothing', async () => {
    const d = deps(null);

    const planned = planRunFiles({ config, option, objects: [{ objectConfig: account }], deps: d });

    await expect(planned).rejects.toThrow('Files are copied by a saved configuration only');
    // Under the code a command line names it with.
    await expect(planned).rejects.toMatchObject({ code: 'SYNC_FILES_NOT_SAVED' });
    expect(d.copy.remainingFileStorageMB).not.toHaveBeenCalled();
  });

  it('refuses when the record of copied files does not read, since it could copy them twice', async () => {
    const planned = planRunFiles({
      config,
      option,
      objects: [{ objectConfig: account }],
      deps: deps({ kind: 'unreadable', issue: 'entries.0: bad' }),
    });

    await expect(planned).rejects.toThrow(
      'The record of the files this configuration copied could not be read',
    );
    await expect(planned).rejects.toMatchObject({ code: 'SYNC_FILES_RECORD_UNREAD' });
  });

  it("refuses when the target's file storage cannot be read", async () => {
    const d = deps(
      { kind: 'none' },
      {
        remainingFileStorageMB: vi.fn(async () => {
          throw new Error('REQUEST_LIMIT_EXCEEDED');
        }),
      },
    );

    const planned = planRunFiles({ config, option, objects: [{ objectConfig: account }], deps: d });

    await expect(planned).rejects.toThrow(
      /could not be read \(REQUEST_LIMIT_EXCEEDED\).*Nothing was written\.$/,
    );
    // The code a clone's command line names the same refusal with.
    await expect(planned).rejects.toMatchObject({ code: 'FILE_STORAGE_UNREAD' });
    expect(d.sourceIds).not.toHaveBeenCalled();
  });

  it('refuses when the files of the records could not all be looked up', async () => {
    const d = deps(
      { kind: 'none' },
      {
        queryRecords: vi.fn(async () => {
          throw new Error('QUERY_TIMEOUT');
        }),
      },
    );

    const planned = planRunFiles({ config, option, objects: [{ objectConfig: account }], deps: d });

    await expect(planned).rejects.toBeInstanceOf(SyncFilesRefusedError);
    await expect(planned).rejects.toThrow(
      /^Account: the files of its records could not all be looked up in the source \(QUERY_TIMEOUT\)/,
    );
    await expect(planned).rejects.toMatchObject({ code: 'FILES_UNREAD' });
  });

  it('refuses when the files the records gained since the last run could not be looked up', async () => {
    const d = deps(
      { kind: 'none' },
      {
        queryRecords: vi.fn(async (_org: string, soql: string) => {
          if (soql.includes('IN (SELECT Id FROM Account')) throw new Error('MALFORMED_QUERY');
          return [];
        }),
      },
    );

    const planned = planRunFiles({
      config,
      option,
      objects: [{ objectConfig: account, changedSince: '2026-10-13T08:55:00Z' }],
      deps: d,
    });

    await expect(planned).rejects.toBeInstanceOf(SyncFilesRefusedError);
    await expect(planned).rejects.toThrow(
      'Account: the files its records gained since the last run could not be looked up ' +
        '(MALFORMED_QUERY). Run it again, or turn the files off. Nothing was written.',
    );
    await expect(planned).rejects.toMatchObject({ code: 'FILES_UNREAD' });
  });

  it('asks, on a delta read, which records of the scope gained a file or an attachment since, within its filter', async () => {
    const asked: string[] = [];
    const d = deps(
      { kind: 'none' },
      {
        queryRecords: vi.fn(async (_org: string, soql: string) => {
          asked.push(soql);
          return [];
        }),
      },
    );

    await planRunFiles({
      config,
      option,
      objects: [
        {
          objectConfig: { ...account, where: "Type = 'Customer'" },
          changedSince: '2026-10-13T08:55:00Z',
        },
      ],
      deps: d,
    });

    // The link's stamp, or its document's latest version's; and an
    // attachment's last change: a record nothing else of which changed is
    // returned by no delta read.
    expect(asked.slice(0, 2)).toEqual([
      'SELECT LinkedEntityId, SystemModstamp, ContentDocument.LatestPublishedVersion.SystemModstamp ' +
        "FROM ContentDocumentLink WHERE LinkedEntityId IN (SELECT Id FROM Account WHERE (Type = 'Customer')) AND " +
        '(SystemModstamp > 2026-10-13T08:55:00Z OR ContentDocument.LatestPublishedVersion.SystemModstamp > 2026-10-13T08:55:00Z)',
      'SELECT ParentId, LastModifiedDate FROM Attachment WHERE ParentId IN ' +
        "(SELECT Id FROM Account WHERE (Type = 'Customer')) AND LastModifiedDate > 2026-10-13T08:55:00Z",
    ]);
  });

  describe('the newest file stamp a delta read looked at', () => {
    /** A link and an attachment found since, stamped as the org writes its dates. */
    function stampedDeps(asked: string[]): SyncFileDeps {
      return deps(
        { kind: 'none' },
        {
          queryRecords: vi.fn(async (_org: string, soql: string) => {
            asked.push(soql);
            if (soql.startsWith('SELECT LinkedEntityId')) {
              return [
                {
                  LinkedEntityId: fakeId('001', 1),
                  SystemModstamp: '2026-10-13T09:10:00.000+0000',
                  ContentDocument: {
                    LatestPublishedVersion: { SystemModstamp: '2026-10-13T09:20:00.000+0000' },
                  },
                },
              ];
            }
            if (soql.startsWith('SELECT ParentId')) {
              return [
                { ParentId: fakeId('001', 2), LastModifiedDate: '2026-10-13T09:15:00.000+0000' },
              ];
            }
            return [];
          }),
        },
      );
    }

    it('says the newest stamp its lookups found, for the next run to look past', async () => {
      const plan = await planRunFiles({
        config,
        option,
        objects: [{ objectConfig: account, changedSince: '2026-10-13T08:55:00Z' }],
        deps: stampedDeps([]),
      });

      // The version stamp a link carries through its document is the newest.
      expect(plan.objects.get('Account')?.filesSeen).toBe('2026-10-13T09:20:00.000Z');
    });

    it('looks only past the newest stamp an earlier run looked at, not again from the watermark', async () => {
      const asked: string[] = [];

      const plan = await planRunFiles({
        config,
        option,
        objects: [
          {
            objectConfig: account,
            changedSince: '2026-10-13T08:55:00Z',
            filesSeen: '2026-10-13T09:20:00.000Z',
          },
        ],
        deps: stampedDeps(asked),
      });

      const lookups = asked.filter(
        (soql) => soql.startsWith('SELECT LinkedEntityId') || soql.startsWith('SELECT ParentId'),
      );
      expect(lookups).toHaveLength(2);
      for (const soql of lookups) {
        expect(soql).toContain('> 2026-10-13T09:20:00Z');
        expect(soql).not.toContain('2026-10-13T08:55:00Z');
      }
      // Nothing found past it is newer: the stamp stays where it was.
      expect(plan.objects.get('Account')?.filesSeen).toBe('2026-10-13T09:20:00.000Z');
    });

    it('looks from the watermark when it is later than the stamp an earlier run looked at', async () => {
      const asked: string[] = [];

      await planRunFiles({
        config,
        option,
        objects: [
          {
            objectConfig: account,
            changedSince: '2026-10-13T10:00:00Z',
            filesSeen: '2026-10-13T09:20:00.000Z',
          },
        ],
        deps: stampedDeps(asked),
      });

      expect(asked.find((soql) => soql.startsWith('SELECT LinkedEntityId'))).toContain(
        '> 2026-10-13T10:00:00Z',
      );
    });

    it('keeps no stamp on a full read, which looks nothing up by date', async () => {
      const plan = await planRunFiles({
        config,
        option,
        objects: [{ objectConfig: account, filesSeen: '2026-10-13T09:20:00.000Z' }],
        deps: stampedDeps([]),
      });

      expect(plan.objects.get('Account')?.filesSeen).toBeUndefined();
    });
  });

  it('copies no new file past the record a configuration keeps, and says why and what frees it', async () => {
    const full: SyncCopiedFile[] = Array.from({ length: SYNC_FILE_MAP_MAX }, (_, n) =>
      copied({ sourceId: fakeId('069', 1000 + n) }),
    );
    const d = deps(
      { kind: 'stored', map: { version: 1, entries: full } },
      {
        queryRecords: vi.fn(async (_org: string, soql: string) => {
          if (soql.includes('FROM ContentDocumentLink')) {
            return [{ ContentDocumentId: fakeId('069', 1), LinkedEntityId: fakeId('001', 1) }];
          }
          if (soql.includes('FROM ContentVersion')) {
            return [
              {
                Id: fakeId('068', 1),
                ContentDocumentId: fakeId('069', 1),
                Title: 'Report',
                ContentSize: 10,
                ContentLocation: 'S',
              },
            ];
          }
          return [];
        }),
      },
    );

    const plan = await planRunFiles({
      config,
      option,
      objects: [{ objectConfig: account }],
      deps: d,
    });

    const files = plan.objects.get('Account');
    expect(files?.files).toEqual([]);
    expect(files?.outcome.pastRunCap).toBe(1);
    expect(files?.notes).toEqual([
      `1 file(s) were not copied: this configuration keeps the record of ${SYNC_FILE_MAP_MAX} copied files at most, which it holds already. ` +
        'Deleting what an earlier run of it created frees the entries of the files that run copied: ' +
        'Delete what this run created on its History entry, or --remove on the command line.',
    ]);
  });

  it('reads no file of an object the run deletes', async () => {
    const d = deps({ kind: 'none' });

    const plan = await planRunFiles({
      config,
      option,
      objects: [{ objectConfig: { ...account, operation: 'delete' } }],
      deps: d,
    });

    expect(plan.objects.size).toBe(0);
    expect(d.sourceIds).not.toHaveBeenCalled();
  });
});

describe('orgFileCopyDeps', () => {
  function org(overrides: Partial<FileCopyOrg> = {}): FileCopyOrg {
    return {
      pages: {
        query: vi.fn(async () => ({
          records: [{ Id: 'a' }],
          done: false,
          nextRecordsUrl: '/next',
        })),
        queryMore: vi.fn(async () => ({ records: [{ Id: 'b' }], done: true })),
      },
      transport: {
        request: vi.fn(async () => ({ FileStorageMB: { Max: 20, Remaining: 7 } })),
      },
      create: vi.fn(async () => [
        { id: fakeId('06A', 1), success: true, errors: [] },
        { success: false, errors: [{ statusCode: 'DUPLICATE_VALUE', message: 'linked' }] },
      ]),
      update: vi.fn(async () => [{ id: fakeId('06A', 1), success: true, errors: [] }]),
      ...overrides,
    };
  }

  it('reads every page of a query from the org it names', async () => {
    const source = org();
    const deps = orgFileCopyDeps({ src: source, tgt: org() });

    expect(await deps.queryRecords('src', 'SELECT Id FROM Attachment WHERE Id IN (...)')).toEqual([
      { Id: 'a' },
      { Id: 'b' },
    ]);
    expect(source.pages.queryMore).toHaveBeenCalledWith('/next');
  });

  it('writes the links of a file on more than 200 records in calls of 200, the most the org takes', async () => {
    const calls: number[] = [];
    const create = async (_object: string, records: Record<string, unknown>[]) => {
      calls.push(records.length);
      if (records.length > 200) {
        throw new Error('EXCEEDED_MAX_SIZE_REQUEST: record count must be between 1 and 200');
      }
      return records.map((_, n) => ({ id: fakeId('06A', n), success: true, errors: [] }));
    };
    const deps = orgFileCopyDeps({ tgt: org({ create }) });
    const links = Array.from({ length: 260 }, () => ({}));

    const results = await deps.insertRecords('tgt', 'ContentDocumentLink', links);

    expect(calls).toEqual([200, 60]);
    expect(results).toHaveLength(260);
    expect(results.every(({ success }) => success)).toBe(true);
  });

  it('says of the links after a call the org did not take why, and of those before it that they are written', async () => {
    const create = vi
      .fn<FileCopyOrg['create']>()
      .mockImplementationOnce(async (_object, records) =>
        records.map((_, n) => ({ id: fakeId('06A', n), success: true, errors: [] })),
      )
      .mockRejectedValue(new Error('read ECONNRESET'));
    const deps = orgFileCopyDeps({ tgt: org({ create }) });
    const links = Array.from({ length: 401 }, () => ({}));

    const results = await deps.insertRecords('tgt', 'ContentDocumentLink', links);

    expect(create).toHaveBeenCalledTimes(2);
    expect(results.filter(({ success }) => success)).toHaveLength(200);
    expect(results.slice(200)).toEqual(
      Array.from({ length: 201 }, () => ({ id: '', success: false, errors: ['read ECONNRESET'] })),
    );
    // Nothing written: the call's own failure, as it was.
    await expect(deps.insertRecords('tgt', 'ContentDocumentLink', links)).rejects.toThrow(
      'ECONNRESET',
    );
  });

  it('writes links in one call and says which the org took', async () => {
    const target = org();
    const deps = orgFileCopyDeps({ src: org(), tgt: target });

    const results = await deps.insertRecords('tgt', 'ContentDocumentLink', [{}, {}]);

    expect(target.create).toHaveBeenCalledWith('ContentDocumentLink', [{}, {}]);
    expect(results[0]).toEqual({ id: fakeId('06A', 1), success: true, errors: [] });
    expect(results[1]).toMatchObject({ success: false });
    expect(results[1].errors.join(' ')).toContain('DUPLICATE_VALUE');
  });

  it('sets in one call who sees a file where it is published', async () => {
    const target = org();
    const deps = orgFileCopyDeps({ src: org(), tgt: target });
    const links = [{ Id: fakeId('06A', 1), Visibility: 'InternalUsers' }];

    expect(await deps.updateRecords?.('tgt', 'ContentDocumentLink', links)).toEqual([
      { id: fakeId('06A', 1), success: true, errors: [] },
    ]);
    expect(target.update).toHaveBeenCalledWith('ContentDocumentLink', links);
  });

  it('reads the file storage an org has left from its /limits', async () => {
    expect(await orgFileCopyDeps({ tgt: org() }).remainingFileStorageMB('tgt')).toBe(7);
  });

  it('names an org it has no connection for', async () => {
    await expect(
      orgFileCopyDeps({}).queryRecords('nowhere', 'SELECT Id FROM X WHERE Id = 1'),
    ).rejects.toThrow('No connection for the org nowhere.');
  });
});

describe('filesSummaryLine', () => {
  it('says the files and versions copied, what they took, and what the caps skipped', () => {
    const outcomes = [
      { ...emptyFilesOutcome(), copied: 2, versions: 1, bytes: 3 * MB, tooLarge: 1 },
      { ...emptyFilesOutcome(), pastRunCap: 2 },
    ];

    expect(filesSummaryLine(outcomes)).toBe('3 file(s), 3 MB copied, 3 skipped past the caps');
  });

  it('counts an attachment whose copy was replaced among the files copied', () => {
    expect(filesSummaryLine([{ ...emptyFilesOutcome(), replaced: 2, bytes: MB }])).toBe(
      '2 file(s), 1 MB copied, 0 skipped past the caps',
    );
  });
});
