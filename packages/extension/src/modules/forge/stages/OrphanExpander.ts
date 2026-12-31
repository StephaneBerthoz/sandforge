/**
 * Orphan expansion stage of the Forge execution pipeline.
 *
 * When a record has a required reference field whose target was *never* in
 * the discovery graph (e.g. `Asset.AccountId` pointing at an Account
 * outside the scoped clone), this stage on-demand:
 *
 *   1. Fetches the missing parent by Id from the source org.
 *   2. Inserts a minimal copy into the target org.
 *   3. Records the source→target mapping in the IdRemapper — onto the
 *      record the target already holds when it refuses the copy as a
 *      duplicate and names that record, by a value the run wrote as read:
 *      never by one it wrote itself, which names another person's copy.
 *
 * The copy goes in on the rules the run's own rows go in on: its picklist
 * values checked against what the target allows for the record type it gets
 * (`checkRowPicklists`), written again with an address or a number a
 * validation rule refused in another form that reaches no one
 * (`goesAgainWith`), and once more without the fields a validation rule or a
 * restricted picklist of the target refused it on (`fieldsToLeaveOut`), and,
 * for a person account, the contact the platform writes with it linked to —
 * each counted where the run counts its own.
 * Copied with none of it, a restricted value its record type refused cost the
 * parent, and every row that needed it with it. A parent goes in an insert of
 * its own, and its refusals cost it a call for each other form of its contact
 * points and one or two without a field at most: it neither reads nor adds to
 * the picklist values the writer stops sending once the target refused them
 * (`BatchWriter.withoutRefusedValues`).
 *
 * Single-hop only: no parent of the fetched parent is copied. Its lookups at
 * records the run has in the target by then go with it, as a row's do, and
 * any other is left empty: filled in later, it would take an update of the
 * parent, which the run's gate never asked about. Left empty whatever they
 * named, the contact brought along for a relation of the account cloned went
 * in without that account, just written, and the target refused the relation:
 * "You can't associate a private contact with an account". Capped at
 * `maxOrphanParentExpansions` to bound API usage.
 */

import type {
  ExecutionErrorSample,
  ExecutionObjectError,
  FieldInfo,
  ForgeExecutorDeps,
  InsertResult,
} from '../ForgeExecutor.js';
import { exclusiveFieldsToDrop, FORGE_STEP_REPORTS } from '@sandforge/shared';
import type { ForgeGraphNode, ForgeOrphanParentsCapped } from '@sandforge/shared';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import {
  RELAYED_DUPLICATE_NOTE,
  existingRecordOf,
  relaysADuplicate,
} from '../../../core/common/existingRecordMatch.js';
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../../core/common/soqlValidator.js';
import { logger } from '../../../logger.js';
import {
  ACCOUNT,
  CONTACT,
  accountKindOf,
  isPersonAccountRow,
  leftOutForAccountKind,
  type RowsLeftToThePlatform,
} from '../../../core/common/platformRecords.js';
import type { IdRemapper } from '../IdRemapper.js';
import { ForgeAbortedError } from '../forgeAborted.js';
import type { RecordScopeCache } from '../RecordScopeCache.js';
import {
  namesMasterRecordType,
  warnUnmappedRecordType,
  type RecordTypeMapper,
  type RecordTypeMapping,
} from '../../sync/RecordTypeMapper.js';
import { intersect, targetFieldSetsOf, type TargetFieldSets } from './RecordCleaner.js';
import { ownValueReplaced } from './mappedNames.js';
import { lookupsFetchedThrough, objectFetchedFor } from './parentsFetched.js';
import { columnsToRead } from './ScopeResolver.js';
import {
  checkRowPicklists,
  recordTypeValuesOf,
  type PicklistChange,
  type PicklistChangeTally,
  type RecordTypePicklistReads,
  type RecordTypeReadNote,
  type RecordTypeValues,
} from './RecordTypePicklists.js';
import { KeptCall } from './keptCall.js';
import type { AnonymizedWrite } from '../anonymizedAsWritten.js';
import { changesOnceAnonymized, GivenInEmptied } from './requiredPicklists.js';
import {
  fieldsToLeaveOut,
  notSentAgainNote,
  sentAgainNotes,
  without,
  type FieldToLeaveOut,
  type InsertCallJournal,
  type RefusalOnFields,
  type WrittenWithoutFields,
} from './BatchWriter.js';
import { refusedFields } from '../../../core/common/refusedFields.js';
import { kindSpent } from '../../../core/common/valuesInTurn.js';
import {
  formsOutcome,
  requiredFieldsOf,
  type FormOutcome,
  type FormsStep,
  type FormsTried,
  type UnreachableField,
} from './contactPointForms.js';
import {
  RefusingRules,
  goesAgainWith,
  readByItsWordsNote,
  type RefusedRow,
} from './refusingRules.js';
import { refusalReadsIn } from './refusalReads.js';
import {
  RequiredLists,
  asLastLeft,
  givenIn,
  isGiven,
  type RefusedForAList,
} from './requiredLists.js';
import { whatTheWriteLeft } from '../../../core/common/thrownWrite.js';
import {
  contactPointsDrawn,
  notLinkedNote,
  refusedOnAValueWritten,
  unnamedRefusalNote,
  writtenUnderAnUnnamedRefusal,
} from '../uniquePersonalFields.js';
import { unreachableFieldsOf, type ContactPointNeutralizer } from './ContactPointNeutralizer.js';
import {
  fieldsMatchedOn,
  lookupsAmong,
  matchedOnTheRunsOwn,
  refusedByADuplicateRule,
  type MatchedField,
} from '../../../core/common/ruleMatchedFields.js';
import { matchedOnTheRunsOwnNote, mayBeLeftOutOf } from '../duplicateRuleMatch.js';
import {
  NamesHeld,
  fictionalNumberNote,
  ownValuesOf,
  fictionalNumbersNamed,
  type NameVerdict,
} from '../fictionalNumberLink.js';
import { waysToWriteApart } from '../refusalWaysOut.js';
import { MatchingRuleItems } from '../matchingRuleItems.js';
import { refusedWithoutARecord } from '../../../core/common/rowsSentAlone.js';
import {
  CURRENCY_FIELD,
  currencyFieldsOf,
  datedRateOf,
  replaceRowCurrency,
  type CurrencyChange,
  type CurrencyReplacementTally,
  type RunCurrencies,
} from '../../../core/common/recordCurrencies.js';

/**
 * Strict Salesforce record ID format (15 or 18 alphanumeric characters).
 * Used as a defense-in-depth check before SOQL interpolation.
 */
const SF_RECORD_ID_RE = /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/;

