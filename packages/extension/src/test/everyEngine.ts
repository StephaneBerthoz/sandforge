/**
 * The engines that copy, mask or freeze the records of an org, each run whole
 * over the same one, for a test to read what each writes in the same texts: a
 * clone, a Sync, an Autopilot run, the replay of a checkpoint, a frozen dataset
 * and a masking in place, all of them anonymizing everything. Each refuses a run
 * of which it says that it could not read a name.
 *
 * Lives under `src/test/`: a helper, not a suite. What imports it mocks the logger.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import type {
  ApiName,
  ExecutionPlan,
  ForgeGraph,
  ForgeGraphNode,
  SyncConfig,
} from '@sandforge/shared';

import { inTurn } from '../core/common/recordByRecord.js';
import { personalFieldsByApiName, PIIDetector } from '../core/precheck/PIIDetector.js';
import { AutopilotExecutor } from '../modules/autopilot/AutopilotExecutor.js';
import { ComplianceEngine } from '../modules/autopilot/ComplianceEngine.js';
import { detectPersonalFields } from '../modules/autopilot/personalFields.js';
import { RecordIdRemapper } from '../modules/autopilot/RecordIdRemapper.js';
import type { ObjectDescribeResult } from '../modules/autopilot/SchemaScanner.js';
import { PersonaRegistry, SmartAnonymizer } from '../modules/autopilot/SmartAnonymizer.js';
import { openCheckpointStore } from '../modules/checkpoint/OrgCheckpointStore.js';
import {
  convertCheckpoint,
  replayReferenceIdOf,
} from '../modules/checkpoint/replay/checkpointToDataset.js';
import { readReplayAnnex } from '../modules/checkpoint/replay/replayAnnex.js';
import { AnonymizationEngine } from '../modules/dataops/AnonymizationEngine.js';
import { planAutomaticTemplate } from '../modules/dataops/automaticTemplate.js';
import { personalFieldsOfMode } from '../modules/dataops/everyPersonalField.js';
import { takesOf, type RuleOnItsField } from '../modules/dataops/fieldTakes.js';
import { PeopleOfTheRows, textsFirst } from '../modules/dataops/peopleOfTheRows.js';
import { ForgeExecutor, type ForgeExecutorDeps } from '../modules/forge/ForgeExecutor.js';
import { runAnonymization } from '../modules/forge/ForgeAnonymizer.js';
import { DeterministicPseudonymizer } from '../modules/frozendataset/DeterministicPseudonymizer.js';
import { peopleOfADataset } from '../modules/frozendataset/datasetPeople.js';
import { frozenAndControlled } from '../modules/frozendataset/frozenAndControlled.js';
import { parsePseudonymRules } from '../modules/frozendataset/rulesFile.js';
import { draftRules } from '../modules/frozendataset/rulesDraft.js';
import type { ExtractedDataset } from '../modules/frozendataset/types.js';
import { ConflictResolver } from '../modules/sync/ConflictResolver.js';
import { DataSync } from '../modules/sync/DataSync.js';
import { FieldMappingService } from '../modules/sync/FieldMapping.js';
import { SyncOrchestrator } from '../modules/sync/SyncOrchestrator.js';
import { targetWriteFieldsOf } from '../modules/sync/targetWriteFields.js';
import { TransformPipeline } from '../modules/sync/TransformPipeline.js';
import type { CompanyField, CompanyRow } from './companyTexts.js';
import { parseSoql, selectFrom } from './memorySoql.js';
import { ReplayTargetOrg, fabricateCheckpoint } from './replayOrgs.js';

const SALT = 'a-team-salt-of-sixteen-characters';

/** What an org holds, as a test writes it. */
export interface World {
  fields: Readonly<Record<string, readonly CompanyField[]>>;
  prefixes: Readonly<Record<string, string>>;
  /** The records, anew for each run. */
  records: () => Record<string, CompanyRow[]>;
  /** The objects, those a record points at before it. */
  waves: readonly (readonly string[])[];
  /** The objects the org has with no record in them, described as contacts are. */
  empty: readonly string[];
}

/** The org the records are read in. */
export class Org {
  readonly rows: Record<string, CompanyRow[]>;

