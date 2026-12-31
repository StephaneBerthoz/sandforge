import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage, MaskingWaiting } from '@sandforge/shared';

import { ConfigStore } from '../../core/storage/ConfigStore.js';
import type { BackupRecordStore } from '../../modules/dataops/BackupRecordStore.js';
import { backupsAwaited } from '../../modules/dataops/backupsAwaited.js';
import { BackupSetStore, type BackupSlice } from '../../modules/dataops/slices/backupSet.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import {
  DataOpsBackupsHandler,
  RESTORE_BATCH_SIZE,
  type BackupExpired,
  type BackupMeta,
} from './DataOpsBackupsHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';

const DAY = 24 * 60 * 60_000;

const post = vi.fn<(message: BaseMessage) => void>();
const saveStream = vi.fn();
const busy = vi.fn<(orgId: string) => boolean>();
const deletedKeys = vi.fn(async (_setId: string) => undefined);
let config: ConfigStore;
let records: BackupRecordStore | undefined;
/** The maskings of `org-1` that did not end. */
let waiting: MaskingWaiting[];
let kept: DataOpsBackupsHandler;

/** A message the page sends. */
function asked(type: string, payload: Record<string, unknown>): InboundRequest {
  return inboundRequest({
    id: 'ask-1',
    type,
    timestamp: Date.now(),
    payload,
  } as BaseMessage);
}

/** Keep a backup of one contact, taken `ago` milliseconds before now. */
function keep(id: string, ago: number, more: Partial<BackupMeta> = {}): void {
  config.set(`backup:${id}`, {
    operationId: id,
    orgId: 'org-1',
    timestamp: new Date(Date.now() - ago).toISOString(),
    totalRecords: 1,
    objects: [{ objectApiName: 'Contact', recordCount: 1 }],
    ...more,
  } satisfies BackupMeta);
  config.set(`backup:${id}:Contact`, [{ Id: '003000000000001', LastName: 'A' }]);
}

/** Keep a set of one slice of contacts, its snapshot beside it. */
function keepSet(setId: string, ago: number): void {
  const at = new Date(Date.now() - ago).toISOString();
  const snapshotId = `${setId}-s0001`;
  const slice: BackupSlice = {
    index: 1,
    lastId: '003000000000001AAA',
    rows: 1,
    snapshotId,
    state: 'snapshotted',
    masked: 0,
    refused: 0,
    deletedSince: 0,
    nothingToMask: 0,
    sizeUsed: 1000,
  };
  new BackupSetStore(config).save({
    setId,
    kind: 'backup',
    orgId: 'org-1',
    size: 1000,
    state: 'done',
    startedAt: at,
    serverStartedAt: at,
    lastActivityAt: at,
    requestsSpent: 4,
    objects: [{ objectApiName: 'Contact', done: true, slices: [slice] }],
  });
  keep(snapshotId, ago, { origin: 'slice', setId, slice: { index: 1, size: 1 } });
}

/** A masking of contacts that stopped before its end, and that a resume carries on. */
const stopped = (id: string, more: Partial<MaskingWaiting> = {}): MaskingWaiting => ({
  id,
  templateId: 'tpl-1',
  templateName: 'GDPR',
  objects: ['Contact'],
  resume: {},
  ...more,
});

/** The ids of the backups kept, by their metadata. */
const ids = (): string[] =>
  config
    .getKeysByPrefix('backup:')
    .map((key) => key.slice('backup:'.length))
    .filter((id) => !id.includes(':'))
    .sort();

