import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ApiName,
  DataOpsAnonymizationRule,
  ExecutionPlan,
  ForgeGraph,
  ForgeGraphNode,
  SyncConfig,
} from '@sandforge/shared';

import { PIIDetector } from '../core/precheck/PIIDetector.js';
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
import { PeopleOfTheRows, textsFirst } from '../modules/dataops/peopleOfTheRows.js';
import { prepareErasure, runErasure } from '../modules/dataops/SubjectErasure.js';
import { ForgeExecutor, type ForgeExecutorDeps } from '../modules/forge/ForgeExecutor.js';
import { runAnonymization } from '../modules/forge/ForgeAnonymizer.js';
import { DeterministicPseudonymizer } from '../modules/frozendataset/DeterministicPseudonymizer.js';
import { peopleOfADataset } from '../modules/frozendataset/datasetPeople.js';
import { FrozenDatasetAnonymizer } from '../modules/frozendataset/FrozenDatasetAnonymizer.js';
import { NonReidentificationControl } from '../modules/frozendataset/NonReidentificationControl.js';
import { parsePseudonymRules } from '../modules/frozendataset/rulesFile.js';
import { draftRules } from '../modules/frozendataset/rulesDraft.js';
import type { ExtractedDataset } from '../modules/frozendataset/types.js';
import { ConflictResolver } from '../modules/sync/ConflictResolver.js';
import { DataSync } from '../modules/sync/DataSync.js';
import { FieldMappingService } from '../modules/sync/FieldMapping.js';
import { SyncOrchestrator } from '../modules/sync/SyncOrchestrator.js';
import { targetWriteFieldsOf } from '../modules/sync/targetWriteFields.js';
import { TransformPipeline } from '../modules/sync/TransformPipeline.js';
import {
  COMPANY,
  COMPANY_FIELDS,
  COMPANY_PREFIXES,
  LEAD_TEXT,
  TEXTS_THAT_STAY,
  TIED_TEXTS,
  companyRecordId,
  companyRecords,
  textSaying,
  type CompanyRow,
} from './companyTexts.js';
import { parseSoql, selectFrom } from './memorySoql.js';
import {
  asAnEngineWrites,
  TEXTS_LEFT,
  TEXTS_THAT_GO,
  type TextThatGoes,
} from './numbersInTexts.js';
import { ReplayTargetOrg, fabricateCheckpoint } from './replayOrgs.js';

