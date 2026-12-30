import type {
  SeedTemplate,
  SeedExecutionResult,
  SeedObjectResult,
  SeedDataPlan,
  SeedRelation,
  SeedRelationCountedDistribution,
  GrappeConfig,
  GrappePartition,
  GrappeResult,
  UUID,
} from '@sandforge/shared';
import type {
  DescribedSeedField,
  FieldRule,
  SeedKnowledgeOutcome,
  SeedLimitCost,
  SeedObjectConfig,
  SeedObjectRecords,
  SeedRow,
} from '@sandforge/shared';
import {
  PRICEBOOK_OBJECT,
  childrenPerParent,
  describedFieldRule,
  relationFor,
  seedDependencies,
  seedEntriesByObject,
  seedObjectRecords,
  seedSharesOf,
  seedsStandardPricebook,
  filterInWords,
} from '@sandforge/shared';
import { mayHaveWrittenOf } from '../../core/engine/brokenCall.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { SaveErrorDetail } from '../../core/common/existingRecordMatch.js';
import type { OrgClock } from '../../core/common/orgClock.js';
import { addWrittenWithoutFields } from '../../core/common/refusedFields.js';
import { refusalText, type SeedValidator } from './SeedValidator.js';
import type { DataPlanBuilder } from './DataPlanBuilder';
import type { FieldMapper } from './FieldMapper';
import type { ReferenceLinker } from './ReferenceLinker';
import type { SeedGrappeAdapter } from './SeedGrappeAdapter';
import {
  addDrawnForms,
  keepWhatASliceWrote,
  sendRefusedRowsAgain,
  type SentAgain,
} from './sendRefusedRowsAgain.js';
import { RefusingRules } from '../forge/stages/refusingRules.js';
import type { RefusalReads } from '../forge/stages/refusalReads.js';
import { RequiredLists } from '../forge/stages/requiredLists.js';
import {
  pricesWritten,
  seedPricesNotes,
  type SeedPrices,
  type SeedPricesWritten,
} from './seedPrices.js';
import {
  leftUnwritten,
  seedObjectResultOf,
  withAiFallback,
  withSeedEntry,
  type SeedEntryOutcome,
  type SeedObjectOutcome,
} from './seedObjectOutcome.js';
import { recordParentsRefusals } from './existingParents.js';
import { addressFittingOf, type AddressFitting, type AddressPicklist } from './addressPicklists.js';
import {
  OPPORTUNITY,
  SeedPlatformRoles,
  type SeedPlatformRolesDeps,
  type UpdateFn,
} from './seedPlatformRoles.js';
import { SeedDirectRelations } from './seedDirectRelations.js';
import {
  ACCOUNT_CONTACT_RELATION,
  OPPORTUNITY_CONTACT_ROLE,
  type SoqlQuery,
} from '../../core/common/platformRecords.js';
import type { CoreServices } from '../../services.js';
import {
  pointsReplaced,
  type ContactPointsWords,
  type DescribedPointField,
  type TemplateContactPoint,
} from './templateContactPoints.js';

export type { UpdateFn, UpdatedRow } from './seedPlatformRoles.js';

/**
 * Records of an object a sequential seed generates and inserts at a time, at
 * most: what it holds of an object whatever its count (see `slicesOf`). An
 * object of no more goes in one insert, as every object did.
 */
export const SEED_SLICE_RECORDS = 10_000;

/**
 * Values — records times rules — one slice holds, at most: a wide object is
 * generated in fewer records at a time. Ten thousand records of fourteen
 * rules took some 20 MB; of the hundreds of rules a wide object gets by
 * default, they would take hundreds.
 */
export const SEED_SLICE_VALUES = 500_000;

/** Fewest records a slice holds, however wide the object: a REST call's worth. */
export const SEED_SLICE_LEAST = 200;

/** The records of `config` one slice of a sequential seed holds: see {@link SEED_SLICE_VALUES}. */
export function seedSliceOf(config: Pick<SeedTemplate['objects'][number], 'fieldRules'>): number {
  const byValues = Math.floor(SEED_SLICE_VALUES / Math.max(1, config.fieldRules.length));
  return Math.max(SEED_SLICE_LEAST, Math.min(SEED_SLICE_RECORDS, byValues));
}

/** Function signature for inserting records into Salesforce */
export type InsertFn = (
  orgId: string,
  objectApiName: string,
  records: Record<string, unknown>[],
  batchSize: number,
) => Promise<InsertResult>;

/** What the org answered for one record of an insert. */
export interface InsertedRow {
  /** The id it gave the record; absent when it refused it. */
  id?: string;
  /** Why it refused it, as `errors` counts it. */
  error?: string;
  /** Every error it refused it with, each with its code and the fields it named. */
  errorDetails?: SaveErrorDetail[];
  /**
   * Set when the answer was read off the insert's lists rather than given for
   * this record: the id or the error is counted, but which of the records
   * sent it is was not said, so no row's key is given it.
   */
  unmatched?: true;
}

/** Result of a batch insert operation */
export interface InsertResult {
  successIds: string[];
  errors: string[];
  /**
   * Set when the run's cancel stopped the insert before all of its records
   * were sent: the ids and errors are those of the records sent before it.
   */
  stopped?: boolean;
  /**
   * What the org answered for each record sent, in the order sent, when the
   * write can say: what a row refused on fields a validation rule or a
   * restricted picklist named is sent again from (`sendRefusedRowsAgain`).
   * The REST path answers so; the Bulk API's paths do not, and a row they
   * see refused stays refused.
   */
  rows?: InsertedRow[];
  /** What the object's result says of how its records were sent. Absent when nothing is. */
  notes?: string[];
  /**
   * Why the insert stopped when no cancel asked for it: the run's file refused
   * the line of a call. An error of the object, unlike its notes.
   */
  stoppedBecause?: string;
  /**
   * What the run says so far of the calls of the object a limit of the
   * target's automation refused — every insert of it, earlier slices and the
   * rows sent again without a field included —, in place of what an earlier
   * insert said: not a note of this insert's to add to the others, but the
   * object's whole account, which its result says once. Absent while no
   * limit refused a call of it.
   */
  limitNotes?: string[];
  /** The same in figures, which who draws them words in its own language (`drawsFigures`). */
  limitCost?: SeedLimitCost;
}

/**
 * What the org lets a seed do with an object: create its records, or not —
 * the user may not (`readOnly`, with why when the reason is known), or the
 * org has no such object (`absent`, with the feature it needs when known).
 */
export type SeedObjectAccess =
  | { access: 'createable' }
  | { access: 'readOnly' | 'absent'; reason?: string };

/**
 * What a run wrote, as the step after its writes reads it
 * (`SeedOrchestratorDependencies.knowledge`): the id of each row the org took,
 * by object and key, and each object's result as it stands.
 */
export interface SeedRowsWritten {
  ids: ReadonlyMap<string, ReadonlyMap<string, string>>;
  results: readonly SeedObjectResult[];
}

/** Function signature for generating unique IDs */
export type GenerateIdFn = () => UUID;

/** Function signature for getting the current ISO timestamp */
export type NowFn = () => string;

/** Grappe event emitted during partitioned execution */
export interface GrappeEvent {
  type: 'grappe:started' | 'grappe:partitionProgress' | 'grappe:completed';
  payload: Record<string, unknown>;
}

/** Progress reported as a seed moves on to its next object or partition. */
export interface SeedProgressEvent {
  /** The object about to be generated and inserted. */
  objectApiName: string;
  /** Records already sent to the org, created or failed, across all objects. */
  processedRecords: number;
  /** Records the template plans across all objects. */
  totalRecords: number;
  /** processedRecords over totalRecords, 0-100. */
  percentage: number;
}

