import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import type { BaseMessage } from '@sandforge/shared';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';

const ORG = '00Dxx0000001234EAA';

/** A request of the page, as the broker hands it on. */
function asked(payload: Record<string, unknown>, id: string) {
  return inboundRequest({ id, type: 'dataops:copies', timestamp: 0, payload } as BaseMessage);
}

const made: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A handler over the panel's store, holding a backup of the org, on a
 * machine whose command line kept a snapshot of it under its alias.
 */
function harness() {
  const journal = mkdtempSync(join(tmpdir(), 'sandforge-copies-handler-test-'));
  made.push(journal);
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', journal);
  mkdirSync(join(journal, 'backups'), { recursive: true });
  writeFileSync(
    join(journal, 'backups', 'snapshots.json'),
    JSON.stringify({
      'backup:cli-op-1': {
        value: JSON.stringify({
          operationId: 'cli-op-1',
          orgId: 'DEV-SB',
          timestamp: '2026-11-19T10:00:00.000Z',
          totalRecords: 4,
          objects: [{ objectApiName: 'Contact', recordCount: 4 }],
        }),
        category: 'general',
      },
    }),
  );
  const config = new ConfigStore(new InMemoryConfigStoreBackend());
  config.initialize();
  config.set('backup:op-window', {
    operationId: 'op-window',
    orgId: 'registry-1',
    organizationId: ORG,
    timestamp: '2026-11-22T10:00:00.000Z',
    totalRecords: 2,
    objects: [{ objectApiName: 'Lead', recordCount: 2 }],
  });
  let id = 0;
  const posted: Array<BaseMessage & { payload?: unknown }> = [];
  const deps = {
    log: vi.fn(),
    broker: { postToWebview: (message: BaseMessage) => posted.push(message) },
    orgManager: {
      getOrg: (orgId: string) =>
        orgId === 'registry-1'
          ? { id: 'registry-1', alias: 'DEV-SB', username: 'admin@example.com', orgId: ORG }
          : undefined,
    },
    configStore: config,
    services: { getSandforgeSetting: (_key: string, fallback: unknown) => fallback },
    infraServices: {},
    nextId: () => `id-${++id}`,
  } as unknown as HandlerDeps;
  return { handler: new DataOpsHandler(deps), posted, journal };
}

describe('dataops:copies', () => {
  it('answers what this machine keeps of the org, the panel’s backups and the command line’s snapshots alike', async () => {
    const { handler, posted, journal } = harness();

    const handled = await handler.handle(asked({ orgId: 'registry-1' }, 'req-1'));

    expect(handled).toBe(true);
    const answer = posted.find((m) => m.type === 'dataops:copies:response');
    expect(answer?.correlationId).toBe('req-1');
    expect(answer?.payload).toEqual({
      organizationIds: [ORG],
      copies: [
        {
          kind: 'backup',
          id: 'op-window',
          takenAt: '2026-11-22T10:00:00.000Z',
          records: 2,
          objects: ['Lead'],
          organizationId: ORG,
        },
        {
          kind: 'snapshot',
          id: 'cli-op-1',
          takenAt: '2026-11-19T10:00:00.000Z',
          records: 4,
          objects: ['Contact'],
          folder: join(journal, 'backups'),
        },
      ],
      unread: [],
    });
  });

  it('keeps the copies taken up to the instant asked: those that hold the values of before', async () => {
    const { handler, posted } = harness();

    await handler.handle(
      asked({ orgId: 'registry-1', before: '2026-11-20T00:00:00.000Z' }, 'req-2'),
    );

    const answer = posted.find((m) => m.type === 'dataops:copies:response');
    expect(answer?.payload).toMatchObject({
      before: '2026-11-20T00:00:00.000Z',
      copies: [{ kind: 'snapshot', id: 'cli-op-1' }],
    });
  });

  it('refuses an instant that is not one, reading nothing', async () => {
    const { handler, posted } = harness();

    await handler.handle(asked({ orgId: 'registry-1', before: 'yesterday' }, 'req-3'));

    expect(posted.map((m) => m.type)).toEqual(['dataops:error']);
  });
});
