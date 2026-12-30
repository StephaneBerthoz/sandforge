/**
 * The events and tasks of an account, frozen and loaded: each meeting once in
 * the target, whatever rows the source holds of it (`calendarRows.ts`).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ForgeGraphNode } from '@sandforge/shared';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { leftToThePlatformNote } from '../../core/common/platformRecords.js';
import {
  CALENDAR,
  CALENDAR_FIELDS,
  CalendarTarget,
  anEventThatInvites,
  everySeries,
  readCalendar,
  type CalendarRow,
} from '../../test/calendarOrg.js';
import { DeterministicPseudonymizer } from './DeterministicPseudonymizer.js';
import { FrozenDatasetAnonymizer } from './FrozenDatasetAnonymizer.js';
import { FrozenDatasetExtractor } from './FrozenDatasetExtractor.js';
import { FrozenDatasetLoader } from './FrozenDatasetLoader.js';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';
import type { FrozenDmlWriter } from './loadTypes.js';
import { parsePseudonymRules } from './rulesFile.js';
import type { ExtractedDataset, FrozenDataset } from './types.js';

const tmpDirs: string[] = [];
const tmpDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-calendar-'));
  tmpDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const node = (objectApiName: string, level: number): ForgeGraphNode => ({
  objectApiName,
  recordCount: 0,
  fieldCount: 0,
  status: 'idle',
  progress: 0,
  included: true,
  piiFields: [],
  anonymizeFields: [],
  level,
  successCount: 0,
  failureCount: 0,
  errors: [],
  createableFieldCount: 0,
  estimatedSizeMB: 0,
  estimatedApiCalls: 0,
  batchStrategy: 'auto',
});
const OBJECTS = ['Account', 'Contact', 'Event', 'Task'];

/** The account's contacts, events and tasks, as an extraction reads them out of `tables`. */
async function extracted(
  tables: Record<string, CalendarRow[]>,
  excludedFields?: Record<string, readonly string[]>,
): Promise<ExtractedDataset> {
  const sasDir = tmpDir();
  const extractor = new FrozenDatasetExtractor({
    query: async (soql) => (soql.includes('FROM RecordType') ? [] : readCalendar(tables, soql)),
    describeFields: async (objectApiName) =>
      (CALENDAR_FIELDS[objectApiName] ?? []).map(({ name, type, referenceTo = [] }) => ({
        name,
        type: String(type),
        referenceTo,
      })),
  });
  return extractor.extract({
    graph: {
      nodes: OBJECTS.map((name, i) => node(name, Math.min(i, 1))),
      edges: OBJECTS.slice(1).map((targetObject) => ({
        sourceObject: 'Account',
        targetObject,
        relationshipName: `${targetObject}s`,
        type: 'lookup' as const,
      })),
      totalRecords: 0,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
    },
    rootObject: 'Account',
    rootRecordIds: [CALENDAR.account],
    asOf: '2026-12-01T00:00:00Z',
    sasDir,
    guard: new SasPathGuard(path.join(sasDir, 'fake-repo')),
    ...(excludedFields ? { excludedFields } : {}),
  });
}

/** The rules of a dataset that keeps what its records say. */
const rulesOf = () =>
  parsePseudonymRules({
    rulesVersion: '1.0.0',
    rules: Object.fromEntries(
      OBJECTS.flatMap((object) =>
        CALENDAR_FIELDS[object]
          .filter(({ createable, isReference }) => createable && !isReference)
          .map(({ name }) => [`${object}.${name}`, { generator: 'keep', approved: true }]),
      ),
    ),
  });

const frozen = (dataset: ExtractedDataset): FrozenDataset =>
  new FrozenDatasetAnonymizer().anonymize({
    extracted: dataset,
    rules: rulesOf(),
    pseudonymizer: new DeterministicPseudonymizer('calendar-test-salt'),
    datasetVersion: '1.0.0',
  });

/** `dataset` loaded into an org that takes events as Salesforce does, and what the load said. */
async function loaded(dataset: FrozenDataset) {
  const target = new CalendarTarget();
  const sasDir = tmpDir();
  const sasGuard = new SasPathGuard(findRepoRoot(process.cwd()));
  const writer: FrozenDmlWriter = {
    insert: vi.fn(async (_org: string, object: string, rows: CalendarRow[]) =>
      target.insert(object, rows),
    ),
    update: vi.fn(async (_org: string, _object: string, rows: CalendarRow[]) =>
      rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
    ),
    delete: vi.fn(async () => []),
  };
  const lines: string[] = [];
  const report = await new FrozenDatasetLoader({
    orgAccess: {
      query: vi.fn(async () => []),
      describe: vi.fn(async (_org: string, name: string) => ({
        name,
        fields: CALENDAR_FIELDS[name].map((field) => ({
          name: field.name,
          type: String(field.type),
          createable: field.createable,
          updateable: field.updateable,
          nillable: field.nillable ?? true,
          defaultedOnCreate: field.defaultedOnCreate ?? false,
          referenceTo: field.referenceTo,
        })),
      })),
      picklistValues: vi.fn(async () => []),
    },
    writer,
    guard: new ProductionGuard(),
    mockDetector: { areCalloutsMocked: vi.fn(async () => true) },
    recordTypeResolver: { resolveByDeveloperName: vi.fn(async () => null) },
    mappingStore: new SasReferenceIdMappingStore(sasDir, { guard: sasGuard }),
    sasGuard,
    config: {},
  }).load({
    orgId: '00D-target',
    orgTier: 'development',
    dataset,
    sasDir,
    onProgress: ({ objectName, message, status }) => {
      if (objectName !== undefined && status !== 'started') lines.push(message);
    },
  });
  return { target, report, lines };
}