/** Dependencies required by SeedOrchestrator */
export interface SeedOrchestratorDependencies {
  validator: SeedValidator;
  planBuilder: DataPlanBuilder;
  fieldMapper: FieldMapper;
  referenceLinker: ReferenceLinker;
  insert: InsertFn;
  generateId: GenerateIdFn;
  now: NowFn;
  grappeAdapter?: SeedGrappeAdapter;
  grappeConfig?: GrappeConfig;
  onGrappeEvent?: (event: GrappeEvent) => void;
  /**
   * Called before each object, on both the sequential and the partitioned path,
   * and on the partitioned path before each further partition of an object.
   */
  onProgress?: (event: SeedProgressEvent) => void;
  /**
   * The fields the org will accept on a write, per object.
   *
   * A template names fields; an org may not have them. `AnnualRevenue` is a
   * standard Account field and a real org did not expose it, so every one of
   * the fifty accounts a built-in template asked for was refused with "No such
   * column" — and, before the guard above, a hundred contacts and two hundred
   * opportunities were then written attached to nothing.
   *
   * A rule for a field the org does not have is dropped and named in the
   * result, which writes the records the template was for. Optional: without
   * it the run behaves as it did, and an object left with no rule at all is
   * still refused rather than written empty.
   */
  describeCreateableFields?: (objectApiName: string) => Promise<ReadonlySet<string>>;
  /**
   * Every field the describe lists, settable or not. A dropped rule's field it
   * lists exists and is one the user may not set; one it does not list the
   * org lacks, or field-level security hides from the user. The result said
   * "this org does not have that field" of both. Optional: without it, the
   * result names both causes.
   */
  describeVisibleFields?: (objectApiName: string) => Promise<ReadonlySet<string>>;
  /**
   * The fields the org fills itself, a formula's or an auto-number's. A
   * dropped rule's field among them is one no user sets; the others a user
   * may be given. Said alike, the result sent the user to field-level
   * security for a formula. Optional: without it, the result names both.
   */
  describeComputedFields?: (objectApiName: string) => Promise<ReadonlySet<string>>;
  /**
   * Whether the org has an object and lets the user the seed runs as create
   * its records. An object it has not — `Knowledge__kav` where Knowledge is
   * off — or one the user may not create — a campaign without the Marketing
   * User box — is skipped with that reason: a built-in template tried to
   * insert its hundred articles into an org without Knowledge, and every one
   * was refused. Optional: without it, or when it cannot tell, the platform
   * answers the insert.
   */
  objectAccess?: (objectApiName: string) => Promise<SeedObjectAccess>;
  /**
   * The active values of an object's picklists, by field, as the org's
   * describe gives them. A random pick keeps the values among them, or takes
   * the org's own when it names none of them: a template wrote "Customer" as
   * an account type, which no org has, and an unrestricted picklist took it
   * as a value outside its list. Optional: without it the rule's values stand.
   */
  describePicklistValues?: (
    objectApiName: string,
  ) => Promise<ReadonlyMap<string, readonly string[]>>;
  /**
   * The most characters each field of an object takes, by field, as the
   * org's describe gives them: what the text of an object's rows is cut to,
   * as a rule's text is cut to its `maxLength`. Optional: without it, or when
   * it cannot be read, a row's text goes as it is.
   */
  describeFieldLengths?: (objectApiName: string) => Promise<ReadonlyMap<string, number>>;
  /**
   * The type and the length of each field of an object, by field, as the
   * org's describe gives them: what tells which of a template's own values
   * fill an email or a phone field, and are replaced by ones that reach
   * nobody (`templateContactPoints`). Optional: without it, or when it cannot
   * be read, a field is told by its rule's type and its name.
   */
  describeFieldTypes?: (objectApiName: string) => Promise<ReadonlyMap<string, DescribedPointField>>;
  /**
   * Whether who reads the result draws what it gives field by field or in
   * figures, as the panel does in its own language: the English note that
   * says the same is then left out of `SeedObjectResult.notes`.
   */
  drawsFigures?: boolean;
  /**
   * How the note of the addresses and numbers replaced names what set them
   * and how to keep them, where it is not a template of `sandforge seed`.
   */
  contactPointsWords?: ContactPointsWords;
  /**
   * The addresses of an object whose state and country the org holds to its
   * picklists, from its describe: an address the faker draws is written by
   * the codes the org lists, its state left out when its country lists none
   * of it (`addressPicklists`). An org with the picklists refused an account
   * in France, Ile-de-France: it lists no state for France, and a French
   * seed draws one for every account. Optional: without it, or on an org
   * without the picklists, addresses go as drawn.
   */
  describeAddressPicklists?: (objectApiName: string) => Promise<readonly AddressPicklist[]>;
  /**
   * The fields the org refuses a record of `objectApiName` without and fills
   * none of itself, lookups apart. One no rule names is given the rule the
   * wizard gives a field it describes, and named in the result: an org with a
   * required text field of its own on Account refused every account of every
   * built-in template, and every contact, opportunity and case after them
   * was skipped. `entry` is the one of the template's asked for: a business
   * account is refused without fields a person account has not. Optional:
   * without it the rules stand as written.
   */
  describeRequiredFields?: (
    objectApiName: string,
    entry?: Pick<SeedObjectConfig, 'accountKind'>,
  ) => Promise<DescribedSeedField[]>;
  /**
   * Ids of records already in the org, for a relation that draws its parents
   * from there: at most `limit` records of `objectApiName` matching `where`.
   * Without it such a relation cannot be honoured, and its child object is
   * skipped rather than written with nothing to point at. It also reads the
   * org's standard price book, which a reference to `Pricebook2` in a seed
   * that writes none points at (`seedsStandardPricebook`).
   */
  readExistingParentIds?: (
    objectApiName: string,
    where: string | undefined,
    limit: number,
  ) => Promise<string[]>;
  /**
   * Of the ids a relation names its parents by, those of records of
   * `objectApiName` the org holds. Asked before the run's first write, with
   * {@link describeKeyPrefix}: a relation naming a record no longer in the
   * org, or one of another object, refuses the run, each named. Without it
   * such a relation cannot be checked, and the run is refused before it
   * writes.
   */
  readPresentParentIds?: (objectApiName: string, ids: readonly string[]) => Promise<string[]>;
  /** The first three characters of the ids of `objectApiName`, when its describe gives them. */
  describeKeyPrefix?: (objectApiName: string) => Promise<string | undefined>;
  /** Draws the children of a `range` relation; `Math.random` unless a caller fixes it. */
  random?: () => number;
  /**
   * Reads the target: the contact roles the platform wrote itself with the
   * run's opportunities, each of the contact it went in with
   * (`SeedPlatformRoles`). A role the seed generated for that contact on that
   * opportunity is linked to it rather than inserted beside it: a real org
   * held two roles of one contact on an opportunity the seed had written.
   * And the relations it holds of the contacts with their accounts
   * (`SeedDirectRelations`), linked the same way. Without it both go as
   * generated, and the result says why.
   */
  readTarget?: SoqlQuery;
  /**
   * What the target is asked about a row it refused (`refusingRules.ts`): the
   * validation rule that did, whose formula says which of the addresses and
   * numbers the seed drew to try in another form, and whether it holds a
   * record with one of them. Without it a row refused at the top of the page
   * is not sent again for them. And what the row's record type takes of a
   * picklist it requires, whose list refused the value drawn (`requiredLists.ts`):
   * without it, the row goes with the first value the object's describe lists.
   */
  refusalReads?: RefusalReads;
  /**
   * The amounts a template's prices that use the standard price take of the
   * target (`seedPrices.ts`). Without it they go at the amount generated.
   */
  standardPrices?: SeedPrices;
  /**
   * Updates records of the target, each by its id: what gives a role or a
   * relation linked to the platform's the fields the run generated for it.
   * Without it one keeps what the platform wrote, and the result says so.
   */
  update?: UpdateFn;
  /** What keeps the roles someone changed before the run wrote to them: see `SeedPlatformRolesDeps.changedBefore`. */
  changedBefore?: SeedPlatformRolesDeps['changedBefore'];
  /** The target's clock: see `SeedPlatformRolesDeps.clock`. */
  clock?: OrgClock;
  /**
   * Called once every object is written, before the run answers: what a
   * scenario does with its records once they are all in the org — its
   * Knowledge articles published, its closed cases linked to them
   * (`seedKnowledge`). What it answers is the result's `knowledge`; a step it
   * could not take leaves a run that wrote everything partial. A run a cancel
   * stopped before its last object never calls it.
   */
  knowledge?: (written: SeedRowsWritten) => Promise<SeedKnowledgeOutcome>;
  /**
   * The run's cancel: the Seed page's Cancel, or Live Operations', through
   * the registry the run is listed in. Honoured before each object, before
   * each insert and each partition, and by an insert that stops partway. The
   * records already inserted stay in the org; the run answers with the
   * objects it reached, `cancelled` set.
   */
  signal?: AbortSignal;
  /**
   * Told, once an object written from rows is written, the id the org gave
   * each row's record, by the row's key: a row the org refused, or one not
   * written because its parent row was not, has none. A scenario's seed keeps
   * its open cases' ids by key beside the run, for its agent's tests, which
   * are compiled again from the pack and know its cases by key alone.
   */
  onRowIds?: (objectApiName: string, ids: Readonly<Record<string, string>>) => void;
  /**
   * Injected cross-cutting adapters (telemetry, storage, fs).
   * Provided by the composition root (`services.ts`). Optional to preserve
   * backward compatibility with tests that pass a narrow deps shape.
   */
  services?: CoreServices;
}

/**
 * Central orchestrator for seed operations.
 * Coordinates validation, plan building, data generation,
 * reference linking, and insertion in dependency order.
 * Supports grappe (partitioned) mode for large datasets.
 */
export class SeedOrchestrator {
  private readonly deps: SeedOrchestratorDependencies;

  /** The validation rules of the target that refused a row without naming a field. */
  private readonly refusingRules: RefusingRules;
  /** What its record types take of a picklist it requires, of a row a list of it refused. */
  private readonly requiredLists: RequiredLists;

  constructor(deps: SeedOrchestratorDependencies) {
    this.deps = deps;
    this.refusingRules = new RefusingRules(deps.refusalReads);
    this.requiredLists = new RequiredLists(deps.refusalReads);
  }

  /**
   * Execute a full seed operation for the given template.
   * Steps: validate template, build plan, generate data per object
   * in dependency order, insert records, and collect results.
   * Activates grappe mode when total records exceed the configured threshold.
   *
   * @param runId - The run's id, which its result carries as `operationId`:
   *   one the caller keeps the run's creations under as it writes them, or a
   *   new one.
   */
  async execute(template: SeedTemplate, orgId: string, runId?: UUID): Promise<SeedExecutionResult> {
    const operationId = runId ?? this.deps.generateId();
    const startTime = Date.now();

    const validation = this.deps.validator.validate(template);
    if (!validation.valid) {
      return buildFailureResult(
        template.id,
        operationId,
        validation.errors.map(refusalText),
        this.deps.now(),
      );
    }

    // Parents named by id are checked against the org before the first
    // write: they are another run's records, which may have gone since.
    const refusals = await recordParentsRefusals(template.relations, {
      ...(this.deps.describeKeyPrefix ? { keyPrefixOf: this.deps.describeKeyPrefix } : {}),
      ...(this.deps.readPresentParentIds ? { presentIds: this.deps.readPresentParentIds } : {}),
    });
    if (refusals.length > 0) {
      return buildFailureResult(template.id, operationId, refusals, this.deps.now());
    }

    const totalRecords = template.objects.reduce((sum, o) => sum + o.recordCount, 0);
    const useGrappe = this.shouldActivateGrappe(totalRecords);

    if (useGrappe) {
      return this.executeWithGrappe(template, orgId, operationId, startTime);
    }

    return this.executeSequential(template, orgId, operationId, startTime);
  }

  /** Build a preview plan for the template without executing */
  preview(template: SeedTemplate): SeedDataPlan {
    return this.deps.planBuilder.build(template);
  }

  /** Check whether grappe mode should activate based on record count and config. */
  private shouldActivateGrappe(totalRecords: number): boolean {
    const config = this.deps.grappeConfig;
    return !!(
      config?.enabled &&
      this.deps.grappeAdapter &&
      totalRecords >= config.autoActivateThreshold
    );
  }

