import { describe, expect, it, vi } from 'vitest';
import {
  runNoteWords,
  runTitleWords,
  type ForgeGraph,
  type ForgeGraphNode,
} from '@sandforge/shared';

import { PIIDetector, personalFieldsByApiName } from '../../core/precheck/PIIDetector.js';
import { canonicalRecordId, toSaveOutcomes } from '../../core/common/existingRecordMatch.js';
import { ForgeAnonymizer, runAnonymization } from './ForgeAnonymizer.js';
import { ForgeExecutor } from './ForgeExecutor.js';
import type { ExecutionObjectError, FieldInfo, ForgeExecutorDeps } from './ForgeExecutor.js';
import { sayPeopleNotInThePlan } from './peopleNotInThePlan.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type Row = Record<string, unknown>;

const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  isReference: false,
  type: 'string',
  ...more,
});

const node = (objectApiName: string, more: Partial<ForgeGraphNode> = {}): ForgeGraphNode => ({
  objectApiName,
  recordCount: 1,
  fieldCount: 3,
  status: 'idle',
  progress: 0,
  included: true,
  piiFields: [],
  anonymizeFields: [],
  level: 0,
  successCount: 0,
  failureCount: 0,
  errors: [],
  createableFieldCount: 2,
  estimatedSizeMB: 0,
  estimatedApiCalls: 1,
  batchStrategy: 'rest',
  ...more,
});

const PATIENT: FieldInfo[] = [
  field('Id', { type: 'id' }),
  field('Name'),
  field('Birthdate__c', { type: 'date' }),
];
const EVERYTHING = { everything: true as const };

describe('sayPeopleNotInThePlan', () => {
  const said = (
    nodes: ForgeGraphNode[],
    {
      run = EVERYTHING as { everything?: true },
      object = 'Patient__c',
      selected = ['Name', 'Birthdate__c'],
      fields = PATIENT,
      times = 1,
    } = {},
  ): ExecutionObjectError[] => {
    const errors: ExecutionObjectError[] = [];
    for (let i = 0; i < times; i++) {
      sayPeopleNotInThePlan({ graph: { nodes }, errors }, run, object, selected, fields);
    }
    return errors;
  };

  it('says once of an object the plan did not name that its Name is replaced as a person’s, and counts no failure', () => {
    const notes = said([node('Visit__c')], { times: 3 });

    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      objectApiName: 'Patient__c',
      stage: 'scope',
      failedCount: 0,
      attemptedCount: 0,
    });
    const [{ recordSummary, messages }] = notes[0].samples;
    expect(runTitleWords(recordSummary)).toEqual({
      key: 'runNotes.title.peopleNotInThePlan',
      params: { apiName: 'Patient__c' },
    });
    expect(runNoteWords(messages[0])?.words).toEqual([
      { key: 'runNotes.forge.peopleNotInThePlan', params: { object: 'Patient__c' } },
    ]);
  });

  it('says it of a node its plan did not say it of, and of one left out of the copy whose records go as a parent', () => {
    const facts = { Name: { type: 'string', ofItsPeople: true as const } };

    expect(said([node('Patient__c')])).toHaveLength(1);
    expect(said([node('Patient__c', { included: false, piiFieldFacts: facts })])).toHaveLength(1);
    expect(said([node('Patient__c', { piiFieldFacts: facts })])).toEqual([]);
  });

  it('says nothing of a Name written as read, of an object that is no person, nor in the mode standard', () => {
    expect(said([], { selected: ['Birthdate__c'] })).toEqual([]);
    expect(said([], { object: 'Pet__c' })).toEqual([]);
    expect(said([], { object: 'Contact' })).toEqual([]);
    expect(said([], { fields: PATIENT.slice(0, 2) })).toEqual([]);
    expect(said([], { run: {} })).toEqual([]);
  });
});