/** Inputs for {@link OrphanExpander.expandForNode}. */
export interface OrphanExpansionInput {
  /** The graph node whose records are about to be inserted. */
  node: ForgeGraphNode;
  /** Source-org field metadata for the node. */
  fieldInfos: FieldInfo[];
  /** Raw records queried from the source org. */
  records: Record<string, unknown>[];
  /** ID of the source Salesforce org. */
  sourceOrgId: string;
  /** ID of the target Salesforce org. */
  targetOrgId: string;
  /** Source→target ID mappings accumulated so far (mutated on success). */
  remapper: IdRemapper;
  /** Scope cache — newly cloned parents are registered for multi-hop scoping. */
  scopeCache: RecordScopeCache | null;
  /** Cross-org RecordType translations applied to the parent's payload. */
  recordTypeMappings: RecordTypeMapping[] | undefined;
  /** Mapper used to rewrite the parent's RecordTypeId (null when no mappings). */
  recordTypeMapper: RecordTypeMapper | null;
  /** Master toggle (`ExecuteOptions.expandOrphanParents`). */
  enabled: boolean;
  /** Cap on expansions per `execute()` call. */
  maxExpansions: number;
  /**
   * Anonymizes a parent's payload before it is inserted, when the run
   * anonymizes: a parent copied from outside the scope carries the same
   * personal data as the rows the run anonymizes. With the object's field
   * map: a field `--map` renames is in the payload under the target's name,
   * where a method looking for the source's found nothing to anonymize. And
   * with the fields the target shows of the object, when it described it:
   * the run names apart those it could write to none (`notInTarget`), and
   * leaves none it requires empty, a picklist among what its record type
   * allows, which it says in `given`. The parent goes as the source holds it too: its texts name the
   * phone it has there, not the fictional one in the payload.
   */
  anonymize?: (
    objectApiName: string,
    payload: Record<string, unknown>,
    source: Readonly<Record<string, unknown>>,
    fields: FieldInfo[],
    rename: Readonly<Record<string, string>>,
    write: Pick<AnonymizedWrite, 'shown' | 'recordTypes' | 'given'>,
  ) => Record<string, unknown> | Promise<Record<string, unknown>>;
  /**
   * The fields of an object whose value the run writes itself on a parent,
   * whatever value they hold: those its anonymization writes, asked once the
   * parent is anonymized, by their source names. A refusal as a duplicate on one of them links the
   * child to no record (`refusedOnAValueWritten`): a pseudonym, or a method
   * that left the value as read, names another person's copy. Absent, a
   * field goes by its value alone, one the anonymization changed being one
   * the run wrote. A number or an address the contact point stage drew is
   * one the run wrote either way (`contactPointsDrawn`).
   */
  writtenByTheRun?: (objectApiName: string) => ReadonlySet<string>;
  /**
   * Makes the email addresses and phone numbers of a parent unreachable
   * before it is inserted, as the rows of the run are: a contact copied from
   * outside the scope reaches the target's automation as theirs would.
   * Absent, the parent goes as the source holds it.
   */
  contactPoints?: ContactPointNeutralizer;
  /**
   * Hands back the fields of a parent's describe a copy reads, leaving out
   * those that hold a file's content, and keeps the ones left out for the
   * run's summary. Absent, the parent is read with every field.
   */
  withoutFileContent?: (objectApiName: string, fields: FieldInfo[]) => FieldInfo[];
  /**
   * The run's own start as a draft, for a parent with a status lifecycle — an
   * order, a contract: puts a status past Draft back to the target's Draft
   * one, and returns the status it had; nothing when the parent goes in as it
   * is. Absent, a parent is written with the status it was read with.
   */
  startAsDraft?: (
    objectApiName: string,
    payload: Record<string, unknown>,
  ) => Promise<string | undefined>;
  /**
   * Owes a parent written as a draft the status it had, given back — or
   * reported — with the records of the run written as drafts.
   */
  oweStatus?: (objectApiName: string, targetId: string, status: string) => void;
  /**
   * The object among `candidates` a source id belongs to, as the run tells it
   * by the id's key prefix; nothing when it cannot. What the parent of a
   * lookup that can point at several objects is looked for in. Absent, such
   * a parent is not looked for.
   */
  objectOf?: (id: string, candidates: readonly string[]) => Promise<string | undefined>;
  /**
   * The rows the run leaves to the platform. A parent it writes itself — a
   * tracked change a comment answers — is noted there when it is read, and
   * never sent; one noted already is not read. Absent, a parent is sent as it
   * is read.
   */
  leftToThePlatform?: RowsLeftToThePlatform;
  /**
   * What the record types of the target allow of the objects' picklists: the
   * run's own reads, made once a run per object and record type, so a parent
   * of an object the run writes asks nothing more. Absent, a parent's values
   * are checked against the values of each field alone.
   */
  recordTypePicklists?: RecordTypePicklistReads;
  /** Says, as the run says it of its own rows, a record type whose values the check could not use. */
  onRecordTypeNote?: (objectApiName: string, note: RecordTypeReadNote) => void;
  /** Where the picklist values a parent goes in without, as read, are counted: the run's tally. */
  picklistChanges?: PicklistChangeTally;
  /**
   * Both orgs' currencies, read once a run as for the run's own rows: a
   * parent in a currency the target does not hold active goes in another, its
   * amounts converted (`replaceRowCurrency`). Absent, its currency is checked
   * as any picklist value is.
   */
  currencies?: () => Promise<RunCurrencies | undefined>;
  /** Where a parent written in another currency is counted: the run's tally. */
  currencyChanges?: CurrencyReplacementTally;
  /**
   * Where the change of a parent written in another currency is kept, by its
   * source id, for the rows whose currency is the parent's: the run's.
   */
  currencyChangesById?: Map<string, CurrencyChange>;
  /**
   * Of rows, by index, those that will not go, a parent they need having been
   * refused since: a parent they alone need is not copied. Absent, each is.
   */
  heldBack?: (rows: Record<string, unknown>[]) => Promise<{ has(index: number): boolean }>;
  /**
   * Of relations of contacts to accounts, those whose contact the target would
   * hold without an account, which it refuses: nothing is copied for them, and
   * the run holds them back. Absent, each contact is copied.
   */
  refusedRelations?: (
    rows: readonly Record<string, unknown>[],
  ) => Promise<ReadonlySet<Record<string, unknown>>>;
  /** Told each parent that did not go in, by its source id, and what refused it when that is known. */
  onRefused?: (sourceId: string, why?: string) => void;
  /** Told each parent the run created, as read and as sent. */
  onCreated?: (
    objectApiName: string,
    source: Readonly<Record<string, unknown>>,
    sent: Readonly<Record<string, unknown>>,
  ) => void;
  /** Counts a parent written again without the fields the target refused it on. */
  onWrittenWithoutFields?: (objectApiName: string, written: WrittenWithoutFields) => void;
  /**
   * Maps the contact of each person account among `accounts` — parents now in
   * the target, written or linked to one it held — onto the one the platform
   * wrote with it, as the run does for the accounts it writes. Absent, what
   * points at such a contact is not remapped.
   */
  linkPersonContacts?: (accounts: readonly Record<string, unknown>[]) => Promise<void>;
  /**
   * Whether the target has person accounts, as the run reads it; nothing when
   * it cannot say. Without them, a person account goes in as the business one
   * the target makes of it, its name kept, and a person account's contact is
   * copied as any contact is: the target writes none with an account. Absent,
   * the target is taken to have them.
   */
  personAccountsInTarget?: () => Promise<boolean | undefined>;
  /**
   * The fields the user excluded, by object (`ExecuteOptions.fieldExclusions`):
   * never written on a parent either. Absent, none is.
   */
  fieldExclusions?: Readonly<Record<string, readonly string[]>>;
  /**
   * The classic encrypted fields of an object the source's user reads masked
   * (`maskedEncryptedFields`): never written on a parent either, the value
   * read being the mask. Absent, none is left out.
   */
  maskedFieldsOf?: (objectApiName: string) => Promise<readonly string[]>;
  /** Told the encrypted fields a parent went without that it held, read masked. */
  onMaskedLeftOut?: (objectApiName: string, fields: readonly string[]) => void;
  /**
   * The fields the user renamed, by object (`ExecuteOptions.fieldMappings`): a
   * parent's goes under the name the target has, as a row's does. Absent,
   * none is.
   */
  fieldMappings?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /**
   * The target's owner of a parent, as the run finds it for its own rows
   * (`ownerOfAParent`), and whether the user mapped it; no id for the user the
   * run writes as. Asked only of a parent whose insert sends its owner:
   * createable in both orgs, neither excluded nor renamed. Absent, every
   * parent goes to that user.
   */
  ownerOf?: (
    objectApiName: string,
    parent: Readonly<Record<string, unknown>>,
    field: FieldInfo,
  ) => Promise<{ readonly id?: string; readonly mapped: boolean }>;
  /** Whether the run upserts: see `CleanNodeRecordsInput.upserts`. Absent, it does not. */
  upserts?: boolean;
  /**
   * Of person accounts' rows, those the target takes as business accounts — it
   * has no person accounts, or the record type a row gets there is a business
   * one — as the run tells them for its own rows. Such a parent goes in as a
   * business account: its name kept, the fields only a person account holds
   * left out. Absent, a parent is one only in a target without person accounts.
   *
   * @param recordTypeWritten - Whether the rows are written with their record type.
   */
  businessAccountsAmong?: (
    rows: readonly Record<string, unknown>[],
    recordTypeWritten: boolean,
  ) => Promise<ReadonlySet<Record<string, unknown>>>;
  /**
   * Whether a person account's contact goes in as a contact of its own: its
   * account is in the target with no contact the platform wrote with it. Such
   * a contact is copied as any parent is. Absent, none does.
   */
  contactOnItsOwn?: (sourceId: string) => boolean;
  /**
   * Where each insert of a parent is kept before it goes, and closed once the
   * parent is registered: the run's journal, as for its own rows
   * (`WriteNodeInput.calls`). A process killed while one was under way left a
   * parent in the target that the journal did not name, and the part that
   * took the run up copied it again. Absent, none is kept.
   */
  calls?: InsertCallJournal;
}

