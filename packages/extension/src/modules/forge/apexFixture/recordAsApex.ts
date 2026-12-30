/**
 * The Apex test class of one record, from the org that holds it: the clone of
 * the record discovered, read and prepared as a run would, every field told
 * as personal anonymized, into a rehearsal's writer, which writes nothing, then
 * written as a class (`apexTestClassOf`). The org is read and never written.
 *
 * What the command line (`clone --as-apex`) and Forge's page both do, so that
 * neither holds a rule of its own on what may reach the file.
 */
import type {
  ForgeClassificationResult,
  ForgeConfig,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeTraversalDepth,
} from '@sandforge/shared';
import { isCopiedByThePlatform, withForgeClassification } from '@sandforge/shared';
import {
  RECORD_TYPE_NAMES_SOQL,
  parseNamespacedRecordTypes,
} from '../../../core/metadata/recordTypeNames.js';
import { personalFieldsOfMode } from '../../dataops/everyPersonalField.js';
import {
  CLASSIFICATION_UNREAD,
  unreadNotAccepted,
  unreadRefusalOfAct,
  type UnreadClassification,
} from '../../../core/precheck/unreadClassification.js';
import type { ForgeExecutorDeps } from '../ForgeExecutor.js';
import { isForgeRunGateError } from '../ForgeRunGate.js';
import type { ClassifyMet } from '../objectsMet.js';
import type { GraphDiscoveryService } from '../GraphDiscoveryService.js';
import { prepareRows } from '../rehearsal/ForgeRehearser.js';
import { RehearsalWriter, type RehearsedRow } from '../rehearsal/RehearsalWriter.js';
import {
  APEX_TEST_CLASS_MAX_ROWS,
  RECORD_STAMPS,
  apexTestClassOf,
  defaultApexClassName,
  namesAUser,
  type ApexFieldFacts,
  type ApexLeftOut,
  type ApexNotCreated,
  type ApexTestClass,
  type ApexTestClassRefused,
} from './apexTestClass.js';
import { PersonalValues } from './personalValues.js';

/** The standard price book, which a test reaches by `Test.getStandardPricebookId()`. */
export const STANDARD_PRICEBOOK_SOQL = 'SELECT Id FROM Pricebook2 WHERE IsStandard = true LIMIT 1';

/** The record a class is made of, and how far its clone goes. */
export interface RecordAsApexAsked {
  /** The org that holds the record: the only one there is. */
  orgId: string;
  recordId: string;
  depth: ForgeTraversalDepth;
  customDepth?: number;
  maxRecordsPerObject?: number;
  /** The objects the class may hold although the org does not say how it classifies their fields. */
  acceptUnreadClassification?: readonly string[];
}

/** The reads of the org a class is made with. */
export interface RecordAsApexDeps {
  /** What a run reads an org with. Its writes are never called. */
  reads: ForgeExecutorDeps;
  discovery: GraphDiscoveryService;
  /** Stops the reads still to start. */
  signal?: AbortSignal;
  /** Told the object being read. */
  onReading?: (objectApiName: string) => void;
  /**
   * Told how the org classifies the fields of the objects the clone met only
   * as it read its records, the products of an opportunity among them.
   */
  onClassified?: (objectApiNames: readonly string[], said: ForgeClassificationResult) => void;
  /**
   * Asks whoever is there to answer to accept those of them the org did not
   * say it of, and answers why no class is written when they do not. Absent,
   * none is written.
   */
  askUnread?: (unread: UnreadClassification[]) => Promise<ApexTestClassRefused | undefined>;
}

/** The clone a class is made of, discovered and not read yet. */
export interface RecordAsApexPlan {
  config: ForgeConfig;
  graph: ForgeGraph;
  /** The class's name when none is given: `CaseTestSetup`. */
  defaultClassName: string;
  /** How the org classifies the fields of the clone, when the session reads it. */
  classification?: ForgeClassificationResult;
  /**
   * The objects the org refused to say it of and no one accepted: a field that
   * classification alone names as personal would go into the class as the org
   * holds it, so no class is made of them. Absent when none.
   */
  unread?: UnreadClassification[];
  /** The objects accepted by name, which one met as the records are read may be among. */
  accepted?: readonly string[];
}

/**
 * Discover what the clone of the record takes. Anonymized in the mode
 * `everything`, whatever the settings say: a name or an address in a sandbox
 * is behind a login, and one in a repository is in every clone of it.
 */
