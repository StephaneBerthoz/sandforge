/**
 * "Copy records from another org" of events that invite users, and of series:
 * the real reader, order and writer between two calendars.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseMessage, CloneExecutionResult, ClonePreviewResult } from '@sandforge/shared';
import { SeedCloneHandler } from './SeedCloneHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import {
  CALENDAR,
  CALENDAR_FIELDS,
  CalendarTarget,
  anEventThatInvites,
  everySeries,
  readCalendar,
  type CalendarRow,
} from '../../test/calendarOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
vi.mock('../../core/common/sforceLimitParser.js', () => ({ checkApiLimits: vi.fn() }));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';

const KEY_PREFIX: Readonly<Record<string, string>> = {
  Account: '001',
  Contact: '003',
  Event: '00U',
  Task: '00T',
  EventRelation: '0RE',
};

/** The connection of an org that holds `tables`, and takes what `target` does. */
function connectionTo(tables: Record<string, CalendarRow[]>, target?: CalendarTarget) {
  return {
    describe: async (name: string) => ({
      name,
      keyPrefix: KEY_PREFIX[name],
      createable: true,
      fields: CALENDAR_FIELDS[name] ?? [],
      recordTypeInfos: [],
    }),
    query: async (soql: string) => {
      const rows = readCalendar(tables, soql);
      const counts = soql.startsWith('SELECT COUNT()');
      return { records: counts ? [] : rows, totalSize: rows.length, done: true };
    },
    sobject: (name: string) => ({
      create: async (rows: CalendarRow[]) =>
        (target?.insert(name, rows) ?? []).map(({ id, success, errors }) => ({
          id,
          success,
          errors: errors.map((message) => ({ statusCode: 'REFUSED', message, fields: [] })),
        })),
      update: async (rows: CalendarRow[]) =>
        rows.map(({ Id }) => ({ id: String(Id), success: true, errors: [] })),
    }),
    identity: async () => ({ user_id: CALENDAR.owner }),
    limitInfo: undefined,
  };
}

const message = (type: string, payload: unknown) =>
  inboundRequest({ id: `msg-${type}`, type, timestamp: 1, payload } as BaseMessage);

/** Preview, then run the copy of `objects`, and what each said. */
async function copy(source: Record<string, CalendarRow[]>, objects: string[]) {
  const target = new CalendarTarget();
  const [from, to] = [connectionTo(source), connectionTo(target.tables, target)];
  vi.mocked(getJsforceConnection).mockImplementation((async (id: string) =>
    id === 'src-org' ? from : to) as unknown as typeof getJsforceConnection);
  let n = 0;
  const posted = vi.fn();
  const handler = new SeedCloneHandler({
    log: vi.fn(),
    broker: { postToWebview: posted },
    stateSync: {},
    orgManager: { getOrg: vi.fn() },
    orgRegistry: {},
    configStore: { get: vi.fn().mockReturnValue(undefined), set: vi.fn() },
    secretVault: {},
    authProvider: {},
    sfdxBridge: {},
    infraServices: {
      productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
    },
    nextId: () => String(++n),
  } as unknown as HandlerDeps);
  const payload = {
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    objects: objects.map((objectApiName) => ({ objectApiName })),
    previewId: 'msg-seed:clone:preview',
    keepContactPoints: true,
  };
  await handler.handle(message('seed:clone:preview', payload));
  await handler.handle(message('seed:clone:execute', payload));
  const answered = <T>(type: string): T => {
    const answer = posted.mock.calls
      .map(([sent]) => sent as { type: string; payload: T })
      .find((sent) => sent.type === type);
    if (!answer) throw new Error(`no ${type}: ${JSON.stringify(posted.mock.lastCall)}`);
    return answer.payload;
  };
  const previewed = answered<ClonePreviewResult>('seed:clone:preview:response');
  const result = answered<CloneExecutionResult>('seed:clone:execute:response');
  return {
    target,
    previewOf: (name: string) =>
      previewed.objects.find(({ objectApiName }) => objectApiName === name),
    resultOf: (name: string) =>
      result.objectResults.find(({ objectApiName }) => objectApiName === name),
  };
}

describe('SeedCloneHandler — a calendar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('counts and copies an event that invites two users once, and says the two copies it leaves', async () => {
    const { target, previewOf, resultOf } = await copy(anEventThatInvites(), [
      'Account',
      'Contact',
      'Event',
    ]);

    expect(previewOf('Event')).toMatchObject({ recordCount: 1, leftToThePlatform: 2 });
    expect(previewOf('Event')?.sampleRecords).toHaveLength(1);
    expect(target.called('Event', 'Visit')).toHaveLength(1);
    expect(resultOf('Event')).toMatchObject({
      sourceCount: 3,
      insertedCount: 1,
      failedCount: 0,
      leftToThePlatform: 2,
    });
    // Without its relations, nobody is invited there: the panel says so.
    expect(target.copies()).toEqual([]);
  });

  it('has the platform make the copies when the relations of the users invited go with the event', async () => {
    const { target, resultOf } = await copy(anEventThatInvites(), [
      'Account',
      'Contact',
      'Event',
      'EventRelation',
    ]);

    expect(target.called('Event', 'Visit')).toHaveLength(1);
    expect(target.copies()).toHaveLength(2);
    expect(resultOf('Event')).toMatchObject({ insertedCount: 1, leftToThePlatform: 2 });
    expect(resultOf('EventRelation')).toMatchObject({ insertedCount: 3, failedCount: 0 });
  });

  it('counts and copies each occurrence of a series once, with the relations of none but them', async () => {
    const { target, previewOf, resultOf } = await copy(everySeries(), [
      'Account',
      'Contact',
      'Event',
      'Task',
      'EventRelation',
    ]);

    expect(previewOf('Event')).toMatchObject({ recordCount: 6, leftToThePlatform: 1 });
    expect(previewOf('Task')).toMatchObject({ recordCount: 3, leftToThePlatform: 1 });
    expect(previewOf('EventRelation')).toMatchObject({ recordCount: 1, leftToThePlatform: 1 });
    expect(target.called('Event', 'Classic')).toHaveLength(3);
    expect(target.called('Event', 'Lightning')).toHaveLength(3);
    expect(target.called('Task', 'Call')).toHaveLength(3);
    expect(resultOf('EventRelation')).toMatchObject({ insertedCount: 1, leftToThePlatform: 1 });
  });
});