beforeEach(() => {
  vi.clearAllMocks();
  busy.mockReturnValue(false);
  records = undefined;
  waiting = [];
  config = new ConfigStore(new InMemoryConfigStoreBackend());
  config.initialize();
  let next = 0;
  const deps = {
    log: vi.fn(),
    broker: { postToWebview: post },
    configStore: config,
    orgManager: { getOrg: () => undefined, getAllOrgs: () => [] },
    services: { getSandforgeSetting: (_key: string, otherwise: unknown) => otherwise },
    nextId: () => String(++next),
  } as unknown as HandlerDeps;
  kept = new DataOpsBackupsHandler(
    deps,
    {
      records: () => records,
      runKeys: () => ({
        save: async () => undefined,
        load: async () => undefined,
        delete: deletedKeys,
      }),
      awaited: (orgId) => backupsAwaited(orgId === 'org-1' ? waiting : []),
      onCommandLine: () => false,
      busy,
      busyMessage: (orgId, otherwise) =>
        orgId === 'org-1' ? `A masking run in slices writes to ${orgId}.` : otherwise,
    },
    { saveStream },
  );
});

describe('the backups kept', () => {
  it('are listed newest first, a slice under its set, those of another org left out', async () => {
    keep('older', 3 * DAY);
    keep('newer', DAY);
    keep('of-another', DAY, { orgId: 'org-2' });
    keepSet('set-1', 2 * DAY);

    expect(await kept.handle(asked('backup:list', { orgId: 'org-1' }))).toBe(true);

    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toMatchObject({
      type: 'backup:list:result',
      payload: {
        backups: [{ operationId: 'newer' }, { operationId: 'older' }],
        sets: [{ setId: 'set-1' }],
      },
    });
  });

  it('answer nothing else of what DataOps is asked', async () => {
    for (const type of ['dataops:rollback', 'backup:execute', 'backup:objects']) {
      expect(kept.takes(type)).toBe(false);
      expect(await kept.handle(asked(type, { orgId: 'org-1' }))).toBe(false);
    }
    expect(post).not.toHaveBeenCalled();
  });

  it('are deleted by the ids named, a set with its slices and its key', async () => {
    keep('one', DAY);
    keep('two', DAY);
    keepSet('set-1', DAY);

    await kept.handle(asked('backup:delete', { orgId: 'org-1', operationIds: ['one', 'set-1'] }));

    expect(post.mock.calls[0][0]).toMatchObject({
      type: 'backup:delete:result',
      payload: { orgId: 'org-1', deleted: ['one', 'set-1'] },
    });
    expect(ids()).toEqual(['two']);
    expect(config.get('backup:one:Contact')).toBeUndefined();
    expect(deletedKeys).toHaveBeenCalledWith('set-1');
    expect(new BackupSetStore(config).list('org-1')).toEqual([]);
  });

  it('stay while a run holds them, which the refusal names', async () => {
    keep('one', DAY);
    busy.mockReturnValue(true);

    await kept.handle(asked('backup:delete', { orgId: 'org-1' }));

    expect(post.mock.calls[0][0]).toMatchObject({
      type: 'dataops:error',
      payload: { code: 'BACKUP_BUSY', message: 'A masking run in slices writes to org-1.' },
    });
    expect(ids()).toEqual(['one']);
  });

  it('are read a batch at a time, from the files when they are there, from the config store before', async () => {
    const held = Array.from({ length: RESTORE_BATCH_SIZE + 1 }, (_, i) => ({ Id: `c-${i}` }));
    config.set('backup:one:Contact', held);
    const read = async (): Promise<number[]> => {
      const sizes: number[] = [];
      for await (const batch of await kept.batches('one', 'Contact')) sizes.push(batch.length);
      return sizes;
    };

    expect(await read()).toEqual([RESTORE_BATCH_SIZE, 1]);
    expect(await kept.firstRecord('one', 'Contact', {})).toEqual({ Id: 'c-0' });
    expect(await kept.firstRecord('none', 'Contact', {})).toBeUndefined();

    records = {
      batches: async () =>
        (async function* () {
          yield [{ Id: 'of-the-file' }];
        })(),
    } as unknown as BackupRecordStore;
    expect(await read()).toEqual([1]);
    expect(await kept.firstRecord('one', 'Contact', {})).toEqual({ Id: 'of-the-file' });
  });

  it('go by number after a backup, the oldest first, but what a Sync wrote over, a checkpoint and a slice', async () => {
    for (let i = 1; i <= 11; i++) keep(`b${String(i).padStart(2, '0')}`, (20 - i) * DAY);
    keep('of-a-sync', 25 * DAY, { origin: 'sync', runId: 'run-1' });
    keep('of-a-checkpoint', 25 * DAY, { origin: 'checkpoint' });
    keepSet('set-1', 25 * DAY);

    await kept.pruneAfter('org-1');

    expect(ids()).toEqual([
      ...Array.from({ length: 10 }, (_, i) => `b${String(i + 2).padStart(2, '0')}`),
      'of-a-checkpoint',
      'of-a-sync',
      'set-1-s0001',
    ]);
  });

  it('go by the number of their org alone, those of another one its name reached before left to their age', async () => {
    const [ORG, BEFORE] = ['00D000000000001AAA', '00D000000000002AAA'];
    keep('before-1', 30 * DAY, { organizationId: BEFORE });
    keep('before-2', 29 * DAY, { organizationId: BEFORE });
    keep('of-no-org-said', 28 * DAY);
    for (let i = 1; i <= 10; i++) {
      // A session may say an id in its fifteen characters.
      const organizationId = i % 2 === 0 ? ORG : ORG.slice(0, 15);
      keep(`b${String(i).padStart(2, '0')}`, (20 - i) * DAY, { organizationId });
    }

    await kept.pruneAfter('org-1');

    expect(ids()).toEqual([
      ...Array.from({ length: 10 }, (_, i) => `b${String(i + 1).padStart(2, '0')}`),
      'before-1',
      'before-2',
    ]);
  });

  it('go by age, said one by one to whoever listens, but those of an org a run holds', async () => {
    config.set('backupRetention:since', new Date(Date.now() - 500 * DAY).toISOString());
    keep('old', 31 * DAY);
    keep('held', 31 * DAY, { orgId: 'org-2' });
    keep('fresh', DAY);
    keepSet('set-old', 31 * DAY);
    busy.mockImplementation((orgId) => orgId === 'org-2');
    const heard: string[] = [];
    kept.setExpiryListener(({ operationId }) => heard.push(operationId));

    await kept.sweep();

    expect(heard).toEqual(['old', 'set-old']);
    expect(ids()).toEqual(['fresh', 'held']);
  });

  describe('that a masking which did not end reads to go on', () => {
    /** What the handler answered, by its place. */
    const answered = <T>(at: number): T =>
      (post.mock.calls[at]?.[0] as BaseMessage & { payload: T }).payload;

    beforeEach(() => {
      keep('mask-1-snapshot', 2 * DAY);
      keep('other', DAY);
      keepSet('set-1', 2 * DAY);
      waiting = [stopped('mask-1'), stopped('mask-2', { setId: 'set-1' })];
    });

    it('are listed with it', async () => {
      await kept.handle(asked('backup:list', { orgId: 'org-1' }));

      const { backups, sets } = answered<{
        backups: Array<{ operationId: string; awaitedBy?: MaskingWaiting }>;
        sets: Array<{ awaitedBy?: MaskingWaiting }>;
      }>(0);
      expect(backups.map(({ operationId, awaitedBy }) => [operationId, awaitedBy?.id])).toEqual([
        ['other', undefined],
        ['mask-1-snapshot', 'mask-1'],
      ]);
      expect(sets.map(({ awaitedBy }) => awaitedBy?.id)).toEqual(['mask-2']);
    });

    it.each([
      { asked: 'the snapshot named', operationIds: ['other', 'mask-1-snapshot'], of: ['mask-1'] },
      { asked: 'the set named', operationIds: ['set-1'], of: ['mask-2'] },
      { asked: 'every backup of the org', operationIds: undefined, of: ['mask-1', 'mask-2'] },
    ])(
      'are deleted only once that is accepted, nothing else gone meanwhile: $asked',
      async ({ operationIds, of }) => {
        const all = ids();
        const payload = { orgId: 'org-1', ...(operationIds ? { operationIds } : {}) };

        await kept.handle(asked('backup:delete', payload));

        expect(post.mock.calls[0][0]).toMatchObject({
          type: 'dataops:error',
          payload: { code: 'BACKUP_AWAITED', awaitedBy: of.map((id) => ({ id })) },
        });
        expect(ids()).toEqual(all);

        await kept.handle(asked('backup:delete', { ...payload, acceptWaitingMasking: true }));

        expect(post.mock.calls[1][0]).toMatchObject({ type: 'backup:delete:result' });
        const { deleted } = answered<{ deleted: string[] }>(1);
        expect([...deleted].sort()).toEqual(
          [...(operationIds ?? ['mask-1-snapshot', 'other', 'set-1'])].sort(),
        );
      },
    );

    it('are deleted without a word when another one of the org is all that is asked', async () => {
      await kept.handle(asked('backup:delete', { orgId: 'org-1', operationIds: ['other'] }));

      expect(post.mock.calls[0][0]).toMatchObject({ type: 'backup:delete:result' });
      expect(ids()).toEqual(['mask-1-snapshot', 'set-1-s0001']);
    });

    it('hold no deletion of the org for a masking that kept no snapshot', async () => {
      waiting = [stopped('mask-without')];

      await kept.handle(asked('backup:delete', { orgId: 'org-1' }));

      expect(post.mock.calls[0][0]).toMatchObject({ type: 'backup:delete:result' });
      expect(ids()).toEqual([]);
    });

    it('stay while it still writes, accepted or not', async () => {
      waiting = [stopped('mask-1', { goesOn: true })];

      await kept.handle(
        asked('backup:delete', {
          orgId: 'org-1',
          operationIds: ['mask-1-snapshot'],
          acceptWaitingMasking: true,
        }),
      );

      expect(post.mock.calls[0][0]).toMatchObject({ payload: { code: 'BACKUP_BUSY' } });
      expect(ids()).toContain('mask-1-snapshot');
    });

    it('are left by the retention by age, each said, until the masking has ended', async () => {
      config.set('backupRetention:since', new Date(Date.now() - 500 * DAY).toISOString());
      keep('mask-1-snapshot', 31 * DAY);
      keep('other', 31 * DAY);
      keepSet('set-1', 31 * DAY);
      const heard: BackupExpired[] = [];
      kept.setExpiryListener((expired) => heard.push(expired));

      await kept.sweep();

      expect(ids()).toEqual(['mask-1-snapshot', 'set-1-s0001']);
      expect(
        heard.map(({ operationId, orgId, awaitedBy }) => [operationId, orgId, awaitedBy?.id]),
      ).toEqual([
        ['mask-1-snapshot', 'org-1', 'mask-1'],
        ['other', undefined, undefined],
        ['set-1', 'org-1', 'mask-2'],
      ]);

      waiting = [];
      await kept.sweep();

      expect(ids()).toEqual([]);
    });

    it('are left by the retention by number, said too', async () => {
      for (let i = 1; i <= 10; i++) keep(`b${String(i).padStart(2, '0')}`, (20 - i) * 60_000);
      const heard: BackupExpired[] = [];
      kept.setExpiryListener((expired) => heard.push(expired));

      await kept.pruneAfter('org-1');

      expect(ids()).toContain('mask-1-snapshot');
      expect(ids()).not.toContain('other');
      expect(heard).toMatchObject([
        { operationId: 'mask-1-snapshot', orgId: 'org-1', awaitedBy: { id: 'mask-1' } },
      ]);
      expect(heard[0]).not.toHaveProperty('days');
    });
  });
});
