/**
 * A CSV file of emails exported from another org names the tasks of that org.
 * Salesforce takes them as they are, and nobody can then delete the emails, nor
 * their cases: such a row is kept back, and said with its row and column.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage } from '@sandforge/shared';
import { SeedCsvHandler } from './SeedCsvHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));

const writer = vi.hoisted(() => ({
  insert: vi.fn(),
  upsert: vi.fn(),
  limitCost: vi.fn(),
}));
vi.mock('../../modules/sync/BulkDataWriter.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../modules/sync/BulkDataWriter.js')>()),
  BulkDataWriter: vi.fn().mockImplementation(function () {
    return writer;
  }),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

const HERE = '00T000000000001AAA';
const OF_ANOTHER_ORG = '00T000000000002AAA';
const VISIT = 'a0V000000000001AAA';
const VISIT_ELSEWHERE = 'a0V000000000002AAA';

describe('SeedCsvHandler, emails that name a task', () => {
  let deps: HandlerDeps;
  let handler: SeedCsvHandler;

  const posted = (type: string) =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
      .filter((m) => m.type === type);

  beforeEach(() => {
    vi.clearAllMocks();
    let id = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn() },
      orgRegistry: {},
      configStore: { get: vi.fn(), set: vi.fn() },
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      infraServices: { productionGuard: new ProductionGuard() },
      nextId: () => String(++id),
    } as unknown as HandlerDeps;
    vi.mocked(getJsforceConnection).mockResolvedValue({
      describe: vi.fn().mockResolvedValue({ name: 'EmailMessage', fields: [] }),
      query: vi.fn(async (soql: string) => {
        const records = /FROM (Task|Visit__c)/.exec(soql)
          ? [HERE, VISIT].filter((id) => soql.includes(id)).map((Id) => ({ Id }))
          : [];
        return { records, totalSize: records.length, done: true };
      }),
      describeGlobal: vi.fn(async () => ({ sobjects: [{ name: 'Visit__c', keyPrefix: 'a0V' }] })),
    } as never);
    writer.insert.mockImplementation(async (_object: string, rows: unknown[]) =>
      rows.map((_, n) => ({ id: `02s${String(n).padStart(12, '0')}AAA`, success: true })),
    );
    handler = new SeedCsvHandler(deps);
    handler.setTargetAutomation({
      read: async (_orgId: string, objects: readonly string[]) => ({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 1,
      }),
    });
  });

  it('writes the emails whose task or related record the org holds, and keeps the others back', async () => {
    const column = (name: string, type: string) => ({
      csvHeader: name,
      sfFieldApiName: name,
      sfFieldType: type,
      sfFieldLength: 255,
    });
    await handler.handle(
      inboundRequest({
        id: 'msg-1',
        type: 'seed:csv:execute',
        timestamp: 1,
        payload: {
          orgId: 'tgt-org',
          objectApiName: 'EmailMessage',
          records: [
            { Subject: 'From another org', ActivityId: OF_ANOTHER_ORG },
            { Subject: 'Of this org', ActivityId: HERE },
            { Subject: 'On a visit of this org', RelatedToId: VISIT },
            { Subject: 'On a visit of another org', RelatedToId: VISIT_ELSEWHERE },
          ],
          columnMappings: [
            column('Subject', 'string'),
            column('ActivityId', 'reference'),
            column('RelatedToId', 'reference'),
          ],
        },
      } as BaseMessage),
    );

    expect(posted('seed:csv:error')).toEqual([]);
    expect(writer.insert.mock.calls[0][1]).toEqual([
      { Subject: 'Of this org', ActivityId: HERE },
      { Subject: 'On a visit of this org', RelatedToId: VISIT },
    ]);
    expect(posted('seed:csv:execute:response')[0].payload).toMatchObject({
      insertedCount: 2,
      failedCount: 2,
      rowsNotSent: [
        { row: 1, column: 'ActivityId', expected: 'heldRecord' },
        { row: 4, column: 'RelatedToId', expected: 'heldRecord' },
      ],
    });
  });
});