  /**
   * Report the object about to run and the records written before it. Without
   * it a run reported only its start and its end, and Quick Seed showed a bar
   * fixed at 50% for the whole run. `writtenInObject` counts the partitions of
   * the current object already inserted, so a partitioned object reports each
   * partition instead of restarting its count at 0.
   */
  private reportProgress(
    objectApiName: string,
    objectResults: SeedObjectResult[],
    totalRecords: number,
    writtenInObject = 0,
  ): void {
    const processedRecords = objectResults.reduce(
      (sum, r) => sum + r.recordsCreated + r.recordsFailed,
      writtenInObject,
    );
    this.deps.onProgress?.({
      objectApiName,
      processedRecords,
      totalRecords,
      percentage: Math.round((processedRecords / Math.max(totalRecords, 1)) * 100),
    });
  }

  /** Standard sequential execution: each object's records in one insert call. */
  private async executeSequential(
    template: SeedTemplate,
    orgId: string,
    operationId: UUID,
    startTime: number,
  ): Promise<SeedExecutionResult> {
    const run = newRun(template, this.targetOf(orgId), this.deps.onRowIds, this.deps);
    const sortedObjects = this.deps.referenceLinker.resolveInsertOrder(
      template.objects,
      run.relations,
    );
    const plannedRecords = template.objects.reduce((sum, o) => sum + o.recordCount, 0);

    for (const obj of sortedObjects) {
      // The Seed page's Cancel promises "Stop the running seed", and only an
      // insert of more than ten thousand records looked at it: every other
      // object went on being generated and inserted.
      if (this.deps.signal?.aborted) {
        return this.stoppedResult(template, operationId, run, startTime);
      }
      const ready = await this.readyToWrite(obj, run, plannedRecords);
      if (!ready) continue;

      const fallback: Pick<SeedObjectResult, 'aiFallback'> = {};
      const written: InsertResult = { successIds: [], errors: [] };
      const sentAgain: SentAgain = { result: written, unsent: [] };
      const keys = keyTableOf(ready);
      let slicesSent = 0;
      let recordsSent = 0;
      let stopped = false;
      const slice = seedSliceOf(ready.config);
      for await (const records of this.slicesOf(ready, run, slice, fallback)) {
        // Generating the records can take a while when AI fills them.
        if (this.deps.signal?.aborted) {
          stopped = true;
          break;
        }
        if (slicesSent > 0) {
          this.reportProgress(
            obj.objectApiName,
            run.objectResults,
            plannedRecords,
            written.successIds.length + written.errors.length,
          );
        }
        const sent = await this.insert(orgId, obj, records, ready, run);
        slicesSent++;
        keepKeys(keys, ready.config.rows, recordsSent, records.length, sent.result);
        recordsSent += records.length;
        keepWhatASliceWrote(sentAgain, sent);
        if (sent.result.stopped) {
          stopped = true;
          break;
        }
      }
      // What the slices sent before a cancel is kept, for the objects after
      // it and in its result.
      if (slicesSent > 0) {
        recordWrite(
          run,
          obj,
          withUnwritten(written, ready),
          { ...saidOf(ready, sentAgain), ...fallback, replaced: ready.replaced },
          keys,
        );
      }
      if (stopped) return this.stoppedResult(template, operationId, run, startTime);
    }

    return this.ended(template, operationId, run, startTime);
  }

  /**
   * The run's result once every object is written, with what the step after
   * its writes did (`knowledge`). That step failing outright leaves what the
   * run wrote in its result, said: thrown, the run would answer as a failure
   * with every record it wrote still in the org.
   */
  private async ended(
    template: SeedTemplate,
    operationId: UUID,
    run: SeedRun,
    startTime: number,
  ): Promise<SeedExecutionResult> {
    let knowledge: SeedKnowledgeOutcome | undefined;
    let failed = false;
    try {
      knowledge = await this.deps.knowledge?.({ ids: rowIdsOf(run), results: run.objectResults });
    } catch (err: unknown) {
      failed = true;
      knowledge = {
        skipped: `The articles were neither published nor linked: ${extractErrorMessage(err)}`,
      };
    }
    const result = buildSuccessResult(template.id, operationId, run, startTime, this.deps.now());
    if (!knowledge) return result;
    const short =
      failed ||
      [knowledge.publish, knowledge.links].some((step) => (step?.notDone.length ?? 0) > 0);
    // Each step names what a stop kept from it: with nothing named, a stop
    // that came as the last article was linked cut nothing.
    const stopped = short && this.deps.signal?.aborted === true;
    return {
      ...result,
      knowledge,
      ...(short && result.status === 'success' ? { status: 'partial' as const } : {}),
      ...(stopped ? { cancelled: true } : {}),
    };
  }

  /**
   * The object as its records can be generated and placed, or null once it is
   * skipped, its result then saying why. An object the template gives more
   * than once is readied and written an entry at a time, each with its own
   * rules and count; what is after it waits for them all, and its result adds
   * them up.
   *
   * Both paths come through here, so what keeps a run from writing what it
   * should not holds on both: an object whose parents wrote nothing is
   * skipped, a rule naming a field the org does not have is dropped, and a
   * relation that finds no parent writes no child. The partitioned path had
   * its own copy of the loop with none of the first two: a seed large enough
   * to take it wrote the children of a parent that had written nothing, and
   * lost every record of an object to one field the org does not have.
   */
  private async readyToWrite(
    obj: SeedTemplate['objects'][number],
    run: SeedRun,
    plannedRecords: number,
  ): Promise<ReadyObject | null> {
    run.entriesLeft.get(obj.objectApiName)?.shift();
    const relation = relationFor(obj.objectApiName, run.relations);
    // A seed that carries on past a parent it could not write fills the org
    // with records attached to nothing — worse than a run that stops,
    // because it looks like it worked. Run against a real org, one missing
    // field on Account cost all fifty of them and Seed went on to write a
    // hundred contacts and two hundred opportunities, every one an orphan.
    const missingParents = seedDependencies(obj, run.relations).filter((name) =>
      run.wroteNothing.has(name),
    );
    if (missingParents.length > 0) {
      return skipObject(
        run,
        obj,
        `Skipped: ${missingParents.join(', ')} wrote no records, so there is nothing for ` +
          `${obj.objectApiName} to point at.`,
      );
    }
    const closed = await this.closedObject(obj.objectApiName);
    if (closed) return skipObject(run, obj, closed, obj.optional === true);

    this.reportProgress(obj.objectApiName, run.objectResults, plannedRecords);

    const own = withoutRelationLookup(obj, relation);
    const { config: fitted, dropped } = await dropRulesTheOrgCannotTake(
      own,
      this.deps.describeCreateableFields,
    );
    const why = await this.whyDropped(obj.objectApiName, dropped);
    const namesNone = (config: SeedObjectConfig): boolean =>
      config.fieldRules.length === 0 && fieldsOfRows(config.rows).length === 0;
    if (namesNone(fitted) && !namesNone(own)) {
      return skipObject(
        run,
        obj,
        `Skipped: none of the fields the template names can be written (${why.join('; ')}).`,
      );
    }
    const { config: usable, filled } = await withWhatTheOrgRequires(
      await this.withTheOrgsPicklistValues(fitted),
      relation,
      this.deps.describeRequiredFields,
    );
    const readAddresses = this.deps.describeAddressPicklists;
    const addresses = await addressFittingOf(
      usable.fieldRules,
      readAddresses && (() => readAddresses(obj.objectApiName)),
    );
    const noStandardBook = await this.matchStandardPricebook(usable, run);
    if (noStandardBook) return skipObject(run, obj, noStandardBook);

    let placed: PlacedChildren | undefined;
    if (relation) {
      const placement = await this.placeChildren(usable, relation, run);
      if ('skipped' in placement) return skipObject(run, obj, placement.skipped);
      if (placement.parentIds.length === 0 && placement.unwritten) {
        // Every row's parent went unwritten: none of them is sent, each named.
        const { lines, keys } = placement.unwritten;
        recordWrite(run, obj, { successIds: [], errors: lines }, NOTHING_SAID, keys);
        return null;
      }
      placed = placement;
    }

    return {
      relation,
      config: placed
        ? {
            ...usable,
            recordCount: placed.parentIds.length,
            ...(placed.rows ? { rows: placed.rows } : {}),
          }
        : usable,
      placed,
      ...(usable.rows ? { lengths: await this.fieldLengths(obj.objectApiName) } : {}),
      fieldTypes: await this.fieldTypes(obj.objectApiName),
      replaced: [],
      ...(addresses ? { addresses } : {}),
      notes: [
        ...why.map((reason) => `Written without ${reason}.`),
        ...(filled.length > 0
          ? [
              `Written with ${filled.join(', ')}, which this org requires and the template names no rule for.`,
            ]
          : []),
        ...(placed?.notes ?? []),
      ],
    };
  }

  /**
   * The parent id each record of a relation's child gets, in order, or why
   * none can be written. Parents come from the ids this run's insert of the
   * parent object returned, or from the org; each receives what the
   * distribution gives it, and the whole stops at the child's record count —
   * the most the run was planned and confirmed on. Placed by key, each row
   * goes under the parent row it names (`placeByKey`).
   */
  private async placeChildren(
    obj: SeedTemplate['objects'][number],
    relation: SeedRelation,
    run: SeedRun,
  ): Promise<PlacedChildren | { skipped: string }> {
    const { childObject: child, lookupField: lookup, parentObject: parent } = relation;
    if (!(await this.orgTakesField(child, lookup))) {
      return {
        skipped: `Skipped: this org does not let a seed write ${child}.${lookup}, the lookup the relation fills.`,
      };
    }
    if (relation.distribution.mode === 'byKey') {
      return placeByKey(obj.rows ?? [], relation, run.keys.get(parent));
    }
    const known = run.places.get(child);
    const places = known ?? (await this.placesOf(relation, relation.distribution, obj, run));
    if (!known) run.places.set(child, places);
    return 'skipped' in places ? places : nextPlaces(places, relation, obj, run);
  }

