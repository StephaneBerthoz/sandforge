import type {
  ForgeConfig,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeRehearsal,
  ForgeRehearsalProgress,
} from '@sandforge/shared';
import { forgeWriteHeaders } from '@sandforge/shared';
import { ForgeExecutor, type ForgeExecutorDeps } from '../ForgeExecutor.js';
import { ForgeOrchestrator, type ForgeRunOptions } from '../ForgeOrchestrator.js';
import type { GraphDiscoveryService } from '../GraphDiscoveryService.js';
import type { ClassifyMet } from '../objectsMet.js';
import type { ForgeAnonymizationMethods } from '../ForgeAnonymizer.js';
import type { RecordTypeMapping } from '../../sync/RecordTypeMapper.js';
import { refusalReadsIn } from '../stages/refusalReads.js';
import { rehearsalExecutorDeps, type RehearsalWriter } from './RehearsalWriter.js';
import { RehearsalCancelledError, rehearse, type RehearsalPlan } from './rehearse.js';
import type { CompositeRequestBody } from './compositeCalls.js';
import { writesValuesOfItsOwn, type TargetValidationRule } from './rehearsalGaps.js';
import {
  withRecordTypeNames,
  type RecordTypeAvailability,
} from '../../../core/metadata/recordTypeAvailability.js';
import {
  RECORD_TYPE_NAMES_SOQL,
  parseNamespacedRecordTypes,
  type NamespacedRecordType,
} from '../../../core/metadata/recordTypeNames.js';

/** What the extension's rehearsals are wired to. */
export interface ForgeRehearserDeps {
  /**
   * The deps of the run's executor: a rehearsal reads through them as the
   * run does, and writes through none of them.
   */
  reads: ForgeExecutorDeps;
  /** What reads the personal fields a run anonymizes, as the run's orchestrator does. */
  discoveryService: GraphDiscoveryService;
  /** Send one composite request to an org, with the headers given; resolve with its answer. */
  composite: (
    orgId: string,
    body: CompositeRequestBody,
    headers: Readonly<Record<string, string>>,
  ) => Promise<unknown>;
  /** An org's REST API path, `/services/data/vXX.X`. */
  apiPath: (orgId: string) => Promise<string>;
  /**
   * The id of the user a run writes to an org as. Optional: see
   * `RehearsalDeps.runningUser`.
   */
  runningUser?: (orgId: string) => Promise<string | undefined>;
  /**
   * An org's active validation rules of the objects named. Optional: see
   * `RehearsalDeps.validationRules`.
   */
  validationRules?: (
    orgId: string,
    objectApiNames: readonly string[],
  ) => Promise<readonly TargetValidationRule[]>;
}

/** What one rehearsal is given besides the graph and the config. */
export interface RehearseOptions {
  /** The source → target record type table, as the run's is built. */
  recordTypeMappings?: RecordTypeMapping[];
  /** The method Review holds per PII category. */
  anonymizationRules?: ForgeAnonymizationMethods;
  /** Put the plan to the user; what it throws stops the rehearsal before its first call. */
  confirm: (plan: RehearsalPlan) => Promise<void>;
  onProgress?: (progress: ForgeRehearsalProgress) => void;
  /**
   * Stops the rehearsal once aborted — Live Operations' Cancel: while it
   * reads, through its orchestrator; once it sends, before its next call,
   * each call being rolled back whole.
   */
  signal?: AbortSignal;
}

/**
 * What a rehearsal reads of the target's record types of an object
 * (`RehearsalDeps.targetRecordTypes`): its describe's, each named by the
 * `RecordType` row of its id — `ns__Retail` for a package's — those rows read
 * once, as a run names them. Read only when a refusal names a package's
 * record type.
 */
export function targetRecordTypesOf(
  reads: Pick<ForgeExecutorDeps, 'describeObject' | 'queryRecords'>,
  targetOrgId: string,
): (objectApiName: string) => Promise<RecordTypeAvailability[] | undefined> {
  let names: Promise<NamespacedRecordType[]> | undefined;
  return async (objectApiName) => {
    const info = await reads.describeObject?.(targetOrgId, objectApiName);
    if (!info || !info.recordTypes.some((type) => !type.master)) return info?.recordTypes;
    names ??= reads
      .queryRecords(targetOrgId, RECORD_TYPE_NAMES_SOQL)
      .then(parseNamespacedRecordTypes, () => []);
    return withRecordTypeNames(info.recordTypes, await names);
  };
}

/**
 * Rehearses the runs Review asks about: each one with an executor and an
 * orchestrator of its own, built on the run's reads and on a writer that
 * keeps the rows instead of writing them, so that the rows a rehearsal judges
 * are prepared by the same code, from the same options, as the run's.
 */