/**
 * What copying a parent came to: in the target, written or linked to the
 * record it held, with the row read of it; or refused, with what the target
 * answered, for the expansion's report.
 */
type ParentCopy =
  | {
      id: string;
      existing: boolean;
      owedStatus?: string;
      source: Record<string, unknown>;
      /** The insert that created it, as the journal keeps it: closed once it is registered. */
      call?: KeptCall;
    }
  | { refused: string[] };

/** A parent to copy, and the rows of the node that cannot be written without it. */
interface Orphan {
  readonly object: string;
  readonly sourceId: string;
  /** The two, as the caches key them. */
  readonly cacheKey: string;
  readonly rows: Set<Record<string, unknown>>;
}

/** Whether a row needs both parents. */
function sharesARow(a: Orphan, b: Orphan): boolean {
  const [few, many] = a.rows.size < b.rows.size ? [a.rows, b.rows] : [b.rows, a.rows];
  for (const row of few) if (many.has(row)) return true;
  return false;
}

/** What the expansion of a parent the platform writes itself comes to: nothing sent, nothing failed. */
const LEFT_TO_THE_PLATFORM = Symbol('left to the platform');

/**
 * Single-hop orphan parent expander. Holds the per-`execute()` expansion
 * budget, a negative cache of failed (object, sourceId) pairs, and the
 * sampled expansion errors surfaced in the execution summary.
 */
export class OrphanExpander {
  private expansionsUsed = 0;
  /**
   * Negative cache shared across nodes — once an orphan expansion fails
   * for a given (object, sourceId), don't retry it on every other child
   * that references the same parent. Prevents duplicate target rows when
   * two siblings both reference the same uncloned Account. Each with its
   * object, which the report counts it under.
   */
  private readonly failedOrphans = new Map<string, string>();
  private readonly expansionErrors: ExecutionErrorSample[] = [];
  /**
   * The parents met once the cap was spent, by (object, sourceId), with their
   * object: not copied, and said (`capReport`). Copied twenty, the run left
   * the rest unsaid, and the rows that needed them were refused with nothing
   * naming the cap.
   */
  private readonly pastTheCap = new Map<string, string>();
  /** The cap the last expansion was given. */
  private cap = 0;

  /**
   * What the target's matching rules compare, read when a duplicate rule's
   * refusal does not say: see `fieldsMatchedOn`.
   */
  private readonly matchingRules: MatchingRuleItems;

  /** The validation rules of the target that refused a parent on none of its contact points. */
  private refusingRules: RefusingRules | undefined;

  /** What the record types of the target take of the lists it requires a value of. */
  private requiredLists: RequiredLists | undefined;

  constructor(
    private readonly deps: Pick<
      ForgeExecutorDeps,
      | 'describeFields'
      | 'queryRecords'
      | 'queryTooling'
      | 'insertRecords'
      | 'describeObject'
      | 'insertAlone'
    >,
  ) {
    this.matchingRules = new MatchingRuleItems(deps.queryRecords);
  }

