import { describe, it, expect, vi } from 'vitest';
import type { ApiName, AutopilotEdge, ExecutionPlan } from '@sandforge/shared';
import {
  AutopilotExecutor,
  type AutopilotExecutorDeps,
  type InsertFn,
  type QueryFn,
} from './AutopilotExecutor.js';
import { RecordIdRemapper } from './RecordIdRemapper.js';
import { SmartAnonymizer } from './SmartAnonymizer.js';
import { leftToThePlatformNote } from '../../core/common/platformRecords.js';
import {
  CALENDAR_FIELDS,
  CalendarTarget,
  anEventThatInvites,
  everySeries,
  readCalendar,
  type CalendarRow,
} from '../../test/calendarOrg.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * Events and tasks copied by a plan drawn from the org: each once, the copies
 * in invitees' calendars and the series being the target's own to make.
 */

const edge = (from: string, to: string, field: string, required = false): AutopilotEdge => ({
  from: from as ApiName,
  to: to as ApiName,
  fieldApiName: field,
  relationshipType: 'lookup',
  required,
});

const EDGES = [
  edge('Account', 'Contact', 'AccountId'),
  edge('Account', 'Event', 'WhatId'),
  edge('Contact', 'Event', 'WhoId'),
  edge('Account', 'Task', 'WhatId'),
  edge('Event', 'EventRelation', 'EventId', true),
  edge('Contact', 'EventRelation', 'RelationId', true),
];

function planOf(objects: string[]): ExecutionPlan {
  return {
    waves: objects.map((name, order) => ({ order, objects: [name as ApiName], dependsOn: [] })),
    totalRecords: 5,
    estimatedDurationSec: 1,
    estimatedApiCalls: 2,
    complianceFramework: 'none',
    anonymizationSummary: {
      totalPiiFields: 0,
      totalFieldsToAnonymize: 0,
      methodBreakdown: {
        fake: 0,
        mask: 0,
        hash: 0,
        nullify: 0,
        redact: 0,
        shuffle: 0,
        truncate: 0,
        preserve_format: 0,
        age_band: 0,
        generalize: 0,
        constant: 0,
      },
      objectsWithPii: [],
    },
    cycleResolutions: [],
  };
}

async function copy(rows: Record<string, CalendarRow[]>) {
  const objects = ['Account', 'Contact', 'Event', 'Task', 'EventRelation'];
  const target = new CalendarTarget();
  const query: QueryFn = async (name, afterId, limit) => {
    const list = rows[name] ?? [];
    const start = afterId === undefined ? 0 : list.findIndex((row) => row['Id'] === afterId) + 1;
    return list.slice(start, start + limit).map((row) => ({ ...row }));
  };
  // What the run's own writer sends: the fields an insert may set, filled.
  const insert: InsertFn = async (name, records) => {
    const set = new Set(
      (CALENDAR_FIELDS[name] ?? []).filter((field) => field.createable).map((field) => field.name),
    );
    return target.insert(
      name,
      records.map((record) =>
        Object.fromEntries(
          Object.entries(record).filter(([field, value]) => set.has(field) && value !== null),
        ),
      ),
    );
  };
  const deps: AutopilotExecutorDeps = {
    query,
    insert,
    update: vi.fn(async () => []),
    queryTarget: async (soql) => readCalendar(target.tables, soql),
    anonymizer: new SmartAnonymizer(),
    remapper: new RecordIdRemapper(),
    batchSize: 200,
  };
  const result = await new AutopilotExecutor(deps).execute(
    planOf(objects),
    EDGES,
    [],
    new Map(objects.map((name) => [name, (rows[name] ?? []).length])),
  );
  const saidOf = (name: string): string[] =>
    (result.objectOutcomes?.[name]?.leftToThePlatform ?? []).map((left) =>
      leftToThePlatformNote(left.count, left.why),
    );
  return { target, saidOf, result };
}

describe('AutopilotExecutor — a calendar', () => {
  it('copies an event that invites two users and a contact once, and says the copies it left', async () => {
    const { target, saidOf } = await copy(anEventThatInvites());

    expect(target.sent['Event']).toHaveLength(1);
    expect(target.called('Event', 'Visit')).toHaveLength(1);
    // Nobody is invited there: no copy is made, and the run does not say one is.
    expect(target.copies()).toEqual([]);
    expect(saidOf('Event')).toEqual([
      "2 copies in invitees' calendars left out, and the run invites no user in the target: it " +
        'copies none. Invite them there, or clone the events with --owners same',
    ]);
  });

  it('leaves out the relation of an event to each user it invites, which it copies none of, and says so', async () => {
    const { target, saidOf, result } = await copy(anEventThatInvites());

    // The other contact's alone: sent without the user it names, a relation is refused.
    expect(target.sent['EventRelation']).toHaveLength(1);
    expect(target.tables['EventRelation']).toHaveLength(1);
    expect(result.objectOutcomes?.['EventRelation']).toMatchObject({ written: 1, failed: 0 });
    expect(saidOf('EventRelation')).toEqual([
      '2 left out: RelationId names a user, and the run copies none',
    ]);
  });

  it('copies each occurrence of a series once, and no series', async () => {
    const { target, saidOf } = await copy(everySeries());

    expect(target.called('Event', 'Classic')).toHaveLength(3);
    expect(target.called('Event', 'Lightning')).toHaveLength(3);
    expect(target.called('Task', 'Call')).toHaveLength(3);
    expect(saidOf('Event')).toEqual([expect.stringMatching(/^1 .*series/)]);
    expect(saidOf('Task')).toEqual([expect.stringMatching(/^1 .*series/)]);
  });
});
