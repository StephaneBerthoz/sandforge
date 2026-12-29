import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BaseMessage, DataOpsAnonymizeResponse } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { SlicedOrg, asOneOrg, type SlicedRow } from '../../test/slicedOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * A masking of leads and contacts, begun once an emptying had deleted every
 * contact, and stopped with a lead the org refused. The contacts brought back
 * then were of an object it had found empty, whose Ids it had never read: its
 * resume took contacts for done, and left them in clear.
 */

const ORG = 'org-1';

function person(prefix: '003' | '00Q', n: number): SlicedRow {
  return {
    Id: `${prefix}${String(n).padStart(12, '0')}AAA`,
    LastName: `Quist ${n}`,
    CreatedDate: '2020-01-01T00:00:00.000Z',
  };
}

const CONTACT = person('003', 7);

type Result = DataOpsAnonymizeResponse['payload'];

describe('a masking stopped, of an object it found empty', () => {
  let dir: string;
  let deps: HandlerDeps;
  let handler: DataOpsHandler;
  let contacts: SlicedOrg;
  let leads: SlicedOrg;
  let refusing: boolean;
  let templateId: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'sandforge-found-empty-'));
    refusing = true;
    contacts = new SlicedOrg([], {
      objectApiName: 'Contact',
      keyPrefix: '003',
      fields: ['Id', 'LastName', 'CreatedDate'],
    });
    leads = new SlicedOrg([person('00Q', 1), person('00Q', 2)], {
      objectApiName: 'Lead',
      rule: ({ Id }) => (refusing && String(Id).endsWith('2AAA') ? 'Not now.' : undefined),
    });
    vi.mocked(getJsforceConnection).mockResolvedValue(
      Object.assign(asOneOrg([leads, contacts]), {
        tooling: { query: async () => ({ done: true, records: [] }) },
      }) as never,
    );
    const config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    let ids = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn(() => ({ alias: 'ORG', orgType: 'Sandbox' })) },
      orgRegistry: {},
      configStore: config,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      services: { getSandforgeSetting: (_key: string, fallback: unknown) => fallback },
      infraServices: {
        productionGuard: new ProductionGuard({ requestConfirmation: vi.fn(async () => false) }),
        backgroundRegistry: new BackgroundOperationRegistry(),
      },
      nextId: () => String(++ids),
    } as unknown as HandlerDeps;
    handler = new DataOpsHandler(deps);
    handler.setBackupRecordStore(new BackupRecordStore(nodeBackupFiles(dir)));
    handler.setDuplicatesSettle(0);
    handler.setTargetAutomation({
      read: async (_org, objects) => ({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      }),
    });
    const saved = await send('dataops:anonymization-template:save', {
      name: 'names',
      rules: ['Lead', 'Contact'].map((name) => ({
        fieldPattern: `${name}.LastName`,
        ruleType: 'fake',
      })),
    });
    templateId = (saved.template as { id: string }).id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  async function send(
    type: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const post = vi.mocked(deps.broker.postToWebview);
    post.mockClear();
    await handler.handle(
      inboundRequest({
        id: `${type}-${String(Math.random()).slice(2)}`,
        type,
        timestamp: Date.now(),
        payload,
      } as unknown as BaseMessage),
    );
    const answer = post.mock.calls
      .map(([message]) => message as unknown as { type: string; payload: Record<string, unknown> })
      .filter((message) => message.type === `${type}:response` || message.type.endsWith('error'))
      .at(-1);
    if (!answer) throw new Error(`${type} was not answered`);
    return answer.payload;
  }

  const mask = async (more: Record<string, unknown>): Promise<Result> =>
    (await send('dataops:anonymize', {
      orgId: ORG,
      templateId,
      objects: ['Lead', 'Contact'],
      ...more,
    })) as unknown as Result;

  it.each([
    ['of whole objects', { snapshot: true }, 'forgotten'],
    ['in slices', { slices: true }, 'slices'],
  ] as const)(
    'one %s masks the records of it brought back from the recycle bin since',
    async (_which, how, told) => {
      expect(await mask(how)).toMatchObject({ status: 'partial', recordsProcessed: 1 });

      // Its preview counts it, then the undo of the emptying brings it back.
      const [rehearsed] = handler.runsPutBack(ORG).rehearsed(vi.fn());
      await rehearsed.beforeUndelete([CONTACT.Id]);
      expect(rehearsed.touched).toBe(true);
      const runs = handler.runsPutBack(ORG);
      await runs.beforeUndelete([CONTACT.Id]);
      expect(runs.counts()).toMatchObject(
        told === 'forgotten'
          ? { forgotten: true }
          : { forgotten: false, maskAgain: new Map([[expect.any(String), 1]]) },
      );
      contacts.insert({ ...CONTACT });
      refusing = false;

      const { checkpoint } = await send('dataops:anonymize:coverage', {
        orgId: ORG,
        templateId,
        objects: ['Lead', 'Contact'],
      });
      // One of whole objects starts over, one in slices is resumed.
      expect(checkpoint === undefined).toBe(told === 'forgotten');
      const again = await mask(
        checkpoint ? { ...how, resumeFrom: (checkpoint as { id: string }).id } : how,
      );

      expect(again).toMatchObject({ status: 'success' });
      expect(contacts.rows.map((row) => row.LastName)).not.toContain(CONTACT.LastName);
      expect(leads.rows.filter((row) => String(row.LastName).startsWith('Quist'))).toEqual([]);
    },
  );
});
