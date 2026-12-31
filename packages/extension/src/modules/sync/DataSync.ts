import type {
  CurrencyReplaced,
  SyncCreateOnlyKept,
  SyncLinkedToExisting,
  SyncLookupsLeftOut,
  SyncLookupsSetAfter,
  SyncMatchKeyOutcome,
  SyncNotSentAgain,
  SyncObjectConfig,
  SyncObjectResult,
  SyncOperation,
  SyncWrittenWithoutFields,
  WithoutRecordTypeWhy,
} from '@sandforge/shared';
import type { CrudFlsGuard, CrudOperation } from '../../core/metadata/CrudFlsGuard.js';
import { RECORD_TYPE_READ_BACK_IDS } from '../../core/metadata/recordTypeGiven.js';
import type { DuplicateMatch, SaveErrorDetail } from '../../core/common/existingRecordMatch.js';
import { neverAnswered } from '../../core/engine/brokenCall.js';
import { refusedForALock } from '../../core/engine/lockedRows.js';
import { fillingIn } from '../../core/engine/sameSentTwice.js';
import type { WhereLeft } from '../../core/common/fillWhereLeft.js';
import { HeldThen, type LookupLeft } from '../../core/common/heldThen.js';
import { takenOf, type OwnRecords, type OwnRecordUpdated } from '../../core/common/ownRecords.js';
import {
  addWrittenWithoutFields,
  refusedFields,
  theFirstValue,
  type FieldToLeaveOut,
  type WrittenWithoutFields,
} from '../../core/common/refusedFields.js';
import { kindSpent } from '../../core/common/valuesInTurn.js';
import { lookupsAmong } from '../../core/common/ruleMatchedFields.js';
import {
  addressedBy,
  applyMappingsAndAddOns,
  namedTargetRecordTypes,
  prepareSyncRows,
  recordTypeGivenOfRows,
  type DeferredLookup,
  type SyncRunLinks,
  type SyncWriteRun,
} from './syncRowPreparation.js';
import { limitCauseOf, syncMatchKeyOf } from '@sandforge/shared';
import {
  createOnlyFieldsOf,
  listedFieldsOf,
  matchKeyFieldsOf,
  targetAccessOf,
  targetRefusalMessage,
  type MatchKeyField,
  type TargetWriteFields,
} from './targetWriteFields.js';
import {
  MatchKeyReadCancelled,
  matchKeyNotFoundMessage,
  matchKeyNotReadMessage,
  matchKeyRefusedReadMessage,
} from './syncMatchKeys.js';
import { parentsNotAskedNotes } from './matchKeyParents.js';
import { countSyncRowsWritten, neutralizeSyncRows } from './syncContactPoints.js';
import {
  unreachableFieldsOf,
  type ContactPointNeutralizer,
} from '../forge/stages/ContactPointNeutralizer.js';
import {
  formsOutcome,
  type FormsTried,
  type UnreachableField,
} from '../forge/stages/contactPointForms.js';
import {
  RefusingRules,
  goesAgainWith,
  readByItsWordsNote,
  saidAfter,
  type RefusedRow,
} from '../forge/stages/refusingRules.js';
import type { RefusalReads } from '../forge/stages/refusalReads.js';
import {
  RequiredLists,
  asLastLeft,
  givenIn,
  isGiven,
  type LeftOut,
  type ListedField,
  type RefusedForAList,
} from '../forge/stages/requiredLists.js';
import { WriteCancelledError } from './WriteCancelledError.js';
import type { WriterCalls } from './BulkDataWriter.js';
import { callsAtPlaces } from './callPlaces.js';
import type { LeavesToTarget } from './lateEdits.js';
import { lookupsNotHeld, type AsksLookupsNotHeld, type LookupsNotHeld } from './lookupsNotHeld.js';
import { createOnlyKeptOf, withCreateOnlyKept } from './createOnlyKept.js';
import { spellAsListed } from '../../core/common/listedSpelling.js';
import { withListPricesLeftOut } from '../../core/common/orderLineListPrices.js';
import {
  StandardAmounts,
  standardAmountsUnreadNotes,
  withPricesAtStandard,
} from '../../core/common/standardPriceAmounts.js';
import { pricesUpdatedBy } from './pricesUpdated.js';
import { uniqueRowLink, type RuledSyncRow } from './ruledRowLink.js';
import { rowLinksOf } from './uniqueNumberLinks.js';
import { CONTACT, CONTACT_FIELD } from '../../core/common/platformRecords.js';
import { writtenContactOf } from './directRelations.js';
import { noteAccountsWritten } from './personContacts.js';

/**
 * Function to upsert records using an external ID field.
 *
 * @param calls - Told of this write's calls as each goes and answers, its
 *   rows' outcomes call by call (`BulkDataWriter.upsert`): what a run notes
 *   the pairs of as they come. A writer that has none to tell leaves it.
 */
export type UpsertFn = (
  objectName: string,
  externalIdField: string,
  records: Record<string, unknown>[],
  batchSize: number,
  calls?: WriterCalls,
) => Promise<OperationOutcome[]>;

/**
 * Function to insert records.
 *
 * @param calls - As {@link UpsertFn}'s.
 */
export type InsertFn = (
  objectName: string,
  records: Record<string, unknown>[],
  batchSize: number,
  calls?: WriterCalls,
) => Promise<OperationOutcome[]>;

/** Function to update records */
export type UpdateFn = (
  objectName: string,
  records: Record<string, unknown>[],
  batchSize: number,
  options?: UpdateOptions,
) => Promise<OperationOutcome[]>;

/**
 * How an update goes, as the writer takes it: `sendOnce`, each row sent once
 * and never again — after a lock, smaller after a limit, after a call that
 * failed — nor held by a pause (`BulkDataWriter.update`). Absent, as any write.
 */
export interface UpdateOptions {
  sendOnce?: boolean;
  /** The fields a row leaves to the target, as {@link WriterCalls.leaves}. */
  leaves?: LeavesToTarget;
}

/** How {@link DataSync.setLookups} sets them: the update's options, and whose lookups they are. */
export interface SetLookupsOptions extends UpdateOptions {
  /**
   * The lookups an earlier run left owed (`owedLookups`), on records the run
   * read just before: a refusal for naming a record the target holds in its
   * recycle bin (`ENTITY_IS_DELETED`, as the org answers a lookup at one) is
   * one for a record it does not hold, and that refusal carries its words.
   */
  owed?: boolean;
  /**
   * The records of the run, each lookup set only where its record still lacks
   * it, right before its call: one someone set since stays, and is owed no
   * more. Of an earlier run's, `leaves` tells it.
   */
  own?: OwnRecords;
}

/** Function to delete records by IDs */
export type DeleteFn = (
  objectName: string,
  recordIds: string[],
  batchSize: number,
) => Promise<OperationOutcome[]>;

/** Outcome for a single record operation */
export interface OperationOutcome {
  id?: string;
  success: boolean;
  errors: string[];
  /**
   * The record the target already holds, when it refused this one as a
   * duplicate and named exactly one record of the object — see
   * `existingRecordOf`. A writer that links children reads it; one that does
   * not can leave it alone.
   */
  existingId?: string;
  /**
   * What a duplicate rule of the target matched the record on, by field and
   * rule names, when its refusal named the record it matched: whether the
   * record may be linked to it (`ruledRowLink`).
   */
  duplicateMatch?: DuplicateMatch;
  /**
   * How many records of the object that rule matched, when they are several:
   * which one the record is, nothing says, and `existingId` is absent.
   */
  matchedSeveral?: number;
  /**
   * For an upsert the org wrote: whether it created the record (true) or
   * updated the one it found (false). Absent when the write does not say.
   */
  created?: boolean;
  /**
   * Every error the org refused the record with, each with its code and the
   * fields it named — `errors` may report the first alone — when one of them
   * named a field, or was a validation rule's on none: what a writer reads to
   * send the record again without the fields a validation rule or a
   * restricted picklist refused it on, or with one of them in another form
   * (`refusedFields`). Absent when none named one, which leaves no field to
   * send it without.
   */
  errorDetails?: SaveErrorDetail[];
  /**
   * Set on a record the write held back and never sent — its record type
   * cannot be written, or a record it names was refused earlier in the run —
   * `errors` saying why. Counted as failed; the result says the reason once
   * per kind, with how many records it held, rather than once per record.
   */
  heldBack?: true;
  /**
   * Set on a record refused as it was sent that the run would have sent again
   * without what was refused, had the person not stopped it: no record is to
   * change for it. Counted as failed, apart, with what the same run made again
   * does (`SyncObjectResult.notSentAgain`).
   */
  notSentAgain?: true;
  /**
   * Set on a record the target refused because it could not lock a record
   * its write needed, and the write sent again: how many times it went
   * (`BulkDataWriter.locksAgain`). Its result says it, written or refused.
   */
  lockResends?: number;
  /**
   * On a record written once sent again without some of its fields: each
   * field it went without, with the target's refusal of it, `STATUS_CODE:
   * message`; a lookup left out for naming a record the target does not have
   * comes without one. What a writer reads to say a record went in without
   * them; the result says it of the object too (`writtenWithoutFields`,
   * `lookupsLeftOut`).
   */
  leftOut?: Array<{ field: string; reason?: string }>;
}

/**
 * A lookup of a record already written, left out of its write and set by an
 * update once the record it names has its copy: one at another row of the
 * same write (`DeferredLookup`), or one at a record of an object the run
 * writes after it, which a cycle of lookups ties to it.
 */
export interface PendingLookup {
  /** The record written, by its id in the target. */
  id: string;
  /** The lookup. */
  field: string;
  /** The source id of the record it names. */
  parent: string;
  /** Set for a record the target held before the write, which updated it. */
  matched?: true;
  /** What the lookup of such a record held as that write was answered, null for nothing; absent when it was not read. */
  held?: unknown;
}

/** What setting lookups left out of a write came to (`DataSync.setLookups`). */
export interface LookupsSet {
  /** The records given every lookup sent them, and which; none when none was. */
  set?: Omit<SyncLookupsSetAfter, 'after'>;
  /** The records left without some of them, by why. */
  leftOut: SyncLookupsLeftOut[];
  /**
   * How many records `leftOut` names, each once whatever its reasons: those
   * a delta run reads again, its watermark kept short of them.
   */
  unset: number;
  /**
   * The lookups `leftOut` counts, each with its record and the source id it
   * names: what an insert's records are owed by the next run
   * (`owedLookups`). Absent from a pass never made.
   */
  unsetLookups?: PendingLookup[];
  /** Whether the run's cancel stopped the updates before they were all sent. */
  cancelled: boolean;
  /**
   * What the writer said of the stop, when one stopped the updates: a run
   * file that took no line, which no cancel asked. Absent otherwise.
   */
  stopNotes?: string[];
}

/** What {@link DataSync.write} answers. */
export interface WriteAnswer {
  /** One outcome per record handed over, in their order. */
  outcomes: OperationOutcome[];
  /** What the write held back and why, and what it could not send again. */
  notes: string[];
  /** The rows sent in another currency than they were read in. */
  currencies: CurrencyReplaced[];
  /** The rows written without lookups they held, and why. */
  lookupsLeftOut: SyncLookupsLeftOut[];
  /** The rows written again without the fields the target refused them on; absent when none. */
  writtenWithoutFields?: SyncWrittenWithoutFields;
  /**
   * The lookups at records of an object the run writes after this one, left
   * out of the rows written (`SyncWriteRun.later`): the run sets them once
   * that object is written. Absent when none.
   */
  lookupsToSet?: PendingLookup[];
  /**
   * The records the write's second pass — the lookups at rows of the same
   * write, set once those rows had copies — left without some of them, each
   * once: a delta run keeps its watermark short of them, so the next run
   * reads them again. Absent when none.
   */
  lookupsUnset?: number;
  /**
   * Those lookups themselves, each with its record and the source id it
   * names: what an insert's records are owed by the next run, which leaves
   * the records as already copied (`owedLookups`). Absent when none.
   */
  lookupsOwed?: PendingLookup[];
  /**
   * Of an object matched on fields (`SyncObjectConfig.matchKey`): what the
   * read of its key found, its fields kept as read left to the run to name,
   * and the statements that read sent. Absent for any other object.
   */
  matchKey?: { outcome: SyncMatchKeyOutcome; requests: number };
  /**
   * The records updated that keep the target's own value in a field it takes
   * only as a record is created, read once they are written. Absent when
   * none, or for a write given nothing to read the target with.
   */
  createOnlyKept?: SyncCreateOnlyKept;
  /** The lines of an order it created without the source's list price; absent when none. */
  listPricesLeftOut?: number;
  /** The prices it wrote at the amount of the target's standard price, not the one read; absent when none. */
  pricesAtStandard?: number;
}