  /**
   * Expand required orphan parents referenced by this node's records.
   *
   * Identifies required reference fields whose value isn't in the remapper
   * and points outside the discovery graph; fetches+inserts each parent
   * on-demand so the child record can pick up the new target ID instead of
   * failing with REQUIRED_FIELD_MISSING.
   */
  async expandForNode(input: OrphanExpansionInput): Promise<void> {
    if (!input.enabled) return;
    this.cap = input.maxExpansions;
    const { fieldInfos, records, remapper, scopeCache } = input;

    const leftOut = input.fieldExclusions?.[input.node.objectApiName];
    const requiredRefFields = lookupsFetchedThrough(fieldInfos, leftOut);
    if (requiredRefFields.length === 0) return;
    const refused = await input.refusedRelations?.(records);
    /** Each parent to copy, with the rows that need it, by its object and id. */
    const eligible = new Map<string, Orphan>();
    for (const row of records) {
      if (refused?.has(row)) continue;
      /** The parents this row lacks that no row before it had copied. */
      const lacked = new Map<string, Orphan>();
      for (const field of requiredRefFields) {
        const value = row[field.name];
        if (typeof value !== 'string' || !value) continue;
        if (remapper.get(value)) continue;
        if (input.leftToThePlatform?.has(value)) continue;
        const target = await objectFetchedFor(
          input.node.objectApiName,
          field,
          value,
          input.objectOf,
        );
        if (!target) continue;
        const cacheKey = `${target}::${value}`;
        if (this.failedOrphans.has(cacheKey)) continue;
        const known = eligible.get(cacheKey);
        if (known) known.rows.add(row);
        else
          lacked.set(cacheKey, { object: target, sourceId: value, cacheKey, rows: new Set([row]) });
      }
      // Within the cap for the whole row, or not at all: one of its two
      // parents copied as the cap was reached stood alone, the row refused.
      const room = input.maxExpansions - this.expansionsUsed - eligible.size;
      for (const [cacheKey, orphan] of lacked) {
        if (lacked.size > room) this.pastTheCap.set(cacheKey, orphan.object);
        else eligible.set(cacheKey, orphan);
      }
    }
    /** The rows that will not go, as far as is told. */
    let held: { has(index: number): boolean } | undefined;
    const indexOf = new Map(records.map((row, index) => [row, index]));
    const goesFor = (orphan: Orphan): boolean =>
      !held || [...orphan.rows].some((row) => !held?.has(indexOf.get(row) ?? -1));
    // Process orphan expansions in parallel waves. Sequential
    // expansions cost up to 60 round-trips (20 orphans × 3 ops);
    // bounded concurrency 4 cuts that ~4x while staying under
    // jsforce's default 5-conn pool.
    const ORPHAN_CONCURRENCY = 4;
    // The contacts after the rest: the contact of a person account copied in
    // the first round is the one the platform wrote with it, linked before
    // the second — never copied on its own.
    const rounds = [
      [...eligible.values()].filter((entry) => entry.object !== CONTACT),
      [...eligible.values()].filter((entry) => entry.object === CONTACT),
    ];
    for (const round of rounds) {
      /** The person accounts this round put in the target, whose contacts the platform wrote. */
      const personAccounts: Record<string, unknown>[] = [];
      for (let left = round; left.length > 0;) {
        // One mapped since it was found an orphan — a person account's
        // contact — is copied no more, nor one no row that goes needs. The
        // parents of one row go one after the other: refused the first, the
        // row is held back, and the second is not sent.
        const slice: Orphan[] = [];
        const next: Orphan[] = [];
        for (const entry of left) {
          if (remapper.get(entry.sourceId) || !goesFor(entry)) continue;
          const alongside = slice.some((other) => sharesARow(other, entry));
          (alongside || slice.length === ORPHAN_CONCURRENCY ? next : slice).push(entry);
        }
        left = next;
        const failedBefore = this.failedOrphans.size;
        await Promise.all(
          slice.map(async (entry) => {
            try {
              const parent = await this.expandSingleOrphanParent(
                input,
                entry.object,
                entry.sourceId,
              );
              // Noted among the rows left to the platform, whose children the
              // run leaves out with it: nothing to map, and nothing failed.
              if (parent === LEFT_TO_THE_PLATFORM) return;
              if (parent && 'id' in parent) {
                // Count only successful expansions toward the cap
                // so a string of misses doesn't silently exhaust the budget
                // before the eligible list has had a chance to succeed.
                this.expansionsUsed++;
                // Met past the cap at another node's turn, copied at this one's.
                this.pastTheCap.delete(entry.cacheKey);
                if (parent.existing) {
                  remapper.addExisting(entry.sourceId, parent.id, entry.object);
                } else {
                  remapper.add(entry.sourceId, parent.id, entry.object);
                  if (parent.owedStatus)
                    input.oweStatus?.(entry.object, parent.id, parent.owedStatus);
                  // Closed once the parent is registered: a reader of the
                  // call finds the record first.
                  parent.call?.answered();
                  // On disk before the other expansions are awaited: see `IdRemapper.persist`.
                  remapper.persist();
                }
                // Register the parent in scopeCache so multi-hop
                // children that pivot through this object include the
                // newly cloned row in their scope query (otherwise the
                // scope cache reports the orphan as out-of-scope and the
                // child never gets cloned).
                if (scopeCache) {
                  scopeCache.add(entry.object, [entry.sourceId]);
                }
                if (entry.object === ACCOUNT && isPersonAccountRow(parent.source)) {
                  personAccounts.push(parent.source);
                }
              } else {
                this.failedOrphans.set(entry.cacheKey, entry.object);
                input.onRefused?.(entry.sourceId, parent?.refused[0]);
                if (this.expansionErrors.length < 3) {
                  this.expansionErrors.push({
                    recordSummary: `${entry.object}/${entry.sourceId}`,
                    // What the target refused the copy with, as a row of the
                    // run says it: reported without it, a parent refused on a
                    // rule's fields, sent again and refused again, said
                    // nothing of either refusal.
                    messages:
                      parent && parent.refused.length > 0
                        ? parent.refused
                        : [`Orphan parent expansion produced no new id`],
                  });
                }
              }
            } catch (err) {
              // Not sent, its line refused by the run's journal: the run stops
              // before its next call, once the calls beside this one answered.
              if (err instanceof ForgeAbortedError) return;
              this.failedOrphans.set(entry.cacheKey, entry.object);
              input.onRefused?.(entry.sourceId);
              if (this.expansionErrors.length < 3) {
                this.expansionErrors.push({
                  recordSummary: `${entry.object}/${entry.sourceId}`,
                  messages: [extractErrorMessage(err)],
                });
              }
            }
          }),
        );
        if (this.failedOrphans.size > failedBefore) held = await input.heldBack?.(records);
      }
      // The platform wrote a contact with each person account: what points at
      // the source's — this node's rows, the second round's, the nodes after —
      // points at that one. Left unmapped, a lookup at it went in empty, or
      // took its row down when the row may not leave it empty.
      if (personAccounts.length > 0) await input.linkPersonContacts?.(personAccounts);
    }
  }

  /**
   * The parents the expansion met once its cap was spent and did not copy,
   * with the cap and their objects in the order first met; `null` when it
   * copied every parent it met, or failed them.
   */
  capReport(): ForgeOrphanParentsCapped | null {
    if (this.pastTheCap.size === 0) return null;
    return {
      cap: this.cap,
      notCopied: this.pastTheCap.size,
      objects: [...new Set(this.pastTheCap.values())],
    };
  }

  /**
   * Build the aggregated error entry for the execution summary, or `null`
   * when no expansion failed. Mirrors the `__expandOrphanParents__` report
   * the legacy executor appended at the end of `execute()`.
   *
   * It counts every parent that could not be copied, each once, as the
   * negative cache holds them; its samples are three of them at most. Counted
   * by its samples, a run that could copy none of fifty parents said three,
   * which the results page then said as the parents it could not copy. It
   * attempted those and the ones it copied: counted by the copies alone, the
   * page read "2/5", two failed of five tried, of seven parents tried.
   */
  buildErrorReport(): ExecutionObjectError | null {
    if (this.failedOrphans.size === 0) return null;
    const byObject = new Map<string, number>();
    for (const object of this.failedOrphans.values()) {
      byObject.set(object, (byObject.get(object) ?? 0) + 1);
    }
    return {
      objectApiName: FORGE_STEP_REPORTS.orphanParents,
      stage: 'insert',
      failedCount: this.failedOrphans.size,
      attemptedCount: this.expansionsUsed + this.failedOrphans.size,
      samples: this.expansionErrors,
      parentsNotCopied: [...byObject].map(([objectApiName, count]) => ({ objectApiName, count })),
    };
  }

