/**
 * What someone types in a record an Autopilot run wrote, before the run gives
 * it what it left for later, through the real executor: a contact's manager,
 * set once every contact is in; the status of an order, given once its
 * products are; the answer of who an event invites, on the relation the
 * target makes. The target dates each write, and refuses alone the record
 * changed after the date an update is held to.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiName, AutopilotEdge, ExecutionPlan } from '@sandforge/shared';
import {
  COLLEAGUE,
  fakeId,
  RUN,
  workedInTarget,
  type WorkedInTarget,
} from '../../test/workedInTarget.js';
import { AutopilotExecutor, type AutopilotRunOptions } from './AutopilotExecutor.js';
import { RecordIdRemapper } from './RecordIdRemapper.js';
import type { SmartAnonymizer } from './SmartAnonymizer.js';
import { autopilotRunStatus } from './autopilotRunStatus.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type Row = Record<string, unknown>;

/** The manager a colleague picks: the target held her before. */
const JANE = fakeId('003', 500);

const edge = (from: string, to: string, field: string, required = false): AutopilotEdge => ({
  from: from as ApiName,
  to: to as ApiName,
  fieldApiName: field,
  relationshipType: 'lookup',
  required,
});

const planOf = (objects: readonly string[]): ExecutionPlan =>
  ({
    waves: objects.map((name, order) => ({ order, objects: [name], dependsOn: [] })),
    totalRecords: 5,
    estimatedDurationSec: 1,
    estimatedApiCalls: 2,
    complianceFramework: 'none',
    anonymizationSummary: {
      totalPiiFields: 0,
      totalFieldsToAnonymize: 0,
      methodBreakdown: {},
      objectsWithPii: [],
    },
    cycleResolutions: [],
  }) as unknown as ExecutionPlan;

/** A run of `source`, an object a wave, into `target`. */
async function run(
  target: WorkedInTarget,
  source: Record<string, Row[]>,
  edges: AutopilotEdge[],
  kept?: AutopilotRunOptions['kept'],
) {
  const objects = Object.keys(source);
  const update = vi.fn(
    async (_object: string, records: Row[], condition?: { unmodifiedSince: number }) =>
      target.update(records, condition),
  );
  const executor = new AutopilotExecutor({
    query: async (objectApiName, afterId, limit) => {
      const list = source[objectApiName];
      const from = afterId === undefined ? 0 : list.findIndex((row) => row.Id === afterId) + 1;
      return list.slice(from, from + limit).map((row) => ({ ...row }));
    },
    insert: (objectApiName, records) =>
      target.insert(
        objectApiName,
        records.map(({ Id: _source, ...values }) => values),
      ),
    update,
    queryTarget: async (soql) =>
      soql.includes('FROM OrderStatus')
        ? [
            { ApiName: 'Draft', StatusCode: 'Draft' },
            { ApiName: 'Activated', StatusCode: 'Activated' },
          ]
        : target.query(soql),
    serverTime: target.serverTime,
    runningUser: async () => RUN,
    anonymizer: { anonymize: (records: unknown[]) => records } as unknown as SmartAnonymizer,
    remapper: new RecordIdRemapper(),
    batchSize: 200,
  });
  const result = await executor.execute(
    planOf(objects),
    edges,
    [],
    new Map(objects.map((name) => [name, source[name].length])),
    undefined,
    undefined,
    kept ? { kept } : {},
  );
  return { result, update };
}