/** Dependencies required by DataSync */
export interface DataSyncDeps {
  upsert: UpsertFn;
  insert: InsertFn;
  update: UpdateFn;
  delete: DeleteFn;
  /**
   * What the TARGET org will take on a write, per object.
   *
   * Without it a sync sends every field it read. `SELECT FIELDS(ALL)` returns
   * the audit fields, the compound address fields and every formula and
   * roll-up the object carries, and Salesforce refuses the whole record:
   * "Unable to create/update fields: LastModifiedDate, CreatedById,
   * BillingAddress, …". Run for real between two orgs, that is every record of
   * every object — a sync that cannot finish a single job, which is what a
   * beta tester reported and what no test had ever seen, because every test
   * supplied mappings and the mapped path builds its payload from those alone.
   *
   * Asked of the target rather than the source on purpose: a field the source
   * lets you write is not necessarily one the target does, and the run is
   * decided at the target.
   *
   * `references` names the lookups among them. A lookup carries an id from
   * the SOURCE org, which means nothing in the target unless the two happen
   * to share that record — so Salesforce answers
   * `insufficient access rights on cross-reference id` and loses the whole
   * row over one field. Knowing which fields those are is what lets the write
   * be tried again without them.
   *
   * The same describe carries the record types the running user may use,
   * and of the account whether the target has person accounts: see
   * `prepareSyncRows`.
   *
   * Optional, so a caller that cannot describe keeps the previous behaviour.
   */
  describeTargetFields?: (objectApiName: string) => Promise<TargetWriteFields>;
  /** Optional CRUD/FLS guard. When provided, permissions are re-verified before each DML operation. */
  crudFlsGuard?: CrudFlsGuard;
  /**
   * What neutralizes the emails and phone numbers of the rows of a write made
   * on its own, without a run — Real-time's — as a run's `contactPoints` does
   * for a Sync. Absent, they go as read.
   */
  contactPoints?: ContactPointNeutralizer;
  /**
   * What the target is asked about a row it refused (`refusingRules.ts`): the
   * validation rule that did, whose formula says which of the row's addresses
   * and numbers to try in another form, and whether it holds a record with
   * one of them. Absent, a row refused at the top of the page is not sent
   * again for them.
   */
  refusalReads?: RefusalReads;
  /**
   * The id of the user the writes go as, in whose currency a price sent with
   * none goes in: which of a product's standard prices it follows, where the
   * target has several (`standardPriceAmounts.ts`).
   */
  runningUser?: () => Promise<string | undefined>;
  /**
   * What asks the target, before a write on its own sends its first row, which
   * ids of its lookups it does not hold: the rows go without them. A run hands
   * its own (`SyncWriteRun.lookupsNotHeld`). Absent, nothing is asked, and the
   * lookups the target would take whatever they name stay out.
   */
  lookupsNotHeld?: AsksLookupsNotHeld;
  /**
   * What the calls of `operations` of an object a limit of the target's
   * automation refused cost, as the run's writer counted them
   * (`BulkDataWriter.limitNotes`): said once among the notes of the object's
   * write. Absent, the write says nothing of them; the writer's log does.
   */
  limitNotes?: (objectApiName: string, operations: readonly SyncOperation[]) => readonly string[];
}

/**
 * The operations a write of `operation` sends: a delete deletes; any other
 * write inserts, upserts and updates — an object matched on fields is sent
 * as inserts and updates, and the lookups at rows of the same write are set
 * by updates once they are written.
 */
function operationsSentBy(operation: SyncOperation): readonly SyncOperation[] {
  return operation === 'delete' ? ['delete'] : ['insert', 'upsert', 'update'];
}

/**
 * Core data synchronization service between Salesforce orgs.
 * Takes source records, applies field mappings and add-on fields,
 * then writes to the target org using the appropriate operation.
 */
export class DataSync {
  private readonly deps: DataSyncDeps;

  /** The validation rules of the target that refused a row on none of its contact points. */
  private readonly rules: RefusingRules;

  /** The amounts the target holds its standard prices at, for the prices that use them. */
  private readonly standardAmounts: StandardAmounts;

  /** What the record types of the target take of the lists it requires a value of. */
  private readonly lists: RequiredLists;

  constructor(deps: DataSyncDeps) {
    this.deps = deps;
    this.rules = new RefusingRules(deps.refusalReads);
    this.standardAmounts = new StandardAmounts({
      query: deps.refusalReads?.records,
      ...(deps.runningUser ? { runningUser: deps.runningUser } : {}),
    });
    this.lists = new RequiredLists(deps.refusalReads);
  }

  /**
   * Synchronize records for a single object configuration.
   * Applies field mappings and add-on fields, then performs the specified operation.
   *
   * @param run - The run the write is part of: what it wrote and refused
   *   before, the source rows, both orgs' record types. See {@link write}.
   */
  async sync(
    config: SyncObjectConfig,
    sourceRecords: Record<string, unknown>[],
    run?: SyncWriteRun,
  ): Promise<SyncObjectResult> {
    const answer = await this.write(config, sourceRecords, run);
    const { outcomes, notes, currencies, lookupsLeftOut, writtenWithoutFields, matchKey } = answer;
    return withPricesAtStandard(
      withListPricesLeftOut(
        withCreateOnlyKept(
          withMatchKey(
            withCurrencies(
              buildObjectResult(
                config.objectApiName,
                config.operation,
                outcomes,
                notes,
                lookupsLeftOut,
                writtenWithoutFields,
              ),
              currencies,
            ),
            matchKey?.outcome,
          ),
          answer.createOnlyKept,
        ),
        answer.listPricesLeftOut,
      ),
      answer.pricesAtStandard,
    );
  }

  /**
   * Update records of the target as given, each with its id there: nothing
   * mapped or prepared, the records being the target's own. What the run
   * sends a contact role the platform wrote with one of its opportunities,
   * to give it the source's fields.
   *
   * @param leaves - The fields a record leaves to the target, as
   *   {@link WriterCalls.leaves}: they are taken out of `records`.
   */
  updateRecords(
    objectApiName: string,
    records: Record<string, unknown>[],
    batchSize: number,
    leaves?: LeavesToTarget,
  ): Promise<OperationOutcome[]> {
    const options = leaves && { leaves };
    return this.executeOperation(
      objectApiName,
      'update',
      records,
      batchSize,
      undefined,
      undefined,
      options,
    );
  }

  /**
   * {@link updateRecords}, of records the run wrote or the platform wrote
   * with them, once they are in: each value goes only where its record still
   * holds what was left there (`OwnRecords`), and what someone typed since
   * stays.
   *
   * @param left - What tells what was left in a field: nothing, unless said.
   * @returns An answer a record, up to the stop where one came: what was
   *   answered before it stands, and it is given beside.
   */
  async updateOwnRecords(
    own: OwnRecords,
    objectApiName: string,
    records: Record<string, unknown>[],
    batchSize: number,
    left?: Pick<WhereLeft, 'asLeft' | 'matched' | 'heldThen'>,
    options?: UpdateOptions,
  ): Promise<{ answers: OwnRecordUpdated[]; stopped?: WriteCancelledError }> {
    let stopped: WriteCancelledError | undefined;
    const answers = await own.update(
      objectApiName,
      records,
      async (rows, condition) => {
        try {
          return await this.executeOperation(
            objectApiName,
            'update',
            rows,
            batchSize,
            undefined,
            undefined,
            condition || options ? { ...options, ...(condition ? { condition } : {}) } : undefined,
          );
        } catch (err: unknown) {
          if (!(err instanceof WriteCancelledError)) throw err;
          stopped = err;
          return err.written;
        }
      },
      left,
    );
    return { answers, ...(stopped ? { stopped } : {}) };
  }

