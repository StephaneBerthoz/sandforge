import { describe, it, expect, vi } from 'vitest';
import { syncOperationKeys, syncOperationWords } from '@sandforge/shared';
import { beforeRunProgressWords } from '../checkpoint/beforeRunCheckpoint.js';
import { IdRemapper } from '../forge/IdRemapper.js';
import {
  copyFiles,
  plannedFilesReport,
  type FileCopyDeps,
  type FileToCopy,
} from '../forge/stages/FileCopier.js';
import {
  jobWords,
  sentAgainWords,
  simulatingWords,
  syncRemovalWords,
  syncRunWords,
  syncSimulationWords,
} from './syncRunWords.js';

const LIVE = 'monitor.liveOps.sync';
const MB = 1_048_576;
const DML = ['insert', 'update', 'upsert', 'delete'];

/** What the file stage says while it copies one file and one attachment. */
async function filesSaid(): Promise<string[]> {
  const caseId = '500000000000001AAA';
  const file = (objectApiName: FileToCopy['objectApiName'], sourceId: string): FileToCopy => ({
    objectApiName,
    sourceId,
    body: { objectApiName: 'ContentVersion', id: '068000000000001AAA' },
    name: 'Report',
    bytes: 1_300,
    hosts: [{ id: caseId, shareType: 'V', visibility: 'AllUsers' }],
    fields: { Title: 'Report', PathOnClient: 'report.pdf' },
  });
  const files = [
    file('ContentDocument', '069000000000001AAA'),
    file('Attachment', '00P000000000001AAA'),
  ];
  const deps: FileCopyDeps = {
    queryRecords: vi.fn(async () => [{ ContentDocumentId: '069000000000002AAA' }]),
    readFileBody: vi.fn(async () => 'eA=='),
    insertFile: vi.fn(async () => ({ id: '068000000000002AAA', success: true, errors: [] })),
    insertRecords: vi.fn(async () => []),
    remainingFileStorageMB: vi.fn(async () => 100),
  };
  const remapper = new IdRemapper();
  remapper.add(caseId, '500000000000002AAA', 'Case');
  const said: string[] = [];
  await copyFiles({
    files,
    sourceOrgId: 'src',
    targetOrgId: 'tgt',
    remapper,
    deps,
    report: plannedFilesReport({ files, leftOut: [], errors: [] }, MB),
    errors: [],
    waitIfPaused: async () => undefined,
    onProgress: (event) => {
      if (event.status === 'running') said.push(`Case: ${event.message}`);
    },
  });
  return said;
}

describe('the words of a run and its steps', () => {
  it('are each known to the panel, with the counts and the object they hold', () => {
    expect(syncOperationWords(syncRunWords(2))).toEqual({
      key: `${LIVE}.run`,
      params: { count: 2 },
    });
    expect(syncOperationWords(syncRunWords(1, 'Scheduled'))?.key).toBe(`${LIVE}.scheduled`);
    expect(syncOperationWords(syncRunWords(1, 'Pipeline'))?.key).toBe(`${LIVE}.pipeline`);
    expect(syncOperationWords(syncSimulationWords(3))?.key).toBe(`${LIVE}.simulation`);
    expect(syncOperationWords(syncRemovalWords(5, 0))).toEqual({
      key: `${LIVE}.removal`,
      params: { count: 5 },
    });
    expect(syncOperationWords(syncRemovalWords(5, 2))).toEqual({
      key: `${LIVE}.removalBack`,
      params: { count: 5, back: '2' },
    });
    expect(syncOperationWords(simulatingWords('Acme__Site__c'))).toEqual({
      key: `${LIVE}.simulating`,
      params: { apiName: 'Acme__Site__c' },
    });
    for (const operation of DML) {
      const [bulk, streamed] = (['Bulk', 'Streaming'] as const).map((how) =>
        syncOperationWords(jobWords(how, operation, 'Contact')),
      );
      expect(bulk?.params).toEqual({ apiName: 'Contact' });
      expect(streamed).toEqual(bulk);
    }
  });

  it('leave the panel no wording that nothing writes any more', async () => {
    const files = await filesSaid();
    expect(files).toEqual([
      expect.stringMatching(/^Case: Copying file 1 of 2 \(/),
      expect.stringMatching(/^Case: Copying attachment 2 of 2 \(/),
    ]);
    const every = [
      syncRunWords(2),
      syncRunWords(2, 'Scheduled'),
      syncRunWords(2, 'Pipeline'),
      syncSimulationWords(2),
      syncSimulationWords(2, 'Pipeline'),
      syncRemovalWords(2, 0),
      syncRemovalWords(2, 1),
      beforeRunProgressWords(42.4),
      simulatingWords('Account'),
      ...DML.map((operation) => jobWords('Bulk', operation, 'Account')),
      sentAgainWords('Account'),
      ...files,
    ];
    expect(every.filter((text) => !syncOperationWords(text))).toEqual([]);
    expect(every.map((text) => syncOperationWords(text)?.key).sort()).toEqual(syncOperationKeys());
  });
});