  /**
   * The places a counted relation has for its child's records, or why it has
   * none. Parents are read and spread over once for the run: an object given
   * twice takes its second entry's places after its first one's, where a
   * spread of its own would give the first parents two shares.
   */
  private async placesOf(
    relation: SeedRelation,
    distribution: SeedRelationCountedDistribution,
    obj: SeedObjectConfig,
    run: SeedRun,
  ): Promise<RelationPlaces | { skipped: string }> {
    const { childObject: child, parentObject: parent } = relation;
    let parents: string[];
    if (relation.parents.kind === 'generated') {
      parents = run.existingIds.get(parent) ?? [];
    } else if (relation.parents.kind === 'records') {
      // Checked before the run's first write: each is a record of the parent
      // object the org holds. Placed in the order given, as the org's own are
      // placed in the order it returns them.
      parents = [...relation.parents.ids];
    } else {
      const read = this.deps.readExistingParentIds;
      if (!read) {
        return {
          skipped: `Skipped: this run cannot read the ${parent} records already in the org, so ${child} has nothing to point at.`,
        };
      }
      try {
        parents = await read(parent, relation.parents.where, relation.parents.limit);
      } catch (err: unknown) {
        return {
          skipped: `Skipped: reading the ${parent} records already in the org failed (${extractErrorMessage(err)}), so ${child} has nothing to point at.`,
        };
      }
    }
    if (parents.length === 0) {
      const where = relation.parents.kind === 'existing' ? relation.parents.where?.trim() : '';
      const none =
        relation.parents.kind === 'generated'
          ? `${parent} wrote no records`
          : `no ${parent} record in the org matches ${where ? `"${filterInWords(where)}"` : 'the relation'}`;
      return { skipped: `Skipped: ${none}, so there is nothing for ${child} to point at.` };
    }

    const perParent = childrenPerParent(distribution, parents.length, this.deps.random);
    const spread = perParent.reduce((sum, count) => sum + count, 0);
    const asked = recordsAskedFrom(obj, run);
    const parentIds: string[] = [];
    for (const [index, count] of perParent.entries()) {
      for (let k = 0; k < count && parentIds.length < asked; k++) {
        parentIds.push(parents[index]);
      }
    }
    if (parentIds.length === 0) {
      return {
        skipped: `Skipped: the relation gives none of the ${parents.length} ${parent} records a ${child}.`,
      };
    }
    return { parentIds, parents: parents.length, spread, given: 0 };
  }

  /**
   * Insert records of an object, then write again, without the fields the
   * org named, the rows it refused for a validation rule, a restricted
   * picklist or a lookup filter (`sendRefusedRowsAgain`) — never without the
   * lookup a relation filled, a reference rule's field, or the record type.
   * Both paths insert through here, a partition at a time on the partitioned
   * one.
   */
  /**
   * The records of an object, `size` at a time, each slice generated only
   * once the caller has written the one before: what the run holds of an
   * object is a slice, whatever its count.
   *
   * Every record of an object used to be generated before its first insert,
   * each with a key for every rule and a parallel array of what faker drew:
   * a seed of a few hundred thousand records of a wide object, under the
   * million the host takes, ran the extension host out of memory in the
   * middle of the run. A slice goes on from the one before: its sequences and
   * masks from its place among the object's records, its relation's parents
   * from the next parent placed. At least one slice, empty for an object of
   * no record, as the run always sent one insert.
   *
   * @param fallback - Given what the AI could not write, across the slices.
   */
  private async *slicesOf(
    ready: ReadyObject,
    run: SeedRun,
    size: number,
    fallback: Pick<SeedObjectResult, 'aiFallback'>,
  ): AsyncGenerator<Record<string, unknown>[]> {
    const count = ready.config.recordCount;
    const step = Math.max(1, Math.floor(size));
    let from = 0;
    do {
      const n = Math.max(0, Math.min(step, count - from));
      const records = startsEmpty(ready.config, ready.relation)
        ? emptyRecords(n)
        : await this.deps.fieldMapper.mapFields(
            n === count ? ready.config : { ...ready.config, recordCount: n },
            run.existingIds,
            (aiFallback) => {
              fallback.aiFallback = withAiFallback(fallback.aiFallback, aiFallback);
            },
            from,
            ready.lengths,
            {
              fields: ready.fieldTypes,
              keep: run.keepContactPoints,
              replaced: (point) => {
                ready.replaced = pointsReplaced(ready.replaced, point);
              },
            },
          );
      fillLookup(records, ready.relation, ready.placed, from);
      ready.addresses?.fit(records, ready.config.rows, from);
      yield records;
      from += n;
    } while (from < count);
  }

  private async insert(
    orgId: string,
    obj: SeedTemplate['objects'][number],
    records: Record<string, unknown>[],
    ready: ReadyObject,
    run: SeedRun,
  ): Promise<SentAgain> {
    const write = (rows: Record<string, unknown>[]): Promise<SentAgain> =>
      this.insertRows(orgId, obj, rows, ready, run);
    return obj.objectApiName === ACCOUNT_CONTACT_RELATION
      ? run.directRelations.writeEachOnce(records, write)
      : write(records);
  }

  private async insertRows(
    orgId: string,
    obj: SeedTemplate['objects'][number],
    records: Record<string, unknown>[],
    ready: ReadyObject,
    run: SeedRun,
  ): Promise<SentAgain> {
    const send = async (rows: Record<string, unknown>[]): Promise<InsertResult> => {
      const answer = await this.deps.insert(orgId, obj.objectApiName, rows, obj.batchSize);
      // The object's account of the limits its calls met, as the last insert
      // of it gives it: the rows sent again without a field included.
      if (answer.limitNotes) {
        run.limits.set(obj.objectApiName, {
          notes: answer.limitNotes,
          ...(answer.limitCost ? { cost: answer.limitCost } : {}),
        });
      }
      if (answer.stoppedBecause !== undefined) run.stoppedByFile = answer.stoppedBecause;
      return answer;
    };
    // The role the platform wrote with one of the run's opportunities, for
    // the contact it went in with, is the one the seed generated for that
    // contact, and the relation it made of a contact with its account the one
    // generated for the two: linked, given its fields, never sent a second time.
    const linked =
      obj.objectApiName === OPPORTUNITY_CONTACT_ROLE
        ? await run.platformRoles.link(records)
        : obj.objectApiName === ACCOUNT_CONTACT_RELATION
          ? await run.directRelations.link(records, run.existingIds.get('Contact') ?? [])
          : new Map<number, Readonly<Record<string, unknown>>>();
    const toSend = linked.size > 0 ? records.filter((_, i) => !linked.has(i)) : records;
    const priced = await this.deps.standardPrices?.take(obj.objectApiName, toSend);
    const first =
      toSend.length === 0 && records.length > 0
        ? { successIds: [], errors: [], rows: [] }
        : await send(toSend);
    const sent = await sendRefusedRowsAgain(
      send,
      toSend,
      first,
      settledFields(ready),
      () => this.deps.signal?.aborted === true,
      {
        objectApiName: obj.objectApiName,
        rules: this.refusingRules,
        required: () => this.requiredOf(obj),
        lists: this.requiredLists,
      },
    );
    if (priced) ready.prices = pricesWritten(ready.prices, priced, toSend, sent.result);
    if (obj.objectApiName === OPPORTUNITY) {
      run.platformRoles.opportunitiesWritten(toSend, sent.result);
    }
    const answered = linked.size > 0 ? withTheLinkedRows(sent, records.length, linked) : sent;
    // What the rows sent again said beside it, each note once.
    const notes = [...new Set([...(first.notes ?? []), ...(sent.notes ?? [])])];
    return notes.length > 0 ? { ...answered, notes } : answered;
  }

  /** The fields the org requires of a record of `obj`, in lower case; none when it does not say. */
  private async requiredOf(obj: SeedTemplate['objects'][number]): Promise<ReadonlySet<string>> {
    const described = await this.deps
      .describeRequiredFields?.(obj.objectApiName, obj)
      .catch(() => undefined);
    return new Set((described ?? []).map((field) => field.fieldApiName.toLowerCase()));
  }

  /** What a run links the records the platform wrote itself with: see `SeedPlatformRoles`. */
  private targetOf(orgId: string): SeedPlatformRolesDeps {
    return {
      orgId,
      readTarget: this.deps.readTarget,
      update: this.deps.update,
      ...(this.deps.clock ? { clock: this.deps.clock } : {}),
      ...(this.deps.changedBefore ? { changedBefore: this.deps.changedBefore } : {}),
      stopped: () => this.deps.signal?.aborted === true,
    };
  }

  /**
   * Why the org takes no record of `objectApiName` from this seed — it has no
   * such object, or the user may not create one — or undefined when it takes
   * them, or nothing can tell.
   */
  private async closedObject(objectApiName: string): Promise<string | undefined> {
    if (!this.deps.objectAccess) return undefined;
    let found: SeedObjectAccess;
    try {
      found = await this.deps.objectAccess(objectApiName);
    } catch {
      return undefined;
    }
    if (found.access === 'createable') return undefined;
    const why = found.reason ? ` (${found.reason})` : '';
    // The way through when the reason names none: Create given in a permission set.
    return found.access === 'absent'
      ? `Skipped: this org has no ${objectApiName} object${why}.`
      : `Skipped: the user this seed runs as may not create ${objectApiName} records${why}` +
          (found.reason ? '.' : `: give that user Create on ${objectApiName} in a permission set.`);
  }

  /**
   * The object's random picks, each keeping the values the org's picklist
   * has, or taking the org's own active values when it names none of them.
   * A pick on a field the org gives no values for is left as written, and so
   * is the whole object when the org's picklists cannot be read.
   */
  private async withTheOrgsPicklistValues(
    obj: SeedTemplate['objects'][number],
  ): Promise<SeedTemplate['objects'][number]> {
    if (!this.deps.describePicklistValues) return obj;
    if (!obj.fieldRules.some((rule) => rule.ruleType === 'picklist_random')) return obj;
    let picklists: ReadonlyMap<string, readonly string[]>;
    try {
      picklists = await this.deps.describePicklistValues(obj.objectApiName);
    } catch {
      return obj;
    }
    let changed = false;
    const fieldRules = obj.fieldRules.map((rule) => {
      const offered = picklists.get(rule.fieldApiName);
      const values = rule.config.picklistValues;
      if (rule.ruleType !== 'picklist_random' || !offered?.length || !values) return rule;
      const kept = values.filter((value) => offered.includes(value));
      if (kept.length === values.length) return rule;
      changed = true;
      return {
        ...rule,
        config: { ...rule.config, picklistValues: kept.length ? kept : [...offered] },
      };
    });
    return changed ? { ...obj, fieldRules } : obj;
  }