  /**
   * What {@link sync} does, reported record by record: one outcome per record,
   * in the order the records were given, and the notes the result carries.
   * Real-time replication reads it to say which change reached the target.
   *
   * What each record sends, and the records held back before the write, are
   * `prepareSyncRows`': the fields the target takes, without those the kind of
   * account leaves out; the record type mapped to the target's, a row whose
   * type cannot go held back; given the run, a lookup at a record it wrote
   * naming the copy, a row whose lookup names a record it refused held back.
   * Given the run, what the write wrote and refused is added to it, for the
   * objects written after.
   *
   * `lookupsLeftOut` says the rows written without lookups they held, apart
   * from the notes: they were written, and a note listed among the refusals
   * read as one. So does `writtenWithoutFields` of the rows written again
   * without the fields the target refused them on.
   *
   * @param leaves - The fields a record leaves to the target, as
   *   {@link WriterCalls.leaves}, for a write without a run: Real-time's.
   */
  async write(
    config: SyncObjectConfig,
    sourceRecords: Record<string, unknown>[],
    run?: SyncWriteRun,
    leaves: LeavesToTarget | undefined = run?.leaves,
  ): Promise<WriteAnswer> {
    // What the target will take. An object it has not, or whose records the
    // user it writes as may not create or edit, or that it would not
    // describe, has every record refused here, nothing sent: a describe that
    // failed was read as "could not say", and every row went as it was read,
    // every field of it, for the target to refuse one by one.
    let target: TargetWriteFields | null = null;
    if (this.deps.describeTargetFields) {
      const keyed = syncMatchKeyOf(config);
      const access = await targetAccessOf(
        this.deps.describeTargetFields,
        config.objectApiName,
        config.operation,
        config.externalIdField,
        keyed ? { fields: keyed, excluded: config.excludedFields } : undefined,
      );
      if ('refused' in access) {
        const refused = sourceRecords.map((): OperationOutcome => ({
          success: false,
          errors: [access.refused.message],
        }));
        if (run) noteInRun(config, refused, run);
        return { outcomes: refused, notes: [], currencies: [], lookupsLeftOut: [] };
      }
      // A delete's alone may name no field to set: it sends ids.
      if ('target' in access && access.target.creatable.size > 0) target = access.target;
    }

    // An object matched on fields: its key's fields as the target names them,
    // from the describe the access was told from. Without that describe, or a
    // run that reads the target for it, no record can be found by the key:
    // every record is refused here, nothing sent, as an object the target
    // takes none of. Sent as they were, every one of them would be created.
    const keyNames = syncMatchKeyOf(config);
    let key: readonly MatchKeyField[] | undefined;
    if (keyNames) {
      const fields = target ? matchKeyFieldsOf(target, keyNames, config.excludedFields) : undefined;
      if (!fields || 'cause' in fields || !run?.matchKeys) {
        return refusedWhole(
          config,
          sourceRecords,
          run,
          fields && 'cause' in fields
            ? targetRefusalMessage(
                config.objectApiName,
                'notAMatchKey',
                `${fields.field} (${fields.cause})`,
              )
            : matchKeyNotReadMessage(config.objectApiName, keyNames),
        );
      }
      key = fields.fields;
    }

    const prepared = prepareSyncRows({ config, records: sourceRecords, target, run });
    // Its key's fields are never left out of a row sent again: without them
    // it is a record the run never found, and goes in a second time.
    const settled = key
      ? prepared.settled.map((kept) => new Set([...kept, ...key.map((field) => field.name)]))
      : prepared.settled;
    // What the target's automation could reach — its email and phone fields —
    // made unreachable before anything is sent, the key the write matches on
    // left as read: see `syncContactPoints`. The neutralizer counts them, and
    // the run's result says it once. A write on its own, Real-time's,
    // neutralizes with the one it was given.
    const contactPoints = run ? run.contactPoints : this.deps.contactPoints;
    const matchedOn = key ? key.map((field) => field.name) : config.externalIdField;
    if (contactPoints && target?.fields) {
      neutralizeSyncRows(
        contactPoints,
        config.objectApiName,
        target.fields,
        prepared.payloads,
        matchedOn,
      );
    }
    // A value the target's list holds in another case goes as it spells it.
    if (target?.listedValues) {
      const matched = matchedOn === undefined ? [] : [matchedOn].flat();
      spellAsListed(prepared.payloads, target.listedValues, matched);
    }
    const ownerLeftOut = leaveOutRefusedOwners(prepared.payloads, settled, run);
    /**
     * What the limits of the target's automation cost the write's calls so
     * far, as its writer counted them over the run: read as the write ends,
     * however it ends, and said once with its notes.
     */
    const limitCost = (): string[] => [
      ...(this.deps.limitNotes?.(config.objectApiName, operationsSentBy(config.operation)) ?? []),
    ];
    const heldAt = new Map(prepared.held.map(({ index, reason }) => [index, reason]));
    const contactPointOf =
      contactPoints && target?.fields ? unreachableFieldsOf(target.fields) : undefined;
    /** The record handed over at `index`, from what the source holds to what was sent. */
    const rowAt = (index: number, sent: Record<string, unknown>): RuledSyncRow => ({
      sent,
      made: applyMappingsAndAddOns(
        sourceRecords[index],
        config.fieldMappings,
        config.addOnFields,
        null,
        null,
      ),
      source: run?.sources[index] ?? {},
      mappings: run?.mappings ?? config.fieldMappings,
      contactPoint: (field) => contactPointOf?.(field) !== undefined,
    });
    const placeOf = new Map(prepared.sentAt.map((index, place) => [index, place]));
    /** What the record at `index` was answered, linked to the record it names only on a value of its own. */
    const linkable = (index: number, outcome: OperationOutcome): OperationOutcome => {
      const place = placeOf.get(index);
      if (!run || place === undefined || outcome.success || !outcome.existingId) return outcome;
      return uniqueRowLink(rowAt(index, prepared.payloads[place]), outcome, run.ownFields);
    };
    /**
     * One outcome per record handed over, in their order: the held ones'
     * own, the others' as the write answered them. A write a cancel stopped
     * answers the records it sent before it: the outcomes stop at the first
     * record it did not reach.
     */
    const aligned = (sent: readonly OperationOutcome[]): OperationOutcome[] => {
      const out: OperationOutcome[] = [];
      let next = 0;
      for (let index = 0; index < sourceRecords.length; index++) {
        const reason = heldAt.get(index);
        if (reason !== undefined) {
          out.push({ success: false, errors: [reason], heldBack: true });
          continue;
        }
        if (next >= sent.length) break;
        out.push(linkable(index, sent[next++]));
      }
      return out;
    };

    // Of an object matched on fields, the record of the target each row's key
    // finds, read as the rows are written: a row found goes as an update of
    // that record, by its id, without the fields the user may set only as a
    // record is created; one found by none is created by an upsert, refused by
    // an update; one whose key is empty, held by two records of the target or
    // by another row, is refused. Refused, a row is never sent.
    const keyRefused = new Map<Record<string, unknown>, OperationOutcome>();
    /** The rows that go, or went again, without the fields taken only as a record is created. */
    const withoutCreateOnly = new Map<number, Record<string, unknown>>();
    let matchKey: WriteAnswer['matchKey'];
    if (key && target && run?.matchKeys) {
      let resolution;
      try {
        resolution = await run.matchKeys({
          objectApiName: config.objectApiName,
          fields: key,
          rows: prepared.payloads,
          ...(config.operation === 'upsert'
            ? { creates: { settled: prepared.settled, target } }
            : {}),
        });
      } catch (err: unknown) {
        if (err instanceof MatchKeyReadCancelled) {
          throw new WriteCancelledError(config.objectApiName, aligned([]), prepared.notes, []);
        }
        // The org refused the read — a field it cannot filter, a read too
        // long on an object too large —: nothing of the object is sent, the
        // objects written before it stay as written.
        return refusedWhole(
          config,
          sourceRecords,
          run,
          matchKeyRefusedReadMessage(config.objectApiName, key, err, target.externalIds),
        );
      }
      const createOnly = createOnlyFieldsOf(target);
      resolution.rows.forEach((found, k) => {
        const payload = prepared.payloads[k];
        if ('found' in found) {
          payload['Id'] = found.found;
          withoutCreateOnly.set(k, { ...payload });
          for (const field of createOnly) delete payload[field];
        } else if ('refused' in found) {
          keyRefused.set(payload, { success: false, errors: [found.message] });
        } else if (config.operation === 'update') {
          keyRefused.set(payload, {
            success: false,
            errors: [matchKeyNotFoundMessage(config.objectApiName, key)],
          });
        } else {
          const id = run.sources[prepared.sentAt[k]]?.['Id'];
          if (typeof id === 'string') Object.assign(payload, run.textsIfCreated?.get(id));
        }
      });
      prepared.notes.push(...parentsNotAskedNotes(key, resolution));
      matchKey = {
        outcome: { fields: key.map((f) => f.name), ...resolution.counts, keptAsRead: [] },
        requests: resolution.requests,
      };
    }

    // The lookups at records the target does not hold, asked of it before the
    // first row goes. A write that cannot ask goes without those the target
    // would take whatever they name.
    const asks = run?.lookupsNotHeld ?? this.deps.lookupsNotHeld ?? lookupsNotHeld;
    const leftBefore = leaveOutLookupsNotHeld(
      prepared.payloads,
      await asks({
        objectApiName: config.objectApiName,
        writes: prepared.payloads.flatMap((payload, at) => (keyRefused.has(payload) ? [] : [at])),
        payloads: prepared.payloads,
        settled,
        target,
      }),
    );

    let outcomes: OperationOutcome[];
    // The rows to send in calls of their own first: the standard prices,
    // which the custom ones sent in the same call were refused for want of.
    const first = prepared.sentAt.filter((index) => index < (run?.standardFirst ?? 0)).length;
    /**
     * The calls of a write of payloads, `places` the place of each among
     * `prepared.payloads`, told to the run as each answers, by the place of
     * each row among the records handed over (`SyncWriteRun.answered`);
     * nothing for a write on its own. `creates` marks the rows of a key's
     * upsert that a call created, as `sendKeyed` marks them once it returns.
     *
     * A row that waits for a lookup set once the calls are through — at a row
     * of the same write (`deferred`), set by its second pass, or at an object
     * a cycle writes after it (`deferredAcross`), set by the run's pass of
     * the cycle — is not told: its record is the run's once it holds that
     * lookup, and the write's answer says it, or the run once its pass has
     * run — or as the run stops or fails short of it, its results saying the
     * lookup unset. Told as its call answered, a run killed before the
     * second pass left accounts paired without their parent account, and the
     * next run left them so, saying `success`.
     */
    const waiting = new Map<number, string[]>();
    for (const { index, field } of [...prepared.deferred, ...prepared.deferredAcross]) {
      waiting.set(index, [...(waiting.get(index) ?? []), field]);
    }
    /**
     * What those lookups hold in the records the write goes over: read as each
     * call of an upsert answers, and right before an update, which names them.
     */
    const heldThen =
      run?.own && waiting.size > 0 && config.operation !== 'insert'
        ? new HeldThen(run.own.org, config.objectApiName)
        : undefined;
    /** Of the row handed over at `index`, the lookups to read in the record it wrote over; none of one created. */
    const leftForLater = (
      index: number,
      { success, id, created }: Pick<OperationOutcome, 'success' | 'id' | 'created'>,
    ): LookupLeft[] =>
      success && id && created !== true
        ? (waiting.get(index) ?? []).map((field) => ({ id, field }))
        : [];
    const toldOf = (places: readonly number[], creates: boolean): WriterCalls | undefined => {
      const answered = run?.answered;
      if (!answered && !heldThen) return undefined;
      return callsAtPlaces(
        places.map((at) => prepared.sentAt[at]),
        (at, told) => {
          if (!creates) heldThen?.note(at.flatMap((index, k) => leftForLater(index, told[k])));
          if (!answered) return;
          const kept = at.flatMap((place, k) => (waiting.has(place) ? [] : [k]));
          if (kept.length === 0) return;
          answered(
            kept.map((k) => at[k]),
            kept.map((k) => {
              const outcome = linkable(at[k], told[k]);
              return creates ? { ...outcome, created: true } : outcome;
            }),
          );
        },
      );
    };
    const described = target?.fields
      ? {
          described: new Set(target.fields.map(({ name }) => name.toLowerCase())),
          lookups: lookupsAmong(target.fields),
        }
      : undefined;
    /** A row the target refused, sent as `sent`, `place` its own among `prepared.payloads`. */
    const refusedRow = (place: number, sent: Record<string, unknown>): RuledSyncRow => ({
      ...rowAt(prepared.sentAt[place], sent),
      ...described,
    });
    /**
     * The calls of a write of `payloads`, told to the run ({@link toldOf}). A
     * row the target refuses is linked to the record the refusal names when
     * that one is its own (`rowLinksOf`). An insert alone sends again on its
     * own a row a duplicate rule refused, which names that record: a row an
     * upsert's key finds no record for is, by that key, another record than
     * the one the rule matched.
     */
    const callsOf = (
      payloads: readonly Record<string, unknown>[],
      places: readonly number[],
      creates = false,
    ): WriterCalls | undefined => {
      const told = toldOf(places, creates);
      const untold = { sending: () => undefined, answered: () => undefined };
      if (!run) return leaves ? { ...untold, leaves } : told;
      const { linksTaken, ...ruled } = rowLinksOf(config.objectApiName, (at) =>
        refusedRow(places[at], payloads[at]),
      );
      return {
        ...(told ?? untold),
        linksTaken,
        ...(leaves ? { leaves } : {}),
        ...(config.operation === 'insert' ? ruled : {}),
      };
    };
    const send = async (
      payloads: Record<string, unknown>[],
      places: readonly number[],
    ): Promise<OperationOutcome[]> => {
      heldThen?.note(
        payloads.flatMap(({ Id: id }, k) =>
          typeof id === 'string'
            ? leftForLater(prepared.sentAt[places[k]], { success: true, id })
            : [],
        ),
      );
      await heldThen?.read();
      return key
        ? this.sendKeyed(config, payloads, keyRefused, places, callsOf)
        : this.executeOperation(
            config.objectApiName,
            config.operation,
            payloads,
            config.batchSize,
            config.externalIdField,
            callsOf(payloads, places),
          );
    };
    // The prices that use the standard one go at the amount the target holds
    // it at, asked as they are about to go: the standard prices of the run
    // are in by then, sent in calls of their own.
    const atStandard = new Set<object>();
    const priceFields = target?.fields && new Set(target.fields.map(({ name }) => name));
    const idsOf = pricesUpdatedBy(config, target, this.deps.refusalReads?.records);
    const sendPriced: typeof send = async (payloads, places) => {
      const { taken, unread } = await this.standardAmounts.take(
        config.objectApiName,
        payloads.filter((payload) => !keyRefused.has(payload)),
        { ...(priceFields ? { fields: priceFields } : {}), idsOf },
      );
      for (const price of taken) atStandard.add(price);
      prepared.notes.push(...standardAmountsUnreadNotes(unread));
      return send(payloads, places);
    };
    const asRead = new Set(
      key ? key.map((field) => field.name) : config.externalIdField ? [config.externalIdField] : [],
    );
    /** Send again the rows refused, by `sending`, each without what the target refused it for. */
    const sendAgain = (
      sending: typeof send,
      rows: Record<string, unknown>[],
      answers: OperationOutcome[],
      keep: readonly ReadonlySet<string>[],
      left: ReadonlyMap<number, LookupsLeftBefore>,
    ): ReturnType<DataSync['retryRefused']> =>
      this.retryRefused(
        config,
        sending,
        rows,
        answers,
        target?.references ?? null,
        keep,
        // The fields the rows went in unreachable, which a validation rule of
        // the target that refuses their form has sent again in another form.
        contactPoints && target?.fields
          ? {
              neutralizer: contactPoints,
              fieldOf: unreachableFieldsOf(
                target.fields.filter((field) => !asRead.has(field.name)),
                {},
                config.operation === 'insert' && !key,
              ),
            }
          : undefined,
        config.operation === 'upsert' && target ? createOnlyFieldsOf(target) : undefined,
        left,
        target ? listedFieldsOf(target) : undefined,
      );
    const everyPlace = prepared.payloads.map((_, at) => at);
    try {
      // Every record held back: nothing is sent.
      outcomes =
        prepared.payloads.length === 0 && sourceRecords.length > 0
          ? []
          : first > 0 && first < prepared.payloads.length
            ? await sendInTurn(
                config.objectApiName,
                sendPriced,
                prepared.payloads.slice(0, first),
                prepared.payloads.slice(first),
              )
            : await sendPriced(prepared.payloads, everyPlace);
    } catch (err: unknown) {
      if (!(err instanceof WriteCancelledError)) throw err;
      // The cancel stopped the write before one of its batches: the records
      // sent before it are written, and what was held back is said with them,
      // and the lookups they were to be given once written.
      const owners = ownersLeftOutOf(ownerLeftOut, err.written);
      const without = lookupsLeftBeforeOf(leftBefore, err.written);
      // Of those sent, the refused were to go again once every row had gone.
      const refusedAt = err.written.flatMap(({ success }, at) => (success ? [] : [at]));
      const { outcomes: left } = await sendAgain(
        () => Promise.reject(new WriteCancelledError(config.objectApiName)),
        refusedAt.map((at) => prepared.payloads[at]),
        refusedAt.map((at) => err.written[at]),
        refusedAt.map((at) => settled[at]),
        new Map(
          refusedAt.flatMap((at, place) => {
            const before = leftBefore.get(at);
            return before ? [[place, before] as const] : [];
          }),
        ),
      );
      let next = 0;
      const sent = aligned(
        err.written.map((outcome) => (outcome.success ? outcome : left[next++])),
      );
      if (contactPoints) {
        countSyncRowsWritten(contactPoints, config.objectApiName, prepared.payloads, err.written);
      }
      noteCreatedWithoutRecordType(config, prepared.withoutRecordType, sent, target, run);
      const waited = pendingOf(
        [...prepared.deferred, ...prepared.deferredAcross],
        sent,
        config.operation,
      );
      throw new WriteCancelledError(
        config.objectApiName,
        sent,
        [...prepared.notes, ...err.notes, ...limitCost()],
        [
          ...(owners ? [owners] : []),
          ...(without ? [without] : []),
          ...err.lookupsLeftOut,
          ...notReachedOf(waited),
        ],
        err.writtenWithoutFields,
        waited,
        sourceRecords.length - sent.length,
      );
    }

    const retried = await sendAgain(send, prepared.payloads, outcomes, settled, leftBefore);
    if (run) for (const owner of retried.ownersRefused) run.links.noteOwnerRefused(owner);
    for (const place of retried.withoutCreateOnly) {
      withoutCreateOnly.set(place, prepared.payloads[place]);
    }

    const all = aligned(retried.outcomes);
    // What it created without a record type, kept for the run to read back
    // what the target gave them once its writes are through, however it ends.
    noteCreatedWithoutRecordType(config, prepared.withoutRecordType, all, target, run);
    const owners = ownersLeftOutOf(ownerLeftOut, retried.outcomes);
    const notes = [...prepared.notes, ...retried.notes];
    const lookupsLeftOut = [...(owners ? [owners] : []), ...retried.lookupsLeftOut];
    const { writtenWithoutFields } = retried;
    // Of a writer that told no call, the records written over are read now.
    heldThen?.note(all.flatMap((outcome, index) => leftForLater(index, outcome)));
    await heldThen?.read();
    /** The lookups `deferred` left out of the rows written, with what those of records written over held. */
    const pendingIn = (deferred: readonly DeferredLookup[]): PendingLookup[] =>
      pendingOf(deferred, all, config.operation).map((lookup) =>
        lookup.matched ? { ...lookup, held: heldThen?.of(lookup.id, lookup.field) } : lookup,
      );
    /** The lookups at an object written after this one, of the rows written. */
    const across = pendingIn(prepared.deferredAcross);
    /** The records the second pass left without some of their lookups, and which. */
    let unset = 0;
    let owed: PendingLookup[] = [];
    // Every record has been sent once, and keeps its refusal unless it was
    // tried again before the cancel: the run is told all of it, what was
    // dropped to write it, and that it was cancelled.
    if (retried.cancelled) {
      const waited = [...pendingOf(prepared.deferred, all, config.operation), ...across];
      throw new WriteCancelledError(
        config.objectApiName,
        all,
        [...notes, ...limitCost()],
        [...lookupsLeftOut, ...notReachedOf(waited)],
        writtenWithoutFields,
        waited,
      );
    }
    if (run) {
      noteInRun(config, all, run);
      noteContactsSentWith(config, prepared.payloads, retried.outcomes, run.links);
      retried.outcomes.forEach(({ success, id }, at) => {
        if (!success || !id) return;
        run.links.prices.noteWritten(config.objectApiName, id, prepared.payloads[at]);
      });
      if (target?.personAccounts) {
        noteAccountsWritten(config, prepared.payloads, retried.outcomes, run.links);
      }
      // The lookups at rows of this write, now that those rows have copies.
      const within = await this.setLookups(
        config,
        pendingIn(prepared.deferred),
        run.links,
        false,
        run.own ? { own: run.own } : undefined,
      );
      lookupsLeftOut.push(...within.leftOut);
      unset = within.unset;
      owed = within.unsetLookups ?? [];
      if (within.cancelled) {
        throw new WriteCancelledError(
          config.objectApiName,
          all,
          [...notes, ...limitCost()],
          [...lookupsLeftOut, ...notReachedOf(across)],
          writtenWithoutFields,
          [...(within.unsetLookups ?? []), ...across],
        );
      }
    }
    // Which of the records updated keep a value of the target's own in a field
    // it takes only as a record is created: an update by id goes without them
    // whole, as a row a key found does, and one refused for them went again.
    const copyOf = (id: string): string | undefined => run?.links.targetOf(id);
    const kept =
      run?.targetReads && target
        ? await createOnlyKeptOf({
            config,
            target,
            rows: retried.outcomes.flatMap((outcome, place) => {
              const payload =
                config.operation === 'update' && !key
                  ? prepared.payloads[place]
                  : withoutCreateOnly.get(place);
              if (!outcome.success || outcome.id === undefined || !payload) return [];
              const record = sourceRecords[prepared.sentAt[place]];
              return [{ key: outcome.id, record, payload, settled: settled[place] }];
            }),
            copyOf,
            reads: run.targetReads,
          })
        : undefined;
    // Of the order lines without their list price, those it created: one an
    // upsert found keeps the list price it had.
    const unlisted = prepared.listPricesLeftOut.filter((place) => {
      const { success, created } = retried.outcomes[place] ?? {};
      return success === true && (config.operation === 'insert' || created === true);
    }).length;
    const priced = prepared.payloads.filter(
      (payload, place) => atStandard.has(payload) && retried.outcomes[place]?.success === true,
    ).length;
    return {
      outcomes: all,
      ...(kept ? { createOnlyKept: kept } : {}),
      ...(unlisted > 0 ? { listPricesLeftOut: unlisted } : {}),
      ...(priced > 0 ? { pricesAtStandard: priced } : {}),
      notes: [...notes, ...limitCost()],
      currencies: prepared.currencies,
      lookupsLeftOut,
      ...(writtenWithoutFields ? { writtenWithoutFields } : {}),
      ...(across.length > 0 ? { lookupsToSet: across } : {}),
      ...(unset > 0 ? { lookupsUnset: unset } : {}),
      ...(owed.length > 0 ? { lookupsOwed: owed } : {}),
      ...(matchKey ? { matchKey } : {}),
    };
  }