describe('ForgeExecutor, a required parent the graph did not hold whose records are people', () => {
  const idOf = (prefix: string, org: 'SR' | 'TG', n: number): string =>
    canonicalRecordId(`${prefix}${org}${String(n).padStart(10, '0')}`) ?? '';
  const VISITS = [idOf('a01', 'SR', 1), idOf('a01', 'SR', 2)];
  const PATIENTS = [idOf('a02', 'SR', 1), idOf('a02', 'SR', 2)];
  const NAMES = ['Marie Durand', 'Paul Martin'];
  const FIELDS: Record<string, FieldInfo[]> = {
    Visit__c: [
      field('Id', { type: 'id' }),
      field('Name', { type: 'string', createable: false, updateable: false }),
      field('Patient__c', {
        type: 'reference',
        isReference: true,
        referenceTo: ['Patient__c'],
        nillable: false,
      }),
    ],
    Patient__c: PATIENT,
  };
  const GRAPH: ForgeGraph = {
    nodes: [node('Visit__c', { recordCount: 2 })],
    edges: [],
    totalRecords: 2,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };

  const played = async (mode: 'standard' | 'everything', dryRun = false) => {
    const inserted: Array<{ object: string; rows: Row[] }> = [];
    let next = 100;
    const anonymizer = new ForgeAnonymizer(undefined, 'k'.repeat(32));
    const deps = {
      describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? []),
      describeObject: vi.fn(async (_org: string, object: string) => ({
        keyPrefix: object === 'Visit__c' ? 'a01' : 'a02',
        recordTypes: [],
      })),
      queryRecords: vi.fn(async (org: string, soql: string) => {
        if (org !== 'src') return [];
        if (/FROM Visit__c\b/.test(soql)) {
          return VISITS.map((Id, i) => ({ Id, Name: `V-${i}`, Patient__c: PATIENTS[i] }));
        }
        if (/FROM Patient__c\b/.test(soql)) {
          return PATIENTS.map((Id, i) => ({
            Id,
            Name: NAMES[i],
            Birthdate__c: '1980-02-03',
          })).filter(({ Id }) => soql.includes(Id));
        }
        return [];
      }),
      insertRecords: vi.fn(async (_org: string, object: string, rows: Row[]) => {
        inserted.push({ object, rows: rows.map((row) => ({ ...row })) });
        return toSaveOutcomes(
          rows.map(() => ({
            id: idOf(object === 'Visit__c' ? 'a01' : 'a02', 'TG', ++next),
            success: true,
            errors: [],
          })),
          object,
        );
      }),
      anonymize: (request) => anonymizer.anonymize(request),
    } satisfies ForgeExecutorDeps;
    const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      dryRun,
      expandOrphanParents: true,
      anonymization: runAnonymization(
        true,
        GRAPH,
        {},
        (fields) => personalFieldsByApiName(new PIIDetector(), fields),
        mode,
      ),
    });
    const notes = summary.errors.filter((e) => e.objectApiName === 'Patient__c');
    const patients = inserted.filter((c) => c.object === 'Patient__c').flatMap((c) => c.rows);
    return { summary, notes, patients };
  };

  it('is written under made-up names, and named among the notes of the run and of its simulation', async () => {
    const run = await played('everything');

    expect(run.patients).toHaveLength(2);
    for (const { Name } of run.patients) {
      expect(Name).toMatch(/\S+ \S+/);
      expect(NAMES).not.toContain(Name);
    }
    expect(run.notes.map((e) => e.samples[0].recordSummary)).toEqual([
      "Patient__c: its Name, as a person's",
    ]);
    expect(run.summary.failedCount).toBe(0);
    expect(run.summary.anonymizedAsWritten).toContainEqual({
      objectApiName: 'Patient__c',
      fields: ['Birthdate__c', 'Name'],
    });

    const dry = await played('everything', true);
    expect(dry.patients).toEqual([]);
    expect(dry.notes).toEqual(run.notes);
  });

  it('keeps its Name in the mode standard, with no such note', async () => {
    const run = await played('standard');

    expect(run.patients.map(({ Name }) => Name)).toEqual(NAMES);
    expect(run.notes).toEqual([]);
  });
});