  /**
   * Give the run the org's standard price book, which a reference to
   * `Pricebook2` in a seed that writes none points at, read once for the
   * run; or why the object is skipped when the book cannot be had. Its
   * records then draw the book as a lookup to a record of the run.
   */
  private async matchStandardPricebook(
    obj: SeedTemplate['objects'][number],
    run: SeedRun,
  ): Promise<string | undefined> {
    if (!obj.fieldRules.some((rule) => seedsStandardPricebook(rule, run.written))) return undefined;
    if (run.existingIds.has(PRICEBOOK_OBJECT)) return undefined;
    const read = this.deps.readExistingParentIds;
    const of = `${obj.objectApiName} points at the org's standard price book`;
    if (!read) return `Skipped: ${of}, and this run cannot read it.`;
    let ids: string[];
    try {
      ids = await read(PRICEBOOK_OBJECT, 'IsStandard = true', 1);
    } catch (err: unknown) {
      return `Skipped: ${of}, and reading it failed (${extractErrorMessage(err)}).`;
    }
    // The org always holds one: shown none, the user may not read price books.
    if (ids.length === 0) {
      return (
        `Skipped: ${of}, and the org shows this user no standard price book (Pricebook2): give ` +
        'that user Read on Price Books in a permission set.'
      );
    }
    run.existingIds.set(PRICEBOOK_OBJECT, ids);
    return undefined;
  }

  /** Whether the org lets a seed write `field` on `objectApiName`; yes when nothing can tell. */
  private async orgTakesField(objectApiName: string, field: string): Promise<boolean> {
    if (!this.deps.describeCreateableFields) return true;
    try {
      return (await this.deps.describeCreateableFields(objectApiName)).has(field);
    } catch {
      return true;
    }
  }

  /**
   * Why each field a seed leaves out was left out, one reason to a group:
   * `Birthdate: it exists, but the user SandForge connects as may not set it`.
   * A field the describe does not list is one the org lacks, or one
   * field-level security hides from the user; the result said "this org does
   * not have that field" of a standard field the user's profile hid, and of
   * one the user could see but not set.
   */
  private async whyDropped(objectApiName: string, dropped: readonly string[]): Promise<string[]> {
    if (dropped.length === 0) return [];
    let visible: ReadonlySet<string> = new Set();
    try {
      if (this.deps.describeVisibleFields) {
        visible = await this.deps.describeVisibleFields(objectApiName);
      }
    } catch {
      // Cannot tell: every field is said with both of its possible causes.
    }
    let computed: ReadonlySet<string> | undefined;
    try {
      if (this.deps.describeComputedFields) {
        computed = await this.deps.describeComputedFields(objectApiName);
      }
    } catch {
      // Cannot tell: each field it exists of is said with both of its causes.
    }
    const filled = dropped.filter((field) => visible.has(field) && computed?.has(field) === true);
    const notSettable = dropped.filter(
      (field) => visible.has(field) && computed?.has(field) !== true,
    );
    const unseen = dropped.filter((field) => !visible.has(field));
    const one = (fields: readonly string[], single: string, plural: string): string =>
      fields.length === 1 ? single : plural;
    return [
      ...(unseen.length > 0
        ? [
            `${unseen.join(', ')}: this org does not have ${one(unseen, 'that field', 'those fields')}, ` +
              `or field-level security hides ${one(unseen, 'it', 'them')} from the user SandForge connects as`,
          ]
        : []),
      ...(filled.length > 0
        ? [
            `${filled.join(', ')}: ${one(filled, 'a formula or auto-number field', 'formula or auto-number fields')}, ` +
              `which the org fills itself and no user sets: take ${one(filled, 'its rule', 'their rules')} ` +
              'out of the template',
          ]
        : []),
      ...(notSettable.length > 0
        ? [
            `${notSettable.join(', ')}: ${one(notSettable, 'it exists', 'they exist')}, but the user ` +
              `SandForge connects as may not set ${one(notSettable, 'it', 'them')}` +
              (computed !== undefined
                ? `: give that user Edit on ${one(notSettable, 'it', 'them')} (field-level ` +
                  'security, in a permission set)'
                : `: give that user Edit on ${one(notSettable, 'it', 'them')} (field-level ` +
                  'security, in a permission set), unless it is a formula or auto-number field, ' +
                  'whose rule comes out of the template'),
          ]
        : []),
    ];
  }

  /** The most characters each field of an object takes, or none known when the describe cannot say. */
  private async fieldLengths(objectApiName: string): Promise<ReadonlyMap<string, number>> {
    if (!this.deps.describeFieldLengths) return new Map();
    try {
      return await this.deps.describeFieldLengths(objectApiName);
    } catch {
      return new Map();
    }
  }

  /** The type of each field of an object, or none known when the describe cannot say. */
  private async fieldTypes(
    objectApiName: string,
  ): Promise<ReadonlyMap<string, DescribedPointField>> {
    try {
      return (await this.deps.describeFieldTypes?.(objectApiName)) ?? new Map();
    } catch {
      return new Map();
    }
  }

  /** Grappe (partitioned) execution — splits work into partitions with progress tracking. */
  private async executeWithGrappe(
    template: SeedTemplate,
    orgId: string,
    operationId: UUID,
    startTime: number,
  ): Promise<SeedExecutionResult> {
    const adapter = this.deps.grappeAdapter!;
    const partitions = adapter.partition(template);
    const totalRecords = partitions.reduce((s, p) => s + p.recordCount, 0);

    this.deps.onGrappeEvent?.({
      type: 'grappe:started',
      payload: { operationId, totalPartitions: partitions.length, totalRecords },
    });

    const run = newRun(template, this.targetOf(orgId), this.deps.onRowIds, this.deps);
    const sortedObjects = this.deps.referenceLinker.resolveInsertOrder(
      template.objects,
      run.relations,
    );
    const grappeResults: GrappeResult[] = [];
    let processedPartitions = 0;
    const grappeSize = this.deps.grappeConfig?.grappeSize ?? 2000;

    /** Tell the Grappe view the run is over, with what its objects wrote. */
    const endGrappe = (): void => {
      const totalProcessed = run.objectResults.reduce((s, r) => s + r.recordsCreated, 0);
      const totalFailed = run.objectResults.reduce((s, r) => s + r.recordsFailed, 0);

      this.deps.onGrappeEvent?.({
        type: 'grappe:completed',
        payload: { operationId, totalProcessed, totalFailed },
      });
    };

    /** End the run at a cancel: the Grappe view is told it is over, as at the end of a run. */
    const stopHere = (): SeedExecutionResult => {
      endGrappe();
      return this.stoppedResult(template, operationId, run, startTime);
    };

    for (const obj of sortedObjects) {
      if (this.deps.signal?.aborted) return stopHere();
      // As many as the adapter planned for the object, from the same size.
      const planned = Math.ceil(obj.recordCount / grappeSize);
      const ready = await this.readyToWrite(obj, run, totalRecords);
      if (!ready) {
        processedPartitions = this.settleUnusedPartitions(
          partitions,
          processedPartitions,
          planned,
          0,
        );
        continue;
      }

      const fallback: Pick<SeedObjectResult, 'aiFallback'> = {};
      // Each partition generated just before it is inserted: see `slicesOf`.
      const chunkCount = Math.max(1, Math.ceil(ready.config.recordCount / grappeSize));

      let objSuccess = 0;
      let objFailed = 0;
      const objErrors: string[] = [];
      const objCreatedIds: string[] = [];
      /** What its partitions sent again without the fields the org named, said once for the object. */
      const objSentAgain: SentAgain = { result: { successIds: [], errors: [] }, unsent: [] };
      /** Partitions of the object inserted before a cancel stopped it, if one did. */
      let stoppedAfter: number | undefined;
      const keys = keyTableOf(ready);
      let recordsSent = 0;

      let chunkIndex = -1;
      for await (const chunk of this.slicesOf(ready, run, grappeSize, fallback)) {
        chunkIndex++;
        if (this.deps.signal?.aborted) {
          stoppedAfter = chunkIndex;
          break;
        }
        if (chunkIndex > 0) {
          this.reportProgress(
            obj.objectApiName,
            run.objectResults,
            totalRecords,
            objSuccess + objFailed,
          );
        }
        const partitionStart = Date.now();
        const partitionId = partitions[processedPartitions]?.id ?? this.deps.generateId();
        const sent = await this.insert(orgId, obj, chunk, ready, run);
        const insertResult = sent.result;
        keepKeys(keys, ready.config.rows, recordsSent, chunk.length, insertResult);
        recordsSent += chunk.length;
        if (sent.written) {
          objSentAgain.written = addWrittenWithoutFields(objSentAgain.written, sent.written);
        }
        objSentAgain.forms = addDrawnForms(objSentAgain.forms, sent.forms);
        objSentAgain.unsent.push(...sent.unsent);
        if (insertResult.stoppedBecause !== undefined) {
          objSentAgain.result.stoppedBecause = insertResult.stoppedBecause;
        }
        for (const note of sent.notes ?? []) {
          if (!(objSentAgain.notes ?? []).includes(note)) {
            objSentAgain.notes = [...(objSentAgain.notes ?? []), note];
          }
        }

        objSuccess += insertResult.successIds.length;
        objFailed += insertResult.errors.length;
        objErrors.push(...insertResult.errors);
        objCreatedIds.push(...insertResult.successIds);

        grappeResults.push({
          grappeId: partitionId,
          status:
            insertResult.errors.length === 0
              ? 'success'
              : insertResult.successIds.length > 0
                ? 'partial'
                : 'failure',
          processedRecords: chunk.length,
          successCount: insertResult.successIds.length,
          failureCount: insertResult.errors.length,
          errors: insertResult.errors,
          duration: Date.now() - partitionStart,
        });

        processedPartitions++;
        if (insertResult.stopped) {
          // Cut short by the stop: not said done.
          stoppedAfter = chunkIndex + 1;
          break;
        }
        // Done whole, as the view counts a partition: at 100%. Reported with
        // the run's share so far, only its last partition got there, and the
        // view ended on "Partitions 1/N".
        this.deps.onGrappeEvent?.({
          type: 'grappe:partitionProgress',
          payload: {
            grappeId: partitionId,
            percentage: 100,
            processedRecords: objSuccess + objFailed,
          },
        });
      }
      if (stoppedAfter !== undefined) {
        // What its partitions wrote before the cancel is kept, for the objects
        // after it and in its result.
        if (stoppedAfter > 0) {
          recordWrite(
            run,
            obj,
            withUnwritten({ successIds: objCreatedIds, errors: objErrors }, ready),
            { ...saidOf(ready, objSentAgain), ...fallback, replaced: ready.replaced },
            keys,
          );
        }
        return stopHere();
      }
      processedPartitions = this.settleUnusedPartitions(
        partitions,
        processedPartitions,
        planned - chunkCount,
        objSuccess + objFailed,
      );

      recordWrite(
        run,
        obj,
        withUnwritten({ successIds: objCreatedIds, errors: objErrors }, ready),
        { ...saidOf(ready, objSentAgain), ...fallback, replaced: ready.replaced },
        keys,
      );
    }

    endGrappe();

    return this.ended(template, operationId, run, startTime);
  }