  /**
   * Send the rows of an object matched on fields, each as its key's read
   * left it: a row refused there answered with its refusal, never sent; one
   * that holds the id of the record found sent by an update; the others
   * created, an upsert's alone. The outcomes are in the rows' order, an
   * upsert's each saying whether it created its record or updated the one
   * found, as an upsert by an External ID says it.
   *
   * The updates go first: a cancel during the creates leaves every record
   * the write created among the outcomes, which stop at the first row not
   * answered, and the run's removal finds them all.
   *
   * @param places - The place of each row among the write's payloads.
   * @param callsOf - What the creates' calls are told to the run by, each
   *   row by its place, an upsert's said created as they are once this returns.
   */
  private async sendKeyed(
    config: SyncObjectConfig,
    rows: Record<string, unknown>[],
    refused: ReadonlyMap<Record<string, unknown>, OperationOutcome>,
    places: readonly number[],
    callsOf: (
      payloads: readonly Record<string, unknown>[],
      places: readonly number[],
      creates?: boolean,
    ) => WriterCalls | undefined,
  ): Promise<OperationOutcome[]> {
    const outcomes: Array<OperationOutcome | undefined> = rows.map((row) => refused.get(row));
    const updates: number[] = [];
    const creates: number[] = [];
    rows.forEach((row, at) => {
      if (outcomes[at] !== undefined) return;
      if (typeof row['Id'] === 'string' && row['Id'] !== '') updates.push(at);
      else creates.push(at);
    });
    const upsert = config.operation === 'upsert';
    const calls: Array<[readonly number[], 'update' | 'insert']> = [
      [updates, 'update'],
      [creates, 'insert'],
    ];
    for (const [positions, operation] of calls) {
      if (positions.length === 0) continue;
      const answer = (outcome: OperationOutcome, position: number): void => {
        outcomes[positions[position]] = upsert
          ? { ...outcome, created: operation === 'insert' }
          : outcome;
      };
      if (operation === 'insert' && !upsert) {
        // An update creates none: a row found by none is refused before it
        // is sent, so none reaches here; were one to, it is refused alike.
        positions.forEach((at) => {
          outcomes[at] = { success: false, errors: ['MATCH_KEY_NOT_FOUND: not written.'] };
        });
        continue;
      }
      try {
        const answered = await this.executeOperation(
          config.objectApiName,
          operation,
          positions.map((at) => rows[at]),
          config.batchSize,
          undefined,
          // An update creates nothing of the run's, and tells nothing as it goes.
          operation === 'insert'
            ? callsOf(
                positions.map((at) => rows[at]),
                positions.map((at) => places[at]),
                upsert,
              )
            : undefined,
        );
        answered.forEach(answer);
      } catch (err: unknown) {
        if (!(err instanceof WriteCancelledError)) throw err;
        err.written.forEach(answer);
        const firstUnanswered = outcomes.findIndex((outcome) => outcome === undefined);
        throw new WriteCancelledError(
          config.objectApiName,
          (firstUnanswered < 0
            ? outcomes
            : outcomes.slice(0, firstUnanswered)) as OperationOutcome[],
          err.notes,
          err.lookupsLeftOut,
          err.writtenWithoutFields,
        );
      }
    }
    return outcomes.map(
      (outcome) => outcome ?? { success: false, errors: ['Not sent.'], heldBack: true as const },
    );
  }

