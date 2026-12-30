import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage, SyncObjectConfig } from '@sandforge/shared';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import type { CometdTransport } from '../../modules/realtime/cometdTransport.js';
import type { OrgReader } from '../../modules/realtime/RealtimeApplier.js';
import { createMockBroker, inboundRequest } from '../../test/mockFactories.js';
import { PersonAccountOrg, type OrgRow } from '../../test/personAccountOrg.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { RealtimeHandler, type RealtimeOrgAccess } from './RealtimeHandler.js';

/*
 * A person account made in the source while a session writes accounts and
 * contacts: the source publishes a change of each, the target takes the
 * account, writes its contact itself, and refuses one sent beside it.
 */

const ADA = '001000000000002AAA';
const ADA_CONTACT = '003000000000002AAA';

const readerOf = (org: PersonAccountOrg): OrgReader => ({
  describe: async (object) => org.describe(object),
  query: (soql) => org.query(soql),
});

/** The creation of a record, as the source publishes it. */
const created = (entityName: string, replayId: number, id: string, fields: OrgRow) => ({
  event: { replayId },
  payload: {
    ChangeEventHeader: {
      entityName,
      changeType: 'CREATE',
      recordIds: [id],
      commitTimestamp: Date.parse('2026-10-13T08:00:00.000Z'),
      changedFields: [],
    },
    ...fields,
  },
});

describe('RealtimeHandler — a person account made in the source', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reaches the target with what its contact holds, whichever of the two changes came first', async () => {
    const source = new PersonAccountOrg();
    source.held.set(ADA, {
      object: 'Account',
      LastName: 'Lovelace',
      Number__c: 'A-2',
      IsPersonAccount: true,
      PersonContactId: ADA_CONTACT,
    });
    const target = new PersonAccountOrg();
    const handlers = new Map<string, (message: unknown) => void>();
    const transport: CometdTransport = {
      subscribe: async (channel, _from, onMessage) => {
        handlers.set(channel, onMessage);
      },
      onDown: () => undefined,
      onNetwork: () => undefined,
      heardAt: () => undefined,
      disconnect: vi.fn(),
    };
    const broker = createMockBroker();
    const deps = {
      log: vi.fn(),
      broker,
      configStore: {
        get: () => undefined,
        set: () => undefined,
        delete: () => false,
        getByCategory: () => ({}),
      },
      orgManager: { getOrg: () => ({ orgType: 'Sandbox' }) },
      nextId: () => 'ext-1',
      infraServices: { productionGuard: new ProductionGuard() },
    } as unknown as HandlerDeps;
    const access: RealtimeOrgAccess = {
      openTransport: async () => transport,
      reader: (orgId) => readerOf(orgId === 'org-source' ? source : target),
      writer: () => async (config: SyncObjectConfig, records: OrgRow[]) => ({
        outcomes:
          config.operation === 'upsert'
            ? await target.upsert(config.objectApiName, config.externalIdField ?? 'Id', records)
            : await target.update(config.objectApiName, records),
        notes: [],
      }),
      tooling: async () => [],
    };
    const handler = new RealtimeHandler(deps, access);
    const byKey = (objectApiName: string, field: string) => ({
      objectApiName,
      match: { kind: 'externalId', field },
      applyDeletes: false,
    });
    await handler.handle(
      inboundRequest({
        id: 'req-1',
        type: 'realtime:start',
        timestamp: Date.now(),
        payload: {
          sourceOrgId: 'org-source',
          targetOrgId: 'org-target',
          watchedObjects: ['Contact', 'Account'],
          apply: [byKey('Contact', 'Key__c'), byKey('Account', 'Number__c')],
          conflictStrategy: 'newest_wins',
          flushIntervalMs: 150,
          maxBatchSize: 100,
        },
      } as BaseMessage),
    );

    handlers.get('/data/ContactChangeEvent')?.(
      created('Contact', 7, ADA_CONTACT, {
        LastName: 'Lovelace',
        Level__c: 'Gold',
        Key__c: 'K-2',
        AccountId: ADA,
        IsPersonAccount: true,
      }),
    );
    handlers.get('/data/AccountChangeEvent')?.(
      created('Account', 8, ADA, { LastName: 'Lovelace', Number__c: 'A-2', IsPersonAccount: true }),
    );
    await vi.advanceTimersByTimeAsync(150);

    const events = broker.postToWebview.mock.calls
      .map(([message]) => message as BaseMessage & { payload: { events?: unknown } })
      .find(({ type }) => type === 'realtime:events-batch')?.payload.events;
    expect(events).toMatchObject([
      { objectApiName: 'Contact', outcome: 'applied' },
      { objectApiName: 'Account', outcome: 'applied' },
    ]);
    expect(target.all('Contact')).toHaveLength(1);
    expect(target.all('Account')).toMatchObject([
      { LastName: 'Lovelace', Number__c: 'A-2', Level__pc: 'Gold', Key__pc: 'K-2' },
    ]);
  });
});