export async function planRecordAsApex(
  deps: Pick<RecordAsApexDeps, 'discovery' | 'signal'>,
  asked: RecordAsApexAsked,
): Promise<RecordAsApexPlan> {
  const config: ForgeConfig = {
    inputMode: 'record',
    recordId: asked.recordId,
    depth: asked.depth,
    ...(asked.customDepth !== undefined ? { customDepth: asked.customDepth } : {}),
    // One org on both sides: the rows are prepared for the org they are read from.
    sourceOrgId: asked.orgId,
    targetOrgId: asked.orgId,
    anonymizePII: true,
    anonymizationMode: 'everything',
    skipEmpty: true,
    batchSize: 'auto',
    ...(asked.maxRecordsPerObject !== undefined
      ? { maxRecordsPerObject: asked.maxRecordsPerObject }
      : {}),
  };
  const discovered = await deps.discovery.discover(config, { signal: deps.signal });
  const classification = await deps.discovery.readClassification(
    asked.orgId,
    discovered.nodes.filter((node) => node.included).map((node) => node.objectApiName),
    'everything',
    deps.signal,
  );
  const unread = unreadNotAccepted(classification?.refused ?? [], asked.acceptUnreadClassification);
  return {
    config,
    graph: classification ? withForgeClassification(discovered, classification, true) : discovered,
    defaultClassName: defaultApexClassName(discovered.nodes[0]?.objectApiName ?? 'Record'),
    ...(classification ? { classification } : {}),
    ...(unread.length > 0 ? { unread } : {}),
    ...(asked.acceptUnreadClassification ? { accepted: asked.acceptUnreadClassification } : {}),
  };
}

/**
 * Why no class is made of `plan` while the org does not say how it classifies
 * the fields of an object of it; undefined when it does, or when each is
 * accepted by name. Asked before a record is read: the class goes into a
 * repository, where a note at its top does not take a value back.
 *
 * @param org - The org, as the user knows it: as the plan names it unless given.
 */
export function classClassificationRefusal(
  { config, unread = [] }: Pick<RecordAsApexPlan, 'config' | 'unread'>,
  org = config.sourceOrgId,
): ApexTestClassRefused | undefined {
  if (unread.length === 0) return undefined;
  return {
    ok: false,
    code: CLASSIFICATION_UNREAD,
    message: unreadRefusalOfAct({ act: 'apexClass', org, unread }),
  };
}

/** The records a clone read, as the org gave them, by the first 15 characters of their Id. */
class RecordsRead {
  private readonly byId = new Map<string, Record<string, unknown>>();
  private readonly objects = new Map<string, Set<string>>();

  /** The same reads, each record they answer kept. */
  watch(reads: ForgeExecutorDeps): ForgeExecutorDeps {
    return {
      ...reads,
      queryRecords: async (orgId, soql, onTruncated) => {
        const records = await reads.queryRecords(orgId, soql, onTruncated);
        const objectApiName = /\bFROM\s+(\w+)/i.exec(soql)?.[1];
        for (const record of records) {
          const id = record['Id'];
          if (typeof id !== 'string' || objectApiName === undefined) continue;
          const key = id.slice(0, 15);
          this.byId.set(key, { ...this.byId.get(key), ...record });
          const ids = this.objects.get(objectApiName) ?? new Set<string>();
          this.objects.set(objectApiName, ids.add(key));
        }
        return records;
      },
    };
  }

  get(id: string): Record<string, unknown> | undefined {
    return this.byId.get(id.slice(0, 15));
  }

  /** The key prefixes of the records read. */
  keyPrefixes(): ReadonlySet<string> {
    return new Set([...this.byId.keys()].map((id) => id.slice(0, 3)));
  }

  /** Each object read, with its records. */
  *each(): Iterable<[string, Record<string, unknown>[]]> {
    for (const [objectApiName, ids] of this.objects) {
      const records: Record<string, unknown>[] = [];
      for (const id of ids) {
        const record = this.byId.get(id);
        if (record) records.push(record);
      }
      yield [objectApiName, records];
    }
  }
}

/** The record each row the run creates was read as, by the row's placeholder. */
function sourceIdsOf(run: ForgeExecutionResult): Map<string, string> {
  const table = run.idRemapTable ?? {};
  const byPlaceholder = new Map<string, string>();
  for (const { sourceIds } of run.idRemapCreated ?? []) {
    for (const sourceId of sourceIds) {
      const placeholder = table[sourceId];
      if (placeholder !== undefined) byPlaceholder.set(placeholder.slice(0, 15), sourceId);
    }
  }
  return byPlaceholder;
}