  /**
   * Fetches a missing parent record from the source org by Id, copies it
   * to the target org with a minimal payload (createable target fields
   * only, RecordType remapped if applicable, lookups at records the run does
   * not have in the target left empty, picklist values checked), and returns the target ID it now has — the new record's,
   * or the existing one's when the target refuses the copy as a duplicate and
   * names the record it holds, on a value the run wrote as read
   * (`refusedOnAValueWritten`) — with the row read and, for a new one written
   * as a draft, the status it is owed. A copy a validation rule or a
   * restricted picklist of the target refuses on fields it names is written
   * once more without them, as the run's own rows are. Returns what the
   * target answered when it refuses the
   * copy any other way, `null` when the parent can't be fetched, and
   * {@link LEFT_TO_THE_PLATFORM} for a parent the platform writes itself,
   * noted in `leftToThePlatform` and never sent: run for real, the platform
   * refuses a tracked change from a copy.
   *
   * Intentionally non-recursive — the fetched parent's *own* required FKs
   * are never expanded further. Callers must respect the
   * `maxOrphanParentExpansions` cap to bound API usage.
   */
  private async expandSingleOrphanParent(
    input: OrphanExpansionInput,
    parentObject: string,
    sourceRecordId: string,
  ): Promise<ParentCopy | null | typeof LEFT_TO_THE_PLATFORM> {
    const { sourceOrgId, targetOrgId, recordTypeMappings, recordTypeMapper } = input;
    const { anonymize, withoutFileContent, startAsDraft, leftToThePlatform } = input;
    // Defense-in-depth: although sourceRecordId originates from a trusted
    // SOQL query result, validate before interpolating to block injection
    // via crafted source-org data (e.g. a managed package supplying a
    // text-typed "reference" through describe).
    if (!SF_RECORD_ID_RE.test(sourceRecordId)) {
      throw new Error(`Invalid Salesforce record ID for orphan expansion: "${sourceRecordId}"`);
    }
    // The object name comes from a describe's `referenceTo` and goes into the
    // REST path of both describes below, not only into the SOQL. Checking it
    // only at the SOQL line let an unvalidated name reach two requests first.
    const objectName = assertSoqlIdentifier(parentObject);
    const described = await this.deps.describeFields(sourceOrgId, objectName);
    // A field holding a file's content reads as its file's address: the
    // parent is copied without it, as every record of the run is.
    const fields = withoutFileContent ? withoutFileContent(objectName, described) : described;
    // Nor are the fields the user left out of the object's rows read. A parent
    // the source describes without a field is neither read nor written: its
    // copy would be an empty record.
    const queryFields = columnsToRead(objectName, fields, input.fieldExclusions?.[objectName]);
    const soql = `SELECT ${queryFields.join(', ')} FROM ${objectName} WHERE Id = '${sanitizeSoqlValue(sourceRecordId)}'`;
    const records = await this.deps.queryRecords(sourceOrgId, soql);
    if (records.length === 0) return null;
    const kept = leftToThePlatform ? leftToThePlatform.keep(objectName, records) : records;
    if (kept.length === 0) return LEFT_TO_THE_PLATFORM;
    // A person account's contact goes in with its account, written by the
    // platform: sent on its own, with its lookups left out as a parent's are,
    // it would stand as a contact of no account beside the platform's. See
    // `personAccountWriteEdges`. A target that wrote none with the account —
    // it has no person accounts, or holds the account as a business one —
    // takes it as any contact.
    const r = kept[0];
    const isPerson = isPersonAccountRow(r);
    const personAccounts = isPerson ? await input.personAccountsInTarget?.() : undefined;
    if (
      objectName === CONTACT &&
      isPerson &&
      personAccounts !== false &&
      input.contactOnItsOwn?.(sourceRecordId) !== true
    ) {
      throw new Error(
        "Not copied: a person account's contact is written by the platform with its account, " +
          'never on its own',
      );
    }

    let targetSets: TargetFieldSets | null = null;
    try {
      targetSets = targetFieldSetsOf(
        await this.deps.describeFields(targetOrgId, objectName),
        objectName,
      );
    } catch (err: unknown) {
      // Don't bury the error — the orphan path is high-blast-radius
      // (creates new rows on target). Log so the user sees it in output.
      logger.warn(
        `[forge] orphan-parent target describe failed for ${parentObject}: ${err instanceof Error ? err.message : String(err)}. Falling back to source createable.`,
      );
    }
    const sourceCreatable = new Set(fields.filter((f) => f.createable).map((f) => f.name));
    const effectiveCreatable = targetSets
      ? intersect(sourceCreatable, targetSets.creatable)
      : sourceCreatable;

    // The user's choices for the object hold for a parent as for a row: an
    // excluded field is never written, a renamed one goes under the name the
    // target has, which the field map answers for.
    const excluded = new Set(input.fieldExclusions?.[objectName] ?? []);
    const rename = input.fieldMappings?.[objectName] ?? {};
    const renamed = new Set<string>();
    const masked = new Set(
      (await input.maskedFieldsOf?.(objectName).catch((): readonly string[] => [])) ?? [],
    );
    /** The encrypted fields the parent held and goes without, read masked. */
    const maskedLeftOut: string[] = [];
    // Taken as a business account by the target, a person account goes in as
    // one: see `businessAccountsAmong`.
    const recordTypeWritten =
      effectiveCreatable.has('RecordTypeId') &&
      !excluded.has('RecordTypeId') &&
      rename['RecordTypeId'] === undefined;
    const asBusiness =
      objectName === ACCOUNT &&
      isPerson &&
      (input.businessAccountsAmong
        ? (await input.businessAccountsAmong([r], recordTypeWritten)).has(r)
        : personAccounts === false);
    // What the kind of account it goes in as leaves out: see `leftOutForAccountKind`.
    const kind = accountKindOf(r, asBusiness);
    const cleaned: Record<string, unknown> = {};
    // A field mapped under the name of another goes in its place, as in a row.
    const replaced = ownValueReplaced(fields, {
      excluded: new Set([...excluded, ...masked]),
      renamed: rename,
      upserts: input.upserts === true,
    });
    for (const field of fields) {
      const key = field.name;
      if (excluded.has(key) || replaced(key, r)) continue;
      let value = r[key];
      if (value === null || value === undefined) continue;
      if (masked.has(key)) {
        if (rename[key] !== undefined || effectiveCreatable.has(key)) maskedLeftOut.push(key);
        continue;
      }
      if (field.isReference && typeof value === 'string' && key !== 'RecordTypeId') {
        // At a record the run has in the target, as a row's lookup; left
        // empty at any other. Its owner is read below.
        value = key === 'OwnerId' ? undefined : input.remapper.get(value);
        if (value === undefined) continue;
      }
      const renamedTo = rename[key];
      if (renamedTo) {
        cleaned[renamedTo] = value;
        renamed.add(renamedTo);
        continue;
      }
      if (!effectiveCreatable.has(key)) continue;
      if (leftOutForAccountKind(objectName, key, kind)) continue;
      cleaned[key] = value;
    }
    // Its owner: the run's rows keep theirs, or go to the user their mapping
    // names, and a parent brought with them went to the user the run writes
    // as, nothing said.
    const ownerField = fields.find((field) => field.name === 'OwnerId');
    const sendsOwner =
      ownerField !== undefined &&
      r['OwnerId'] !== null &&
      r['OwnerId'] !== undefined &&
      effectiveCreatable.has('OwnerId') &&
      !excluded.has('OwnerId') &&
      !masked.has('OwnerId') &&
      rename['OwnerId'] === undefined;
    const owner = sendsOwner ? await input.ownerOf?.(objectName, r, ownerField) : undefined;
    if (owner?.id !== undefined) cleaned['OwnerId'] = owner.id;
    // Of two fields the platform takes one of, the second; and one it copies
    // from another: as in a row (`exclusiveFieldsToDrop`).
    for (const field of exclusiveFieldsToDrop(objectName, cleaned)) delete cleaned[field];
    // The parent as read, before any stage writes it: what a duplicate refusal
    // is read against, as a row's `cleaned` is. Taken after the stages, a
    // value one of them removed — a number past the 10 000 fictional ones, a
    // picklist value the target's list does not hold — was in neither the
    // parent sent nor the parent read, which then passed for sent as read.
    const asRead: Record<string, unknown> = { ...cleaned };
    // What the contact point stage drew itself — a fictional number, a short
    // address, a value it removed —, which a duplicate refusal names by chance:
    // see `contactPointsDrawn`. What it changed and did not draw — `.invalid`
    // after an address, a key's short address — stays as read.
    input.contactPoints?.forObject(objectName, fields, rename, targetSets?.fields)?.(cleaned);
    const drawn = contactPointsDrawn(asRead, cleaned);
    for (const [field, value] of Object.entries(cleaned)) {
      if (value !== asRead[field] && !drawn.has(field)) asRead[field] = value;
    }
    // Checked while `RecordTypeId` is still the source's, as the run's rows
    // are: what the record types allow is read by it.
    let recordTypes: ReadonlyMap<string, RecordTypeValues> | undefined;
    let changes: readonly PicklistChange[] = [];
    if (targetSets) {
      const asRead = new Set(
        [...effectiveCreatable].filter((name) => !excluded.has(name) && !rename[name]),
      );
      ({ recordTypes, changes } = await this.checkPicklists(
        input,
        objectName,
        r,
        cleaned,
        targetSets,
        asRead,
        renamed,
      ));
    }
    const mapped =
      recordTypeMapper && recordTypeMappings
        ? recordTypeMapper.apply([cleaned], recordTypeMappings, (id) =>
            warnUnmappedRecordType(objectName, id),
          )[0]
        : cleaned;
    // A value the picklist stage replaced — the record type's default, another
    // currency and its converted amounts — or removed is the run's own. The
    // record type the mapping gives the parent is the one it was read with,
    // and so is none, for a parent read on the master record type, which goes
    // without one (`withoutMasterRecordType`): read by its id, it passed for a
    // record type the run left out, and the parent was refused.
    const typed = mapped['RecordTypeId'];
    if (typeof typed === 'string' && typed !== '') asRead['RecordTypeId'] = typed;
    else if (namesMasterRecordType(asRead['RecordTypeId'])) delete asRead['RecordTypeId'];
    const given = new GivenInEmptied();
    const payload = anonymize
      ? await anonymize(objectName, mapped, { ...r, Id: sourceRecordId }, fields, rename, {
          shown: targetSets?.fields,
          recordTypes,
          given,
        })
      : mapped;
    input.picklistChanges?.add(
      objectName,
      changesOnceAnonymized(
        changes,
        new Set(anonymize ? input.writtenByTheRun?.(objectName) : []),
        given.get(0),
      ),
    );
    // Copied as read, an activated order or contract was refused — "choose
    // Draft" — and the child that needed it with it. It goes in as a draft,
    // as the run's own do, and gets its status back with theirs.
    const beforeDraft = { ...payload };
    const owedStatus = startAsDraft ? await startAsDraft(objectName, payload) : undefined;
    // The status a draft is given back once written names no one: as read.
    for (const [field, value] of Object.entries(payload)) {
      if (value !== beforeDraft[field]) asRead[field] = value;
    }
    // Refused by a validation rule on fields it named — a phone the target
    // wants in another format — or on a restricted picklist's value its record
    // type does not take, by the filter of a lookup it may leave empty, or for
    // an owner it holds inactive and the user did not choose, the parent goes
    // once more without them, as a row of the run does; an address or a number
    // the run made unreachable in its other forms first.
    const mayBeLeftOut = mayBeLeftOutOf(targetSets?.fields);
    const {
      written,
      call,
      sent,
      refusals,
      forms,
      note: byItsWords,
    } = await this.sendUntilSettled(input, objectName, sourceRecordId, payload, {
      inactiveOwner: owner?.mapped === false,
      mayBeEmpty: mayBeLeftOut,
      ...(input.contactPoints ? { fieldOf: unreachableFieldsOf(fields, rename) } : {}),
      required: requiredFieldsOf(targetSets?.fields ?? []),
    });
    const leftOut = asLastLeft(refusals.flatMap((refusal) => refusal.leftOut));
    if (!written) {
      if (refusals.length === 0) return null;
      return { refused: ['No result returned for record', ...sentAgainNotes(refusals)] };
    }
    if (written.success) {
      input.contactPoints?.wrote(objectName, cleaned, { sent, refused: forms });
      input.onCreated?.(objectName, r, sent);
      if (maskedLeftOut.length > 0) input.onMaskedLeftOut?.(objectName, maskedLeftOut);
      if (leftOut.length > 0) {
        input.onWrittenWithoutFields?.(objectName, {
          rows: 1,
          fields: leftOut.map((field) => ({ ...field, rows: 1 })),
        });
      }
      return {
        id: written.id,
        existing: false,
        owedStatus,
        source: r,
        call,
      };
    }
    // The parent is often in the target already — which is why it was not in
    // the graph's reach to begin with. When the refusal names it, the child
    // links to it; it is never written to.
    const keyPrefix = this.deps.describeObject
      ? await this.deps.describeObject(targetOrgId, objectName).then(
          (info) => info.keyPrefix,
          () => null,
        )
      : null;
    const existing = existingRecordOf(written, keyPrefix);
    // Unless the value it repeats is one the run wrote — a pseudonym that met
    // a value the target holds, one its method left as read —: the record
    // named holds it by chance, another person's, and the parent is refused.
    // Linked, a second anonymized clone of a field of one character put the
    // child under the copy of whoever the first had given that value.
    // So is a number or an address the contact point stage drew, with
    // anonymization asked or not.
    // Under the names the parent was sent with: a field `--map` renamed is
    // anonymized under the target's name, and refused under it.
    const anonymized =
      existing.kind === 'linked'
        ? new Set([...(input.writtenByTheRun?.(objectName) ?? [])].map((f) => rename[f] ?? f))
        : undefined;
    const writtenItself = new Set([...(anonymized ?? []), ...drawn]);
    // But for a number kept for fiction it was read with: see `ownValuesOf`.
    const own = ownValuesOf(anonymized, { payload: sent, read: asRead }, drawn);
    const ownOrDrawn = new Set([...own, ...drawn]);
    const notLinked =
      existing.kind === 'linked'
        ? refusedOnAValueWritten(written.errors, sent, asRead, ownOrDrawn)
        : undefined;
    // A duplicate rule that says the fields it matched the parent on — or
    // whose matching rule's items do —: refused when one holds a value of
    // the run's own, linked otherwise. A rule had a parent refused for a
    // number the contact point stage drew that it never compared.
    const matchedOn =
      existing.kind === 'linked' && notLinked === undefined
        ? await this.fieldsTheRuleMatched(targetOrgId, written)
        : undefined;
    const byRule = matchedOn
      ? matchedOnTheRunsOwn(matchedOn, {
          payload: sent,
          read: asRead,
          written: own,
          drawn,
          source: r,
          described: new Set(fields.map((field) => field.name.toLowerCase())),
          lookups: lookupsAmong(fields),
        })
      : undefined;
    // A refusal that names no field the parent was sent with — a duplicate
    // rule that does not say what it matched — leaves the run nothing to
    // tell its own values from those it read by: refused, when it wrote any,
    // emptied any, or drew a contact point — which it does by default —, the
    // refusal naming the fields to leave out to have it linked.
    // A blocking rule matched a parent whose number the run redacted to the
    // account of another person a clone before had redacted the same.
    const unnamed =
      existing.kind === 'linked' && notLinked === undefined && byRule === undefined
        ? writtenUnderAnUnnamedRefusal(written.errors, sent, asRead, writtenItself)
        : undefined;
    const mayBeLinked =
      existing.kind === 'linked' &&
      notLinked === undefined &&
      unnamed === undefined &&
      (byRule?.length ?? 0) === 0;
    // Refused on a fictional number its source held, the record named is the
    // parent's own only when it carries its name: see `fictionalNumberLink.ts`.
    const row = { payload: sent, read: asRead, source: r };
    const numbers = mayBeLinked
      ? fictionalNumbersNamed({ errors: written.errors, matchedOn, own: ownOrDrawn }, row)
      : undefined;
    let anothers: Exclude<NameVerdict, 'same'> | undefined;
    if (mayBeLinked && numbers) {
      const names = new NamesHeld((soql) => this.deps.queryRecords(targetOrgId, soql));
      await names.read(objectName, [{ id: existing.id, row }]);
      const verdict = names.verdict(existing.id, row);
      if (verdict !== 'same') anothers = verdict;
    }
    if (mayBeLinked && anothers === undefined) {
      return { id: existing.id, existing: true, source: r };
    }
    const drawnAlone =
      notLinked !== undefined && drawn.has(notLinked) && !anonymized?.has(notLinked);
    const names = {
      renamed: rename,
      sourceFields: new Set(fields.map((field) => field.name.toLowerCase())),
    };
    return {
      refused: [
        ...written.errors,
        ...(notLinked !== undefined
          ? [notLinkedNote(notLinked, drawnAlone ? 'contact-point' : 'anonymized')]
          : []),
        ...(byRule !== undefined && byRule.length > 0
          ? [
              matchedOnTheRunsOwnNote(objectName, byRule, drawn, mayBeLeftOut, names, {
                payload: sent,
                read: asRead,
              }),
            ]
          : []),
        ...(unnamed !== undefined
          ? [
              unnamedRefusalNote(objectName, unnamed, {
                byRule: refusedByADuplicateRule(written.errors),
                drawn,
                mayBeLeftOut,
                ...names,
              }),
            ]
          : []),
        ...(numbers && anothers !== undefined
          ? [
              `${fictionalNumberNote(numbers, anothers)} ` +
                waysToWriteApart(objectName, numbers, {
                  byRule: refusedByADuplicateRule(written.errors),
                  nameReplaced: anothers === 'replaced',
                  mayBeLeftOut,
                  ...names,
                }),
            ]
          : []),
        ...(relaysADuplicate(written) ? [RELAYED_DUPLICATE_NOTE] : []),
        ...sentAgainNotes(refusals),
        ...(byItsWords !== undefined ? [byItsWords] : []),
      ],
    };
  }