  /** The object of each record an engine sent to its target, or wrote in its file. */
  readonly sent: string[] = [];

  constructor(readonly world: World) {
    this.rows = world.records();
  }

  /** Every object of the org. */
  get objects(): string[] {
    return Object.keys(this.world.fields);
  }

  read = (soql: string): CompanyRow[] => {
    const statement = parseSoql(soql);
    if (this.world.empty.includes(statement.object)) return [];
    const rows = this.rows[statement.object];
    if (!rows) {
      throw Object.assign(new Error(`INVALID_TYPE: sObject type '${statement.object}'`), {
        errorCode: 'INVALID_TYPE',
      });
    }
    // A task is asked for among the archived ones, those the org deleted left out.
    const live = rows.map((row): CompanyRow => ({ IsDeleted: false, ...row }));
    return selectFrom(live, statement).map((row) => ({
      ...Object.fromEntries((statement.columns ?? []).map((name) => [name, row[name] ?? null])),
      Id: row.Id,
    }));
  };

  query = async (soql: string) => {
    const records = this.read(soql);
    return { totalSize: records.length, records, done: true as const };
  };

  describe = async (name: string) => {
    const fields = this.world.empty.includes(name)
      ? this.world.fields.Contact
      : this.world.fields[name];
    if (!fields) throw Object.assign(new Error('NOT_FOUND'), { errorCode: 'NOT_FOUND' });
    return {
      name,
      label: name,
      queryable: true,
      updateable: true,
      deletable: true,
      childRelationships: [],
      fields: [...fields],
      ...(this.world.prefixes[name] ? { keyPrefix: this.world.prefixes[name] } : {}),
    };
  };
}

/** The rows an engine wrote, by the id each had in the org. */
export type Written = Map<string, Record<string, unknown>>;

