import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import type { ScopableField } from '../forge/ScopedSoqlBuilder.js';
import { to18 } from '../../core/common/salesforceId.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import { ArchivedActivityReads, archivedActivityLines } from './archivedActivityReads.js';
import { FrozenDatasetExtractor, type FrozenExtractionOptions } from './FrozenDatasetExtractor.js';
import { SasPathGuard } from './SasPathGuard.js';
import type { ExtractedDataset } from './types.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const ACCOUNT = to18('001A000000aaaaA');
const OTHER_ACCOUNT = to18('001A000000bbbbB');
const LIVE_TASK = to18('00TA000000live1');
const OLD_TASK = to18('00TA000000old01');
const OLDER_TASK = to18('00TA000000old02');
const BINNED_TASK = to18('00TA000000binn1');
const ELSEWHERE_TASK = to18('00TA000000else1');

const lookup = (name: string, to: string): ScopableField => ({
  name,
  type: 'reference',
  referenceTo: [to],
  nillable: true,
});

const fields: Record<string, ScopableField[]> = {
  Account: [{ name: 'Id', type: 'id', referenceTo: [] }],
  Task: [
    { name: 'Id', type: 'id', referenceTo: [] },
    { name: 'Subject', type: 'string', referenceTo: [] },
    lookup('WhatId', 'Account'),
  ],
};

const task = (Id: string, change: Partial<FakeRow> = {}): FakeRow => ({
  Id,
  Subject: `Subject of ${Id}`,
  WhatId: ACCOUNT,
  IsArchived: false,
  IsDeleted: false,
  ...change,
});

/** An account with a live task, two the org archived, one in the bin; another account's archived one. */
const tables: Record<string, FakeRow[]> = {
  Account: [
    { Id: ACCOUNT, IsDeleted: false },
    { Id: OTHER_ACCOUNT, IsDeleted: false },
  ],
  Task: [
    task(LIVE_TASK),
    task(OLD_TASK, { IsArchived: true }),
    task(OLDER_TASK, { IsArchived: true }),
    task(BINNED_TASK, { IsArchived: true, IsDeleted: true }),
    task(ELSEWHERE_TASK, { IsArchived: true, WhatId: OTHER_ACCOUNT }),
  ],
};

const node = (objectApiName: string, level: number): ForgeGraphNode => ({
  objectApiName,
  recordCount: 0,
  fieldCount: 0,
  status: 'idle',
  progress: 0,
  included: true,
  piiFields: [],
  anonymizeFields: [],
  level,
  successCount: 0,
  failureCount: 0,
  errors: [],
  createableFieldCount: 0,
  estimatedSizeMB: 0,
  estimatedApiCalls: 0,
  batchStrategy: 'auto',
});

const graph: ForgeGraph = {
  nodes: [node('Account', 0), node('Task', 1)],
  edges: [
    {
      sourceObject: 'Account',
      targetObject: 'Task',
      relationshipName: 'Tasks',
      type: 'lookup',
    },
  ],
  totalRecords: 0,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/**
 * Extracts the account's dossier from an org that answers a plain query
 * without the archived rows and the bin, and `queryAll` with both.
 */
async function extracted(
  archivedActivities?: boolean,
  through: (soql: string) => FakeRow[] = (soql) => selectRows(tables, soql),
): Promise<{ dataset: ExtractedDataset; asked: string[] }> {
  const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-archived-'));
  dirs.push(sasDir);
  const asked: string[] = [];
  const extractor = new FrozenDatasetExtractor({
    query: async (soql) =>
      soql.includes('FROM RecordType')
        ? []
        : selectRows(tables, soql).filter((row) => !row.IsArchived && !row.IsDeleted),
    queryArchived: async (soql) => {
      asked.push(soql);
      return through(soql);
    },
    describeFields: async (objectApiName) => fields[objectApiName] ?? [],
  });
  const options: FrozenExtractionOptions = {
    graph,
    rootObject: 'Account',
    rootRecordIds: [ACCOUNT],
    asOf: '2026-08-01T00:00:00Z',
    sasDir,
    guard: new SasPathGuard(path.join(sasDir, 'fake-repo')),
    ...(archivedActivities === undefined ? {} : { archivedActivities }),
  };
  return { dataset: await extractor.extract(options), asked };
}

const tasksOf = (dataset: ExtractedDataset): string[] =>
  dataset.objects.find((o) => o.objectApiName === 'Task')?.records.map((r) => r.sourceId) ?? [];

describe('the tasks and events the source archived', () => {
  it('are left out by default, and counted: those of the dossier alone, none of the bin', async () => {
    const { dataset, asked } = await extracted();

    expect(tasksOf(dataset)).toEqual([LIVE_TASK]);
    expect(dataset.archivedActivities).toEqual([{ objectApiName: 'Task', count: 2, taken: false }]);
    // Counted by their ids: no subject of a task left out is read.
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/^SELECT Id FROM Task WHERE /);
  });

  it('are in the dataset when the configuration asks for them, field for field', async () => {
    const { dataset } = await extracted(true);

    expect([...tasksOf(dataset)].sort()).toEqual([LIVE_TASK, OLD_TASK, OLDER_TASK].sort());
    expect(
      dataset.objects
        .find((o) => o.objectApiName === 'Task')
        ?.records.find((r) => r.sourceId === OLD_TASK)?.fields.Subject,
    ).toBe(`Subject of ${OLD_TASK}`);
    expect(dataset.archivedActivities).toEqual([{ objectApiName: 'Task', count: 2, taken: true }]);
  });

  it('are said not counted when the source refuses the count, and the dataset is extracted', async () => {
    const { dataset } = await extracted(false, () => {
      throw new Error('QUERY_TIMEOUT');
    });
    expect(tasksOf(dataset)).toEqual([LIVE_TASK]);
    expect(dataset.archivedActivities).toEqual([
      { objectApiName: 'Task', count: null, taken: false },
    ]);
  });

  it('stop the extraction that asked for them and could not read them', async () => {
    await expect(
      extracted(true, () => {
        throw new Error('QUERY_TIMEOUT');
      }),
    ).rejects.toThrow('QUERY_TIMEOUT');
  });
});