  /**
   * The fields the target's duplicate rule matched a refused parent on, when
   * the refusal is a rule's and it, or its matching rule's items, say them.
   */
  private async fieldsTheRuleMatched(
    targetOrgId: string,
    written: InsertResult,
  ): Promise<readonly MatchedField[] | undefined> {
    if (!refusedByADuplicateRule(written.errors) || !written.duplicateMatch) return undefined;
    if (written.duplicateMatch.fields.length === 0) await this.matchingRules.load(targetOrgId);
    return fieldsMatchedOn(written.duplicateMatch, (rule) =>
      this.matchingRules.itemsOf(targetOrgId, rule),
    );
  }

  /**
   * Send a parent, and again as its refusals say, until the target takes it or
   * nothing is left to change: its contact points in their other forms, then
   * without them, on the same decision as the run's rows (`goesAgainWith`);
   * and without each other value it refuses in turn, as often as those rows.
   */
  private async sendUntilSettled(
    input: OrphanExpansionInput,
    objectName: string,
    sourceRecordId: string,
    payload: Record<string, unknown>,
    how: {
      readonly inactiveOwner: boolean;
      /** Whether the target lets it go without a field: see `refusedFields`. */
      readonly mayBeEmpty: ((field: string) => boolean) | undefined;
      /** The parent's fields the run made unreachable; absent when it keeps them as read. */
      readonly fieldOf?: (field: string) => UnreachableField | undefined;
      /** The fields the target requires of it, in lower case. */
      readonly required: ReadonlySet<string>;
    },
  ): Promise<{
    written: InsertResult | undefined;
    call: KeptCall;
    /** The parent as last sent. */
    sent: Record<string, unknown>;
    refusals: RefusalOnFields[];
    /** What it went in with of its contact points a rule refused. */
    forms: FormOutcome[];
    /** What a refusal on none of its contact points says of what was tried. */
    note?: string;
  }> {
    const tried: FormsTried = new Map();
    const refusals: RefusalOnFields[] = [];
    let sent = payload;
    let answer = await this.insertParent(input, objectName, sourceRecordId, sent);
    let note: string | undefined;
    while (answer.written && !answer.written.success) {
      const { inactiveOwner, mayBeEmpty } = how;
      // Refused for want of a value it went without: with one its record type
      // takes, as a row of the run goes (`requiredLists.ts`).
      const left = refusals.flatMap(({ leftOut }) => leftOut);
      const { errors, errorDetails } = answer.written;
      const forAList: RefusedForAList = {
        details: errorDetails?.length === errors.length ? errorDetails : undefined,
        payload: sent,
        left,
      };
      this.requiredLists ??= new RequiredLists(refusalReadsIn(this.deps, input.targetOrgId));
      await this.requiredLists.load(objectName, [forAList]);
      const given = this.requiredLists.inTheirPlace(objectName, forAList, (f) => payload[f]);
      if (given) {
        refusals.push({ errors, leftOut: given, formed: [] });
        sent = { ...sent, ...givenIn(given) };
        answer = await this.insertParent(input, objectName, sourceRecordId, sent);
        continue;
      }
      const refused = await this.asRefused(
        input.targetOrgId,
        objectName,
        answer.written,
        sent,
        how,
      );
      const rules = this.refusingRules;
      const named = refused
        ? undefined
        : fieldsToLeaveOut(answer.written, sent, undefined, mayBeEmpty, { inactiveOwner });
      const step: FormsStep | undefined = refused
        ? goesAgainWith(refused, {
            named: (details) =>
              refusedFields(details, sent, undefined, mayBeEmpty, { inactiveOwner }),
            tried,
            rules,
          })
        : named && { forms: {}, leftOut: named };
      // The value given in place of one refused is refused too: without the
      // field, it was refused for want of it.
      if (step?.leftOut.some(({ field }) => isGiven(left, field))) break;
      const others = (left: readonly FieldToLeaveOut[]): FieldToLeaveOut[] =>
        left.filter(({ field }) => !how.fieldOf?.(field));
      const spent =
        step &&
        kindSpent(
          others(step.leftOut),
          refusals.map(({ leftOut }) => others(leftOut)),
        );
      if (!step || spent) {
        note = spent
          ? notSentAgainNote(spent)
          : refused && readByItsWordsNote(refused, { tried, rules });
        break;
      }
      const formed = Object.keys(step.forms);
      refusals.push({
        errors: answer.written.errors,
        leftOut: step.leftOut,
        ...(formed.length > 0 ? { formed } : {}),
      });
      sent = without({ ...sent, ...step.forms }, step.leftOut);
      answer = await this.insertParent(input, objectName, sourceRecordId, sent);
    }
    const forms = how.fieldOf
      ? formsOutcome(tried, asLastLeft(refusals.flatMap(({ leftOut }) => leftOut)), how.fieldOf)
      : [];
    return { ...answer, sent, refusals, forms, ...(note !== undefined ? { note } : {}) };
  }