export class ForgeRehearser {
  constructor(private readonly deps: ForgeRehearserDeps) {}

  async rehearse(
    graph: ForgeGraph,
    config: ForgeConfig,
    options: RehearseOptions,
  ): Promise<ForgeRehearsal> {
    const { sourceOrgId, targetOrgId, anonymizationMode } = config;
    const { runningUser, validationRules, discoveryService } = this.deps;
    // An object met only as the rows are read is sent as the run writes it. One
    // the org does not say the classification of goes by the names of its
    // fields: every call is rolled back, and the run asks before it writes.
    const classifyMet: ClassifyMet = (objects) =>
      discoveryService.readClassification(sourceOrgId, objects, anonymizationMode, options.signal);
    const recordTypeNames = new Map(
      (options.recordTypeMappings ?? []).map((m) => [m.targetId.slice(0, 15), m.developerName]),
    );
    const targetRecordTypes = targetRecordTypesOf(this.deps.reads, targetOrgId);
    return rehearse({
      prepare: (writer) =>
        prepareRows(this.deps, writer, graph, config, { ...options, classifyMet }),
      keyPrefixOf: async (objectApiName) =>
        (await this.deps.reads.describeObject?.(targetOrgId, objectApiName))?.keyPrefix ?? null,
      followsFeed: async (objectApiName) =>
        (await this.deps.reads.describeObject?.(targetOrgId, objectApiName))?.feedEnabled,
      ...(runningUser ? { runningUser: () => runningUser(targetOrgId) } : {}),
      composite: (body) =>
        this.deps.composite(
          targetOrgId,
          body,
          forgeWriteHeaders({ applyAssignmentRules: config.applyAssignmentRules === true }),
        ),
      apiPath: await this.deps.apiPath(targetOrgId),
      writeHeaders: forgeWriteHeaders({
        applyAssignmentRules: config.applyAssignmentRules === true,
      }),
      recordTypeNames,
      targetRecordTypes,
      targetFields: (objectApiName) => this.deps.reads.describeFields(targetOrgId, objectApiName),
      recordTypePicklists: refusalReadsIn(this.deps.reads, targetOrgId).recordTypePicklists,
      queryTarget: (soql) => this.deps.reads.queryRecords(targetOrgId, soql),
      ...(validationRules
        ? { validationRules: (objects) => validationRules(targetOrgId, objects) }
        : {}),
      writesItsOwn: writesValuesOfItsOwn(config),
      keepsContactPoints: config.keepContactPoints === true,
      confirm: options.confirm,
      onProgress: options.onProgress,
      ...(options.signal ? { signal: options.signal } : {}),
    });
  }
}

/**
 * Read and prepare the rows of a run into `writer`, as the run would, nothing
 * written: what a rehearsal judges, and what an Apex test class of a record is
 * written from. Stopped by `options.signal` while it reads, it throws a cancel
 * with no call sent.
 *
 * @returns The run's result, as its executor ended it on the writer.
 */
export async function prepareRows(
  deps: Pick<ForgeRehearserDeps, 'reads' | 'discoveryService'>,
  writer: RehearsalWriter,
  graph: ForgeGraph,
  config: ForgeConfig,
  options: Pick<
    RehearseOptions,
    'recordTypeMappings' | 'anonymizationRules' | 'onProgress' | 'signal'
  > &
    Pick<ForgeRunOptions, 'classifyMet'>,
): Promise<ForgeExecutionResult> {
  const orchestrator = new ForgeOrchestrator({
    discoveryService: deps.discoveryService,
    executor: new ForgeExecutor(rehearsalExecutorDeps(deps.reads, writer)),
  });
  const stopListening = orchestrator.on('forge:progress', (event) =>
    options.onProgress?.({ phase: 'reading', objectApiName: event.objectName }),
  );
  // Its own orchestrator: stopping it stops these reads alone.
  const stopReading = (): void => orchestrator.abort();
  options.signal?.addEventListener('abort', stopReading, { once: true });
  try {
    if (options.signal?.aborted) throw new RehearsalCancelledError(0);
    // Through the write stage, as a real run: a simulation's executor
    // never hands its writer a row.
    return await orchestrator.execute(
      graph,
      { ...config, dryRun: false },
      {
        recordTypeMappings: options.recordTypeMappings,
        anonymizationRules: options.anonymizationRules,
        ...(options.classifyMet ? { classifyMet: options.classifyMet } : {}),
      },
    );
  } catch (err: unknown) {
    // Stopped while it read, nothing was sent: said as a cancel.
    if (options.signal?.aborted) throw new RehearsalCancelledError(0);
    throw err;
  } finally {
    options.signal?.removeEventListener('abort', stopReading);
    stopListening();
  }
}