  /**
   * Set, by an update, the lookups left out of records already written, once
   * the records they name have their copies: the second write of an object
   * whose rows name each other (`deferred`, see `prepareSyncRows`), and the
   * pass a run makes once the objects a cycle of lookups ties together are
   * all written (`SyncWriteRun.later`).
   *
   * A lookup goes as the copy of the record it names. One whose record the
   * run set out to create and could not stays empty, said `parentRefused`.
   * One whose record the run wrote no copy of, nor refused — a record of an
   * object written after, outside what the run read of it — goes as the
   * source holds it when `asRead` is set, as the first write would have sent
   * it: between two sandboxes of one production the target holds that record
   * under the same id. The target refusing it for an id it does not have says
   * `notInTarget`; any other refusal of an update, or a call that fails,
   * `notSet` with its words; the updates a cancel kept from being sent,
   * `notReached`. The records stay written whatever this answers, and a
   * failure is said, never thrown.
   *
   * @param asRead - Whether a lookup at a record the run has no copy of goes
   *   as read: for records of another object, never those of the same write.
   */
  async setLookups(
    config: Pick<SyncObjectConfig, 'objectApiName' | 'batchSize'>,
    pending: readonly PendingLookup[],
    links: SyncRunLinks,
    asRead: boolean,
    options?: SetLookupsOptions,
  ): Promise<LookupsSet> {
    const { owed: forOwed = false, own, ...updateOptions } = options ?? {};
    const update = Object.keys(updateOptions).length > 0 ? updateOptions : undefined;
    const name = config.objectApiName;
    /** The updates naming copies, and those naming records as read, by record. */
    const copies = new Map<string, Record<string, unknown>>();
    const read = new Map<string, Record<string, unknown>>();
    const parentRefused = new Tally();
    /** The records the target held before: an empty lookup of theirs may be one somebody emptied. */
    const matched = new Set<string>();
    /** What their lookups held as the write was answered, by record and field. */
    const heldThen = new Map<string, unknown>();
    for (const { id, field, parent, matched: wasThere, held } of pending) {
      if (wasThere) matched.add(id);
      heldThen.set(`${id}|${field}`, held);
      const copy = links.targetOf(parent);
      const into =
        copy !== undefined
          ? copies
          : asRead && links.refusedObjectOf(parent) === undefined
            ? read
            : undefined;
      if (!into) {
        parentRefused.add(id, field);
        continue;
      }
      const update = into.get(id) ?? { Id: id };
      update[field] = copy ?? parent;
      into.set(id, update);
    }
    const set = new Tally();
    const notInTarget = new Tally();
    const notSet = new Tally();
    // Of an update that pays what is owed, the rows a limit of the target's
    // automation refused, apart from those one of its rules did: each has a
    // way out of its own, and the first words of a call are not every row's.
    const limited = new Tally();
    const addRefused = (row: Record<string, unknown>, words: readonly string[]): void => {
      const limit = forOwed ? words.find((text) => limitCauseOf([text]) !== undefined) : undefined;
      if (limit !== undefined) limited.addRow(row, limit);
      else notSet.addRow(row, words[0]);
    };
    /** Those of records written over that hold another, nobody knows whose. */
    const whose = new Tally();
    const notReached = new Tally();
    let cancelled = false;
    /** What the writer said of a stop of the updates. */
    const stopNotes: string[] = [];
    /** The lookups an update set, or found set by someone since, by record and field. */
    const given = new Set<string>();
    for (const sent of [[...copies.values()], [...read.values()]]) {
      if (sent.length === 0) continue;
      if (cancelled) {
        for (const row of sent) notReached.addRow(row);
        continue;
      }
      let answered: ReadonlyArray<OwnRecordUpdated | OperationOutcome>;
      const stoppedBy = (stop: WriteCancelledError): void => {
        cancelled = true;
        stopNotes.push(...stop.notes);
      };
      try {
        answered = await fillingIn(
          async () => {
            if (!own) {
              return this.executeOperation(
                name,
                'update',
                sent,
                config.batchSize,
                undefined,
                undefined,
                update,
              );
            }
            const { answers, stopped } = await this.updateOwnRecords(
              own,
              name,
              sent,
              config.batchSize,
              {
                matched: ({ Id: id }) => matched.has(String(id)),
                heldThen: ({ Id: id }, field) => heldThen.get(`${String(id)}|${field}`),
              },
              update,
            );
            if (stopped) stoppedBy(stopped);
            return answers;
          },
          (id) => !matched.has(id),
        );
      } catch (err: unknown) {
        if (!(err instanceof WriteCancelledError)) {
          const reason = err instanceof Error ? err.message : String(err);
          for (const row of sent) addRefused(row, [reason]);
          continue;
        }
        answered = err.written;
        stoppedBy(err);
      }
      sent.forEach((row, at) => {
        const outcome = answered[at];
        if (outcome === undefined) notReached.addRow(row);
        else if (outcome.success) {
          const taken = takenOf(row, outcome);
          if (taken) set.addRow(taken);
          const unsure = ('unsure' in outcome && outcome.unsure) || [];
          for (const field of unsure) whose.addRow({ Id: row.Id, [field]: null });
          // One someone set since stays: the record is owed it no more.
          for (const field of Object.keys(row)) {
            if (field !== 'Id' && !unsure.includes(field)) given.add(`${String(row.Id)}|${field}`);
          }
        } else if (
          outcome.errors.some((m) => isCrossReferenceFailure(m)) ||
          (forOwed && outcome.errors.some((m) => /^ENTITY_IS_DELETED\b/.test(m)))
        ) {
          notInTarget.addRow(row, forOwed ? outcome.errors[0] : undefined);
        } else addRefused(row, outcome.errors);
      });
    }
    const left = [parentRefused, notInTarget, limited, notSet, whose, notReached];
    return {
      ...(set.records > 0 ? { set: { records: set.records, fields: set.fields() } } : {}),
      unsetLookups: pending.filter(({ id, field }) => !given.has(`${id}|${field}`)),
      leftOut: [
        parentRefused.leftOut('parentRefused'),
        notInTarget.leftOut('notInTarget'),
        limited.leftOut('notSet'),
        notSet.leftOut('notSet'),
        whose.leftOut('whoseNotKnown'),
        notReached.leftOut('notReached'),
      ].flatMap((entry) => (entry ? [entry] : [])),
      unset: new Set(left.flatMap((tally) => [...tally.recordIds])).size,
      cancelled,
      ...(stopNotes.length > 0 ? { stopNotes } : {}),
    };
  }

