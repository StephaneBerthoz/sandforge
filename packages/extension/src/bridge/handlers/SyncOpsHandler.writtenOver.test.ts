/**
 * A Sync run that anonymizes and writes over contacts its target already
 * holds under real names: what their feed and their field history say of
 * them once it has written, and what its result says of it.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncConfig, SyncOperation } from '@sandforge/shared';
import { SyncOpsHandler } from './SyncOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { SyncOrchestrator } from '../../modules/sync/SyncOrchestrator.js';
import type { SyncOrchestratorDeps } from '../../modules/sync/SyncOrchestrator.js';
import { nodeSyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import { clearDescribeCache } from '../../core/connection/describeCache.js';
import { writtenOverOrgs, type WrittenOverOrgs } from '../../test/writtenOverOrgs.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

/** A target whose automation runs nothing on the objects written. */
const QUIET_TARGET = {
  read: async () => ({
    objectsRead: [],
    objects: [],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 0,
    requests: 0,
  }),
};

function config(operation: SyncOperation, anonymize: boolean): SyncConfig {
  return {
    id: 'cfg-over',
    name: 'contacts',
    description: '',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    direction: 'source_to_target',
    mode: 'full',
    anonymize,
    objects: [
      {
        objectApiName: 'Contact',
        operation,
        ...(operation === 'upsert' ? { externalIdField: 'Key__c' } : {}),
        batchSize: 200,
        fieldMappings: [],
        transformRules: [],
        excludedFields: [],
        addOnFields: [],
        insertOrder: 0,
      },
    ],
    conflictStrategy: 'source_wins',
    enableRollback: false,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  };
}

describe('a Sync run that anonymizes, over records its target holds under real names', () => {
  let dir: string;
  let id = 0;
  const data = new Map<string, unknown>();

  function handlerOver(orgs: WrittenOverOrgs): SyncOpsHandler {
    vi.mocked(getJsforceConnection).mockImplementation(
      async (orgId: string) => (orgId === 'src-org' ? orgs.source : orgs.target) as never,
    );
    const handler = new SyncOpsHandler({
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: () => ({ orgType: 'Sandbox' }) },
      orgRegistry: {},
      configStore: {
        get: (key: string) => data.get(key),
        set: (key: string, value: unknown) => void data.set(key, structuredClone(value)),
        delete: (key: string) => data.delete(key),
        has: (key: string) => data.has(key),
        getByCategory: () => ({}),
        getAllKeys: () => [...data.keys()],
      },
      secretVault: { getSecret: async () => undefined, storeSecret: async () => {} },
      infraServices: { productionGuard: new ProductionGuard() },
      services: {
        getSandforgeSetting: (_key: string, fallback: unknown) => fallback,
        syncOrchestrator: (d: SyncOrchestratorDeps) => new SyncOrchestrator(d),
      },
      nextId: () => `out-${++id}`,
    } as unknown as HandlerDeps);
    handler.setTargetAutomation(QUIET_TARGET);
    handler.setRunCreations(nodeSyncRunCreations(dir));
    return handler;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    clearDescribeCache();
    data.clear();
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-over-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each(['update', 'upsert'] as const)(
    'has an %s make no post that says the real name, and says the lines of history that do',
    async (operation) => {
      const orgs = writtenOverOrgs();
      const ran = await handlerOver(orgs).executeScheduled(config(operation, true), 'schedule');

      const names = [...orgs.held.values()].map((contact) => String(contact.LastName));
      expect(names).toHaveLength(3);
      expect(names.filter((name) => /Quillhaven|Doe/.test(name))).toEqual([]);
      expect(orgs.followed.posts).toEqual([]);
      expect(ran.anonymization?.historyLeft).toEqual([
        { objectApiName: 'Contact', historyObject: 'ContactHistory', left: 3 },
      ]);
    },
  );

  it('says the posts of before, those people commented on apart, and never what they hold', async () => {
    const orgs = writtenOverOrgs();
    const [first, second] = [...orgs.held.keys()];
    const change = { FieldName: 'Contact.LastName', OldValue: 'Ada', NewValue: 'Quillhaven' };
    orgs.followed.post({ ParentId: first, changes: [change] });
    orgs.followed.post({ ParentId: second, changes: [change], CommentCount: 2 });

    const ran = await handlerOver(orgs).executeScheduled(config('update', true), 'schedule');

    expect(ran.anonymization?.historyLeft).toContainEqual({
      ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true },
      ...{ left: 2, commented: 1 },
    });
    expect(JSON.stringify(ran)).not.toMatch(/Quillhaven|Ada/);
    // It deletes none of them: only a masking asked to does.
    expect(orgs.followed.posts).toHaveLength(2);
  });

  it('writes one that does not anonymize as before, its posts made and nothing counted', async () => {
    const orgs = writtenOverOrgs();
    const ran = await handlerOver(orgs).executeScheduled(config('update', false), 'schedule');

    expect(orgs.followed.soapCalls).toEqual([]);
    expect(orgs.followed.posts).toHaveLength(3);
    expect(ran.anonymization).toBeUndefined();
    expect(orgs.asked.filter((soql) => /History|FeedItem/.test(soql))).toEqual([]);
  });
});