  /**
   * The run as a cancel left it: the objects it reached, `cancelled` set, and
   * a status that is never `success`, since the objects after the cancel were
   * not written. A run its own file stopped, which nobody cancelled, says why.
   */
  private stoppedResult(
    template: SeedTemplate,
    operationId: UUID,
    run: SeedRun,
    startTime: number,
  ): SeedExecutionResult {
    const reached = buildSuccessResult(template.id, operationId, run, startTime, this.deps.now());
    const notSent = notSentOf(template.objects, run.objectResults);
    return {
      ...reached,
      status: reached.status === 'success' ? 'partial' : reached.status,
      cancelled: true,
      ...(notSent.length > 0 ? { notSent } : {}),
      ...(run.stoppedByFile !== undefined && this.deps.signal?.aborted !== true
        ? { stoppedByFile: run.stoppedByFile }
        : {}),
    };
  }

  /**
   * Report the partitions planned for an object that its run did not use —
   * all of them for an object skipped, the ones past its records for a
   * relation that placed fewer children than planned — so the partitions
   * reported reach the ones announced, each done. Left unused, a skipped
   * object held the run's progress short of 100% for good.
   *
   * @param partitions - The partitions announced for the run.
   * @param processed - The partitions reported so far.
   * @param unused - How many of the object's planned partitions it did not use.
   * @param processedRecords - The object's records written or refused.
   * @returns The partitions reported so far, these included.
   */
  private settleUnusedPartitions(
    partitions: GrappePartition[],
    processed: number,
    unused: number,
    processedRecords: number,
  ): number {
    let reported = processed;
    for (let left = unused; left > 0; left--) {
      const grappeId = partitions[reported]?.id ?? this.deps.generateId();
      reported++;
      this.deps.onGrappeEvent?.({
        type: 'grappe:partitionProgress',
        payload: { grappeId, percentage: 100, processedRecords },
      });
    }
    return reported;
  }
}

/** What a run carries from one object to the next. */
interface SeedRun {
  relations: SeedRelation[];
  /** The objects the template writes. */
  written: ReadonlySet<string>;
  /**
   * The ids each object's insert returned, for the lookups and relations
   * after it; and under `Pricebook2`, the org's standard price book once an
   * object points at it.
   */
  existingIds: Map<string, string[]>;
  /**
   * Objects that were asked for records and wrote none. What points at one of
   * them cannot be attached to anything.
   */
  wroteNothing: Set<string>;
  /**
   * What became of each row of the objects written from rows, by object and
   * key: what a relation by key places the next object's rows by.
   */
  keys: Map<string, ReadonlyMap<string, KeyedRow>>;
  /** Told of each object of rows once written: see `SeedOrchestratorDependencies.onRowIds`. */
  onRowIds?: SeedOrchestratorDependencies['onRowIds'];
  /** The contact roles the platform writes with the run's opportunities, and those linked to them. */
  platformRoles: SeedPlatformRoles;
  /** The relations of contacts with accounts the org held as the run's were about to go. */
  directRelations: SeedDirectRelations;
  /**
   * What the last insert of each object said of the calls a limit refused
   * (`InsertResult.limitNotes`): the object's whole account, said once in its
   * result. Each slice's note was added to the others, and three slices of
   * one object said "4 calls more", "6 calls more", "8 calls more"; the rows
   * sent again without a field said nothing.
   */
  limits: Map<string, { notes: readonly string[]; cost?: SeedLimitCost }>;
  /** Why the run's file stopped it, once it refused the line of a call (`InsertResult.stoppedBecause`). */
  stoppedByFile?: string;
  /** Whether the template keeps the email addresses and phone numbers it sets itself. */
  keepContactPoints: boolean;
  /** Whether what the result gives in figures is left out of its notes. */
  drawsFigures: boolean;
  contactPointsWords?: ContactPointsWords;
  /** What became of each object so far, its entries together. */
  outcomes: Map<string, SeedObjectOutcome>;
  /** The result of each object the run reached: one, however many entries write it. */
  objectResults: SeedObjectResult[];
  /**
   * Whether an entry was left with no record written and none refused, which
   * its object's own count does not show. An optional object the org does not
   * take leaves the status to the rest: every Service Cloud Starter on a new
   * Developer Edition, which has no Knowledge, ended partial.
   */
  leftUnwritten: boolean;
  /** The record counts of the entries the run has not come to yet, by object, in order. */
  entriesLeft: Map<string, number[]>;
  /** The places each counted relation has for its child's records, or why it has none, by child. */
  places: Map<string, RelationPlaces | { skipped: string }>;
}

/**
 * What became of one row: the id the org gave its record, or why it has
 * none that can be told, worded to follow "its Contact c3 …".
 */
type KeyedRow = { id: string } | { why: string };

/** How a run's result is worded for who reads it. */
type SaidOfTheRun = Pick<SeedOrchestratorDependencies, 'drawsFigures' | 'contactPointsWords'>;

/** A run of `template` before its first object. */
function newRun(
  template: SeedTemplate,
  target: SeedPlatformRolesDeps,
  onRowIds: SeedRun['onRowIds'] | undefined,
  { drawsFigures = false, contactPointsWords }: SaidOfTheRun,
): SeedRun {
  return {
    relations: template.relations ?? [],
    written: new Set(template.objects.map((o) => o.objectApiName)),
    existingIds: new Map(),
    wroteNothing: new Set(),
    keys: new Map(),
    ...(onRowIds ? { onRowIds } : {}),
    platformRoles: new SeedPlatformRoles(target),
    directRelations: new SeedDirectRelations(target),
    limits: new Map(),
    keepContactPoints: template.keepContactPoints === true,
    drawsFigures,
    ...(contactPointsWords ? { contactPointsWords } : {}),
    outcomes: new Map(),
    objectResults: [],
    leftUnwritten: false,
    entriesLeft: new Map(
      [...seedEntriesByObject(template.objects)].map(([name, entries]) => [
        name,
        entries.map((entry) => entry.recordCount),
      ]),
    ),
    places: new Map(),
  };
}

/** An object past the guards: what its records are generated from and placed by. */
interface ReadyObject {
  relation: SeedRelation | undefined;
  /** The object's config, less the rules the org cannot take and the lookup a relation fills. */
  config: SeedTemplate['objects'][number];
  placed: PlacedChildren | undefined;
  /** The most characters each field takes, for an object of rows: what their text is cut to. */
  lengths?: ReadonlyMap<string, number>;
  /** What its result says besides the insert's own errors. */
  notes: string[];
  /** Its addresses, fitted to the org's state and country picklists slice by slice. */
  addresses?: AddressFitting;
  /** The type and the length of each of its fields, from its describe. */
  fieldTypes: ReadonlyMap<string, DescribedPointField>;
  /** The template's own addresses and numbers its records did not get, slice by slice. */
  replaced: TemplateContactPoint[];
  /** What was written of its prices that use the standard one, slice by slice. */
  prices?: SeedPricesWritten;
}

/** What an object's result says besides the insert's own errors, its addresses' fitting and its prices with it. */
function readyNotes(ready: ReadyObject): string[] {
  return [...ready.notes, ...(ready.addresses?.notes() ?? []), ...seedPricesNotes(ready.prices)];
}

/**
 * The fields of an object no row is sent again without: the lookup its
 * relation fills, the lookups its reference rules fill from records the run
 * wrote, and the record type it was given. Written without them, a row
 * would stand alone, or go in as another kind of record.
 */
function settledFields(ready: ReadyObject): ReadonlySet<string> {
  return new Set([
    'RecordTypeId',
    ...(ready.relation ? [ready.relation.lookupField] : []),
    ...ready.config.fieldRules
      .filter((rule) => rule.ruleType === 'reference')
      .map((rule) => rule.fieldApiName),
  ]);
}

/** What an entry's outcome says besides what the org answered for each record. */
type SaidOfAnEntry = Omit<SeedEntryOutcome, 'created' | 'refused' | 'optional'>;

const NOTHING_SAID: SaidOfAnEntry = { why: [], notes: [] };

/**
 * What an object's result says of how it was written: where a relation
 * stopped, the fields left out, the addresses and numbers written under
 * another form. Kept among its errors, a seed that wrote every record drew
 * them as refusals. What kept a record from going stays an error.
 */
function saidOf(ready: ReadyObject, sent: SentAgain): SaidOfAnEntry {
  const { stoppedBecause } = sent.result;
  return {
    why: [...sent.unsent, ...(stoppedBecause !== undefined ? [stoppedBecause] : [])],
    notes: [...readyNotes(ready), ...(sent.notes ?? [])],
    sent,
  };
}