  /**
   * A refused parent as what it goes again with is decided on, the rules its
   * refusal is of read; nothing when the run keeps its contact points as read,
   * or when the refusal's details say less than its errors.
   */
  private async asRefused(
    targetOrgId: string,
    objectApiName: string,
    { errorDetails: details, errors }: InsertResult,
    payload: Record<string, unknown>,
    how: {
      readonly fieldOf?: (field: string) => UnreachableField | undefined;
      readonly required: ReadonlySet<string>;
    },
  ): Promise<RefusedRow | undefined> {
    const { fieldOf, required } = how;
    if (!fieldOf || details?.length !== errors.length) return undefined;
    const refused: RefusedRow = {
      objectApiName,
      details,
      payload,
      fieldOf: (field) => {
        const point = fieldOf(field);
        return point && required.has(field.toLowerCase()) ? { ...point, required: true } : point;
      },
    };
    this.refusingRules ??= new RefusingRules(refusalReadsIn(this.deps, targetOrgId));
    await this.refusingRules.load([refused]);
    return refused;
  }

  /**
   * Send a parent in an insert of its own, kept in the run's journal before
   * it goes (`OrphanExpansionInput.calls`): its source id and the fingerprint
   * of what it writes, as a row of the run is kept. An answer that created
   * nothing closes the call at once, and so does a throw that proves the
   * target never wrote it; one that created the parent is closed by the
   * caller once the parent is registered (`call`), and one that may have
   * written it stays open, for a run taken up to look for it.
   */
  private async insertParent(
    input: OrphanExpansionInput,
    objectName: string,
    sourceRecordId: string,
    payload: Record<string, unknown>,
  ): Promise<{ written: InsertResult | undefined; call: KeptCall }> {
    const call = new KeptCall(input.calls, objectName, { sourceId: sourceRecordId, payload });
    let written: InsertResult | undefined;
    try {
      written = await call.through(async () => {
        const [answer] = await this.deps.insertRecords(input.targetOrgId, objectName, [payload]);
        // Refused by a duplicate rule that says nothing of what it matched: a
        // call of its own says it, for the parent to be linked or refused.
        const { insertAlone } = this.deps;
        if (!insertAlone || !answer || !refusedWithoutARecord(answer)) return answer;
        call.goesAgain();
        return insertAlone(input.targetOrgId, objectName, payload);
      });
    } catch (err) {
      if (whatTheWriteLeft(err) !== 'may-have-written') call.answered();
      throw err;
    }
    if (!written?.success) call.answered();
    return { written, call };
  }