  /**
   * Send again the rows the target refused for a reason a field of their own
   * carries, without that field.
   *
   * A lookup holds an id from the source org. Unless the two orgs share that
   * record — which two sandboxes taken from the same production often do, and
   * which is why this shows up on one field and not all of them — the target
   * answers `insufficient access rights on cross-reference id` and loses the
   * whole row over it. Run for real, that cost one account of sixteen its
   * entire record for one custom Contact lookup. Such a row is written again
   * without the lookups that hold an id the run has no copy of — the owner, a
   * user, a record no object of the run wrote — and the dropped fields are
   * named in the result. Never without a lookup the run settled, at a record
   * it wrote, nor its record type: run into a client sandbox, contacts sent
   * under accounts the target had refused were written without `AccountId`,
   * `OwnerId` and `RecordTypeId` to get them in, and stood alone. A row whose
   * parent was refused is held back before it is sent (`prepareSyncRows`).
   *
   * A row the target refused on fields a validation rule of its own, or a
   * restricted picklist, named goes again without those fields, as Forge's
   * batch writer and Frozen's loader send it (`refusedFields`), and the
   * result says which fields, for how many rows, and in the rule's words —
   * never without a lookup the run settled.
   *
   * A list that does not hold a value costs the row that value, not its place:
   * the target names one restricted picklist of those it refuses, so the row
   * goes again as many times as it names another. One it is then refused for
   * the want of, required of a record it creates, goes in with the first value
   * its record type takes (`requiredLists.ts`), and the result says which. That
   * one refused too, the row stays refused.
   *
   * The target names one refusal at a time: run against a target with a phone
   * rule, a contact refused for its phone went again without it, and was then
   * refused for its owner, which had passed unseen. So a row goes again once
   * for each kind of refusal, never twice for the same kind; a row refused
   * again keeps the target's last word on it.
   *
   * But a field the run made unreachable (`unreachable`) that a validation
   * rule refused goes again in its next form before the row goes without it
   * (`contactPointForms`): run into a client sandbox, a contact refused on its
   * email under `.invalid` and its fictional phone was written without both.
   * The row goes again for its fields each time one of them takes another
   * form, and once more without those every form of which was refused; what
   * it went in with is counted on the run's neutralizer, field by field. So
   * does one refused by a rule shown at the top of the page, on the fields
   * its formula reads (`goesAgainWith`).
   *
   * A row of an upsert whose key found a record the target holds is refused
   * for the fields it takes only as a record is created (`createOnly`) — a
   * line's opportunity and price —, whatever their value. It goes again
   * without them, the record keeping its own: refused, every run after the
   * first failed on each record it had created.
   *
   * A cancel that stops a write sent again is answered, not thrown:
   * `cancelled` says so, and the outcomes and notes are those of every record
   * the writes sent — each row the stop left, that would have gone again, said
   * so (`notSentAgain`), the target asked for what tells and sent nothing. So
   * is any other error of such a write: it only ever sent again rows already
   * refused, so it leaves them refused, and the rows written stay written,
   * notes and all. Thrown on, the error reported the object as one failure
   * whole, and nothing said what the first write had put in the org.
   *
   * `ownersRefused` names the owners of the source the target refused, on
   * `OwnerId`, for an id it does not have: a row refused for a lookup and
   * written once sent again without its owner alone, or whose refusal named
   * `OwnerId`. A row written again without several lookups names none of them.
   *
   * `lookupsLeftOut` says the rows written once sent again without lookups,
   * and which, apart from the notes: they were written. So are the rows that
   * went without theirs from the start (`leftBefore`): refused for another,
   * they go again without the rest.
   *
   * `withoutCreateOnly` gives the places of the rows written once sent again
   * without the fields the target takes only as a record is created, for the
   * write to say which of them the target holds another value of.
   */
  private async retryRefused(
    config: SyncObjectConfig,
    send: (
      rows: Record<string, unknown>[],
      places: readonly number[],
    ) => Promise<OperationOutcome[]>,
    records: Record<string, unknown>[],
    outcomes: OperationOutcome[],
    references: ReadonlySet<string> | null,
    settled: readonly ReadonlySet<string>[],
    unreachable?: {
      neutralizer: ContactPointNeutralizer;
      fieldOf: (field: string) => UnreachableField | undefined;
    },
    createOnly: ReadonlySet<string> = new Set(),
    leftBefore: ReadonlyMap<number, LookupsLeftBefore> = new Map(),
    listed: readonly ListedField[] = [],
  ): Promise<{
    outcomes: OperationOutcome[];
    notes: string[];
    writtenWithoutFields?: SyncWrittenWithoutFields;
    cancelled: boolean;
    ownersRefused: string[];
    lookupsLeftOut: SyncLookupsLeftOut[];
    withoutCreateOnly: number[];
  }> {
    const key = addressedBy(config) ?? undefined;
    const merged = [...outcomes];
    /** Each row as it was last sent. */
    const current = [...records];
    /** Per row, the kinds of refusal it was sent again for. */
    const tried = records.map(() => new Set<'lookup' | 'fields' | 'createOnly' | 'given'>());
    /** Per row, the lookups and the named fields it went without. */
    const lookupsLeft = records.map((_, index) => [...(leftBefore.get(index)?.fields ?? [])]);
    const fieldsLeft = records.map(() => [] as FieldToLeaveOut[]);
    /** Per row, the other forms of its unreachable fields sent. */
    const formsTried = records.map((): FormsTried => new Map());
    /** Per row, the fields the run did not make unreachable each write sent again went without. */
    const othersLeft = records.map((): FieldToLeaveOut[][] => []);
    /** Per row left failed, what its refusal's words say of what was tried. */
    const byItsWords = records.map((): string | undefined => undefined);
    const isOther = ({ field }: FieldToLeaveOut): boolean => !unreachable?.fieldOf(field);
    const keptOf = (index: number): ReadonlySet<string> => settled[index] ?? new Set<string>();
    /** A refused row as what it goes again with is decided on; nothing for a run that keeps contact points. */
    const asRefused = (outcome: OperationOutcome, index: number): RefusedRow | undefined =>
      unreachable && {
        objectApiName: config.objectApiName,
        details: outcome.errorDetails,
        payload: current[index],
        fieldOf: unreachable.fieldOf,
        keep: (field) => field === key || keptOf(index).has(field),
        ...(key === undefined ? {} : { matchedBy: key }),
      };
    const notes: string[] = [];
    let cancelledAt: WriteCancelledError | undefined;
    /** The rows a stop left before they were sent again. */
    const notSentAgain = new Set<number>();

    /** The owners a refusal named `OwnerId` for, as the rows were first sent. */
    const ownersNamed = new Set<string>();
    // A pass for the fields taken only as a record is created, a lookup's, one
    // for each other form of a field the run made unreachable and one without
    // it, and one for each other value the target refuses in turn. Once
    // stopped, one more look says which of the rows it did send again would
    // have gone once more. Nothing is sent then, but the target is still asked
    // for what tells: the rules that refused those rows, the values it holds,
    // what its lists take. With a rule unread, a row it refuses for good was
    // said to be one the target may hold already.
    for (;;) {
      const forAList = (outcome: OperationOutcome, index: number): RefusedForAList => ({
        details: outcome.errorDetails,
        payload: current[index],
        left: fieldsLeft[index],
      });
      await this.rules.load(
        merged.flatMap((outcome, index) =>
          outcome.success ? [] : (asRefused(outcome, index) ?? []),
        ),
      );
      await this.lists.load(config.objectApiName, merged.map(forAList), listed);
      const failedAt: number[] = [];
      const again: Record<string, unknown>[] = [];
      /** For each row sent again, why: the fields a refusal named, or which of the other two kinds. */
      const why: SentAgainFor[] = [];
      /** By place, the values given a row in place of those its lists refused. */
      const givenAt = new Map<number, readonly LeftOut[]>();
      merged.forEach((outcome, index) => {
        if (outcome.success || notSentAgain.has(index)) return;
        const record = current[index];
        if (
          !tried[index].has('createOnly') &&
          outcome.errors.some((m) => m.includes(NOT_WRITABLE_CODE)) &&
          Object.keys(record).some((field) => createOnly.has(field) && field !== key)
        ) {
          failedAt.push(index);
          again.push(
            Object.fromEntries(
              Object.entries(record).filter(([f]) => f === key || !createOnly.has(f)),
            ),
          );
          why.push('createOnly');
          return;
        }
        const kept = keptOf(index);
        if (outcome.errors.some((m) => isCrossReferenceFailure(m))) {
          const owner = records[index]?.[OWNER_FIELD];
          if (
            typeof owner === 'string' &&
            !kept.has(OWNER_FIELD) &&
            (outcome.errorDetails ?? []).some(
              (detail) =>
                isCrossReferenceFailure(detail.statusCode) && detail.fields.includes(OWNER_FIELD),
            )
          ) {
            ownersNamed.add(owner);
          }
          if (tried[index].has('lookup') || !references || references.size === 0) return;
          const stripped: Record<string, unknown> = {};
          let leftOut = false;
          for (const field of Object.keys(record)) {
            if (
              references.has(field) &&
              !kept.has(field) &&
              record[field] !== null &&
              record[field] !== undefined
            ) {
              leftOut = true;
              continue;
            }
            stripped[field] = record[field];
          }
          if (!leftOut) return;
          failedAt.push(index);
          again.push(stripped);
          why.push('lookup');
          return;
        }
        const given = this.lists.inTheirPlace(
          config.objectApiName,
          forAList(outcome, index),
          (field) => records[index][field],
        );
        if (given) {
          failedAt.push(index);
          again.push({ ...record, ...givenIn(given) });
          givenAt.set(index, given);
          why.push('given');
          return;
        }
        const named = (
          details: readonly SaveErrorDetail[] | undefined,
        ): FieldToLeaveOut[] | undefined => {
          const fields = refusedFields(details, record, key);
          return fields?.some(({ field }) => kept.has(field)) ? undefined : fields;
        };
        const refused = asRefused(outcome, index);
        const tries = { tried: formsTried[index], rules: this.rules };
        const leftOut = refused ? undefined : named(outcome.errorDetails);
        const step = refused
          ? goesAgainWith(refused, { named, ...tries })
          : leftOut && { forms: {}, leftOut };
        byItsWords[index] = refused && !step ? readByItsWordsNote(refused, tries) : undefined;
        if (!step) return;
        // The first of its list, given in place of a value refused, is refused too.
        if (step.leftOut.some(({ field }) => isGiven(fieldsLeft[index], field))) return;
        // Each kind of refusal the target names in its turn has its own count,
        // for the fields the run did not make unreachable; those it did go as
        // long as one has a form left.
        if (kindSpent(step.leftOut.filter(isOther), othersLeft[index])) return;
        const leave = new Set(step.leftOut.map(({ field }) => field));
        failedAt.push(index);
        again.push({
          ...Object.fromEntries(Object.entries(record).filter(([f]) => !leave.has(f))),
          ...step.forms,
        });
        why.push(step.leftOut);
      });
      if (cancelledAt) {
        for (const at of failedAt) notSentAgain.add(at);
        break;
      }
      if (failedAt.length === 0) break;

      let second: OperationOutcome[];
      try {
        second = await send(again, failedAt);
      } catch (err: unknown) {
        if (!(err instanceof WriteCancelledError)) {
          notes.push(...couldNotSendAgain(failedAt, current, again, why, err));
          break;
        }
        // The cancel stopped the write before one of its batches — its first,
        // when the cancel came during the write before. It names only the
        // rows sent again: passed on as it was, the run would have counted
        // those alone, and none of the records written before.
        second = err.written;
        cancelledAt = err;
        for (const at of failedAt.slice(second.length)) notSentAgain.add(at);
      }
      second.forEach((outcome, position) => {
        const at = failedAt[position];
        const fields = why[position];
        tried[at].add(typeof fields === 'string' ? fields : 'fields');
        if (fields === 'lookup') {
          lookupsLeft[at].push(
            ...Object.keys(current[at]).filter((field) => !(field in again[position])),
          );
        } else if (fields === 'given') {
          fieldsLeft[at] = asLastLeft([...fieldsLeft[at], ...(givenAt.get(at) ?? [])]);
        } else if (fields !== 'createOnly') {
          fieldsLeft[at].push(...fields);
          othersLeft[at].push(fields.filter(isOther));
        }
        current[at] = again[position];
        merged[at] = outcome;
      });
      // One the write said nothing of would go again for the same refusal.
      if (!cancelledAt && second.length < failedAt.length) break;
    }

    // Said of the rows written once sent again, beside the outcomes: a
    // successful write has no error list anybody reads, so the note has to
    // reach the result on its own or the dropped field is never mentioned.
    const dropped = new Set<string>();
    let recoveredLookups = 0;
    let withoutFields: WrittenWithoutFields | undefined;
    const ownersRefused = new Set(ownersNamed);
    merged.forEach((outcome, index) => {
      if (!outcome.success) {
        if (notSentAgain.has(index)) {
          merged[index] = { ...outcome, notSentAgain: true };
          return;
        }
        const note = byItsWords[index];
        if (note !== undefined) {
          merged[index] = { ...outcome, errors: saidAfter(outcome.errors, note) };
        }
        return;
      }
      unreachable?.neutralizer.wrote(config.objectApiName, records[index], {
        sent: current[index],
        refused: tried[index].has('fields')
          ? formsOutcome(formsTried[index], fieldsLeft[index], unreachable.fieldOf)
          : [],
      });
      if (tried[index].size === 0 && lookupsLeft[index].length === 0) return;
      if (lookupsLeft[index].length > 0) {
        recoveredLookups++;
        for (const field of lookupsLeft[index]) dropped.add(field);
        const lost = leftBefore.get(index)?.ownerNotHeld;
        if (lost !== undefined) ownersRefused.add(lost);
        // Written once its owner alone was left out: the owner was what the
        // target refused.
        const owner = records[index]?.[OWNER_FIELD];
        if (
          typeof owner === 'string' &&
          lookupsLeft[index].length === 1 &&
          lookupsLeft[index][0] === OWNER_FIELD
        ) {
          ownersRefused.add(owner);
        }
      }
      if (fieldsLeft[index].length > 0) {
        withoutFields = addWrittenWithoutFields(withoutFields, {
          rows: 1,
          fields: fieldsLeft[index].map((field) => ({ ...field, rows: 1 })),
        });
      }
      const leftOut = [
        ...fieldsLeft[index].map(({ field, reason, replacedWith, firstOf }) => ({
          field,
          reason:
            replacedWith === undefined
              ? reason
              : `${reason} (written with "${replacedWith}", ${theFirstValue(firstOf)})`,
        })),
        ...lookupsLeft[index].map((field) => ({ field })),
      ];
      if (leftOut.length > 0) merged[index] = { ...outcome, leftOut };
    });
    return {
      outcomes: merged,
      notes: [...notes, ...(cancelledAt?.notes ?? [])],
      ...(withoutFields ? { writtenWithoutFields: withoutFields } : {}),
      cancelled: cancelledAt !== undefined,
      ownersRefused: [...ownersRefused],
      withoutCreateOnly: merged.flatMap((outcome, index) =>
        outcome.success && tried[index].has('createOnly') ? [index] : [],
      ),
      lookupsLeftOut: [
        ...(recoveredLookups > 0
          ? [
              {
                records: recoveredLookups,
                fields: [...dropped].sort(),
                reason: 'notInTarget' as const,
              },
            ]
          : []),
        ...(cancelledAt?.lookupsLeftOut ?? []),
      ],
    };
  }

  private async executeOperation(
    objectName: string,
    operation: SyncOperation,
    records: Record<string, unknown>[],
    batchSize: number,
    externalIdField?: string,
    calls?: WriterCalls,
    options?: UpdateOptions,
  ): Promise<OperationOutcome[]> {
    // Re-verify CRUD/FLS permissions immediately before DML execution
    if (this.deps.crudFlsGuard) {
      const fieldNames = records.length > 0 ? Object.keys(records[0]) : [];
      const check = await this.deps.crudFlsGuard.checkCrudAndFls(
        objectName,
        operation as CrudOperation,
        fieldNames,
      );
      if (!check.allowed) {
        throw new Error(`CRUD/FLS check failed for ${operation} on ${objectName}: ${check.reason}`);
      }
    }

    switch (operation) {
      case 'insert':
        return calls
          ? this.deps.insert(objectName, records, batchSize, calls)
          : this.deps.insert(objectName, records, batchSize);
      case 'update': {
        // An update tells its caller nothing as it goes, but what it leaves to the target is its own.
        const how = calls?.leaves ? { ...options, leaves: calls.leaves } : options;
        return how
          ? this.deps.update(objectName, records, batchSize, how)
          : this.deps.update(objectName, records, batchSize);
      }
      case 'upsert':
        return calls
          ? this.deps.upsert(objectName, externalIdField ?? 'Id', records, batchSize, calls)
          : this.deps.upsert(objectName, externalIdField ?? 'Id', records, batchSize);
      case 'delete': {
        const ids = records.map((r) => r.Id).filter((id): id is string => typeof id === 'string');
        return this.deps.delete(objectName, ids, batchSize);
      }
    }
  }
}