/** Skip an object before anything is written for it, saying why; null for the caller to return. */
function skipObject(
  run: SeedRun,
  { objectApiName, recordCount }: SeedObjectConfig,
  message: string,
  optional = false,
): null {
  settleEntry(run, objectApiName, {
    created: [],
    refused: [],
    ...NOTHING_SAID,
    why: [message],
    skipped: { reason: message, records: recordCount },
    ...(optional ? { optional } : {}),
  });
  // Nothing of it to point at, unless another entry of the template wrote some.
  if (!run.existingIds.get(objectApiName)?.length) run.wroteNothing.add(objectApiName);
  return null;
}

/**
 * Keep what the org answered for an entry: for the objects after it, and in
 * its object's result, with what the limits its calls met cost, once; and,
 * for an entry of rows, what became of each row.
 */
function recordWrite(
  run: SeedRun,
  obj: SeedTemplate['objects'][number],
  written: InsertResult,
  said: SaidOfAnEntry,
  keys?: ReadonlyMap<string, KeyedRow>,
): void {
  const { objectApiName } = obj;
  if (keys) {
    const known = new Map([...(run.keys.get(objectApiName) ?? []), ...keys]);
    run.keys.set(objectApiName, known);
    run.onRowIds?.(objectApiName, idsByKey(known));
  }
  const outcome = settleEntry(run, objectApiName, {
    created: written.successIds,
    refused: written.errors,
    ...said,
  });
  // The roles and the relations linked to the platform's are the object's
  // records as much as those it inserted, for what points at them; counted
  // apart, not created.
  const held = [...outcome.created, ...linkedToThePlatforms(run, objectApiName).linkedIds];
  run.existingIds.set(objectApiName, held);
  if (held.length > 0) run.wroteNothing.delete(objectApiName);
  else if (obj.recordCount > 0) run.wroteNothing.add(objectApiName);
}

/** What the run linked of an object to the records the platform wrote itself, its entries together. */
function linkedToThePlatforms(
  run: SeedRun,
  objectApiName: string,
): ReturnType<SeedPlatformRoles['resultOf']> {
  return objectApiName === ACCOUNT_CONTACT_RELATION
    ? run.directRelations.result()
    : run.platformRoles.resultOf(objectApiName);
}

/** Add an entry's outcome to its object's, and give the run the object's result as it now stands. */
function settleEntry(
  run: SeedRun,
  objectApiName: string,
  entry: SeedEntryOutcome,
): SeedObjectOutcome {
  const outcome = withSeedEntry(run.outcomes.get(objectApiName), entry);
  run.outcomes.set(objectApiName, outcome);
  if (leftUnwritten(entry)) run.leftUnwritten = true;
  const limit = run.limits.get(objectApiName);
  const result = seedObjectResultOf(objectApiName, outcome, {
    platform: linkedToThePlatforms(run, objectApiName),
    ...(limit ? { limit } : {}),
    drawsFigures: run.drawsFigures,
    ...(run.contactPointsWords ? { contactPointsWords: run.contactPointsWords } : {}),
  });
  const at = run.objectResults.findIndex((r) => r.objectApiName === objectApiName);
  if (at < 0) run.objectResults.push(result);
  else run.objectResults[at] = result;
  return outcome;
}

/** Of what became of each row, the ids the org gave, by key. */
function idsByKey(keys: ReadonlyMap<string, KeyedRow>): Record<string, string> {
  const ids: Record<string, string> = {};
  for (const [key, row] of keys) if ('id' in row) ids[key] = row.id;
  return ids;
}

/** Where a relation places the records of its child: one parent id per record. */
interface PlacedChildren {
  parentIds: string[];
  /** What the result says about the placement, e.g. that the record count stopped it. */
  notes: string[];
  /** Placed by key: the rows written, in order, each under the parent id at its place. */
  rows?: SeedRow[];
  /**
   * Placed by key: the rows not written because their parent row was not,
   * each named with why (`lines`, counted as failed), and what became of them
   * by key, for the rows placed under them in turn.
   */
  unwritten?: { lines: string[]; keys: Map<string, KeyedRow> };
}

/** The places a counted relation has for the records of its child, all its entries together. */
interface RelationPlaces {
  /** The parent of each record, in order, at most as many as the entries ask for. */
  parentIds: readonly string[];
  /** How many parents they are of. */
  parents: number;
  /** How many children the relation gives them, whatever the entries ask for. */
  spread: number;
  /** How many of the places an entry has taken. */
  given: number;
}

/** The records `obj` and the entries of its object after it ask for. */
function recordsAskedFrom(obj: SeedObjectConfig, run: SeedRun): number {
  const left = run.entriesLeft.get(obj.objectApiName) ?? [];
  return left.reduce((sum, count) => sum + count, obj.recordCount);
}

/**
 * The next places of a relation, for one entry of its child: as many as its
 * records, or its part of what is left when the relation has fewer than the
 * entries ask for, so that each still writes some.
 */
function nextPlaces(
  places: RelationPlaces,
  { childObject: child, parentObject: parent }: SeedRelation,
  obj: SeedObjectConfig,
  run: SeedRun,
): PlacedChildren | { skipped: string } {
  const { parentIds, parents, spread } = places;
  const after = run.entriesLeft.get(child) ?? [];
  const free = Math.min(parentIds.length - places.given, recordsAskedFrom(obj, run));
  const [count] = seedSharesOf(free, [obj.recordCount, ...after]);
  if (count === 0) {
    return {
      skipped:
        `Skipped: the relation has ${parentIds.length} place(s) for ${child} under ${parents} ` +
        `${parent} record(s), which the entries of ${child} before this one took: raise how ` +
        `many each ${parent} receives, or write more ${parent} records.`,
    };
  }
  const from = places.given;
  places.given += count;
  return {
    parentIds: parentIds.slice(from, places.given),
    notes:
      after.length === 0 && places.given === parentIds.length && spread > parentIds.length
        ? [
            `Stopped at ${parentIds.length} ${child} records, the most the template asks for: ` +
              `the relation spreads ${spread} over ${parents} ${parent} records.`,
          ]
        : [],
  };
}

/**
 * Each row under the id of the parent row its `parentKey` names, read from
 * what the parent's insert answered for that row, the rows it sent again
 * included. A row whose parent was refused, or whose parent's id cannot be
 * told, is not written and is named with why: placed by rank, a refused
 * parent moved every child after it one parent on.
 */
function placeByKey(
  rows: readonly SeedRow[],
  relation: SeedRelation,
  parentKeys: ReadonlyMap<string, KeyedRow> | undefined,
): PlacedChildren | { skipped: string } {
  const { childObject: child, parentObject: parent } = relation;
  if (!parentKeys) {
    return {
      skipped: `Skipped: ${child} is placed by key, and ${parent} wrote no rows to place it under.`,
    };
  }
  const parentIds: string[] = [];
  const written: SeedRow[] = [];
  const lines: string[] = [];
  const keys = new Map<string, KeyedRow>();
  for (const row of rows) {
    const parentKey = row.parentKey;
    const parentRow = parentKey === undefined ? undefined : parentKeys.get(parentKey);
    if (parentRow && 'id' in parentRow) {
      parentIds.push(parentRow.id);
      written.push(row);
      continue;
    }
    const why =
      parentKey === undefined
        ? `it names no ${parent} row`
        : `its ${parent} ${parentKey} ${parentRow ? parentRow.why : `is no ${parent} row this run wrote`}`;
    lines.push(`${child} ${row.key} not written: ${why}.`);
    keys.set(row.key, { why: `was not written, as ${why}` });
  }
  return { parentIds, notes: [], rows: written, unwritten: { lines, keys } };
}

/** The id of each row the org took, by object and key: what the step after the writes reads. */
function rowIdsOf(run: SeedRun): Map<string, Map<string, string>> {
  const ids = new Map<string, Map<string, string>>();
  for (const [objectApiName, rows] of run.keys) {
    const taken = new Map<string, string>();
    for (const [key, row] of rows) if ('id' in row) taken.set(key, row.id);
    ids.set(objectApiName, taken);
  }
  return ids;
}

/** The table of what became of each row, for an object written from rows. */
function keyTableOf(ready: ReadyObject): Map<string, KeyedRow> | undefined {
  if (!ready.config.rows) return undefined;
  return new Map(ready.placed?.unwritten?.keys ?? []);
}

/**
 * Keep what the insert of `count` records answered for each of the rows they
 * were made from, `from` on. A row is given the id the org gave it at its
 * place among the records sent — after any sent again, which keep their
 * place — never one read off the insert's lists, which do not say whose it
 * is; an insert that did not answer record by record (a Bulk API job whose
 * answer cannot be laid on the records) gives none of its rows an id.
 */
function keepKeys(
  table: Map<string, KeyedRow> | undefined,
  rows: readonly SeedRow[] | undefined,
  from: number,
  count: number,
  result: InsertResult,
): void {
  if (!table || !rows) return;
  const answered =
    result.rows && (result.rows.length === count || result.stopped) ? result.rows : undefined;
  for (let i = 0; i < count; i++) {
    const row = rows[from + i];
    if (!row) continue;
    const answer = answered?.[i];
    if (!answered) {
      table.set(row.key, {
        why: 'has no id this run can tell: the insert did not answer record by record',
      });
    } else if (!answer) {
      table.set(row.key, { why: 'was not sent: the run was stopped before it' });
    } else if (answer.id && answer.unmatched) {
      table.set(row.key, {
        why: 'has no id this run can tell: the org did not say which of the ids it answered is its',
      });
    } else if (answer.id) {
      table.set(row.key, { id: answer.id });
    } else {
      table.set(row.key, { why: `was refused (${answer.error ?? 'Unknown insert error'})` });
    }
  }
}

/** What the org answered for an object, with the rows not sent for their parent counted as failed. */
function withUnwritten(written: InsertResult, ready: ReadyObject): InsertResult {
  const lines = ready.placed?.unwritten?.lines ?? [];
  return lines.length === 0 ? written : { ...written, errors: [...written.errors, ...lines] };
}

/**
 * What an insert of the records of a slice the run sent answered, with each
 * record linked to the platform's answered by that record's id, at its place
 * among the slice's `count`: a row of a relation by key takes it as its id.
 * The ids and errors stay those of the records sent; an insert that did not
 * answer record by record answers none.
 */