const isEmpty = (value: unknown): boolean => value === null || value === undefined || value === '';

/**
 * The fields a record held and its row does not: the clone empties a lookup
 * to a record it does not take, and drops what a new record refuses, before
 * its writer sees the row. Those it sets by an update are not among them,
 * nor those the org writes itself from another of the record.
 */
function leftOutOf(
  row: RehearsedRow,
  source: Record<string, unknown>,
  setLater: ReadonlySet<string>,
  facts: readonly ApexFieldFacts[],
  personal: ReadonlySet<string>,
): Array<Omit<ApexLeftOut, 'records'>> {
  const { objectApiName, fields } = row;
  return facts.flatMap((f) => {
    if (f.createable !== true || f.name === 'Id' || RECORD_STAMPS.has(f.name)) return [];
    if (isCopiedByThePlatform(objectApiName, f.name)) return [];
    if (isEmpty(source[f.name]) || !isEmpty(fields[f.name]) || setLater.has(f.name)) return [];
    const why = personal.has(f.name)
      ? 'personal'
      : !f.isReference
        ? 'notCarried'
        : namesAUser(f.name, f)
          ? 'user'
          : 'orgRecord';
    return [{ objectApiName, field: f.name, why } as const];
  });
}

/**
 * The records the clone set out to create and does not, per object: held
 * back, of an object the org takes no new record of, not answered, or past
 * what was read of it. A pass
 * the run reports by a name of its own (`__pass2__`) is no object: the lookups
 * it could not fill are among the fields left out.
 */
function notCreatedOf(run: ForgeExecutionResult): ApexNotCreated[] {
  const held = new Map<string, number>();
  for (const { objectApiName, failedCount, skipped } of run.errors ?? []) {
    if (objectApiName.startsWith('__') || (failedCount === 0 && skipped !== true)) continue;
    held.set(objectApiName, (held.get(objectApiName) ?? 0) + failedCount);
  }
  for (const objectApiName of run.failedReads ?? []) held.set(objectApiName, 0);
  const { perObject: most, objects: capped = [] } = run.cappedObjects ?? {};
  return [
    ...[...held].map(([objectApiName, records]): ApexNotCreated =>
      records > 0 ? { objectApiName, records, why: 'heldBack' } : { objectApiName, why: 'notRead' },
    ),
    ...capped.map((objectApiName): ApexNotCreated => ({ objectApiName, why: 'capped', most })),
    ...(run.truncatedObjects ?? []).map((objectApiName): ApexNotCreated => ({
      objectApiName,
      why: 'truncated',
    })),
  ];
}

/**
 * How the org classifies the objects the clone meets only as it reads its
 * records, asked before one of them is anonymized: the class goes into a
 * repository, and a field the org alone designates went into it as read.
 */
class ObjectsMet {
  /** Those the org said it of, met or in the graph. */
  private readonly answered: Set<string>;
  /** The fields it designates, per object met. */
  private readonly designated = new Map<string, readonly string[]>();
  /** Why no class is written, once the org did not say it of one no one accepted. */
  refused?: ApexTestClassRefused;

  constructor(
    private readonly deps: Pick<
      RecordAsApexDeps,
      'discovery' | 'signal' | 'onClassified' | 'askUnread'
    >,
    private readonly plan: RecordAsApexPlan,
  ) {
    const { classification, graph } = plan;
    const unsaid = new Set(classification?.refused.map((o) => o.objectApiName));
    const asked = classification ? graph.nodes.filter((node) => node.included) : [];
    this.answered = new Set(asked.map((n) => n.objectApiName).filter((name) => !unsaid.has(name)));
  }

  /** See `ForgeRunOptions.classifyMet`: it stops the run for one no one accepts. */
  readonly classify: ClassifyMet = async (objectApiNames) => {
    const { config, accepted } = this.plan;
    const { discovery, signal, onClassified, askUnread } = this.deps;
    const said = await discovery.readClassification(
      config.sourceOrgId,
      objectApiNames,
      'everything',
      signal,
    );
    if (!said || signal?.aborted) return said;
    onClassified?.(objectApiNames, said);
    const unread = unreadNotAccepted(said.refused, accepted);
    this.refused =
      unread.length > 0 && askUnread
        ? await askUnread(unread)
        : classClassificationRefusal({ config, unread });
    if (this.refused) throw new Error(this.refused.message);
    const unsaid = new Set(said.refused.map((o) => o.objectApiName));
    for (const name of objectApiNames) if (!unsaid.has(name)) this.answered.add(name);
    for (const { objectApiName, fields } of said.objects) {
      this.designated.set(objectApiName, Object.keys(fields));
    }
    return said;
  };