describe('an Autopilot run whose records someone opens before it is through with them', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Two contacts whose manager the page holds after them. */
  const CONTACTS = {
    Contact: [
      { Id: fakeId('003', 1), LastName: 'Roe', ReportsToId: fakeId('003', 3) },
      { Id: fakeId('003', 2), LastName: 'Doe', ReportsToId: fakeId('003', 3) },
      { Id: fakeId('003', 3), LastName: 'Poe', ReportsToId: null },
    ],
  };
  const MANAGED = [edge('Contact', 'Contact', 'ReportsToId')];
  const contactsTarget = (inserted?: (object: string, target: WorkedInTarget) => void) =>
    workedInTarget({
      prefixes: { Contact: '003' },
      bornWith: { Contact: { ReportsToId: null } },
      ...(inserted ? { inserted } : {}),
    });

  it('leaves the manager a colleague gave a contact, gives the others theirs, and names it', async () => {
    const target = contactsTarget((_object, { edit }) => edit('Roe', { ReportsToId: JANE }));

    const { result } = await run(target, CONTACTS, MANAGED);

    expect(target.named('Roe').ReportsToId).toBe(JANE);
    expect(target.named('Doe').ReportsToId).toBe(target.named('Poe').Id);
    // One read before the one update, and nothing refused for the one kept.
    expect(target.reads.filter((soql) => soql.includes('LastModifiedDate'))).toHaveLength(1);
    expect(result.lookups).toEqual({ Contact: { filled: 1, refusals: [] } });
    expect(result.valuesSetSince).toEqual([
      {
        objectApiName: 'Contact',
        field: 'ReportsToId',
        count: 1,
        recordIds: [target.named('Roe').Id],
      },
    ]);
    expect(autopilotRunStatus(result)).toBe('success');
  });

  it('tells what keeps the run who had changed a contact otherwise, before the update that hides it', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-01T09:00:00.000Z') });
    let edited: unknown;
    const target = contactsTarget((_object, { edit, named, serverTime }) => {
      // Twenty seconds on: past what the save of a record, or an automation, does.
      for (let n = 0; n < 10; n++) void serverTime();
      edit('Roe', { Phone: '0102030405' });
      edited = named('Roe').LastModifiedDate;
    });
    const changedBefore = vi.fn();

    await run(target, CONTACTS, MANAGED, {
      insert: (_object, _rows, send) => send(),
      update: (_object, _rows, send) => send(),
      changedBefore,
    });

    const { Id: id, LastModifiedById } = target.named('Roe');
    expect(LastModifiedById).toBe(RUN);
    expect(changedBefore.mock.lastCall?.[0]).toMatchObject({
      objectApiName: 'Contact',
      before: [{ id, at: edited, by: COLLEAGUE }],
    });
  });

  it('says nothing, and gives every lookup, where nobody touched its records', async () => {
    const target = contactsTarget();

    const { result } = await run(target, CONTACTS, MANAGED);

    expect(target.named('Roe').ReportsToId).toBe(target.named('Poe').Id);
    expect(result.lookups).toEqual({ Contact: { filled: 2, refusals: [] } });
    expect(result).not.toHaveProperty('valuesSetSince');
  });

  it('activates no order someone moved from its draft, and names it', async () => {
    const target = workedInTarget({
      prefixes: { Order: '801', OrderItem: '802' },
      inserted: (object, { edit }) => {
        if (object === 'OrderItem') edit('Spring', { Status: 'Cancelled' });
      },
    });

    const { result } = await run(
      target,
      {
        Order: [
          { Id: fakeId('801', 1), Name: 'Spring', Status: 'Activated' },
          { Id: fakeId('801', 2), Name: 'Summer', Status: 'Activated' },
        ],
        OrderItem: [{ Id: fakeId('802', 1), OrderId: fakeId('801', 1) }],
      },
      [edge('Order', 'OrderItem', 'OrderId', true)],
    );

    expect(target.named('Spring').Status).toBe('Cancelled');
    expect(target.named('Summer').Status).toBe('Activated');
    expect(result.statuses).toEqual({ Order: { applied: 1, refusals: [] } });
    expect(result.valuesSetSince).toEqual([
      {
        objectApiName: 'Order',
        field: 'Status',
        count: 1,
        recordIds: [target.named('Spring').Id],
      },
    ]);
  });

  it('leaves the answer someone gave for who an event invites, which the target made with it', async () => {
    const invited = fakeId('0RE', 1);
    const target = workedInTarget({ prefixes: { Contact: '003', Event: '00U' } });
    const query = target.query.bind(target);
    /** The relation the target makes of the event with its contact. */
    const relation = (): Row => {
      const [contact, event] = ['003', '00U'].map((prefix) =>
        [...target.held.keys()].find((id) => id.startsWith(prefix)),
      );
      return {
        Id: invited,
        Name: 'invited',
        EventId: event,
        RelationId: contact,
        IsInvitee: false,
        Status: 'New',
        Response: null,
        CreatedDate: '2026-12-01T09:00:00.000+0000',
        CreatedById: RUN,
        LastModifiedDate: '2026-12-01T09:00:00.000+0000',
        LastModifiedById: RUN,
      };
    };
    target.query = async (soql) => {
      if (!soql.includes('FROM EventRelation')) return query(soql);
      if (!target.held.has(invited)) {
        target.held.set(invited, relation());
        return [{ ...target.held.get(invited) }];
      }
      if (target.named('invited').Response === null) {
        target.edit('invited', { Response: 'See you there' });
      }
      return query(soql);
    };

    const { result } = await run(
      target,
      {
        Contact: [{ Id: fakeId('003', 1), LastName: 'Roe' }],
        Event: [{ Id: fakeId('00U', 1), WhoId: fakeId('003', 1) }],
        EventRelation: [
          {
            Id: fakeId('0RE', 9),
            EventId: fakeId('00U', 1),
            RelationId: fakeId('003', 1),
            IsParent: true,
            IsInvitee: true,
            Status: 'Accepted',
            Response: 'With pleasure',
          },
        ],
      },
      [
        edge('Contact', 'Event', 'WhoId'),
        edge('Event', 'EventRelation', 'EventId', true),
        edge('Contact', 'EventRelation', 'RelationId'),
      ],
    );

    expect(target.named('invited')).toMatchObject({
      IsInvitee: true,
      Status: 'Accepted',
      Response: 'See you there',
    });
    expect(result.valuesSetSince).toEqual([
      { objectApiName: 'EventRelation', field: 'Response', count: 1, recordIds: [invited] },
    ]);
  });
});