vi.mock('../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * One table of the texts that quote a company, one list of the engines that
 * read them. Each was given the reading of the others one at a time, and the
 * one that was not kept the company: a dataset made to be committed said
 * whose records it held.
 */

const SALT = 'a-team-salt-of-sixteen-characters';
const EVERY_OBJECT = Object.keys(COMPANY_FIELDS);
/** The objects, those a record points at before it. */
const WAVES = [
  ['Account', 'Campaign', 'Lead'],
  ['Contact', 'Contract'],
  ['Opportunity', 'Case'],
  ['Quote', 'Task', 'EmailMessage'],
];

/** The users, and what ties people to an opportunity, a case and a campaign: none here. */
const HOLDS_NONE = ['User', 'OpportunityContactRole', 'CaseContactRole', 'CampaignMember'];

/** The org the records are read in. */
class Org {
  readonly rows = companyRecords();

  read = (soql: string): CompanyRow[] => {
    const statement = parseSoql(soql);
    if (HOLDS_NONE.includes(statement.object)) return [];
    const rows = this.rows[statement.object];
    if (!rows) {
      throw Object.assign(new Error(`INVALID_TYPE: sObject type '${statement.object}'`), {
        errorCode: 'INVALID_TYPE',
      });
    }
    return selectFrom(rows, statement).map((row) => ({
      ...Object.fromEntries((statement.columns ?? []).map((name) => [name, row[name] ?? null])),
      Id: row.Id,
    }));
  };

  query = async (soql: string) => {
    const records = this.read(soql);
    return { totalSize: records.length, records, done: true as const };
  };

  describe = async (name: string) => {
    const fields = HOLDS_NONE.includes(name) ? COMPANY_FIELDS.Contact : COMPANY_FIELDS[name];
    if (!fields) throw Object.assign(new Error('NOT_FOUND'), { errorCode: 'NOT_FOUND' });
    return {
      name,
      label: name,
      queryable: true,
      updateable: true,
      deletable: true,
      childRelationships: [],
      fields: [...fields],
      ...(COMPANY_PREFIXES[name] ? { keyPrefix: COMPANY_PREFIXES[name] } : {}),
    };
  };
}

/** The rows an engine wrote, by the id each had in the org. */
type Written = Map<string, Record<string, unknown>>;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const waves = (objects: readonly string[]): string[][] =>
  WAVES.map((wave) => wave.filter((name) => objects.includes(name))).filter(
    (wave) => wave.length > 0,
  );

async function clone(org: Org, objects: readonly string[]): Promise<Written> {
  const node = (objectApiName: string): ForgeGraphNode => {
    const fields = COMPANY_FIELDS[objectApiName];
    const personal = personalFieldsOfMode(
      (described) =>
        described.map(({ name }) => name).filter((name) => /^(?:First|Last)Name$/.test(name)),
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
      COMPANY_FIELDS[child].flatMap(({ name, referenceTo }) =>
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
    insertRecords: async (_org, _object, rows) =>
      rows.map((row) => {
        const id = `a0T${String(target.size + 1).padStart(12, '0')}AAA`;
        target.set(id, row);
        return { id, success: true, errors: [] };
      }),
    updateRecords: async (_org, _object, rows) =>
      rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
    isObjectCreatable: async () => true,
  };
  const { remapTable } = await new ForgeExecutor(deps).execute(
    graph,
    'src',
    'tgt',
    () => undefined,
    { anonymization: runAnonymization(true, graph, {}, () => [], 'everything') },
  );
  return new Map(Object.entries(remapTable).map(([from, to]) => [from, target.get(to) ?? {}]));
}

async function sync(org: Org, objects: readonly string[]): Promise<Written> {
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
    name: 'Companies',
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
      upsert: async (_object, _key, records) =>
        records.map((record) => {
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
          ...COMPANY_FIELDS[name],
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
  }).execute(config);
  // Every name was read: it leaves out a text that may say one it could not.
  expect(anonymization?.namesInTexts?.unread).toBeUndefined();
  return written;
}

async function autopilot(org: Org, objects: readonly string[]): Promise<Written> {
  const describes = new Map<ApiName, ObjectDescribeResult>();
  for (const name of EVERY_OBJECT) {
    describes.set(name as ApiName, (await org.describe(name)) as unknown as ObjectDescribeResult);
  }
  const engine = new ComplianceEngine();
  const detected = detectPersonalFields(new PIIDetector(), describes, undefined, true);
  const rules = engine.generateRules(engine.buildProfile('every_personal_field', detected));
  const run = waves(objects);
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
    undefined,
    new Map(),
    { sourceDescribes: describes },
  );
  return written;
}

async function replay(org: Org, objects: readonly string[]): Promise<Written> {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-company-texts-'));
  dirs.push(dir);
  const opened = openCheckpointStore({ root: join(dir, 'store'), locksDir: join(dir, 'locks') });
  if ('refusal' in opened) throw new Error(opened.refusal.reason);
  const made = await fabricateCheckpoint(opened.store, {
    objects: EVERY_OBJECT.map((objectApiName) => ({
      objectApiName,
      rows: org.rows[objectApiName],
    })),
    annex: { users: [], recordTypes: [], queues: [] } as never,
  });
  const target = new ReplayTargetOrg({ personAccounts: false });
  for (const name of EVERY_OBJECT) target.withObject(name, [...COMPANY_FIELDS[name]]);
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
      excluded: EVERY_OBJECT.filter((name) => !objects.includes(name)),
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
  });
  if ('refusal' in converted) throw new Error(converted.refusal.message);
  const written: Written = new Map();
  for (const { objectApiName, records } of converted.conversion.dataset.objects) {
    for (const { Id } of org.rows[objectApiName] ?? []) {
      const key = replayReferenceIdOf(objectApiName, Id);
      const record = records.find(({ referenceId }) => referenceId === key);
      if (record) written.set(Id, record.fields);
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
      fields: COMPANY_FIELDS[objectApiName],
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
  const dataset = new FrozenDatasetAnonymizer().anonymize({
    extracted: read,
    rules,
    pseudonymizer,
    datasetVersion: '1.0.0',
    schema: new Map(objects.map((name) => [name, COMPANY_FIELDS[name]])),
  });
  const control = new NonReidentificationControl().run(read, dataset, rules, { pseudonymizer });
  expect(control.checks.flatMap(({ violations }) => violations)).toEqual([]);
  return new Map(
    dataset.objects.flatMap(({ objectApiName, records }) =>
      records.map(({ fields }, at): [string, Record<string, unknown>] => [
        org.rows[objectApiName][at].Id,
        fields,
      ]),
    ),
  );
}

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

/** The most characters each field of an object takes. */
const lengthsOf = (name: string): Map<string, number> =>
  new Map(COMPANY_FIELDS[name].map((field) => [field.name, field.length]));

async function inPlace(org: Org, objects: readonly string[]): Promise<Written> {
  const rules = await automaticRules(org, objects);
  const rulesOf = (name: string): DataOpsAnonymizationRule[] =>
    rules
      .filter(({ fieldPattern }) => fieldPattern.startsWith(`${name}.`))
      .map(({ fieldPattern, ruleType, config = {} }) => ({
        objectApiName: name,
        fieldApiName: fieldPattern.slice(name.length + 1),
        method: ruleType as DataOpsAnonymizationRule['method'],
        config,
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
        lengths: lengthsOf(objectApiName),
      }),
    })),
    describe: org.describe,
    conn: { query: org.query, queryMore: vi.fn() } as never,
    engine,
    automatic: {},
    about: 'run-1',
    log: vi.fn(),
  });
  for (const name of order) {
    const around = await people.of(name, org.rows[name], () => rulesOf(name));
    const masked = org.rows[name].map(
      (row) => engine.anonymize([row], rulesOf(name), lengthsOf(name), around?.(row))[0],
    );
    // Written over the records, where the next object finds them.
    org.rows[name].forEach((row, at) => Object.assign(row, masked[at]));
  }
  expect(people.notRead).toEqual([]);
  return new Map(objects.flatMap((name) => org.rows[name].map((row) => [row.Id, row])));
}