function withTheLinkedRows(
  sent: SentAgain,
  count: number,
  linked: ReadonlyMap<number, Readonly<Record<string, unknown>>>,
): SentAgain {
  const answered = sent.result.rows;
  if (!answered) return sent;
  const rows: InsertedRow[] = [];
  let next = 0;
  for (let i = 0; i < count; i++) {
    const platform = linked.get(i);
    if (platform) {
      rows.push({ id: String(platform['Id']) });
      continue;
    }
    const answer = answered[next++];
    // The run was stopped before the rest were sent.
    if (!answer) break;
    rows.push(answer);
  }
  return { ...sent, result: { ...sent.result, rows } };
}

/** The fields any row gives a value, once each, in the order met. */
function fieldsOfRows(rows: readonly SeedRow[] | undefined): string[] {
  return [...new Set((rows ?? []).flatMap((row) => Object.keys(row.values)))];
}

/** The fields every row gives a value; none for an object without rows. */
function fieldsEveryRowGives(rows: readonly SeedRow[] | undefined): string[] {
  if (!rows || rows.length === 0) return [];
  return fieldsOfRows(rows).filter((field) => rows.every((row) => field in row.values));
}

/** The rows, less their values of `fields`. */
function rowsWithout(rows: readonly SeedRow[], fields: ReadonlySet<string>): SeedRow[] {
  if (fields.size === 0) return [...rows];
  return rows.map((row) => ({
    ...row,
    values: Object.fromEntries(Object.entries(row.values).filter(([field]) => !fields.has(field))),
  }));
}

/**
 * The object's rules, less the ones naming a field this org does not have,
 * or the user may not set; and its rows, less those fields' values. A row
 * is the rule's equal here: one value of a field the org does not have
 * refused the whole record, and every record of the object.
 *
 * A reference rule fills a lookup and is left alone: the field it writes is
 * named by the rule, and a describe that cannot see it is a reason to let
 * the platform answer rather than to guess.
 */
async function dropRulesTheOrgCannotTake(
  obj: SeedTemplate['objects'][number],
  describeCreateableFields: SeedOrchestratorDependencies['describeCreateableFields'],
): Promise<{ config: SeedTemplate['objects'][number]; dropped: string[] }> {
  if (!describeCreateableFields) return { config: obj, dropped: [] };
  let creatable: ReadonlySet<string>;
  try {
    creatable = await describeCreateableFields(obj.objectApiName);
  } catch {
    return { config: obj, dropped: [] };
  }
  const kept = obj.fieldRules.filter(
    (rule) => rule.ruleType === 'reference' || creatable.has(rule.fieldApiName),
  );
  const rowFieldsDropped = fieldsOfRows(obj.rows).filter((field) => !creatable.has(field));
  if (kept.length === obj.fieldRules.length && rowFieldsDropped.length === 0) {
    return { config: obj, dropped: [] };
  }
  const dropped = [
    ...new Set([
      ...obj.fieldRules.filter((rule) => !kept.includes(rule)).map((rule) => rule.fieldApiName),
      ...rowFieldsDropped,
    ]),
  ];
  const rows = obj.rows && rowsWithout(obj.rows, new Set(rowFieldsDropped));
  return { config: { ...obj, fieldRules: kept, ...(rows ? { rows } : {}) }, dropped };
}

/**
 * The object's rules, with one for each field the org requires and no rule
 * names — the rule the wizard gives a field it describes — and those fields'
 * names. A field no generator fits (a time, a multi-select picklist) is
 * left for the org to refuse, as the wizard leaves it; so are all of them
 * when the org's describe cannot be read.
 */
async function withWhatTheOrgRequires(
  obj: SeedTemplate['objects'][number],
  relation: SeedRelation | undefined,
  describeRequiredFields: SeedOrchestratorDependencies['describeRequiredFields'],
): Promise<{ config: SeedTemplate['objects'][number]; filled: string[] }> {
  if (!describeRequiredFields) return { config: obj, filled: [] };
  let required: DescribedSeedField[];
  try {
    required = await describeRequiredFields(obj.objectApiName, obj);
  } catch {
    return { config: obj, filled: [] };
  }
  // A field every row gives is named; one some rows leave out gets the
  // rule, and the rows that give it keep their value.
  const named = new Set([
    ...obj.fieldRules.map((rule) => rule.fieldApiName),
    ...fieldsEveryRowGives(obj.rows),
    ...(relation ? [relation.lookupField] : []),
  ]);
  const added: FieldRule[] = [];
  for (const field of required) {
    if (named.has(field.fieldApiName)) continue;
    const rule = describedFieldRule(field);
    if (rule.ruleType === 'static' && rule.config.staticValue === undefined) continue;
    added.push({ fieldApiName: field.fieldApiName, fieldType: field.type, ...rule });
  }
  if (added.length === 0) return { config: obj, filled: [] };
  return {
    config: { ...obj, fieldRules: [...obj.fieldRules, ...added] },
    filled: added.map((rule) => rule.fieldApiName),
  };
}

/**
 * The records one slice of `obj` holds as a sequential run cuts it
 * ({@link seedSliceOf}), from the rules the run generates them from once the
 * org's describe is read, as it readies the object: its relation's lookup
 * apart, less those naming a field the org does not let a seed set, with one
 * for each field the org requires and no rule names. What a seed's gate
 * prices its inserts by, read before it from the same describe.
 *
 * Priced from the template's rules alone, an object of 48 rules the org
 * requires four more of was priced one Bulk API job of 10,000 records, where
 * its run sent two, of 9,615 and 385; and one whose rules the org drops was
 * priced in more slices than it is cut in.
 */
export async function seedRunSliceOf(
  obj: SeedTemplate['objects'][number],
  relations: readonly SeedRelation[] | undefined,
  describe: Pick<
    SeedOrchestratorDependencies,
    'describeCreateableFields' | 'describeRequiredFields'
  >,
): Promise<number> {
  const relation = relationFor(obj.objectApiName, relations);
  const { config: fitted } = await dropRulesTheOrgCannotTake(
    withoutRelationLookup(obj, relation),
    describe.describeCreateableFields,
  );
  const { config: usable } = await withWhatTheOrgRequires(
    fitted,
    relation,
    describe.describeRequiredFields,
  );
  return seedSliceOf(usable);
}

/** The object's rules, less the one on the lookup its relation fills. */
function withoutRelationLookup(
  obj: SeedTemplate['objects'][number],
  relation: SeedRelation | undefined,
): SeedTemplate['objects'][number] {
  if (!relation) return obj;
  const fieldRules = obj.fieldRules.filter((rule) => rule.fieldApiName !== relation.lookupField);
  return fieldRules.length === obj.fieldRules.length ? obj : { ...obj, fieldRules };
}

/**
 * Whether an object's records start empty rather than from its rules. A
 * relation's child may name no field besides the lookup the relation fills —
 * a junction of two lookups need not — and still has records to write;
 * `mapFields` answers none for a config without rules.
 */
function startsEmpty(
  config: SeedTemplate['objects'][number],
  relation: SeedRelation | undefined,
): boolean {
  return relation !== undefined && config.fieldRules.length === 0 && !config.rows;
}

/** `count` records with no field set yet. */
function emptyRecords(count: number): Record<string, unknown>[] {
  return Array.from({ length: count }, (): Record<string, unknown> => ({}));
}

/**
 * Give each child record the parent id placed for it.
 *
 * @param from - The place of the first of `records` among the object's.
 */
function fillLookup(
  records: Record<string, unknown>[],
  relation: SeedRelation | undefined,
  placed: PlacedChildren | undefined,
  from = 0,
): void {
  if (!relation || !placed) return;
  for (const [index, record] of records.entries()) {
    record[relation.lookupField] = placed.parentIds[from + index];
  }
}

/** Build a success/partial result from object results */
function buildSuccessResult(
  templateId: UUID,
  operationId: UUID,
  { objectResults, leftUnwritten: skipped }: Pick<SeedRun, 'objectResults' | 'leftUnwritten'>,
  startTime: number,
  timestamp: string,
): SeedExecutionResult {
  const totalCreated = objectResults.reduce((s, r) => s + r.recordsCreated, 0);
  const totalFailed = objectResults.reduce((s, r) => s + r.recordsFailed, 0);
  return {
    templateId,
    operationId,
    status: determineStatus(totalCreated, totalFailed, skipped),
    objectResults,
    totalRecordsCreated: totalCreated,
    totalRecordsFailed: totalFailed,
    ...mayHaveWrittenOf(objectResults.map(({ errors }) => errors)),
    duration: Date.now() - startTime,
    timestamp,
  };
}

/**
 * The records of a template a stopped run never sent, by object: what is left
 * of each once what it wrote, was refused and linked to the platform's is
 * taken off its count. Nothing of an optional object the org did not take.
 */
function notSentOf(
  objects: readonly SeedObjectConfig[],
  results: readonly SeedObjectResult[],
): SeedObjectRecords[] {
  const reached = new Map(results.map((result) => [result.objectApiName, result]));
  return seedObjectRecords(objects).flatMap(({ objectApiName, recordCount }) => {
    const result = reached.get(objectApiName);
    if (result?.optional === true) return [];
    const settled = result
      ? result.recordsCreated + result.recordsFailed + (result.writtenByThePlatform?.records ?? 0)
      : 0;
    return recordCount > settled ? [{ objectApiName, recordCount: recordCount - settled }] : [];
  });
}

/** Determine the overall status from created/failed counts and skipped objects */
function determineStatus(
  totalCreated: number,
  totalFailed: number,
  skipped: boolean,
): 'success' | 'partial' | 'failure' {
  if (totalFailed === 0 && !skipped) {
    return 'success';
  }
  if (totalCreated === 0) {
    return 'failure';
  }
  return 'partial';
}

/** Build a failure result when validation fails */
function buildFailureResult(
  templateId: UUID,
  operationId: UUID,
  errors: string[],
  timestamp: string,
): SeedExecutionResult {
  return {
    templateId,
    operationId,
    status: 'failure',
    objectResults: [
      {
        objectApiName: 'validation',
        recordsCreated: 0,
        recordsFailed: 0,
        createdIds: [],
        errors,
      },
    ],
    totalRecordsCreated: 0,
    totalRecordsFailed: 0,
    duration: 0,
    timestamp,
  };
}
