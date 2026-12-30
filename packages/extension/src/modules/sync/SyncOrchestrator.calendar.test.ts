import { describe, expect, it, vi } from 'vitest';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import {
  CALENDAR,
  CALENDAR_FIELDS,
  CalendarTarget,
  anEventThatInvites,
  everySeries,
  type CalendarRow,
} from '../../test/calendarOrg.js';
import { ConflictResolver } from './ConflictResolver.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { FieldMappingService } from './FieldMapping.js';
import type { SyncDeltaReads, SyncDeltaStore } from './SyncDelta.js';
import { SyncOrchestrator, type SyncOrchestratorDeps } from './SyncOrchestrator.js';
import { TransformPipeline } from './TransformPipeline.js';
import { targetWriteFieldsOf, type TargetWriteFields } from './targetWriteFields.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A Sync of events. Those that invite users have a copy in the calendar of
 * each, which Salesforce makes again as it takes their relations: a Sync that
 * sent the copies wrote each meeting once more per user invited.
 */

const KEY = 'Ext_Id__c';
const CREATEABLE = Object.fromEntries(
  Object.entries(CALENDAR_FIELDS).map(([object, fields]) => [
    object,
    new Set([...fields.filter((field) => field.createable).map(({ name }) => name), KEY]),
  ]),
);

const synced = (
  objectApiName: string,
  operation: SyncObjectConfig['operation'],
  insertOrder: number,
): SyncObjectConfig => ({
  objectApiName,
  operation,
  ...(operation === 'upsert' ? { externalIdField: KEY } : {}),
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder,
});

function config(objects: SyncObjectConfig[], more: Partial<SyncConfig> = {}): SyncConfig {
  return {
    id: 'cfg-calendar',
    name: 'calendar',
    description: '',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    direction: 'source_to_target',
    mode: 'full',
    objects,
    conflictStrategy: 'source_wins',
    enableRollback: false,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...more,
  };
}