  /**
   * Check a parent's picklist values as the run's rows are checked
   * (`checkRowPicklists`): a restricted one against what the record type it
   * goes in with allows, when the run's mapping knows that record type there,
   * and any other against the values of its field — the target taking any
   * value of an unrestricted one. Changes `cleaned` in place.
   *
   * @param written - The fields the parent is written with under the name it was
   *   read with: createable in both orgs, neither excluded nor renamed.
   * @param renamed - The fields written under a rename, which the field map
   *   answers for: not checked, as a row's are not.
   * @returns What the parent's record type allows, when it was read, and what
   *   was changed of its picklists.
   */
  private async checkPicklists(
    input: OrphanExpansionInput,
    objectName: string,
    source: Record<string, unknown>,
    cleaned: Record<string, unknown>,
    sets: TargetFieldSets,
    written: ReadonlySet<string>,
    renamed: ReadonlySet<string>,
  ): Promise<{
    recordTypes: ReadonlyMap<string, RecordTypeValues> | undefined;
    changes: PicklistChange[];
  }> {
    const reads = input.recordTypePicklists
      ? await input.recordTypePicklists.forRows({
          objectApiName: objectName,
          rows: [source],
          fields: sets.picklistFields,
          written: (field) => written.has(field),
          recordTypeMappings: input.recordTypeMappings,
          withoutRecordTypes: !sets.fields.some((field) => field.name === 'RecordTypeId'),
        })
      : undefined;
    for (const note of reads?.notes ?? []) input.onRecordTypeNote?.(objectName, note);
    const recordTypeId = cleaned['RecordTypeId'];
    // Its currency, as a row's is, before the picklist check that would leave
    // a currency the target does not hold active out of it.
    const read = source[CURRENCY_FIELD];
    const currencies =
      input.currencies && written.has(CURRENCY_FIELD) && typeof read === 'string' && read !== ''
        ? await input.currencies()
        : undefined;
    if (currencies) {
      const change = replaceRowCurrency(
        cleaned,
        {
          read,
          currencyFields: currencyFieldsOf(sets.fields),
          recordTypeDefault: recordTypeValuesOf(reads?.byRecordType, recordTypeId)?.picklists.get(
            CURRENCY_FIELD,
          )?.defaultValue,
          ratesOn: datedRateOf(objectName, source),
        },
        currencies,
      );
      input.currencyChanges?.add(objectName, change);
      const sourceId = source['Id'];
      if (change && typeof sourceId === 'string') input.currencyChangesById?.set(sourceId, change);
    }
    const changes = checkRowPicklists(
      cleaned,
      sets.picklistValuesByField,
      sets.picklistFields,
      recordTypeValuesOf(reads?.byRecordType, recordTypeId),
      renamed,
    );
    return { recordTypes: reads?.byRecordType, changes };
  }
}