const saidOf = (dataset: ExtractedDataset): string[] | undefined =>
  dataset.leftToThePlatform?.map(({ why, count }) => leftToThePlatformNote(count, why));
const recordsOf = (dataset: FrozenDataset, object: string) =>
  dataset.objects.find(({ objectApiName }) => objectApiName === object)?.records ?? [];

describe('a frozen dataset of an account whose event invites two users', () => {
  it('holds the event, leaves its copies out with their number, and loads one event', async () => {
    const dataset = await extracted(anEventThatInvites());
    const { target, report } = await loaded(frozen(dataset));

    expect(saidOf(dataset)).toEqual([
      "2 copies in invitees' calendars left out, and the run invites no user in the target: it " +
        'copies none. Invite them there, or clone the events with --owners same',
    ]);
    expect(target.called('Event', 'Visit')).toHaveLength(1);
    expect(report.status).toBe('completed');
  });

  it('still tells the copies when the configuration excludes the flag that says so', async () => {
    const dataset = await extracted(anEventThatInvites(), {
      Event: ['IsChild', 'RecurrenceType'],
    });

    expect(recordsOf(frozen(dataset), 'Event')).toHaveLength(1);
    expect(recordsOf(frozen(dataset), 'Event')[0].fields).not.toHaveProperty('RecurrenceType');
  });
});

describe('a frozen dataset of events and tasks that repeat', () => {
  it('loads each occurrence once, and says the series it leaves out', async () => {
    const dataset = await extracted(everySeries());
    const { target } = await loaded(frozen(dataset));

    expect(saidOf(dataset)).toEqual([
      '1 series left out: the platform would make its occurrences a second time, and each one ' +
        'read is written as an event of its own',
      '1 series left out: the platform would make its occurrences a second time, and each one ' +
        'read is written as a task of its own',
    ]);
    expect(target.called('Event', 'Classic')).toHaveLength(3);
    expect(target.called('Event', 'Lightning')).toHaveLength(3);
    expect(target.called('Task', 'Call')).toHaveLength(3);
  });
});

/** `tables` as an extraction of an earlier version froze them: every row, its flags as the rules left them. */
function frozenBefore(tables: Record<string, CalendarRow[]>, flags: 'kept' | 'cleared') {
  const objects = OBJECTS.map((objectApiName) => ({
    objectApiName,
    records: tables[objectApiName].map(({ Id, ...fields }) => ({
      referenceId: `ref-${String(Id)}`,
      fields: Object.fromEntries(
        Object.entries(fields).map(([name, value]) => {
          if (flags === 'cleared' && ['IsChild', 'IsRecurrence'].includes(name)) return [name, ''];
          return [name, name.endsWith('Id') && value !== null ? `ref-${String(value)}` : value];
        }),
      ),
    })),
  }));
  return { datasetVersion: '1.0.0', objects, recordTypes: {}, personContactSidecar: [] };
}

describe('a load of a dataset an earlier version extracted', () => {
  it('leaves out the copies and the series it holds, and makes no series of an event', async () => {
    const invites = await loaded(frozenBefore(anEventThatInvites(), 'kept'));
    const repeats = await loaded(frozenBefore(everySeries(), 'kept'));

    expect(invites.target.called('Event', 'Visit')).toHaveLength(1);
    expect(invites.report.leftToThePlatform).toEqual([
      expect.objectContaining({
        objectApiName: 'Event',
        count: 2,
        note: expect.stringContaining('the run invites no user in the target: it copies none'),
      }),
    ]);
    expect(repeats.target.called('Event', 'Classic')).toHaveLength(3);
    expect(repeats.target.called('Event', 'Lightning')).toHaveLength(3);
    expect(repeats.target.called('Task', 'Call')).toHaveLength(3);
  });

  it('says so of the events its rules left with nothing to tell a copy by', async () => {
    const { lines } = await loaded(frozenBefore(anEventThatInvites(), 'cleared'));

    expect(lines.find((line) => line.startsWith('Event'))).toContain(
      "3 sent, any of which may be a copy in an invitee's calendar or a series beside its " +
        'occurrences: the rules that extracted the dataset cleared IsChild and IsRecurrence — ' +
        'extract it again to leave those out',
    );
  });
});