/** A Sync from `source` to `target`, which keeps what it is sent. */
function orgs(source: Record<string, CalendarRow[]>, target = new CalendarTarget()) {
  const deleted: string[] = [];
  const updated: CalendarRow[] = [];
  const held = (object: string, id: string): CalendarRow | undefined =>
    (target.tables[object] ?? []).find((row) => row['Id'] === id);
  const asOutcomes = (object: string, rows: CalendarRow[]): OperationOutcome[] =>
    target
      .insert(
        object,
        rows.map((row) =>
          Object.fromEntries(Object.entries(row).filter(([name]) => CREATEABLE[object].has(name))),
        ),
      )
      .map((answer) => ({ ...answer, created: answer.success }));
  const describeTargetFields = async (name: string): Promise<TargetWriteFields> =>
    targetWriteFieldsOf({
      name,
      fields: [...CALENDAR_FIELDS[name], { name: KEY, type: 'string', createable: true }].map(
        (field) => ({ ...field, type: field.type ?? 'string' }),
      ),
    });
  const deps: SyncOrchestratorDeps = {
    dataSync: new DataSync({
      describeTargetFields,
      insert: async (object, rows) => asOutcomes(object, rows),
      update: async (_object, rows) =>
        rows.map((row) => {
          updated.push(row);
          return { id: String(row['Id']), success: true, errors: [] };
        }),
      upsert: async (object, key, rows) =>
        rows.map((row): OperationOutcome => {
          const there = (target.tables[object] ?? []).find((each) => each[key] === row[key]);
          if (!there) return asOutcomes(object, [row])[0];
          Object.assign(there, { Subject: row['Subject'] });
          return { id: String(there['Id']), success: true, errors: [], created: false };
        }),
      delete: async (object, ids) =>
        ids.map((id) => {
          deleted.push(id);
          target.tables[object] = target.tables[object].filter((row) => row['Id'] !== id);
          return { id, success: true, errors: [] };
        }),
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: vi.fn(async (_org: string, object: SyncObjectConfig) =>
      (source[object.objectApiName] ?? []).map((row) => ({ ...row })),
    ),
    queryTarget: vi.fn().mockResolvedValue([]),
    findInTarget: async () => new Map(),
    describeTargetFields,
  };
  return { deps, target, deleted, updated, held };
}

/** What a Sync that takes the relations of its events says of the copies it leaves. */
const COPIES =
  "2 copies in invitees' calendars left out: the platform makes one for each user invited in the target";
/** And one that does not. */
const COPIES_OF_NOBODY =
  "2 copies in invitees' calendars left out, and the run invites no user in the target: it does " +
  'not take EventRelation. To invite them, add EventRelation to its objects';

describe('SyncOrchestrator, an event that invites users', () => {
  it.each(['insert', 'upsert'] as const)(
    'writes it once with an %s, and says the copies it leaves',
    async (operation) => {
      const source = anEventThatInvites();
      source['Event'].forEach((row, i) => (row[KEY] = `K-${i + 1}`));
      const { deps, target } = orgs(source);

      const result = await new SyncOrchestrator(deps).execute(
        config([synced('Event', operation, 0)]),
      );

      expect(target.called('Event', 'Visit')).toHaveLength(1);
      expect(result.status).toBe('success');
      expect(result.objectResults[0]).toMatchObject({
        success: 1,
        failed: 0,
        skipped: 2,
        errors: [COPIES_OF_NOBODY],
      });
      expect(target.copies()).toEqual([]);
    },
  );

  it('says the platform makes the copies when it takes the relations of the users invited', async () => {
    const both = config([synced('Event', 'insert', 0), synced('EventRelation', 'insert', 1)]);
    const { deps, target } = orgs(anEventThatInvites());

    const result = await new SyncOrchestrator(deps).execute(both);
    const dry = await new SyncOrchestrator(orgs(anEventThatInvites()).deps).simulate(both);

    expect(target.called('Event', 'Visit')).toHaveLength(1);
    expect(target.copies()).toHaveLength(2);
    expect(result.objectResults[0]).toMatchObject({ success: 1, skipped: 2, errors: [COPIES] });
    expect(dry.objects[0].notes).toEqual([COPIES]);
  });

  it('says so in the dry run, which would write the event alone', async () => {
    const { deps, target } = orgs(anEventThatInvites());

    const dry = await new SyncOrchestrator(deps).simulate(config([synced('Event', 'insert', 0)]));

    expect(target.sent).toEqual({});
    expect(dry.objects[0]).toMatchObject({ insert: 1, skipped: 2, notes: [COPIES_OF_NOBODY] });
  });

  it('sends no copy with an update: Salesforce carries to them what changes in their event', async () => {
    const { deps, updated } = orgs(anEventThatInvites());

    const result = await new SyncOrchestrator(deps).execute(config([synced('Event', 'update', 0)]));

    expect(updated.map((row) => row['Id'])).toEqual([CALENDAR.event]);
    expect(result.objectResults[0]).toMatchObject({
      success: 1,
      failed: 0,
      errors: [COPIES_OF_NOBODY],
    });
  });

  it('deletes no copy an earlier run wrote as an event, now that it no longer sends one', async () => {
    // A target an earlier version wrote: the event, and its two copies as
    // events of their own. The source still holds the three.
    const source = anEventThatInvites();
    source['Event'].forEach((row, i) => {
      row[KEY] = `K-${i + 1}`;
      row['SystemModstamp'] = '2026-10-13T09:00:00.000Z';
    });
    source['Event'][0]['Subject'] = 'Visit moved';
    const target = new CalendarTarget();
    target.insert(
      'Event',
      ['K-1', 'K-2', 'K-3'].map((key) => ({ Subject: 'Visit', [KEY]: key })),
    );
    const { deps, deleted } = orgs(source, target);
    const deltaReads: SyncDeltaReads = {
      organizationIds: async () => ({}),
      serverTime: async () => '2026-10-13T10:00:00.000Z',
      latestModstamp: async () => '2026-10-13T09:00:00.000Z',
      // Nothing of the source is in its recycle bin.
      deletedRows: async () => ({ records: [], truncated: false }),
      heldInSource: async () => new Set(['k-1', 'k-2', 'k-3']),
      targetIdsByKey: async () =>
        new Map(target.tables['Event'].map((row) => [String(row[KEY]), [String(row['Id'])]])),
    };
    const entry = {
      objectApiName: 'Event',
      watermark: '2026-10-13T08:00:00.000Z',
      recordedAt: '2026-10-13T08:00:00.000Z',
    };
    const deltaStore = {
      load: () => ({ kind: 'stored', state: { entries: [entry] } }),
      record: () => undefined,
    } as unknown as SyncDeltaStore;

    const result = await new SyncOrchestrator({ ...deps, deltaReads, deltaStore }).execute(
      config([synced('Event', 'upsert', 0)], { mode: 'delta', propagateDeletes: true }),
    );

    expect(deleted).toEqual([]);
    expect(target.tables['Event'].map((row) => row['Subject'])).toEqual([
      'Visit moved',
      'Visit',
      'Visit',
    ]);
    expect(result.objectResults[0]).toMatchObject({ success: 1, failed: 0, skipped: 2 });
  });
});

describe('SyncOrchestrator, a series of events or of tasks', () => {
  it('writes each occurrence once, and no relation of the series, whose event is not in the target', async () => {
    const { deps, target } = orgs(everySeries());

    const result = await new SyncOrchestrator(deps).execute(
      config([
        synced('Event', 'insert', 0),
        synced('Task', 'insert', 1),
        synced('EventRelation', 'insert', 2),
      ]),
    );

    expect(target.called('Event', 'Classic')).toHaveLength(3);
    expect(target.called('Event', 'Lightning')).toHaveLength(3);
    expect(target.called('Task', 'Call')).toHaveLength(3);
    expect(target.sent['EventRelation']).toHaveLength(1);
    expect(
      result.objectResults.map(({ objectApiName, errors }) => [objectApiName, errors]),
    ).toEqual([
      [
        'Event',
        [
          '1 series left out: the platform would make its occurrences a second time, and each one read is written as an event of its own',
        ],
      ],
      [
        'Task',
        [
          '1 series left out: the platform would make its occurrences a second time, and each one read is written as a task of its own',
        ],
      ],
      [
        'EventRelation',
        ['1 left out: EventId names a series, which is not written, its occurrences are'],
      ],
    ]);
  });
});