  /** The fields the org designates on an object met. */
  fieldsOf(objectApiName: string): readonly string[] {
    return this.designated.get(objectApiName) ?? [];
  }

  /**
   * The objects created whose personal fields were told by their names alone:
   * the org did not say how it classifies them, and they were accepted so, or
   * the session reads no classification.
   */
  judgedByName(rows: readonly RehearsedRow[]): string[] {
    const created = new Set(rows.map((row) => row.objectApiName));
    return [...created].filter((name) => !this.answered.has(name)).sort();
  }
}

/** Why the record the class is made of is not among those the clone creates, when it is not. */
function recordMissing(
  run: ForgeExecutionResult,
  config: ForgeConfig,
  graph: ForgeGraph,
  created: Iterable<string>,
): ApexTestClassRefused | undefined {
  const root = (config.recordId ?? '').slice(0, 15);
  for (const id of created) if (id.slice(0, 15) === root) return undefined;
  const why = (run.errors ?? [])
    .find((e) => e.objectApiName === graph.nodes[0]?.objectApiName)
    ?.samples[0]?.messages[0]?.replace(/\.$/, '');
  if (why === undefined && (run.createdCount ?? 0) === 0) return undefined;
  return {
    ok: false,
    code: 'APEX_RECORD_NOT_CREATED',
    message:
      `The clone does not create the record itself${why ? ` (${why})` : ''}, and a class ` +
      'without it is of no use. Start from a record it belongs to instead. No class was written.',
  };
}

/** Whether a value of one of the rows names `field` with a record the class does not create. */
function namesAnOrgRecord(
  rows: ReadonlyArray<{ fields: Record<string, unknown> }>,
  field: string,
  writer: RehearsalWriter,
): boolean {
  return rows.some(({ fields }) => {
    const value = fields[field];
    return typeof value === 'string' && value !== '' && !writer.rowOf(value);
  });
}

/**
 * The Apex test class named `className` of what the clone of `plan` creates,
 * or why none. Refused when the clone did not anonymize — nothing at all, or a
 * personal field of a record it creates —: the class goes into a repository;
 * and when the org did not say how it classifies an object no one accepted,
 * before a record is read ({@link classClassificationRefusal}) or, for one met
 * only then, before a row of it is anonymized ({@link ObjectsMet}).
 */