describe('ArchivedActivityReads', () => {
  const build = (read: { selectFields: readonly string[]; extraWhere?: string }) => ({
    statements: [
      `SELECT ${read.selectFields.join(', ')} FROM Task WHERE Id IN ('x') AND (${read.extraWhere})`,
      `SELECT ${read.selectFields.join(', ')} FROM Task WHERE WhatId IN ('y') AND (${read.extraWhere})`,
    ],
    byIdCount: 1,
  });

  it('keeps the filter of the live read, and says which rows a parent brought', async () => {
    const asked: string[] = [];
    const reads = new ArchivedActivityReads(async (soql) => {
      asked.push(soql);
      return [{ Id: soql.includes('WhatId') ? 'by-parent' : 'by-id' }, { Id: 'live' }];
    }, true);

    const { rows, reached } = await reads.read(
      'Task',
      [{ Id: 'live' }],
      { selectFields: ['Id', 'Subject'], extraWhere: "Status = 'a' OR Status = 'b'" },
      build,
    );

    expect(rows.map((row) => row.Id)).toEqual(['by-id', 'by-parent']);
    expect(reached).toEqual(['by-parent']);
    expect(asked[0]).toBe(
      "SELECT Id, Subject FROM Task WHERE Id IN ('x') AND " +
        "((Status = 'a' OR Status = 'b') AND IsArchived = true AND IsDeleted = false)",
    );
    // Said of those the dataset kept: one a later step dropped is not in it.
    expect(reads.said(new Map([['Task', new Map([['by-id', {}]])]]))).toEqual([
      { objectApiName: 'Task', count: 1, taken: true },
    ]);
  });

  it('asks nothing of an object no org archives, nor without a way to read them', async () => {
    const none = { rows: [], reached: [] };
    const read = { selectFields: ['Id'] };
    const reads = new ArchivedActivityReads(async () => {
      throw new Error('not to be asked');
    }, true);
    await expect(reads.read('Contact', [], read, build)).resolves.toEqual(none);
    const unable = new ArchivedActivityReads(undefined, false);
    await expect(unable.read('Task', [], read, build)).resolves.toEqual(none);
    expect(reads.said(new Map())).toEqual([]);
    expect(unable.said(new Map())).toEqual([]);
  });

  it('counts an object read twice once per record, and never less than what it could not read', async () => {
    let refuse = false;
    const reads = new ArchivedActivityReads(async (soql) => {
      if (refuse) throw new Error('REQUEST_LIMIT_EXCEEDED');
      return soql.includes('WhatId') ? [{ Id: 'a' }, { Id: 'b' }] : [{ Id: 'a' }];
    }, false);
    const once = () => reads.read('Event', [], { selectFields: ['Id'] }, build);
    await once();
    await once();
    expect(reads.said(new Map())).toEqual([{ objectApiName: 'Event', count: 2, taken: false }]);
    refuse = true;
    await once();
    refuse = false;
    await once();
    expect(reads.said(new Map())).toEqual([{ objectApiName: 'Event', count: null, taken: false }]);
  });
});

describe('archivedActivityLines', () => {
  it('says how many were left out and how to take them, how many were taken, and nothing of none', () => {
    expect(
      archivedActivityLines([
        { objectApiName: 'Event', count: null, taken: false },
        { objectApiName: 'Task', count: 12, taken: false },
      ]),
    ).toEqual([
      'left out, archived by the source: Event (the source would not count them), 12 Task — set ' +
        '"archivedActivities": true in the configuration to take them, then extract again',
    ]);
    expect(
      archivedActivityLines([
        { objectApiName: 'Event', count: 0, taken: true },
        { objectApiName: 'Task', count: 12, taken: true },
      ]),
    ).toEqual(['archived by the source, taken with the others: 12 Task']);
    expect(archivedActivityLines([{ objectApiName: 'Task', count: 0, taken: false }])).toEqual([]);
    expect(archivedActivityLines(undefined)).toEqual([]);
  });
});
