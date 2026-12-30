import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrgTypeAndEdition } from '@sandforge/shared';

import { ConfigStore } from '../../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../../test/InMemoryConfigStoreBackend.js';
import {
  EMPTY_ORG_ID,
  MemoryEmptyOrg,
  SALES,
  emptySalesSpecs,
  fakeId,
} from '../../../test/memoryEmptyOrg.js';
import { openMasking } from '../../../test/openMasking.js';
import { BackupRecordStore, nodeBackupFiles } from '../BackupRecordStore.js';
import { MaskingCheckpointStore } from '../MaskingCheckpointStore.js';
import { runsPutBackOf } from '../maskingsAhead.js';
import type { MaskingsTold } from '../maskingsTold.js';
import { MaskingJournals } from '../maskingWriteAhead.js';
import { EmptyJournalStore, newEmptyRunId, type EmptyJournal } from './emptyJournal.js';
import { previewUndoEmpty } from './emptyUndoAhead.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const SANDBOX: OrgTypeAndEdition = { orgType: 'Sandbox' };

describe('what the undo of an emptying would bring back', () => {
  let root: string;
  let org: MemoryEmptyOrg;
  let store: EmptyJournalStore;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'sandforge-empty-undo-ahead-'));
    org = new MemoryEmptyOrg(emptySalesSpecs());
    store = new EmptyJournalStore(join(root, 'empty'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** An emptying of the accounts, their contacts gone along with them. */
  async function emptied(
    deleteMode: 'recycle' | 'hard' = 'recycle',
    more: Pick<EmptyJournal['head'], 'undoLost'> = {},
  ): Promise<EmptyJournal> {
    const at = new Date(org.nowMs);
    const journal = await store.begin(EMPTY_ORG_ID, {
      runId: newEmptyRunId(at),
      orgName: 'dev',
      startedAt: at.toISOString(),
      readAt: at.toISOString(),
      previewId: 'ep-1',
      mode: 'objects',
      deleteMode,
      request: { mode: 'objects', objects: ['Account'] },
      passes: [{ objectApiName: 'Account', records: 2 }],
      toDraftAlong: [],
      beforeParent: [],
      ...more,
    });
    await journal.attempt(false, at);
    for (const id of [SALES.account1, SALES.account2]) org.memory.trash('Account', id);
    await journal.settled('Account', [SALES.account1, SALES.account2], []);
    await journal.ended('success', [], at);
    return journal;
  }

  function previewOf(
    runId: string,
    maskings?: Pick<MaskingsTold, 'rehearsed'>,
    registered: OrgTypeAndEdition = SANDBOX,
  ) {
    return previewUndoEmpty(
      {
        org,
        orgId: 'org-1',
        orgName: 'dev',
        registered,
        store,
        maskingRuns: () => maskings as MaskingsTold | undefined,
      },
      runId,
    );
  }

  it('counts the records per object, and names the masking left stopped that takes the contacts coming back with their accounts again, nothing written', async () => {
    const journal = await emptied();
    const config = new ConfigStore(new InMemoryConfigStoreBackend());
    const { set, listed } = openMasking(config, root, {
      orgId: 'org-1',
      objectApiName: 'Contact',
      field: 'LastName',
      lastId: fakeId('003', 99),
      lastActivityAt: new Date(org.nowMs + 60_000).toISOString(),
    });
    const before = set();
    const maskings = runsPutBackOf({
      orgId: 'org-1',
      config,
      journals: new MaskingJournals({
        backups: () => join(root, 'backups'),
        checkpoints: () => new MaskingCheckpointStore(config),
        log: () => undefined,
        snapshots: () => ({ taken: [], has: () => false }),
        setOpen: () => false,
        writtenByOthers: () => [],
      }),
      templateRules: () => undefined,
      files: new BackupRecordStore(nodeBackupFiles(root)),
    });

    expect(await previewOf(journal.head.runId, maskings)).toEqual({
      preview: {
        runId: journal.head.runId,
        objects: [{ objectApiName: 'Account', records: 2 }],
        maskings: {
          inClear: [{ objectApiName: 'Contact', records: 2, along: 2 }],
          slices: [{ setId: 'set-1', maskAgain: 2 }],
        },
      },
    });
    expect(org.live('Account')).toEqual([]);
    expect(set()).toEqual(before);
    expect(await listed()).toEqual([]);
    expect((await journal.state()).undone).toBeFalsy();
  });

  it('says what stays deleted whatever the bin holds, as the preview of the emptying did, and that the undo would end partial', async () => {
    const lost = { objectApiName: 'Case', field: 'AccountId', parent: 'Account' };
    const journal = await emptied('recycle', {
      undoLost: [
        { ...lost, reason: 'restricted', records: 1 },
        { objectApiName: 'Attachment', reason: 'notRestorable', records: 0 },
      ],
    });

    expect(await previewOf(journal.head.runId)).toEqual({
      preview: {
        runId: journal.head.runId,
        objects: [{ objectApiName: 'Account', records: 2 }],
        previewedLost: [{ ...lost, reason: 'restricted', records: { records: 1 } }],
        wouldEnd: 'partial',
      },
    });
  });

  it('names no masking where none is left stopped, and asks the recycle bin nothing', async () => {
    const journal = await emptied();
    const queryDeleted = vi.spyOn(org, 'queryDeleted');

    expect(await previewOf(journal.head.runId)).toEqual({
      preview: {
        runId: journal.head.runId,
        objects: [{ objectApiName: 'Account', records: 2 }],
      },
    });
    expect(queryDeleted).not.toHaveBeenCalled();
  });

  it('is refused as the undo itself: of production, of a run that is gone, not the last, deleted for good or undone already', async () => {
    const refusalOf = async (...asked: Parameters<typeof previewOf>): Promise<string> => {
      const answer = await previewOf(...asked);
      return 'refusal' in answer ? answer.refusal.code : 'none';
    };
    const first = await emptied();
    expect(await refusalOf(first.head.runId, undefined, { orgType: 'Production' })).toBe(
      'PRODUCTION',
    );
    await first.undone('success', new Date(org.nowMs));
    expect(await refusalOf(first.head.runId)).toBe('UNDO_UNAVAILABLE');

    org = new MemoryEmptyOrg(emptySalesSpecs());
    org.advance(60_000);
    const last = await emptied('hard');
    expect(await refusalOf(first.head.runId)).toBe('NOT_LAST_RUN');
    expect(await refusalOf(last.head.runId)).toBe('UNDO_UNAVAILABLE');
  });
});