export async function recordAsApexClass(
  deps: RecordAsApexDeps & { apiVersion: string },
  plan: RecordAsApexPlan,
  className: string,
): Promise<ApexTestClass> {
  const unread = classClassificationRefusal(plan);
  if (unread) return unread;
  const { config, graph } = plan;
  const org = config.sourceOrgId;
  const read = new RecordsRead();
  const reads = read.watch(deps.reads);
  // The class says itself what the org makes with its records, and inserts none
  // of it (`apexTestClassOf`): every row of the clone is kept for it to tell.
  const writer = new RehearsalWriter(
    async (name) => (await reads.describeObject?.(org, name))?.keyPrefix ?? null,
    undefined,
    { platform: false },
  );
  const met = new ObjectsMet(deps, plan);
  // No record type table: one org on both sides, each keeps its own.
  let run: ForgeExecutionResult;
  try {
    run = await prepareRows({ reads, discoveryService: deps.discovery }, writer, graph, config, {
      onProgress: (event) => {
        if (event.phase === 'reading' && event.objectApiName !== undefined) {
          deps.onReading?.(event.objectApiName);
        }
      },
      classifyMet: met.classify,
      ...(deps.signal ? { signal: deps.signal } : {}),
    });
  } catch (err: unknown) {
    if (met.refused) return met.refused;
    // A record that is not there, or that no one there may see: said, not a fault.
    if (!isForgeRunGateError(err)) throw err;
    return { ok: false, code: err.code, message: err.message };
  }
  const { rows, updated } = writer;
  const base = {
    className,
    apiVersion: deps.apiVersion,
    rows,
    updated,
    personal: new PersonalValues(),
    personContactOf: (value: unknown) => writer.personContactOf(value),
  };
  const sourceIds = sourceIdsOf(run);
  // Refused on its rows alone, before any describe is sent.
  if (rows.length <= APEX_TEST_CLASS_MAX_ROWS) {
    const missing = recordMissing(run, config, graph, sourceIds.values());
    if (missing) return missing;
  }
  if (rows.length === 0 || rows.length > APEX_TEST_CLASS_MAX_ROWS) {
    return apexTestClassOf({ ...base, fieldsOf: new Map(), recordTypes: [] });
  }

  const describes = new Map<string, readonly ApexFieldFacts[]>();
  const personalOf = new Map<string, ReadonlySet<string>>();
  const personal = new PersonalValues();
  const cloned = new Set([...graph.nodes, ...rows].map((o) => o.objectApiName));
  for (const [objectApiName, records] of read.each()) {
    // What the run reads for itself — an org's settings, its users — is no part of the clone.
    if (!cloned.has(objectApiName)) continue;
    const facts = await reads.describeFields(org, objectApiName);
    describes.set(objectApiName, facts);
    const named = new Set([
      ...(graph.nodes.find((n) => n.objectApiName === objectApiName)?.anonymizeFields ?? []),
      ...met.fieldsOf(objectApiName),
      ...personalFieldsOfMode(
        (fields) => deps.discovery.personalFields(fields),
        objectApiName,
        facts.map((f) => ({ ...f, type: f.type ?? '' })),
        'everything',
      ),
    ]);
    personalOf.set(objectApiName, named);
    for (const f of facts) {
      if (!named.has(f.name)) continue;
      for (const record of records) personal.add(objectApiName, f, record[f.name]);
    }
  }

  const anonymized = new Map(
    (run.anonymizedAsWritten ?? []).map((o) => [o.objectApiName, new Set(o.fields)]),
  );
  const asRead = new Set<string>();
  const leftOutOfRows: Array<Omit<ApexLeftOut, 'records'>> = [];
  /** A row as the org holds its record. */
  const readOf = (row: (typeof rows)[number]): Record<string, unknown> =>
    read.get(sourceIds.get(row.placeholderId.slice(0, 15)) ?? '') ?? {};
  for (const row of rows) {
    const { objectApiName, fields } = row;
    const named = personalOf.get(objectApiName) ?? new Set<string>();
    const source = readOf(row);
    for (const field of named) {
      const value = fields[field];
      if (isEmpty(value)) continue;
      const madeUp = anonymized.get(objectApiName)?.has(field) === true;
      if (!madeUp || (typeof value === 'number' && value === source[field])) {
        asRead.add(`${objectApiName}.${field}`);
      }
    }
    const setLater = new Set(
      updated.flatMap((u) => (writer.rowOf(u.recordId) === row ? Object.keys(u.fields) : [])),
    );
    leftOutOfRows.push(
      ...leftOutOf(row, source, setLater, describes.get(objectApiName) ?? [], named),
    );
  }
  if (run.anonymizedAsWritten === undefined || asRead.size > 0) {
    return {
      ok: false,
      code: 'APEX_NOT_ANONYMIZED',
      message:
        (asRead.size > 0
          ? `The clone did not anonymize ${[...asRead].sort().join(', ')}`
          : 'The clone did not anonymize the records') +
        ', and the class would hold the personal data of the org as read. ' +
        (asRead.size > 0
          ? 'Choose a smaller depth to leave a related record out, or start from a record ' +
            'that leaves the field empty. '
          : '') +
        'No class was written.',
    };
  }

  // Read only when a row names one; unread, each is left out and named.
  const every = [...rows, ...updated];
  const query = (soql: string): Promise<Record<string, unknown>[]> =>
    deps.reads.queryRecords(org, soql).catch(() => []);
  const recordTypes = namesAnOrgRecord(every, 'RecordTypeId', writer)
    ? parseNamespacedRecordTypes(await query(RECORD_TYPE_NAMES_SOQL))
    : [];
  const pricebook = namesAnOrgRecord(every, 'Pricebook2Id', writer)
    ? (await query(STANDARD_PRICEBOOK_SOQL))[0]?.['Id']
    : undefined;
  return apexTestClassOf({
    ...base,
    personal,
    readOf: (row, field) => readOf(row)[field],
    keyPrefixes: read.keyPrefixes(),
    anonymized,
    leftOutOfRows,
    judgedByName: met.judgedByName(rows),
    notCreated: notCreatedOf(run),
    ...(graph.truncated === true ? { stoppedAtObjects: graph.nodes.length } : {}),
    fieldsOf: describes,
    recordTypes,
    ...(typeof pricebook === 'string' ? { standardPricebookId: pricebook } : {}),
  });
}