/**
 * The two codes Salesforce refuses a lookup with when it points at something
 * the target org does not have: a record it cannot see, or an id it does not
 * hold at all.
 */
const CROSS_REFERENCE_CODES = [
  'INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY',
  'INVALID_CROSS_REFERENCE_KEY',
];

/**
 * The words of those refusals when a shape carries no code: "insufficient
 * access rights on cross-reference id", "invalid cross reference id" — a
 * Developer Edition writes it without the hyphen, and an unmapped Account
 * copied between two of them lost every row over its OwnerId — and the French
 * "ID de référence croisée".
 */
const CROSS_REFERENCE_WORDS = /cross[- ]reference id|r[ée]f[ée]rence crois[ée]e/i;

/**
 * Salesforce refusing a row because a lookup points at something the target
 * org does not have, by its code or, where the shape carries none, by its
 * words in English or French.
 */
export function isCrossReferenceFailure(message: string): boolean {
  return (
    CROSS_REFERENCE_CODES.some((code) => message.includes(code)) ||
    CROSS_REFERENCE_WORDS.test(message)
  );
}

/**
 * The code Salesforce refuses a row with for a field its call may not write:
 * of a record it already holds, one it takes only as the record is created.
 */
const NOT_WRITABLE_CODE = 'INVALID_FIELD_FOR_INSERT_UPDATE';

/**
 * What a refused row is sent again for: the fields its refusal named, a lookup
 * at a record the target does not have, the fields the target takes only as a
 * record is created, or a value for a field it requires, whose list refused
 * the row's own.
 */
type SentAgainFor = FieldToLeaveOut[] | 'lookup' | 'createOnly' | 'given';

/** The owner a row carries from the source. */
const OWNER_FIELD = 'OwnerId';

/**
 * Leave out of the payloads the owners the target refused earlier in the run
 * (`SyncRunLinks.isOwnerRefused`), and say which rows went without theirs.
 *
 * Run between two scratch orgs, the account showed the target did not have
 * the source's owner, and the 12 000 contacts after it went as one Bulk API
 * job carrying it all the same: refused whole, every row on
 * `INVALID_CROSS_REFERENCE_KEY`, nearly a minute, then sent again without it.
 * A row whose owner the run settled — a copy it wrote — keeps it.
 *
 * @returns The places of the payloads written without their owner.
 */
function leaveOutRefusedOwners(
  payloads: Array<Record<string, unknown>>,
  settled: readonly ReadonlySet<string>[],
  run: SyncWriteRun | undefined,
): Set<number> {
  const leftOut = new Set<number>();
  if (!run) return leftOut;
  payloads.forEach((payload, index) => {
    const owner = payload[OWNER_FIELD];
    if (typeof owner !== 'string' || settled[index]?.has(OWNER_FIELD)) return;
    if (!run.links.isOwnerRefused(owner)) return;
    delete payload[OWNER_FIELD];
    leftOut.add(index);
  });
  return leftOut;
}

/**
 * What is said once of the rows written without their owner from the start,
 * as the retry says it of the rows it wrote without one; nothing when none of
 * them was written.
 */
function ownersLeftOutOf(
  leftOut: ReadonlySet<number>,
  outcomes: readonly OperationOutcome[],
): SyncLookupsLeftOut | undefined {
  let written = 0;
  for (const index of leftOut) if (outcomes[index]?.success) written++;
  if (written === 0) return undefined;
  return { records: written, fields: [OWNER_FIELD], reason: 'ownerRefusedEarlier' };
}

/** What a row went without from the start: see {@link leaveOutLookupsNotHeld}. */
interface LookupsLeftBefore {
  fields: readonly string[];
  /** Its owner, when that is what the target does not hold: no later row of the run carries it. */
  ownerNotHeld?: string;
}

/**
 * Leave out of the payloads the lookups the target said, asked before the
 * write, it does not hold the records of (`lookupsNotHeld`), as
 * {@link DataSync.retryRefused} leaves them out of a row refused for one.
 *
 * @returns By the place of each payload, what it goes without.
 */
function leaveOutLookupsNotHeld(
  payloads: ReadonlyArray<Record<string, unknown>>,
  { lacking, notHeld }: LookupsNotHeld,
): Map<number, LookupsLeftBefore> {
  const leftOut = new Map<number, LookupsLeftBefore>();
  for (const [at, fields] of lacking) {
    const payload = payloads[at];
    const owner = fields.includes(OWNER_FIELD) ? payload[OWNER_FIELD] : undefined;
    for (const field of fields) delete payload[field];
    leftOut.set(at, {
      fields,
      ...(typeof owner === 'string' && notHeld.has(owner.slice(0, 15))
        ? { ownerNotHeld: owner }
        : {}),
    });
  }
  return leftOut;
}

/**
 * What is said of the rows a cancelled write wrote without the lookups left
 * out from the start; nothing when none of them was written.
 */
function lookupsLeftBeforeOf(
  leftBefore: ReadonlyMap<number, LookupsLeftBefore>,
  outcomes: readonly OperationOutcome[],
): SyncLookupsLeftOut | undefined {
  const written = [...leftBefore].filter(([at]) => outcomes[at]?.success);
  if (written.length === 0) return undefined;
  const fields = new Set(written.flatMap(([, left]) => left.fields));
  return { records: written.length, fields: [...fields].sort(), reason: 'notInTarget' };
}

/**
 * What is said of rows the target refused when sending them again failed
 * outright: they stay refused, each kind of refusal with the fields it would
 * have gone without, or with another form of, and the error.
 */
function couldNotSendAgain(
  failedAt: readonly number[],
  current: readonly Record<string, unknown>[],
  again: readonly Record<string, unknown>[],
  named: readonly SentAgainFor[],
  err: unknown,
): string[] {
  const reason = err instanceof Error ? err.message : String(err);
  const lookups = new Set<string>();
  const createOnly = new Set<string>();
  const fields = new Set<string>();
  const formed = new Set<string>();
  let lookupRows = 0;
  let createOnlyRows = 0;
  const givenFields = new Set<string>();
  let givenRows = 0;
  named.forEach((kind, position) => {
    if (kind === 'given') {
      givenRows++;
      const before = current[failedAt[position]];
      for (const field of Object.keys(again[position])) {
        if (!(field in before)) givenFields.add(field);
      }
    } else if (typeof kind === 'string') {
      if (kind === 'lookup') lookupRows++;
      else createOnlyRows++;
      const sent = again[position];
      for (const field of Object.keys(current[failedAt[position]])) {
        if (!(field in sent)) (kind === 'lookup' ? lookups : createOnly).add(field);
      }
    } else {
      for (const { field } of kind) fields.add(field);
      const before = current[failedAt[position]];
      for (const [field, value] of Object.entries(again[position])) {
        if (value !== before[field]) formed.add(field);
      }
    }
  });
  return [
    ...(createOnlyRows > 0
      ? [
          `${createOnlyRows} record(s) the target already holds could not be written again ` +
            `without ${[...createOnly].sort().join(', ')}, which it takes only as a record is ` +
            `created: ${reason}`,
        ]
      : []),
    ...(lookupRows > 0
      ? [
          `${lookupRows} record(s) the target refused for a lookup it does not have could not ` +
            `be written again without ${[...lookups].sort().join(', ')}: ${reason}`,
        ]
      : []),
    ...(givenRows > 0
      ? [
          `${givenRows} record(s) the target requires a value of ` +
            `${[...givenFields].sort().join(', ')} for, whose list refused theirs, could not be ` +
            `written again with one it takes there: ${reason}`,
        ]
      : []),
    ...(fields.size + formed.size > 0
      ? [
          `${failedAt.length - lookupRows - createOnlyRows - givenRows} record(s) the target refused ` +
            `${formed.size > 0 ? 'for some of their fields' : 'on fields it named'} ` +
            'could not be written again ' +
            [
              ...(formed.size > 0
                ? [`with another form of ${[...formed].sort().join(', ')} that reaches no one`]
                : []),
              ...(fields.size > 0 ? [`without ${[...fields].sort().join(', ')}`] : []),
            ].join(', or ') +
            `: ${reason}`,
        ]
      : []),
  ];
}

/**
 * Records counted once each, with the lookups they were sent or went without
 * and the first words a refusal said of them: what one reason of
 * {@link DataSync.setLookups} comes to.
 */
class Tally {
  private readonly ids = new Set<string>();
  private readonly named = new Set<string>();
  private said: string | undefined;

  /** One lookup of a record. */
  add(id: string, field: string): void {
    this.ids.add(id);
    this.named.add(field);
  }

  /** The lookups an update of a record carries, and what refused it. */
  addRow(row: Record<string, unknown>, refusal?: string): void {
    const id = String(row.Id);
    for (const field of Object.keys(row)) if (field !== 'Id') this.add(id, field);
    if (refusal !== undefined && refusal !== '') this.said ??= refusal;
  }

  get records(): number {
    return this.ids.size;
  }

  /** The records counted, by id. */
  get recordIds(): ReadonlySet<string> {
    return this.ids;
  }

  fields(): string[] {
    return [...this.named].sort();
  }

  /** The records counted, as a result says them for `reason`; nothing when none. */
  leftOut(reason: SyncLookupsLeftOut['reason']): SyncLookupsLeftOut | undefined {
    if (this.ids.size === 0) return undefined;
    return {
      records: this.ids.size,
      fields: this.fields(),
      reason,
      ...(this.said !== undefined ? { refusal: this.said } : {}),
    };
  }
}

/** The lookups left out of the rows a write of `operation` took, by the record each row became. */
function pendingOf(
  deferred: readonly DeferredLookup[],
  outcomes: readonly OperationOutcome[],
  operation: SyncOperation,
): PendingLookup[] {
  return deferred.flatMap(({ index, field, parent }) => {
    const row = outcomes[index];
    if (!row?.success || typeof row.id !== 'string' || row.id === '') return [];
    const created = row.created ?? operation === 'insert';
    return [{ id: row.id, field, parent, ...(created ? {} : { matched: true as const }) }];
  });
}

/** How many records lookups waiting to be set are of, each once: `LookupsSet.unset` of a pass never made. */
export function unsetOf(pending: readonly PendingLookup[]): number {
  return new Set(pending.map(({ id }) => id)).size;
}

/**
 * What is said of the records a cancel left without the lookups they were
 * to be given once written: none when there are none.
 */
export function notReachedOf(pending: readonly PendingLookup[]): SyncLookupsLeftOut[] {
  const tally = new Tally();
  for (const { id, field } of pending) tally.add(id, field);
  const entry = tally.leftOut('notReached');
  return entry ? [entry] : [];
}

/**
 * The record of the target a refused row is linked to: the one the target
 * named when it refused the row as a duplicate (`existingId`, which the writer
 * reads off the refusal), for a row the run set out to create — an insert, or
 * an upsert. Of an update, the record named is another than the row's own.
 */
export function linkedRecordOf(
  operation: SyncOperation,
  outcome: OperationOutcome,
): string | undefined {
  if (outcome.success || (operation !== 'insert' && operation !== 'upsert')) return undefined;
  // Of an object matched on fields, the update of the record its key found:
  // the record named is another than that one.
  if (outcome.created === false) return undefined;
  return outcome.existingId !== undefined && outcome.existingId !== ''
    ? outcome.existingId
    : undefined;
}