/** The folders a run of the replay wrote, for the test that asked for it to delete. */
const dirs: string[] = [];
export function deleteWhatRunsWrote(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/** The signal of a run nobody cancels. */
const never = (): AbortSignal => new AbortController().signal;

const waves = (org: Org, objects: readonly string[]): string[][] =>
  org.world.waves
    .map((wave) => wave.filter((name) => objects.includes(name)))
    .filter((wave) => wave.length > 0);

async function clone(
  org: Org,
  objects: readonly string[],
  stop: AbortSignal = never(),
): Promise<Written> {
  const node = (objectApiName: string): ForgeGraphNode => {
    const fields = org.world.fields[objectApiName];
    const personal = personalFieldsOfMode(
      (described) => personalFieldsByApiName(new PIIDetector(), [...described]),
      objectApiName,
      fields,
      'everything',
    );
    return {
      objectApiName,
      recordCount: org.rows[objectApiName].length,
      fieldCount: fields.length,
      status: 'idle',
      progress: 0,
      included: true,
      piiFields: personal,
      anonymizeFields: personal,
      level: 0,
      successCount: 0,
      failureCount: 0,
      errors: [],
      createableFieldCount: fields.length,
      estimatedSizeMB: 0,
      estimatedApiCalls: 1,
      batchStrategy: 'rest',
    };
  };
  const graph: ForgeGraph = {
    nodes: objects.map(node),
    edges: objects.flatMap((child) =>
      org.world.fields[child].flatMap(({ name, referenceTo }) =>
        referenceTo
          .filter((parent) => objects.includes(parent))
          .map((parent) => ({
            sourceObject: parent,
            targetObject: child,
            relationshipName: name,
            type: 'lookup' as const,
          })),
      ),
    ),
    totalRecords: 0,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };
  const target: Written = new Map();
  const deps: ForgeExecutorDeps = {
    describeFields: async (_org, name) => [...(await org.describe(name)).fields],
    queryRecords: async (alias, soql) => (alias === 'src' ? org.read(soql) : []),
    countRecords: async (_org, soql) => org.read(soql.replace('COUNT()', 'Id')).length,
    insertRecords: async (_org, name, rows) =>
      rows.map((row) => {
        org.sent.push(name);
        const id = `a0T${String(target.size + 1).padStart(12, '0')}AAA`;
        target.set(id, row);
        return { id, success: true, errors: [] };
      }),
    updateRecords: async (_org, _object, rows) =>
      rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
    isObjectCreatable: async () => true,
  };
  const executor = new ForgeExecutor(deps);
  stop.addEventListener('abort', () => executor.abort());
  const { remapTable } = await executor.execute(graph, 'src', 'tgt', () => undefined, {
    anonymization: runAnonymization(true, graph, {}, () => [], 'everything'),
  });
  return new Map(Object.entries(remapTable).map(([from, to]) => [from, target.get(to) ?? {}]));
}

async function sync(
  org: Org,
  objects: readonly string[],
  stop: AbortSignal = never(),
): Promise<Written> {
  const KEY = 'Ext_Id__c';
  const keys = new Map<string, string>();
  for (const [name, rows] of Object.entries(org.rows)) {
    rows.forEach((row, at) => {
      row[KEY] = `${name}-${at + 1}`;
      keys.set(String(row[KEY]), row.Id);
    });
  }
  const refused = async (): Promise<never> => {
    throw new Error('not used');
  };
  const written: Written = new Map();
  const config: SyncConfig = {
    id: 'config-1',
    name: 'Texts',
    description: '',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    direction: 'source_to_target',
    mode: 'full',
    objects: objects.map((objectApiName) => ({
      objectApiName,
      operation: 'upsert',
      externalIdField: KEY,
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      batchSize: 200,
      insertOrder: 0,
    })),
    conflictStrategy: 'source_wins',
    enableRollback: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const { anonymization } = await new SyncOrchestrator({
    dataSync: new DataSync({
      insert: refused,
      update: refused,
      upsert: async (name, _key, records) =>
        records.map((record) => {
          org.sent.push(name);
          const id = keys.get(String(record[KEY]))!;
          written.set(id, { ...record });
          return { id, success: true, errors: [], created: true };
        }),
      delete: async () => [],
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async (_org, { objectApiName }) =>
      org.rows[objectApiName].map((row) => ({ ...row })),
    queryTarget: async () => [],
    findInTarget: async () => new Map(),
    describeTargetFields: async (name) =>
      targetWriteFieldsOf({
        name,
        fields: [
          ...org.world.fields[name],
          {
            name: KEY,
            type: 'string',
            length: 40,
            createable: true,
            externalId: true,
            idLookup: true,
          },
        ],
      }),
    anonymization: {
      mode: 'everything',
      salt: async () => ({ salt: SALT, source: 'secretStorage' }),
      names: { describe: org.describe, query: org.query, queryMore: refused },
    },
    signal: stop,
  }).execute(config);
  // Every name was read: it leaves out a text that may say one it could not.
  expect(anonymization?.namesInTexts?.unread).toBeUndefined();
  return written;
}

async function autopilot(
  org: Org,
  objects: readonly string[],
  stop: AbortSignal = never(),
): Promise<Written> {
  const describes = new Map<ApiName, ObjectDescribeResult>();
  for (const name of org.objects) {
    describes.set(name as ApiName, (await org.describe(name)) as unknown as ObjectDescribeResult);
  }
  const engine = new ComplianceEngine();
  const detected = detectPersonalFields(new PIIDetector(), describes, undefined, true);
  const rules = engine.generateRules(engine.buildProfile('every_personal_field', detected));
  const run = waves(org, objects);
  const plan = {
    waves: run.map((names, order) => ({
      order,
      objects: names as ApiName[],
      dependsOn: order > 0 ? [order - 1] : [],
    })),
    totalRecords: 0,
    estimatedDurationSec: 1,
    estimatedApiCalls: 1,
    complianceFramework: 'every_personal_field',
    anonymizationSummary: { totalPiiFields: 0, totalFieldsToAnonymize: 0, objectsWithPii: [] },
    cycleResolutions: [],
  } as unknown as ExecutionPlan;
  const written: Written = new Map();
  let next = 0;
  await new AutopilotExecutor({
    query: async (name, afterId, limit) =>
      org.rows[name].filter(({ Id }) => !afterId || Id > afterId).slice(0, limit),
    queryByIds: async (name, ids) => org.rows[name].filter(({ Id }) => ids.includes(Id)),
    querySource: async (soql) => org.read(soql),
    insert: async (name, records) =>
      records.map((record, at) => {
        org.sent.push(name);
        written.set(org.rows[name][at].Id, { ...record });
        return { id: `a0T${String(++next).padStart(12, '0')}AAA`, success: true, errors: [] };
      }),
    anonymizer: new SmartAnonymizer(new PersonaRegistry('persona-key'), 'salt'),
    remapper: new RecordIdRemapper(),
    describeFields: async (name) => [...(await org.describe(name)).fields],
  }).execute(
    plan,
    [],
    rules,
    new Map(objects.map((name) => [name, org.rows[name].length])),
    stop,
    new Map(),
    { sourceDescribes: describes },
  );
  return written;
}

async function replay(
  org: Org,
  objects: readonly string[],
  stop: AbortSignal = never(),
): Promise<Written> {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-every-engine-'));
  dirs.push(dir);
  const opened = openCheckpointStore({ root: join(dir, 'store'), locksDir: join(dir, 'locks') });
  if ('refusal' in opened) throw new Error(opened.refusal.reason);
  const made = await fabricateCheckpoint(opened.store, {
    objects: org.objects.map((objectApiName) => ({
      objectApiName,
      rows: org.rows[objectApiName],
    })),
    annex: { users: [], recordTypes: [], queues: [] } as never,
  });
  const target = new ReplayTargetOrg({ personAccounts: false });
  for (const name of org.objects) target.withObject(name, [...org.world.fields[name]]);
  const converted = await convertCheckpoint({
    folder: made.folder,
    checkpoint: made.checkpoint,
    annex: await readReplayAnnex(made.folder),
    choices: {
      owners: 'same',
      customSettings: false,
      mask: true,
      anonymizationMode: 'everything',
      contactPoints: 'neutralized',
      objects: [],
      excluded: org.objects.filter((name) => !objects.includes(name)),
      link: [],
    },
    access: target.access(),
    orgId: 'target-org',
    organizationId: target.organizationId,
    runningUserId: target.runningUserId,
    tier: 'sandbox',
    username: 'replayer@example.com.uat',
    targetName: 'UAT',
    salt: SALT,
    between: () => stop.throwIfAborted(),
  });
  if ('refusal' in converted) throw new Error(converted.refusal.message);
  const written: Written = new Map();
  for (const { objectApiName, records } of converted.conversion.dataset.objects) {
    for (const { Id } of org.rows[objectApiName] ?? []) {
      const key = replayReferenceIdOf(objectApiName, Id);
      const record = records.find(({ referenceId }) => referenceId === key);
      if (!record) continue;
      org.sent.push(objectApiName);
      written.set(Id, record.fields);
    }
  }
  return written;
}

async function frozen(org: Org, objects: readonly string[]): Promise<Written> {
  const extracted: ExtractedDataset = {
    asOf: '2026-08-01T00:00:00Z',
    unboundedObjects: [],
    fileFields: {},
    recordTypeMap: [],
    objects: objects.map((objectApiName) => ({
      objectApiName,
      records: org.rows[objectApiName].map((fields, at) => ({
        referenceId: `${objectApiName}-${at + 1}`,
        sourceId: fields.Id,
        fields,
      })),
    })),
  };
  // The rules as the page drafts them, each approved.
  const draft = draftRules(
    objects.map((objectApiName) => ({
      objectApiName,
      fields: org.world.fields[objectApiName],
      classified: new Map(),
    })),
    new PIIDetector(),
  );
  const rules = parsePseudonymRules({
    rulesVersion: '1.0.0',
    rules: Object.fromEntries(
      [...draft.rules].map(([key, rule]) => [
        key,
        rule.generator === 'keep' ? { generator: 'keep', approved: true } : { ...rule },
      ]),
    ),
  });
  const people = await peopleOfADataset(extracted, rules, {
    describe: async (name) => (await org.describe(name)).fields,
    query: async (soql) => org.read(soql),
    stopped: () => false,
  });
  const pseudonymizer = new DeterministicPseudonymizer(SALT);
  const read = { ...extracted, people };
  const { frozen: dataset, report } = await frozenAndControlled({
    extracted: read,
    rules,
    pseudonymizer,
    datasetVersion: '1.0.0',
    schema: new Map(objects.map((name) => [name, org.world.fields[name]])),
    author: 'a test',
  });
  expect(report.checks.flatMap(({ violations }) => violations)).toEqual([]);
  return new Map(
    dataset.objects.flatMap(({ objectApiName, records }) =>
      records.map(({ fields }, at): [string, Record<string, unknown>] => {
        org.sent.push(objectApiName);
        return [org.rows[objectApiName][at].Id, fields];
      }),
    ),
  );
}

/** The most characters each field of an object takes. */
const lengthsOf = (org: Org, name: string): Map<string, number> =>
  new Map(org.world.fields[name].map((field) => [field.name, field.length]));

/** The rules the automatic template of a masking draws from the org. */
async function automaticRules(org: Org, objects: readonly string[]) {
  const { template } = await planAutomaticTemplate(
    { describe: org.describe, query: org.query } as never,
    new PIIDetector(),
    { orgId: 'org', objects },
    objects,
  );
  return template.rules;
}

async function inPlace(
  org: Org,
  objects: readonly string[],
  stop: AbortSignal = never(),
): Promise<Written> {
  const rules = await automaticRules(org, objects);
  // Each told what its field takes, as a run tells it.
  const rulesOf = (name: string): RuleOnItsField[] =>
    rules
      .filter(({ fieldPattern }) => fieldPattern.startsWith(`${name}.`))
      .map(({ fieldPattern, ruleType, config = {} }) => ({
        objectApiName: name,
        fieldApiName: fieldPattern.slice(name.length + 1),
        method: ruleType as RuleOnItsField['method'],
        config,
        ...takesOf(
          org.world.fields[name].find((of) => `${name}.${of.name}` === fieldPattern) ?? {},
        ),
      }));
  const engine = new AnonymizationEngine(undefined, 'the key of a run', true);
  const order = textsFirst(objects, (name) =>
    rules.filter(({ fieldPattern }) => fieldPattern.startsWith(`${name}.`)),
  );
  const people = new PeopleOfTheRows({
    objects: order.map((objectApiName) => ({
      objectApiName,
      masked: async () => ({
        rules: rulesOf(objectApiName),
        select: ['Id', ...rulesOf(objectApiName).map((rule) => rule.fieldApiName)].join(', '),
        rulesOf: () => rulesOf(objectApiName),
        lengths: lengthsOf(org, objectApiName),
      }),
    })),
    describe: org.describe,
    conn: { query: org.query, queryMore: vi.fn() } as never,
    engine,
    automatic: {},
    about: 'run-1',
    log: vi.fn(),
    halted: () => stop.aborted,
  });
  for (const name of order) {
    const around = await people.of(name, org.rows[name], () => rulesOf(name));
    const masked = await inTurn(
      org.rows[name],
      (row) => engine.anonymize([row], rulesOf(name), lengthsOf(org, name), around?.(row))[0],
      () => stop.aborted,
    );
    if (!masked) break;
    // Written over the records, where the next object finds them.
    org.rows[name].forEach((row, at) => {
      org.sent.push(name);
      Object.assign(row, masked[at]);
    });
  }
  expect(people.notRead).toEqual([]);
  return new Map(objects.flatMap((name) => org.rows[name].map((row) => [row.Id, row])));
}

/** The engines, each reading the records of the org and giving what it wrote of them. */
export const ENGINES: ReadonlyArray<{
  engine: string;
  /** The records it writes; `stop` cancels it, but for a dataset, whose extraction has no Cancel. */
  run: (org: Org, objects: readonly string[], stop?: AbortSignal) => Promise<Written>;
  /** What it writes over a long text, which it reads for no name. */
  overALongText?: string;
}> = [
  { engine: 'a clone', run: clone },
  { engine: 'a Sync', run: sync },
  { engine: 'Autopilot', run: autopilot, overALongText: '[REDACTED]' },
  { engine: "a checkpoint's replay", run: replay },
  { engine: 'a frozen dataset', run: frozen },
  { engine: 'a masking in place', run: inPlace },
];