/** The engines, each reading the records of the org and giving what it wrote of them. */
const ENGINES: ReadonlyArray<{
  engine: string;
  run: (org: Org, objects: readonly string[]) => Promise<Written>;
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

type Text = Parameters<typeof textSaying>[0];
const at = ({ object, record }: Pick<Text, 'object' | 'record'>): string =>
  companyRecordId(object, record);
const nameOf = ({ object, record, field }: Text): string => `${object} ${record}, ${field}`;
/** What was written of each text, by the record and the field that hold it. */
const read = (written: Written, texts: readonly Text[]): Record<string, unknown> =>
  Object.fromEntries(texts.map((text) => [nameOf(text), written.get(at(text))?.[text.field]]));
const isLong = ({ object, field }: Text): boolean =>
  COMPANY_FIELDS[object].some(({ name, type }) => name === field && type === 'textarea');

describe.each(ENGINES)('the texts that quote a company, read by $engine', (engine) => {
  const { run, overALongText } = engine;
  /** What each says with a company's name in the place of the real one. */
  const saying = (texts: readonly Text[], name?: string): Record<string, string> =>
    Object.fromEntries(
      texts.map((text) => [
        nameOf(text),
        overALongText !== undefined && isLong(text) ? overALongText : textSaying(text, name),
      ]),
    );

  it('say the name it writes on the account of the company, the rest as it was', async () => {
    const written = await run(new Org(), EVERY_OBJECT);
    const name = String(written.get(companyRecordId('Account', 1))?.['Name']);

    expect(name).toMatch(/^(?!.*Quorvath)\S/);
    expect(read(written, TIED_TEXTS)).toEqual(saying(TIED_TEXTS, name));
    const lead = written.get(at(LEAD_TEXT))!;
    expect(lead['Company']).toMatch(/^(?!.*Quorvath)\S/);
    expect(lead[LEAD_TEXT.field]).toBe(textSaying(LEAD_TEXT, String(lead['Company'])));
    expect(read(written, TEXTS_THAT_STAY)).toEqual(saying(TEXTS_THAT_STAY));
  });

  it('say a made-up name where the run leaves the accounts out', async () => {
    const objects = EVERY_OBJECT.filter((name) => name !== 'Account');
    const written = await run(new Org(), objects);
    const title = String(written.get(companyRecordId('Contact', 1))?.['Title']);
    const name = title.replace(/^Gérante de /, '');

    expect(name).toMatch(/^(?!.*Quorvath)\S/);
    expect(read(written, TIED_TEXTS)).toEqual(saying(TIED_TEXTS, name));
    expect(read(written, TEXTS_THAT_STAY)).toEqual(saying(TEXTS_THAT_STAY));
  });

  // The email of a case names its account, and so does the task of an opportunity.
  it.each([
    ['the cases', ['Case']],
    ['the opportunities', ['Opportunity']],
    ['the accounts and all that leads to them', ['Account', 'Case', 'Opportunity']],
  ])('say the same name where the run leaves %s out', async (_without, left) => {
    const kept = ({ object }: Pick<Text, 'object'>): boolean => !left.includes(object);
    const org = new Org();
    const written = await run(
      org,
      EVERY_OBJECT.filter((object) => kept({ object })),
    );
    const account = written.get(companyRecordId('Account', 1))?.['Name'];
    const title = String(written.get(companyRecordId('Contact', 1))?.['Title']);
    const name = title.replace(/^Gérante de /, '');

    expect(name).toMatch(/^(?!.*Quorvath)\S/);
    if (kept({ object: 'Account' })) expect(name).toBe(account);
    const tied = TIED_TEXTS.filter(kept);
    expect(read(written, tied)).toEqual(saying(tied, name));
    const stay = TEXTS_THAT_STAY.filter(kept);
    expect(read(written, stay)).toEqual(saying(stay));
  });
});

/** Each text of the table of numbers on a case of its own, in its subject and in its description. */
const EACH_TEXT: TextThatGoes[] = [
  ...Object.values(TEXTS_THAT_GO).flat(),
  ...Object.values(TEXTS_LEFT)
    .flat()
    .map((says) => ({ says, becomes: says })),
];
const NUMBERED = EACH_TEXT.map(({ says, becomes, inALongText = becomes }, at) => ({
  says,
  becomes: asAnEngineWrites(becomes),
  inALongText: asAnEngineWrites(inALongText),
  id: companyRecordId('Case', at + 100),
}));
const PART = 100;
const PARTS = Array.from({ length: Math.ceil(NUMBERED.length / PART) }, (_each, at) =>
  NUMBERED.slice(at * PART, (at + 1) * PART),
);

describe.each(ENGINES)(
  'the numbers and the addresses of a text, read by $engine',
  ({ run, overALongText }) => {
    // In parts: Autopilot asks for two hundred records at once, and the org here gives no more.
    it.each(PARTS)(
      'are replaced where the text names them, and nothing next door is (%#)',
      async (...part) => {
        const org = new Org();
        const isOfOneLine = (says: string): boolean => !says.includes('\n') && says.length <= 255;
        org.rows.Case.push(
          ...part.map(({ id, says }) => ({
            Id: id,
            Subject: isOfOneLine(says) ? says : null,
            Description: says,
            AccountId: null,
            ContactId: null,
          })),
        );
        const written = await run(org, EVERY_OBJECT);
        const said = (id: string, field: string): string =>
          asAnEngineWrites(String(written.get(id)?.[field] ?? ''));

        expect(part.map(({ id }) => said(id, 'Description'))).toEqual(
          part.map(({ inALongText }) => overALongText ?? inALongText),
        );
        const subjects = part.filter(({ says }) => isOfOneLine(says));
        // A frozen dataset and a masking in place read a subject as a long text.
        const wrong = subjects.filter(
          ({ id, becomes, inALongText }) => ![becomes, inALongText].includes(said(id, 'Subject')),
        );
        expect(wrong.map(({ id, says }) => [says, said(id, 'Subject')])).toEqual([]);
      },
    );
  },
);

describe.each(ENGINES)('a text as long as its field, read by $engine', ({ run }) => {
  it('gives nothing of the address its field cut', async () => {
    const org = new Org();
    const id = companyRecordId('Case', 90);
    const says = 'the address given at the door is rkessler@halvorsen-l';
    const Subject = `${'a word '.repeat(40)}${says}`.slice(-255);
    org.rows.Case.push({ Id: id, Subject, Description: null, AccountId: null, ContactId: null });
    const written = await run(org, EVERY_OBJECT);

    expect(written.get(id)?.Subject).toBe(Subject.replace(' rkessler@halvorsen-l', ''));
  });
});

describe('what reads those texts another way, and says so on its page', () => {
  it('the erasure of a person, whose company is no person: their record alone is written, its title as it was', async () => {
    const org = new Org();
    const update = vi.fn(async (_name: string, records: Array<Record<string, unknown>>) =>
      records.map(({ Id }) => ({ success: true, id: Id })),
    );
    const conn = {
      describe: org.describe,
      describeGlobal: async () => ({ sobjects: [] }),
      query: org.query,
      update,
      destroy: vi.fn(),
    };
    const contact = companyRecordId('Contact', 1);
    const prepared = await prepareErasure(conn as never, new PIIDetector(), 'anonymize', [
      { objectApiName: 'Contact', ids: [contact] },
    ]);
    await runErasure(conn as never, new AnonymizationEngine(undefined, 'k'), prepared);

    expect(update.mock.calls.map(([name]) => name)).toEqual(['Contact']);
    expect(update.mock.calls[0]![1]).toEqual([
      {
        Id: contact,
        FirstName: expect.not.stringContaining('Idalie'),
        LastName: expect.not.stringContaining('Vrel'),
      },
    ]);
    expect(org.rows.Account[0].Name).toBe(COMPANY);
  });
});