/**
 * Add what a write wrote and refused to the run it is part of, by the source
 * id of each record: the lookups of the objects written after read it. A
 * record the run set out to create — an insert, or an upsert — and the target
 * refused, or the write held back, is refused; one an update did not reach is
 * the target's already, and its children name it as they did. A delete adds
 * nothing.
 *
 * A row the target refused as a duplicate of a record it named is linked to
 * that record, as Forge links it: the target holds it already, so what hangs
 * from it follows it there rather than being held back. Run against a target
 * that keeps an external id unique, every contact under an account the target
 * held under the same id was held back as under a refused parent.
 */
/**
 * `first`, then `then`, each in calls of its own, their outcomes in that
 * order, each told its rows' places among both. A cancel during the second
 * answers the first's outcomes with the records it sent before it.
 */
async function sendInTurn(
  objectApiName: string,
  send: (
    payloads: Record<string, unknown>[],
    places: readonly number[],
  ) => Promise<OperationOutcome[]>,
  first: Record<string, unknown>[],
  then: Record<string, unknown>[],
): Promise<OperationOutcome[]> {
  const before = await send(
    first,
    first.map((_, at) => at),
  );
  try {
    return [
      ...before,
      ...(await send(
        then,
        then.map((_, at) => first.length + at),
      )),
    ];
  } catch (err: unknown) {
    if (!(err instanceof WriteCancelledError)) throw err;
    throw new WriteCancelledError(
      objectApiName,
      [...before, ...err.written],
      err.notes,
      err.lookupsLeftOut,
      err.writtenWithoutFields,
    );
  }
}

/**
 * Keep in the run (`SyncWriteRun.createdWithoutRecordType`) the records of an
 * object the write created without a record type: how many and why, the type
 * the target's describe says it gives them — the describe read again under
 * the mute's lease when the lease assigned a permission set —, and the first
 * of their ids, which the run reads back once its writes are through. Created
 * as the run keeps what it created (`createdIds`): every record an insert
 * wrote, those an upsert says it created. A record refused, or one an upsert
 * updated, keeps its own type, and nothing is said of it.
 */
function noteCreatedWithoutRecordType(
  config: SyncObjectConfig,
  without: ReadonlyMap<number, WithoutRecordTypeWhy>,
  outcomes: readonly OperationOutcome[],
  target: TargetWriteFields | null,
  run: SyncWriteRun | undefined,
): void {
  if (!run?.createdWithoutRecordType || without.size === 0) return;
  const whys: WithoutRecordTypeWhy[] = [];
  const ids: string[] = [];
  for (const [index, why] of without) {
    const outcome = outcomes[index];
    if (!outcome?.success || typeof outcome.id !== 'string' || outcome.id === '') continue;
    if (config.operation !== 'insert' && outcome.created !== true) continue;
    whys.push(why);
    if (ids.length < RECORD_TYPE_READ_BACK_IDS) ids.push(outcome.id);
  }
  const types = namedTargetRecordTypes(
    run.recordTypesUnderTheLease ?? target?.recordTypes ?? [],
    run.recordTypes,
  );
  const given = recordTypeGivenOfRows(config.objectApiName, whys, types);
  if (given) run.createdWithoutRecordType.set(config.objectApiName, { given, types, ids });
}

/**
 * Note, of the opportunities a write created, the contact each went in with,
 * as sent, in the target's ids: the platform wrote a role of that contact
 * with it as it took it. And of the contacts it created, the account each
 * went in with: the platform made the relation of the two as it took it.
 *
 * @param payloads - What the write sent, one per outcome of `outcomes`.
 */
function noteContactsSentWith(
  config: SyncObjectConfig,
  payloads: readonly Record<string, unknown>[],
  outcomes: readonly OperationOutcome[],
  links: SyncWriteRun['links'],
): void {
  if (config.objectApiName !== 'Opportunity' && config.objectApiName !== CONTACT) return;
  if (config.operation !== 'insert' && config.operation !== 'upsert') return;
  payloads.forEach((payload, at) => {
    const outcome = outcomes[at];
    const contact = payload[CONTACT_FIELD];
    if (!outcome?.success || typeof outcome.id !== 'string' || outcome.id === '') return;
    if (config.operation !== 'insert' && outcome.created !== true) return;
    if (config.objectApiName === CONTACT) {
      links.noteContactWritten(outcome.id, writtenContactOf(payload, true));
      return;
    }
    if (typeof contact === 'string' && contact !== '')
      links.noteSentWithContact(outcome.id, contact);
  });
}

function noteInRun(
  config: SyncObjectConfig,
  outcomes: readonly OperationOutcome[],
  run: SyncWriteRun,
): void {
  if (config.operation === 'delete') return;
  // A row matched on fields and refused names no record of the target the
  // run knows, whatever its operation: what hangs from it is held back.
  const creates =
    config.operation === 'insert' ||
    config.operation === 'upsert' ||
    syncMatchKeyOf(config) !== undefined;
  outcomes.forEach((outcome, index) => {
    const sourceId = run.sources[index]?.['Id'];
    if (typeof sourceId !== 'string' || sourceId === '') return;
    const linked = linkedRecordOf(config.operation, outcome);
    if (outcome.success && typeof outcome.id === 'string' && outcome.id !== '') {
      run.links.noteWritten(sourceId, outcome.id);
    } else if (linked !== undefined) {
      run.links.noteWritten(sourceId, linked);
    } else if (!outcome.success && creates) {
      run.links.noteRefused(sourceId, config.objectApiName);
    }
  });
}

/**
 * Every record of an object refused with `message`, nothing sent, and added
 * to the run as refused: what hangs from them is held back.
 */
function refusedWhole(
  config: SyncObjectConfig,
  sourceRecords: readonly Record<string, unknown>[],
  run: SyncWriteRun | undefined,
  message: string,
): WriteAnswer {
  const refused = sourceRecords.map((): OperationOutcome => ({
    success: false,
    errors: [message],
  }));
  if (run) noteInRun(config, refused, run);
  return { outcomes: refused, notes: [], currencies: [], lookupsLeftOut: [] };
}

/** `result`, with what the read of its key found when the object is matched on fields. */
export function withMatchKey(
  result: SyncObjectResult,
  matchKey: SyncMatchKeyOutcome | undefined,
): SyncObjectResult {
  return matchKey ? { ...result, matchKey } : result;
}

/** `result`, with the rows its write sent in another currency when there are any. */
export function withCurrencies(
  result: SyncObjectResult,
  currencies: readonly CurrencyReplaced[],
): SyncObjectResult {
  return currencies.length > 0 ? { ...result, currenciesReplaced: [...currencies] } : result;
}

/** A record's id in the form both a refusal and a write's answer name it by: its first fifteen characters. */
const sameId = (id: string): string => id.slice(0, 15);

/** A row linked to a record of the target, and what the target refused it with. */
interface LinkedRow {
  readonly target: string;
  readonly refusal: string | undefined;
}

/**
 * The rows a write linked, as its result says them: those whose record these
 * same outcomes created — two of the source's records the target takes for
 * one —, which removing the run deletes, apart from those whose record the
 * target held before.
 */
function linkedRowsOf(
  operation: SyncOperation,
  outcomes: readonly OperationOutcome[],
  linked: readonly LinkedRow[],
): Pick<SyncObjectResult, 'linkedToExisting' | 'linkedToCreated'> {
  if (linked.length === 0) return {};
  const created = new Set(
    outcomes
      .filter(({ success, created }) => success && (operation === 'insert' || created === true))
      .map(({ id }) => sameId(id ?? '')),
  );
  const said = (rows: readonly LinkedRow[]): SyncLinkedToExisting | undefined => {
    if (rows.length === 0) return undefined;
    const refusal = rows[0].refusal;
    return { records: rows.length, ...(refusal ? { refusal } : {}) };
  };
  const toExisting = said(linked.filter(({ target }) => !created.has(sameId(target))));
  const toCreated = said(linked.filter(({ target }) => created.has(sameId(target))));
  return {
    ...(toExisting ? { linkedToExisting: toExisting } : {}),
    ...(toCreated ? { linkedToCreated: toCreated } : {}),
  };
}

/** Refused records of one object whose refusals a run's result keeps. */
export const MAX_RESULT_REFUSALS_PER_OBJECT = 1_000;

/**
 * Build a SyncObjectResult from operation outcomes. The run builds one from
 * the outcomes of a write its cancel stopped, too: the records never sent have
 * no outcome, and are not counted.
 *
 * A row linked to a record the target holds (`linkedRecordOf`) is neither
 * written nor failed: counted skipped, as Forge counts it apart from its
 * failures, and said once with how many (`linkedToExisting`; those linked to
 * a record these outcomes created, `linkedToCreated`), apart from the refusals, as are the rows written without lookups (`lookupsLeftOut`) and
 * those written again without the fields the target refused them on
 * (`writtenWithoutFields`). All were sentences among the errors, which the
 * results list as refusals, in red and in English.
 */
export function buildObjectResult(
  objectApiName: string,
  operation: SyncOperation,
  outcomes: OperationOutcome[],
  notes: string[] = [],
  lookupsLeftOut: readonly SyncLookupsLeftOut[] = [],
  writtenWithoutFields?: SyncWrittenWithoutFields,
): SyncObjectResult {
  let success = 0;
  let failed = 0;
  const linked: LinkedRow[] = [];
  const errors: string[] = [];
  let kept = 0;
  let refusalsDropped = 0;
  let unanswered = false;
  let notSentAgain: SyncNotSentAgain | undefined;
  const split = { created: 0, updated: 0 };
  const lockResent = { rows: 0, written: 0, stillLocked: 0 };

  for (const outcome of outcomes) {
    const target = linkedRecordOf(operation, outcome);
    // Sent again for a lock: written, still refused for it, or refused for
    // another reason, as the log line of its write counts them.
    if (outcome.lockResends !== undefined) {
      lockResent.rows++;
      if (outcome.success) lockResent.written++;
      else if (refusedForALock(outcome.errors, outcome.errorDetails)) lockResent.stillLocked++;
    }
    if (outcome.success) {
      success++;
      if (outcome.created === true) split.created++;
      else if (outcome.created === false) split.updated++;
    } else if (target !== undefined) {
      linked.push({ target, refusal: outcome.errors[0] });
    } else {
      failed++;
      // A record held back is said once per reason, counted, in the notes.
      // The refusals of the first records are kept, as Seed keeps them: the
      // page groups them by reason, and a thousand say every reason a large
      // object meets.
      // Past them, the first of a call never answered is: it says the org may
      // hold records this counts as failed.
      if (outcome.heldBack) continue;
      // A stop left it before it went again without what was refused.
      if (outcome.notSentAgain) {
        const refusal = notSentAgain?.refusal ?? outcome.errors[0] ?? '';
        notSentAgain = { records: (notSentAgain?.records ?? 0) + 1, refusal };
        continue;
      }
      const lost = outcome.errors.some(neverAnswered);
      if (kept < MAX_RESULT_REFUSALS_PER_OBJECT || (lost && !unanswered)) {
        kept++;
        errors.push(...outcome.errors);
      } else refusalsDropped++;
      unanswered ||= lost;
    }
  }

  return {
    objectApiName,
    operation,
    processed: outcomes.length,
    success,
    failed,
    skipped: linked.length,
    conflictCount: 0,
    // Notices last: what was refused matters more than what was recovered.
    errors: [...errors, ...notes],
    ...linkedRowsOf(operation, outcomes, linked),
    ...(lookupsLeftOut.length > 0 ? { lookupsLeftOut: [...lookupsLeftOut] } : {}),
    ...(writtenWithoutFields ? { writtenWithoutFields } : {}),
    ...(lockResent.rows > 0 ? { sentAgainForALock: lockResent } : {}),
    ...(refusalsDropped > 0 ? { refusalsDropped } : {}),
    ...(notSentAgain ? { notSentAgain } : {}),
    // What each upserted record became, as the org said: the audit trail
    // counts them as created or updated rather than as "upserted".
    ...(operation === 'upsert' ? { upsertSplit: split } : {}),
  };
}
