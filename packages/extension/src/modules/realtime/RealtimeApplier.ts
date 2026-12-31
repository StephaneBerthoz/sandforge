import type {
  AddOnField,
  ConflictStrategy,
  FieldMapping,
  FieldResolution,
  RealTimeFieldLeftOut,
  SyncObjectConfig,
  TransformRule,
} from '@sandforge/shared';
import { isCopiedByThePlatform, isPricebookEntry, sanitizeSoqlObjectName } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { CHANGED_EACH_TIME } from '../../core/common/updateUnlessChanged.js';
import { inEnglish, type Say } from '../../core/common/say.js';
import { idLists } from '../dataops/RecordRemoval.js';
import {
  lookupsThePlatformFills,
  ACCOUNT,
  ACCOUNT_CONTACT_RELATION,
  CONTACT,
  CONTACT_FIELD,
  PERSON_ACCOUNT_FLAG,
  PERSON_CONTACT_FIELD,
  isPersonAccountRow,
} from '../../core/common/platformRecords.js';
import {
  assertSoqlIdentifier,
  sanitizeSoqlValue,
  soqlNumber,
} from '../../core/common/soqlValidator.js';
import { AT_THE_STANDARD_PRICE } from '../../core/common/standardPriceAmounts.js';
import type { DeleteOptions } from '../sync/BulkDataWriter.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import type { LeavesToTarget } from '../sync/lateEdits.js';
import { ACCOUNT_FIELD, directRelationsOf } from '../sync/directRelations.js';
import type { ContactPointNeutralizer } from '../forge/stages/ContactPointNeutralizer.js';
import { FieldMappingService } from '../sync/FieldMapping.js';
import { TransformPipeline } from '../sync/TransformPipeline.js';
import type { WorkedObjects } from '../sync/goneAlong.js';
import type { ChangeEvent } from './changeEvent.js';
import { eventResultOf, type EventResult, type RecordResult } from './eventOutcome.js';
import {
  HELD_BY_ITS_ACCOUNT,
  changedBesideSoql,
  mayBePersonContacts,
  personContactsMet,
  type AccountKey,
  type PersonContactMet,
} from './personContactChanges.js';
import { LateChanges } from './lateChanges.js';
import { pickWrites, type WrittenChange } from './laterWrites.js';
import { priceTurns } from './priceTurns.js';
import { SESSION_TEXTS } from './sessionTexts.js';
import type { HeldAlong } from './sessionAlong.js';
import { SessionDeletions, type DeletionsSent } from './sessionDeletions.js';
import { COPY_FLAG, isCopyForAnInvitee, withoutItsSeries } from '../../core/common/calendarRows.js';
import { calendarChangesNotWritten, untoldWords } from './calendarChanges.js';

/** How the changes of one object are written to the target. */
export interface ApplyPlan {
  /** API name of the object. */
  objectApiName: string;
  /** Target field a record is found by: `Id`, or an external id field. */
  keyField: string;
  /** Source field the key is read from; `Id` is the source record's own id. */
  keySource: string;
  /**
   * Field mappings of a saved Sync configuration: each renames or transforms
   * its field, and every other field goes by name; none copies fields by name.
   */
  fieldMappings: FieldMapping[];
  /** The fields that configuration leaves out of the object, never written. */
  excludedFields?: string[];
  /** Add-on fields of that configuration. */
  addOnFields: AddOnField[];
  /** Object-level transform rules of that configuration. */
  transformRules: TransformRule[];
  /**
   * The fields the saved configuration matches the object on
   * (`SyncObjectConfig.matchKey`), which a session does not read: it finds
   * the record by its Id, and a record it finds none for is said so.
   */
  matchedOnFields?: string[];
  /** Whether a record deleted in the source is deleted in the target. */
  applyDeletes: boolean;
  /**
   * Write the email addresses and phone numbers of the changes as the source
   * holds them: the saved Sync configuration's choice
   * (`SyncConfig.keepContactPoints`), or the session's for an object found by
   * its Id or an external id. Absent or false, they are neutralized first, as
   * a Sync run's are.
   */
  keepContactPoints?: boolean;
}

/** One field of a describe, as far as real-time replication reads it. */
export interface DescribedField {
  name: string;
  type?: string;
  createable?: boolean;
  updateable?: boolean;
  /** Offered as a key the target record can be found by. */
  externalId?: boolean;
  /** The field a record of the object is named by. */
  nameField?: boolean;
}

/** Reads one org. */
export interface OrgReader {
  /**
   * Every record a SOQL query returns, every page of it. `includeDeleted`
   * reads the recycle bin too.
   */
  query(soql: string, options?: { includeDeleted?: boolean }): Promise<Record<string, unknown>[]>;
  /** The fields of an object, and the lookups at it. */
  describe(objectApiName: string): Promise<{
    fields: DescribedField[];
    childRelationships?: ReadonlyArray<{
      childSObject: string;
      field: string;
      cascadeDelete?: boolean;
      restrictedDelete?: boolean;
    }>;
  }>;
  /**
   * The objects a person works with, by name: those a session counts of what
   * goes along with a record it deletes (`GoneAlong`). Absent, it counts none.
   */
  workedObjects?(): Promise<WorkedObjects>;
}

/**
 * Sync's write path, record by record (`DataSync.write`).
 *
 * @param contactPoints - What neutralizes the emails and phone numbers of the
 *   records before they go; absent, they go as read.
 * @param leaves - The fields a record leaves to the target, told what it
 *   holds right before the call ({@link LateChanges}). An update by Id is then
 *   held to that reading (`WriterCalls.leaves`).
 * @param deleting - What goes around each call of a deletion, which keeps from
 *   it the records someone edited ({@link SessionDeletions}).
 *
 * With either, no write goes as a Bulk API job: it is held to no date.
 */
export type TargetWrite = (
  config: SyncObjectConfig,
  records: Record<string, unknown>[],
  contactPoints?: ContactPointNeutralizer,
  leaves?: LeavesToTarget,
  deleting?: DeleteOptions['over'],
) => Promise<{
  outcomes: OperationOutcome[];
  notes: string[];
  /** The order products it created without the source's list price; absent when none. */
  listPricesLeftOut?: number;
  /** The prices it wrote at the amount of the target's standard price; absent when none. */
  pricesAtStandard?: number;
}>;

/**
 * The records a session wrote, with the `LastModifiedDate` its write left on
 * each. An edit of the target newer than a change is a collision — unless it is
 * the session's own write of an earlier change to the same record, which is
 * what two quick edits of one source record look like from here.
 *
 * That write hides the date of the edit it went over, of a field it did not
 * write at times, which a next change of the record may be older than: the
 * edit is remembered with it.
 */
export class OwnWriteLedger {
  private readonly stamps = new Map<string, { at: number; theirs: number }>();

  /** @param capacity - Most records remembered; the oldest go first. */
  constructor(private readonly capacity = 10_000) {}

  /**
   * Remember that the session's write left `recordId` last modified at
   * `lastModified`, over a record someone else had last edited at `theirs`:
   * 0 when nobody had; not given, as known before.
   */
  record(
    recordId: string,
    lastModified: number,
    theirs = this.stamps.get(recordId)?.theirs ?? 0,
  ): void {
    this.stamps.delete(recordId);
    this.stamps.set(recordId, { at: lastModified, theirs });
    if (this.stamps.size > this.capacity) {
      const oldest = this.stamps.keys().next().value;
      if (oldest !== undefined) this.stamps.delete(oldest);
    }
  }

  /**
   * When someone else last edited `recordId`, which the target dates
   * `lastModified`: then, unless the session's own write dated it so, and
   * before that write otherwise. 0 when nobody is known to have.
   */
  editedAt(recordId: string, lastModified: number): number {
    const own = this.stamps.get(recordId);
    return own?.at === lastModified ? own.theirs : lastModified;
  }
}

/** Dependencies of a {@link RealtimeApplier}. */
export interface ApplierDeps {
  /** The org the changes come from. */
  source: OrgReader;
  /** The org they are written to. */
  target: OrgReader;
  /** Sync's write path to the target. */
  write: TargetWrite;
  /** What a collision with a newer target edit comes to. */
  conflictStrategy: ConflictStrategy;
  /** The session's own writes, and those of the ones it goes on from. */
  ownWrites: OwnWriteLedger;
  /**
   * The user the session writes as, undefined when the target does not say:
   * a record someone else last modified is not one the session left as it is.
   */
  user?: () => Promise<string | undefined>;
  /**
   * The session's neutralizer of emails and phone numbers, one per session so
   * that a number gives the same fictional one throughout it. Absent, the
   * changes go as read.
   */
  contactPoints?: ContactPointNeutralizer;
  /**
   * The classic encrypted fields of an object the user the source is read as
   * reads masked (`maskedEncryptedFields`): taken out of every change before
   * it is written. Read so, a value is the mask, which a session wrote into
   * the target as if it were the value. Absent, every field goes.
   */
  maskedSourceFields?: (objectApiName: string) => Promise<readonly string[]>;
  /**
   * Of the records a change would create, found by their key in no record of
   * the target, the source ids of those a run of Sync copied and whose copy
   * no longer holds the key, that run having anonymized it (`EarlierKeys`).
   * Written, each was a second record, as the source holds it. Absent, none
   * is looked for.
   *
   * @param records - What each would write, under its source id (`Id`).
   */
  copiesLost?: (
    object: SyncObjectConfig,
    records: ReadonlyArray<Readonly<Record<string, unknown>>>,
  ) => Promise<ReadonlySet<string>>;
  /**
   * Told of the records written, created or found, of an object found by a
   * key: each source record's id and its copy's (`SessionRun.copied`).
   */
  copied?: (
    objectApiName: string,
    pairs: ReadonlyArray<readonly [source: string, copy: string]>,
  ) => void;
  /** How the session deletes in the target, the same for each of its objects. */
  deletions?: SessionDeletions;
  /**
   * How the session finds the copy of an account, when it writes accounts:
   * the contact of a person account is told by it.
   */
  accountKey?: AccountKey;
  /** The language it says why a change is not written in; English when absent. */
  say?: Say;
}

/**
 * A change held back for a decision, because the target record was edited after
 * it: a deletion, with what the target would delete along with the record.
 */
export interface HeldChange extends HeldAlong {
  /** How the webview names it: `${objectApiName}:${recordId}:${replayId}`. */
  conflictId: string;
  objectApiName: string;
  /** The source record. */
  recordId: string;
  replayId: number;
  /**
   * The earlier changes of the record it stands for too, by replay id: made in
   * one batch, they are written, or held, as one. Absent when there are none.
   */
  earlierReplayIds?: number[];
  changeType: string;
  kind: 'upsert' | 'delete';
  /** What the change would write, the key included. */
  record: Record<string, unknown>;
  /** What the target calls the record; absent when it did not say. */
  recordName?: string;
  /** The target record. */
  targetId: string;
  /** What the target holds for the same fields. */
  targetValues: Record<string, unknown>;
  /** When the target record was last edited, ISO. */
  targetLastModified: string;
  /** Set for a record the plan's key does not find: a decision is written by its own Id. */
  byItsId?: true;
  /** Set once the decision on a deletion held before it deleted the record, which this change restores. */
  targetDeleted?: true;
}

/** What a decision left of the target record, which the other changes held of it are decided on. */
export interface LeftByDecision {
  /** Set by a deletion: the target holds the record no more. */
  deleted?: true;
  /** Set when it made again a record the target had lost. */
  created?: true;
  /** The target record. */
  targetId: string;
  /** The fields it wrote, as the target holds them since. */
  values: Readonly<Record<string, unknown>>;
  /** When its write dated the record; absent when the target did not say, or someone edited it since. */
  at?: number;
  /** When someone else had last edited the record it wrote over: 0 when nobody had. */
  editedAt: number;
}

/** What resolving a held change did. */
export interface Resolution {
  success: boolean;
  /** What was written, key included; empty when nothing was. */
  resolvedValues: Record<string, unknown>;
  error?: string;
  /**
   * The fields the decision asked for and went without, as a later change of
   * the record, already written, carries them. Absent when it went whole.
   */
  overtaken?: string[];
  /** The fields it was written without, the target having refused them. */
  leftOut?: RealTimeFieldLeftOut[];
  /**
   * What the target holds now, when someone edited the record after the
   * change was shown and the decision wrote nothing for it: what it is to be
   * decided on again.
   */
  now?: Pick<HeldChange, 'targetId' | 'targetValues' | 'targetLastModified'>;
  /** What it left of the record; absent when it wrote nothing. */
  left?: LeftByDecision;
}

/**
 * Records per `IN (...)` read and per write: a `FIELDS(ALL)` query returns at
 * most 200 rows, and an sObject Collections call takes at most 200 records.
 */
const READ_CHUNK = 200;

/** The field that names who last modified a record. */
const MODIFIED_BY = 'LastModifiedById';

/** Describe types whose values are written into SOQL unquoted. */
const NUMERIC_TYPES = new Set(['int', 'double', 'currency', 'percent', 'long']);

/** One source record's share of the events of a flush. */
interface Change {
  recordId: string;
  /** The events it stands for, by index in the flush. */
  eventIndexes: number[];
  changeType: string;
  /** Its values hold the whole record (a creation or a restore). */
  full: boolean;
  /** A GAP event: the org sent no values, so the record is read back. */
  needsRead: boolean;
  /** Fields the org sent as a difference: read back from the source record. */
  diffFields: Set<string>;
  values: Record<string, unknown>;
  /** Earliest commit of the events it stands for. */
  commitTimestamp: number;
  /** Latest replay id of the events it stands for, and those of the others. */
  replayId: number;
  earlierReplayIds: number[];
}

/**
 * What the changes of an object came to: one result per event, which tells the
 * records it names apart when they ended differently, those held, what was written.
 */
export interface Applied {
  results: EventResult[];
  held: HeldChange[];
  written: WrittenChange[];
}

/** The deletions of an object found in the target, not sent yet. */
export interface FoundDeletions {
  /** The records to delete. */
  ids: string[];
  /** When those to leave in the target if someone edits them meanwhile had last been edited. */
  readAt: ReadonlyMap<string, number>;
  /** What they came to, once the target answered of each. */
  settle(sent: DeletionsSent): Promise<Applied>;
}

/** Consecutive changes of one kind, each record's together. */
interface Segment {
  kind: 'upsert' | 'delete';
  changes: Map<string, Change>;
}

/** What became of one event as its records are settled. */
interface EventLedger {
  /** The records it names. */
  recordIds: readonly string[];
  /** Set for an event no record of which is looked at. */
  whole?: EventResult;
  /** What became of each record settled, by its id. */
  settled: Map<string, RecordResult>;
}

/** What a flush is written into as its changes are. */
interface Ledger {
  perEvent: EventLedger[];
  held: HeldChange[];
  written: WrittenChange[];
}

/** The records found of some deletions. */
interface DeletionsFound {
  toDelete: Array<{
    change: Change;
    targetId: string;
    /**
     * When it had last been edited, and what the change comes to if someone
     * edits it before its delete goes; absent when it is deleted all the same.
     */
    unlessEdited?: { readAt: number; otherwise: (lastModified: string) => void };
  }>;
  /**
   * Those not to send on their own, each with what it is told if the target
   * still holds it once the others went: one deleted with the record it hangs
   * from is gone, whatever kept it.
   */
  keptBy: Array<{ change: Change; targetId: string; otherwise: () => void }>;
}

export function isDeletion(changeType: string): boolean {
  return changeType === 'DELETE' || changeType === 'GAP_DELETE';
}

export function isWholeRecord(changeType: string): boolean {
  return changeType === 'CREATE' || changeType === 'UNDELETE';
}

/**
 * A Salesforce date-time as epoch milliseconds. REST answers `+0000`, which
 * not every parser reads as an offset.
 */
export function parseSalesforceDate(value: unknown): number | null {
  if (typeof value !== 'string' || value === '') return null;
  const normalized = value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const time = Date.parse(normalized);
  return Number.isNaN(time) ? null : time;
}

/** A query row without jsforce's `attributes` envelope, which is never a field. */
function withoutAttributes(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'attributes'));
}

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

/**
 * A key as the target record is looked up by. The org compares a text
 * external id without regard to case, in the read as in the upsert, so the
 * lookup does too; an 18-character Id stays unique folded.
 */
function keyOf(value: unknown): string {
  return String(value).toLowerCase();
}

/**
 * Writes the changes of one watched object to the target, through the path a
 * Sync run writes with.
 *
 * A change is addressed to its target record by the plan's key. Before
 * anything is written the target record is read: when it was edited after the
 * change was made — and not by this session — the change collides with that
 * edit, and the conflict strategy decides. `source_wins` writes anyway;
 * `target_wins` keeps the edit, and so does `newest_wins`, since the target's
 * edit is by definition the newer one; `merge` writes only what the source did
 * not clear; `manual` holds the change for a decision. An edit made between
 * that reading and the write goes by the strategy too (`lateChanges.ts`): under
 * any but `source_wins`, a record the target holds is written by an update of
 * its own Id, which the org takes held to a date.
 *
 * The direct relation of a contact with its account is each org's own, made by
 * the platform as it takes the contact, under no common Id and with no key: a
 * change of one its key finds no record for goes, by an update, to the one the
 * target holds of the same contact and account, as a Sync run gives it. Sent
 * as a record of its own, the target refused it as a second one. So does a
 * change of the contact of a person account, to the one the target holds with
 * its account (`personContactChanges.ts`).
 *
 * A change of the copy of an event in an invitee's calendar is not written, nor
 * is the row of a series created (`calendarChanges.ts`).
 */
export class RealtimeApplier {
  private readonly mapping = new FieldMappingService();
  private readonly transforms = new TransformPipeline();
  private readonly objectConfig: SyncObjectConfig;
  private readonly say: Say;
  /** The source's fields the changes go without, read masked: see `ApplierDeps.maskedSourceFields`. */
  private masked: ReadonlySet<string> = new Set();

  /**
   * @param plan - How the object's changes are written.
   * @param deps - Both orgs, the write path and the collision rule.
   */
  constructor(
    readonly plan: ApplyPlan,
    private readonly deps: ApplierDeps,
  ) {
    this.say = deps.say ?? inEnglish;
    this.objectConfig = {
      objectApiName: plan.objectApiName,
      operation: plan.keyField === 'Id' ? 'update' : 'upsert',
      externalIdField: plan.keyField,
      fieldMappings: [],
      transformRules: plan.transformRules,
      excludedFields: [],
      addOnFields: [],
      batchSize: READ_CHUNK,
      insertOrder: 0,
    };
  }

  /**
   * What neutralizes the emails and phone numbers of the changes written, as
   * a Sync run's are by default: the session's, unless the saved Sync
   * configuration the object is written by keeps them as read. Real-time
   * wrote them as read, whatever the configuration said: a change of a
   * contact replicated into a sandbox whose flows email the contacts they are
   * written for reached the real person.
   */
  private get contactPoints(): ContactPointNeutralizer | undefined {
    return this.plan.keepContactPoints === true ? undefined : this.deps.contactPoints;
  }

  /**
   * Write the changes of a flush, in the order they were made.
   *
   * @param events - Change events of this object, oldest first.
   */
  async apply(events: readonly ChangeEvent[]): Promise<Applied> {
    const ledger = ledgerOf(events);
    await this.readMasked();
    for (const segment of this.segmentsOf(events, ledger.perEvent)) {
      const changes = [...segment.changes.values()];
      const report = reportIn(ledger);
      try {
        if (segment.kind === 'upsert') {
          await this.applyUpserts(changes, report, ledger.held, ledger.written);
        } else {
          const found = await this.findDeletions(changes, report, ledger);
          const sent = await this.carrier.send(this.wantedOf(found), readAtOf(found));
          await this.settleDeletions(found, sent, report, ledger);
        }
      } catch (err: unknown) {
        // A read or a describe the org refused: every change of the segment
        // is reported with that answer rather than dropped, but for those
        // settled before it, written or held already.
        const error = extractErrorMessage(err);
        for (const change of changes) {
          if (!isSettled(change, ledger)) report(change, { outcome: 'failed', error });
        }
      }
    }

    return this.appliedOf(ledger);
  }

  /**
   * Find in the target the records some deletions name, sent with those of the
   * other objects of their batch ({@link carrier}).
   *
   * @param events - Deletions of this object, oldest first.
   */
  async deletions(events: readonly ChangeEvent[]): Promise<FoundDeletions> {
    const ledger = ledgerOf(events);
    const report = reportIn(ledger);
    await this.readMasked();
    const segments = this.segmentsOf(events, ledger.perEvent);
    const changes = segments.flatMap((segment) => [...segment.changes.values()]);
    const found = await this.findDeletions(changes, report, ledger);
    return {
      ids: this.wantedOf(found).get(this.plan.objectApiName) ?? [],
      readAt: readAtOf(found),
      settle: async (sent) => {
        await this.settleDeletions(found, sent, report, ledger);
        return this.appliedOf(ledger);
      },
    };
  }

  /** What each event came to. A record nothing was said of is not said to be written. */
  private appliedOf({ perEvent, held, written }: Ledger): Applied {
    const unsaid: RecordResult = {
      outcome: 'failed',
      error: this.say(SESSION_TEXTS.noAnswerForRecord),
    };
    return {
      results: perEvent.map(
        ({ recordIds, whole, settled }) =>
          whole ?? eventResultOf(recordIds.map((id) => [id, settled.get(id) ?? unsaid])),
      ),
      held,
      written,
    };
  }

  /** What deletes in the target: the session's, or one of this object alone. */
  get carrier(): SessionDeletions {
    this.own ??= this.deps.deletions ?? new SessionDeletions(this.deps);
    return this.own;
  }

  private own: SessionDeletions | undefined;

  private async readMasked(): Promise<void> {
    const { maskedSourceFields } = this.deps;
    if (!maskedSourceFields) return;
    this.masked = new Set(
      await maskedSourceFields(this.plan.objectApiName).catch((): readonly string[] => []),
    );
  }

  /**
   * The changes of a flush: consecutive ones of one kind are written together,
   * and a record changed twice is written once, with its latest values; a run
   * of creations never overtakes a deletion made before it.
   */
  private segmentsOf(events: readonly ChangeEvent[], perEvent: EventLedger[]): Segment[] {
    const segments: Segment[] = [];
    events.forEach((event, index) => {
      if (event.changeType === 'GAP_OVERFLOW') {
        perEvent[index].whole = { outcome: 'failed', error: this.say(SESSION_TEXTS.overflow) };
        return;
      }
      if (event.recordIds.length === 0) {
        perEvent[index].whole = { outcome: 'failed', error: this.say(SESSION_TEXTS.noRecordNamed) };
        return;
      }
      const kind = isDeletion(event.changeType) ? 'delete' : 'upsert';
      if (kind === 'delete' && !this.plan.applyDeletes) {
        perEvent[index].whole = { outcome: 'deletes-off' };
        return;
      }
      let segment = segments[segments.length - 1];
      if (!segment || segment.kind !== kind) {
        segment = { kind, changes: new Map() };
        segments.push(segment);
      }
      for (const recordId of event.recordIds) {
        const seen = segment.changes.get(recordId);
        if (seen) {
          seen.eventIndexes.push(index);
          seen.earlierReplayIds.push(Math.min(seen.replayId, event.replayId));
          seen.values = { ...seen.values, ...event.values };
          seen.full = seen.full || isWholeRecord(event.changeType);
          seen.needsRead = seen.needsRead || event.changeType.startsWith('GAP_');
          for (const field of event.diffFields ?? []) seen.diffFields.add(field);
          seen.commitTimestamp = Math.min(seen.commitTimestamp, event.commitTimestamp);
          seen.replayId = Math.max(seen.replayId, event.replayId);
        } else {
          segment.changes.set(recordId, {
            recordId,
            eventIndexes: [index],
            changeType: event.changeType,
            full: isWholeRecord(event.changeType),
            needsRead: event.changeType.startsWith('GAP_') && kind === 'upsert',
            diffFields: new Set(event.diffFields ?? []),
            values: { ...event.values },
            commitTimestamp: event.commitTimestamp,
            replayId: event.replayId,
            earlierReplayIds: [],
          });
        }
      }
    });
    return segments;
  }

  /**
   * Decide a held change.
   *
   * @param change - The change as it was held.
   * @param resolution - `source_wins` writes it, `merge` writes what it did not
   *   clear, `target_wins` and `newest_wins` keep the target, `manual` writes
   *   the values picked field by field, those picked from the target left as
   *   they are — no other picked writes nothing.
   * @param fieldResolutions - The picks of a `manual` resolution.
   */
  async resolve(
    change: HeldChange,
    resolution: ConflictStrategy,
    fieldResolutions?: Record<string, FieldResolution>,
  ): Promise<Resolution> {
    const keyValue = change.record[this.plan.keyField];
    let values: Record<string, unknown> | null;
    if (change.kind === 'delete' && (resolution === 'manual' || resolution === 'merge')) {
      // Taken as a decision, it said resolved and left the record as it was.
      return {
        success: false,
        resolvedValues: {},
        error: this.say(SESSION_TEXTS.deletionDecidedWhole),
      };
    }
    if (change.kind === 'delete') {
      values = resolution === 'source_wins' ? {} : null;
    } else {
      values = this.resolvedValues(change, resolution, fieldResolutions);
    }
    if (values === null) return { success: true, resolvedValues: {} };

    try {
      const { targetId } = change;
      if (change.kind === 'delete') {
        const { objectApiName } = this.plan;
        const shownAt = parseSalesforceDate(change.targetLastModified);
        const sent = await this.carrier.send(
          new Map([[objectApiName, [targetId]]]),
          // An epoch is a date the target did not say: nothing to compare with.
          new Map(shownAt ? [[targetId, shownAt]] : []),
        );
        const outcome = sent.answerOf(targetId);
        const since = outcome.success ? undefined : sent.editedAt(targetId);
        if (since !== undefined) {
          const targetLastModified = new Date(since).toISOString();
          return this.editedSinceShown(change, { targetId, targetValues: {}, targetLastModified });
        }
        return outcome.success
          ? {
              success: true,
              resolvedValues: { Id: targetId },
              left: { deleted: true, targetId, values: {}, editedAt: 0 },
            }
          : {
              success: false,
              resolvedValues: {},
              error: outcome.errors[0] ?? this.say(SESSION_TEXTS.deleteRefused),
            };
      }
      const record = await this.coerced({ ...values, [this.plan.keyField]: keyValue });
      // Decided on what the page showed, minutes or hours ago at times: an
      // edit made since is written over by no decision that did not see it.
      const madeAgain = change.targetDeleted === true && this.plan.keyField !== 'Id';
      const decided = {
        record,
        ...(madeAgain
          ? {}
          : {
              targetId,
              before: { ...change.targetValues, LastModifiedDate: change.targetLastModified },
            }),
      };
      const late = new LateChanges('manual', this.plan.keyField, [decided]);
      const keyed = change.byItsId || this.plan.objectApiName === ACCOUNT_CONTACT_RELATION;
      const outcome = madeAgain
        ? await this.writeOne(this.objectConfig, record, late.leaves)
        : await this.writeOne(this.updateConfig, this.byItsId(decided, keyed), late.leaves);
      const since = late.of(decided)?.held;
      if (since) {
        const shown = Object.keys(change.targetValues).filter((field) => field in since);
        return this.editedSinceShown(change, {
          targetId: String(since['Id']),
          targetValues: Object.fromEntries(shown.map((field) => [field, since[field] ?? null])),
          targetLastModified: editedAt(since),
        });
      }
      if (!outcome.success) {
        return {
          success: false,
          resolvedValues: {},
          error: this.refusalOf(outcome) ?? this.say(SESSION_TEXTS.writeRefused),
        };
      }
      const id = outcome.id ?? targetId;
      this.noteCopied([[change.recordId, id]]);
      const found = late.lastHeld(decided);
      const theirs = found ? await this.editedByAnother(found) : 0;
      const fields = Object.keys(record).filter((field) => field !== this.plan.keyField);
      const [own] = await this.rememberWrites(new Map([[id, theirs]]), fields);
      const written = this.writtenOf(record, outcome, false);
      if (written.outcome === 'failed') {
        return {
          success: false,
          resolvedValues: {},
          error: written.error ?? this.say(SESSION_TEXTS.writeRefused),
        };
      }
      const out = new Set((written.leftOut ?? []).map(({ field }) => field));
      const at = own && parseSalesforceDate(own['LastModifiedDate']);
      return {
        success: true,
        resolvedValues: Object.fromEntries(Object.entries(record).filter(([f]) => !out.has(f))),
        ...(written.leftOut ? { leftOut: written.leftOut } : {}),
        left: {
          targetId: id,
          ...(madeAgain && outcome.created !== false ? { created: true as const } : {}),
          // As the target took them: a number made fictional, a text its automation rewrote.
          values: Object.fromEntries(
            fields
              .filter((field) => !out.has(field))
              .map((field) => [field, own && field in own ? own[field] : record[field]]),
          ),
          ...(at ? { at } : {}),
          editedAt: theirs,
        },
      };
    } catch (err: unknown) {
      return { success: false, resolvedValues: {}, error: extractErrorMessage(err) };
    }
  }

  /**
   * A decision that wrote nothing over an edit made since the page showed the
   * record, and what it holds now: of one to delete, its date alone.
   */
  private editedSinceShown({ kind }: HeldChange, now: NonNullable<Resolution['now']>): Resolution {
    const { editedSinceShown, editedSinceDeletionShown } = SESSION_TEXTS;
    return {
      success: false,
      resolvedValues: {},
      error: this.say(kind === 'delete' ? editedSinceDeletionShown : editedSinceShown),
      now,
    };
  }

  /** The values a resolution writes, without the key; `null` when it writes nothing. */
  private resolvedValues(
    change: HeldChange,
    resolution: ConflictStrategy,
    fieldResolutions?: Record<string, FieldResolution>,
  ): Record<string, unknown> | null {
    const fields = Object.fromEntries(
      Object.entries(change.record).filter(([field]) => field !== this.plan.keyField),
    );
    switch (resolution) {
      case 'source_wins':
        return fields;
      case 'merge': {
        const kept = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== null));
        return Object.keys(kept).length > 0 ? kept : null;
      }
      case 'manual': {
        const picked = Object.fromEntries(
          Object.entries(fieldResolutions ?? {})
            .filter(([field, choice]) => field in fields && pickWrites(choice))
            .map(([field, choice]) => [field, choice.value]),
        );
        return Object.keys(picked).length > 0 ? picked : null;
      }
      case 'target_wins':
      case 'newest_wins':
        return null;
    }
  }

  /** A typed-in value turned into what the target field holds. */
  private async coerced(record: Record<string, unknown>): Promise<Record<string, unknown>> {
    const described = await this.deps.target.describe(this.plan.objectApiName);
    const types = new Map(described.fields.map((f) => [f.name, f.type ?? '']));
    const result: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(record)) {
      const type = types.get(field) ?? '';
      if (typeof value === 'string' && type === 'boolean') {
        result[field] = value.trim().toLowerCase() === 'true';
      } else if (typeof value === 'string' && NUMERIC_TYPES.has(type) && value.trim() !== '') {
        const n = Number(value);
        result[field] = Number.isNaN(n) ? value : n;
      } else {
        result[field] = value;
      }
    }
    return result;
  }

  /**
   * What a write the target took came to for a change: a record sent again
   * without the fields it refused went in without them. One left with its key
   * alone wrote nothing of the change onto a record the target held; onto none,
   * it created one, which the target now has.
   *
   * @param absent - Whether the target held no such record before the write,
   *   for a write that does not say what it created.
   */
  private writtenOf(
    record: Record<string, unknown>,
    outcome: OperationOutcome,
    absent: boolean,
  ): RecordResult {
    const leftOut = outcome.leftOut ?? [];
    if (leftOut.length === 0) return { outcome: 'applied' };
    const out = new Set(leftOut.map(({ field }) => field));
    const kept = Object.keys(record).filter((f) => f !== this.plan.keyField && !out.has(f));
    if (kept.length > 0 || (outcome.created ?? absent)) return { outcome: 'applied', leftOut };
    const named = leftOut
      .map(({ field, reason }) => `${field} (${reason ?? this.say(SESSION_TEXTS.notInTarget)})`)
      .join(', ');
    return {
      outcome: 'failed',
      error: this.say(SESSION_TEXTS.everyFieldRefused, { fields: named }),
      leftOut,
    };
  }

  /** Tell the source record of each copy written, for an object found by a key (`ApplierDeps.copied`). */
  private noteCopied(pairs: ReadonlyArray<readonly [source: string, copy: string]>): void {
    if (this.plan.keyField !== 'Id' && pairs.length > 0) {
      this.deps.copied?.(this.plan.objectApiName, pairs);
    }
  }

  /**
   * The update of a record the target holds, by its own Id. The key goes with
   * it where the record was not found by it, and may not have it yet: `keyed`.
   */
  private byItsId(
    { record, targetId }: { record: Record<string, unknown>; targetId?: string },
    keyed: boolean | undefined,
  ): Record<string, unknown> {
    const { [this.plan.keyField]: key, ...fields } = record;
    return { ...fields, ...(keyed ? { [this.plan.keyField]: key } : {}), Id: targetId };
  }

  /** The target's words on a record it did not take. */
  private refusalOf({ errors }: OperationOutcome): string | undefined {
    return errors[0] === CHANGED_EACH_TIME ? this.say(SESSION_TEXTS.changedEachTime) : errors[0];
  }

  /** How a record the target holds is written by its own Id. */
  private get updateConfig(): SyncObjectConfig {
    return { ...this.objectConfig, operation: 'update', externalIdField: 'Id' };
  }

  private async writeOne(
    config: SyncObjectConfig,
    record: Record<string, unknown>,
    leaves: LeavesToTarget,
  ): Promise<OperationOutcome> {
    const { outcomes } = await this.deps.write(
      { ...config, batchSize: 1 },
      [record],
      this.contactPoints,
      leaves,
    );
    return outcomes[0] ?? { success: false, errors: [this.say(SESSION_TEXTS.noAnswer)] };
  }

  /**
   * What the target answered of `records`, sent in one write. One that throws
   * answers for each of its own alone: the writes before it are told as made.
   */
  private async sent(
    config: SyncObjectConfig,
    records: Record<string, unknown>[],
    leaves: LeavesToTarget | undefined,
  ): Promise<OperationOutcome[]> {
    try {
      return (await this.deps.write(config, records, this.contactPoints, leaves)).outcomes;
    } catch (err: unknown) {
      const errors = [extractErrorMessage(err)];
      return records.map(() => ({ success: false, errors }));
    }
  }

  /** Creations, updates, restores. */
  private async applyUpserts(
    changes: Change[],
    report: (change: Change, result: RecordResult) => void,
    held: HeldChange[],
    written: WrittenChange[],
  ): Promise<void> {
    const object = this.plan.objectApiName;
    const fields = new Map(
      (await this.deps.target.describe(object)).fields.map((f) => [f.name, f] as const),
    );
    if (this.plan.keyField !== 'Id' && !fields.has(this.plan.keyField)) {
      throw new Error(this.say(SESSION_TEXTS.noKeyField, { object, field: this.plan.keyField }));
    }

    // A GAP event carries no value: the record is read back whole.
    await this.readWhole(
      changes.filter((c) => c.needsRead),
      report,
    );
    let pending = changes.filter((c) => !c.needsRead || c.full);
    // A long text sent as a difference is read whole.
    const read = await this.readDiffs(pending, report);
    pending = pending.filter((c) => read.has(c.recordId));
    const calendar = await this.leftInTheCalendar(pending, report, false);
    pending = calendar.left;

    const keys = await this.keysOf(pending, report, false);
    pending = pending.filter((c) => keys.has(c.recordId));

    const targetRows = await this.readTarget([...new Set([...keys.values()])], fields, [
      ...this.writtenFieldsOf(pending, keys),
      ...(mayBePersonContacts(object, fields) ? [PERSON_ACCOUNT_FLAG] : []),
      ...(isPricebookEntry(object) ? [AT_THE_STANDARD_PRICE] : []),
      COPY_FLAG,
    ]);

    const unfound = pending.filter((change) => !targetRows.has(keyOf(keys.get(change.recordId))));
    const direct = await this.directRelationsMet(unfound, fields, keys);
    for (const [recordId, met] of await this.personContactsMet(unfound, fields, keys)) {
      if ('row' in met) direct.set(recordId, met.row);
      else {
        const change = pending.find((one) => one.recordId === recordId);
        if (change) report(change, { outcome: 'failed', error: met.error });
        pending = pending.filter((one) => one !== change);
      }
    }

    const toWrite: Array<{
      change: Change;
      record: Record<string, unknown>;
      targetId?: string;
      /** The target's record as read here; absent when it holds none. */
      before?: Readonly<Record<string, unknown>>;
      /** Set for a record found otherwise than by its key, written by its own Id. */
      direct?: true;
    }> = [];
    const incomplete: Change[] = [];
    for (const change of pending) {
      const key = keys.get(change.recordId);
      const rows = targetRows.get(keyOf(key)) ?? [];
      if (rows.length > 1) {
        report(change, {
          outcome: 'failed',
          error: this.say(SESSION_TEXTS.severalFound, {
            count: rows.length,
            object,
            field: this.plan.keyField,
            key: String(key),
          }),
        });
        continue;
      }
      // A relation, or the contact of a person account: see `direct`.
      const relation = direct.get(change.recordId);
      const row = rows[0] ?? relation;
      if (row && isCopyForAnInvitee(object, row)) {
        report(change, { outcome: 'event-copy' });
        continue;
      }
      if (!row) {
        const notCreated = calendar.notCreated.get(change.recordId);
        if (notCreated) {
          report(change, notCreated);
        } else if (this.plan.keyField === 'Id') {
          report(change, {
            outcome: 'failed',
            error: this.matchedOnFieldsOnly('write') ?? this.say(SESSION_TEXTS.madeSinceCopied),
          });
        } else if (!change.full) {
          // An update of a record the target does not have yet: written as
          // it stands in the source, or the target would get a record made of
          // one changed field.
          incomplete.push(change);
        } else {
          toWrite.push({ change, record: this.recordFor(change, key, fields, false) });
        }
        continue;
      }

      const targetId = String(row['Id']);
      const record = this.recordFor(change, key, fields, true);
      if (mayBePersonContacts(object, fields) && isPersonAccountRow(row)) {
        for (const field of HELD_BY_ITS_ACCOUNT) delete record[field];
      }
      // With no field the target lets it write, a change sends nothing: its key
      // alone would date the record anew. One found otherwise is given its key.
      const byItsKey = relation === undefined || this.plan.keyField === 'Id';
      if (byItsKey && Object.keys(record).length === 1) {
        report(change, { outcome: 'nothing-to-write' });
        continue;
      }
      const asMade = relation !== undefined && asThePlatformMadeIt(row);
      const collides = !asMade && (await this.editedByAnother(row)) > change.commitTimestamp;
      const byItsId = relation !== undefined ? { direct: true as const } : {};
      const found = { targetId, before: row, ...byItsId };
      if (!collides) {
        toWrite.push({ change, record, ...found });
        continue;
      }
      switch (this.deps.conflictStrategy) {
        case 'source_wins':
          toWrite.push({ change, record, ...found });
          break;
        case 'merge': {
          const kept = Object.fromEntries(
            Object.entries(record).filter(([f, v]) => v !== null || f === this.plan.keyField),
          );
          if (Object.keys(kept).length > 1) {
            toWrite.push({ change, record: kept, ...found });
          } else report(change, { outcome: 'kept-target' });
          break;
        }
        case 'manual':
          held.push({ ...this.held(change, 'upsert', record, row, fields), ...byIdIn(relation) });
          report(change, { outcome: 'held' });
          break;
        case 'target_wins':
        case 'newest_wins':
          report(change, { outcome: 'kept-target' });
          break;
      }
    }

    if (incomplete.length > 0) {
      for (const change of incomplete) change.needsRead = true;
      await this.readWhole(incomplete, report);
      for (const change of incomplete.filter((c) => c.full)) {
        toWrite.push({
          change,
          record: this.recordFor(change, keys.get(change.recordId), fields, false),
        });
      }
    }

    const { conflictStrategy } = this.deps;
    const late =
      conflictStrategy === 'source_wins'
        ? undefined
        : new LateChanges(conflictStrategy, this.plan.keyField, toWrite);
    /** The records written, each with what the write found there. */
    const writtenOver = new Map<string, Readonly<Record<string, unknown>> | undefined>();
    const settle = (w: (typeof toWrite)[number], outcome: OperationOutcome | undefined): void => {
      const since = late?.of(w);
      if (since && !since.record) {
        if (conflictStrategy === 'manual') {
          const row = { ...w.before, ...since.held };
          held.push({
            ...this.held(w.change, 'upsert', w.record, row, fields),
            ...byIdIn(w.direct),
          });
          report(w.change, { outcome: 'held' });
        } else report(w.change, { outcome: 'kept-target' });
        return;
      }
      const record = since?.record ?? w.record;
      if (outcome?.success) {
        const result = this.writtenOf(record, outcome, w.targetId === undefined);
        report(w.change, result);
        if (result.outcome === 'applied') {
          const { recordId, replayId } = w.change;
          const fields = Object.keys(record).filter((field) => field !== this.plan.keyField);
          const made = outcome.created ?? w.targetId === undefined;
          written.push({ recordId, replayId, fields, did: made ? 'created' : 'updated' });
        }
        const id = outcome.id ?? w.targetId;
        const over = late?.lastHeld(w) ?? w.before;
        const asMade = w.direct && over && asThePlatformMadeIt({ ...w.before, ...over });
        if (id) writtenOver.set(id, asMade ? undefined : over);
      } else {
        report(w.change, {
          outcome: 'failed',
          error: (outcome && this.refusalOf(outcome)) ?? this.say(SESSION_TEXTS.noAnswerForRecord),
        });
      }
    };
    const created = toWrite.filter((w) => w.targetId === undefined);
    const lost =
      created.length > 0 && this.plan.keyField !== 'Id'
        ? await this.deps.copiesLost?.(
            this.objectConfig,
            created.map((w) => ({ ...w.record, Id: w.change.recordId })),
          )
        : undefined;
    const writing = toWrite.filter((w) => {
      if (w.targetId !== undefined || !lost?.has(w.change.recordId)) return true;
      report(w.change, {
        outcome: 'failed',
        error: this.say(SESSION_TEXTS.keyAnonymized, { object, field: this.plan.keyField }),
      });
      return false;
    });
    /** Told of a record found by its key or created, but one left to the target whole. */
    const noteCopies = (sent: typeof toWrite, outcomes: OperationOutcome[]): void =>
      this.noteCopied(
        sent.flatMap((w, i): Array<readonly [string, string]> => {
          const copy = outcomes[i]?.success ? (outcomes[i].id ?? w.targetId) : undefined;
          const since = late?.of(w);
          if (copy === undefined || w.direct || (since && !since.record)) return [];
          return [[w.change.recordId, copy]];
        }),
      );
    // By its Id, a record found otherwise than by its key, and any the target
    // holds that an edit made since may keep: only an update by Id is held to
    // a date.
    const updated = (w: (typeof toWrite)[number]): boolean =>
      w.direct === true || (late !== undefined && w.targetId !== undefined);
    for (const turn of priceTurns(object, writing)) {
      const byKey = turn.filter((w) => !updated(w));
      if (byKey.length > 0) {
        const records = byKey.map((w) => w.record);
        const outcomes = await this.sent(this.objectConfig, records, late?.leaves);
        noteCopies(byKey, outcomes);
        byKey.forEach((w, i) => settle(w, outcomes[i]));
      }
      const byId = turn.filter(updated);
      if (byId.length > 0) {
        const records = byId.map((w) => this.byItsId(w, w.direct));
        const outcomes = await this.sent(this.updateConfig, records, late?.leaves);
        noteCopies(byId, outcomes);
        byId.forEach((w, i) => settle(w, outcomes[i]));
      }
    }
    const theirs = new Map<string, number>();
    for (const [id, found] of writtenOver) {
      theirs.set(id, found ? await this.editedByAnother(found) : 0);
    }
    await this.rememberWrites(theirs);
  }

  /**
   * Of the changes of relations the plan's key finds no record for, the
   * direct relation the target holds of the same contact and account, by the
   * source record's id, with what the change would write and its dates. The
   * two are told by the change, or read back from the source, where an update
   * names neither.
   */
  private async directRelationsMet(
    changes: Change[],
    fields: ReadonlyMap<string, DescribedField>,
    keys: Map<string, unknown>,
  ): Promise<Map<string, Readonly<Record<string, unknown>>>> {
    const met = new Map<string, Readonly<Record<string, unknown>>>();
    if (this.plan.objectApiName !== ACCOUNT_CONTACT_RELATION || changes.length === 0) return met;
    const pairs = [CONTACT_FIELD, ACCOUNT_FIELD];
    const unsaid = changes.filter((change) => pairs.some((name) => isBlank(change.values[name])));
    const read =
      unsaid.length > 0
        ? await this.readSource(
            unsaid.map((change) => change.recordId),
            ['Id', ...pairs].join(', '),
            false,
          )
        : new Map<string, Record<string, unknown>>();
    const found = await directRelationsOf({
      config: { operation: 'insert' },
      rows: changes.map((change, at) => {
        const values = { ...change.values };
        for (const name of pairs) values[name] ??= read.get(change.recordId)?.[name];
        return { at, payload: this.mapped({ ...change, values }) };
      }),
      fields: [
        ...this.writtenFieldsOf(changes, keys).filter((name) => fields.has(name)),
        ...stampFieldsOf(fields),
      ],
      links: { contactWritten: () => undefined },
      query: (soql) => this.deps.target.query(soql),
    });
    for (const [at, { held }] of found) if (held) met.set(changes[at].recordId, held);
    return met;
  }

  /**
   * Of the changes of contacts the plan's key finds no record for, those of
   * person accounts, by the source record's id: see `personContactsMet`.
   */
  private async personContactsMet(
    changes: Change[],
    fields: ReadonlyMap<string, DescribedField>,
    keys: Map<string, unknown>,
  ): Promise<Map<string, PersonContactMet>> {
    if (changes.length === 0 || !mayBePersonContacts(this.plan.objectApiName, fields)) {
      return new Map();
    }
    const { source, target, accountKey } = this.deps;
    return personContactsMet({
      changes,
      source,
      target,
      ...(accountKey ? { accountKey } : {}),
      fields: [
        ...this.writtenFieldsOf(changes, keys).filter((name) => fields.has(name)),
        PERSON_ACCOUNT_FLAG,
        ...stampFieldsOf(fields),
      ],
      say: this.say,
    });
  }

  /** The objects whose records the target deletes with a record of this one, when the plan deletes any. */
  async takenAlong(): Promise<ReadonlySet<string>> {
    if (!this.plan.applyDeletes) return new Set();
    const { childRelationships } = await this.deps.target.describe(this.plan.objectApiName);
    return new Set(
      (childRelationships ?? [])
        .filter(({ cascadeDelete }) => cascadeDelete === true)
        .map(({ childSObject }) => childSObject),
    );
  }

  /** The records of the target some deletions name, and what is told of the others. */
  private async findDeletions(
    changes: Change[],
    report: (change: Change, result: RecordResult) => void,
    { held, written }: Ledger,
  ): Promise<DeletionsFound> {
    const found: DeletionsFound = { toDelete: [], keptBy: [] };
    if (changes.length === 0) return found;
    const object = this.plan.objectApiName;
    const fields = new Map(
      (await this.deps.target.describe(object)).fields.map((f) => [f.name, f] as const),
    );
    // Under a common Id a copy taken back is the target's own; by another key,
    // which a copy shares with its event, the event itself would go.
    const named =
      this.plan.keyField === 'Id'
        ? changes
        : (await this.leftInTheCalendar(changes, report, true)).left;
    const keys = await this.keysOf(named, report, true);
    const pending = named.filter((c) => keys.has(c.recordId));
    const targetRows = await this.readTarget(
      [...new Set([...keys.values()])],
      fields,
      mayBePersonContacts(object, fields) ? [PERSON_ACCOUNT_FLAG] : [],
    );

    for (const change of pending) {
      const key = keys.get(change.recordId);
      const rows = targetRows.get(keyOf(key)) ?? [];
      if (rows.length > 1) {
        report(change, {
          outcome: 'failed',
          error: this.say(SESSION_TEXTS.severalFound, {
            count: rows.length,
            object,
            field: this.plan.keyField,
            key: String(key),
          }),
        });
        continue;
      }
      const row = rows[0];
      if (row && isPersonAccountRow(row)) {
        const otherwise = (): void =>
          report(change, {
            outcome: 'failed',
            error: this.say(SESSION_TEXTS.deletedWithItsAccount),
          });
        found.keptBy.push({ change, targetId: String(row['Id']), otherwise });
        continue;
      }
      if (!row) {
        // The copy a run of the configuration made of it by those fields is
        // under another Id, and still there.
        const elsewhere = this.matchedOnFieldsOnly('delete');
        if (elsewhere !== undefined) {
          report(change, { outcome: 'failed', error: elsewhere });
          continue;
        }
        // Nothing left to delete: the target is where the source is.
        report(change, { outcome: 'nothing-to-write' });
        written.push({ recordId: change.recordId, replayId: change.replayId });
        continue;
      }
      const targetId = String(row['Id']);
      const edited = parseSalesforceDate(row['LastModifiedDate']);
      const collides = (await this.editedByAnother(row)) > change.commitTimestamp;
      if (this.deps.conflictStrategy === 'source_wins') {
        found.toDelete.push({ change, targetId });
        continue;
      }
      const otherwise = (lastModified = row['LastModifiedDate']): void => {
        if (this.deps.conflictStrategy === 'manual') {
          const now = { ...row, LastModifiedDate: lastModified };
          held.push(this.held(change, 'delete', { [this.plan.keyField]: key }, now, fields));
          report(change, { outcome: 'held' });
        } else report(change, { outcome: 'kept-target' });
      };
      if (collides) found.keptBy.push({ change, targetId, otherwise: () => otherwise() });
      else {
        const unlessEdited = edited === null ? undefined : { readAt: edited, otherwise };
        found.toDelete.push({ change, targetId, ...(unlessEdited ? { unlessEdited } : {}) });
      }
    }
    return found;
  }

  /** The ids to delete, under their object: none when there is none. */
  private wantedOf({ toDelete }: DeletionsFound): Map<string, string[]> {
    const ids = toDelete.map(({ targetId }) => targetId);
    return new Map(ids.length > 0 ? [[this.plan.objectApiName, ids]] : []);
  }

  /** Report what the target answered of the records found, once every deletion went. */
  private async settleDeletions(
    { toDelete, keptBy }: DeletionsFound,
    { answerOf, editedAt, any }: DeletionsSent,
    report: (change: Change, result: RecordResult) => void,
    { written, held }: Ledger,
  ): Promise<void> {
    const heldBefore = held.length;
    const gone = ({ recordId, replayId }: Change): void =>
      void written.push({ recordId, replayId, did: 'deleted' });
    for (const { change, targetId, unlessEdited } of toDelete) {
      const { success, errors } = answerOf(targetId);
      const since = success ? undefined : editedAt(targetId);
      if (unlessEdited && since !== undefined) {
        unlessEdited.otherwise(new Date(since).toISOString());
        continue;
      }
      if (success) gone(change);
      report(
        change,
        success
          ? { outcome: 'applied' }
          : {
              outcome: 'failed',
              error: errors[0] ?? this.say(SESSION_TEXTS.noAnswerForRecord),
            },
      );
    }
    const ids = keptBy.map(({ targetId }) => targetId);
    const still = any && ids.length > 0 ? await this.stillHeld(ids) : new Set(ids);
    for (const { change, targetId, otherwise } of keptBy) {
      if (still.has(targetId)) {
        otherwise();
        continue;
      }
      gone(change);
      report(change, { outcome: 'applied' });
    }
    await this.sayWhatGoesWith(held.slice(heldBefore));
  }

  /** Say of deletions held for a decision what the target would delete along with each record. */
  private async sayWhatGoesWith(held: readonly HeldChange[]): Promise<void> {
    if (held.length === 0) return;
    const ids = [...new Set(held.map(({ targetId }) => targetId))];
    const goes = await this.carrier.wouldTake(this.plan.objectApiName, ids);
    for (const change of held) Object.assign(change, goes.get(change.targetId));
  }

  /** Of `ids`, those the target still holds; all of them when it does not say. */
  private async stillHeld(ids: readonly string[]): Promise<ReadonlySet<string>> {
    const held = new Set<string>();
    try {
      const object = sanitizeSoqlObjectName(this.plan.objectApiName);
      for (const list of idLists(ids, READ_CHUNK)) {
        const rows = await this.deps.target.query(`SELECT Id FROM ${object} WHERE Id IN (${list})`);
        for (const row of rows) held.add(String(row['Id']));
      }
    } catch {
      return new Set(ids);
    }
    return held;
  }

  /**
   * Why a change found no record by its Id when the saved configuration
   * matches the object on fields, and what copies it, or `undefined` for an
   * object it matches otherwise.
   */
  private matchedOnFieldsOnly(change: 'write' | 'delete'): string | undefined {
    const { objectApiName, matchedOnFields } = this.plan;
    if (!matchedOnFields) return undefined;
    return this.say(
      change === 'write' ? SESSION_TEXTS.matchedOnFields : SESSION_TEXTS.deletedMatchedOnFields,
      { object: objectApiName, fields: matchedOnFields.join(', ') },
    );
  }

  /** A held change, as the Conflicts tab shows it. */
  private held(
    change: Change,
    kind: 'upsert' | 'delete',
    record: Record<string, unknown>,
    row: Record<string, unknown>,
    fields: ReadonlyMap<string, DescribedField>,
  ): HeldChange {
    const shown = Object.keys(record).filter((f) => f !== this.plan.keyField);
    const recordName = row[nameFieldAmong(fields) ?? ''];
    return {
      conflictId: `${this.plan.objectApiName}:${change.recordId}:${change.replayId}`,
      objectApiName: this.plan.objectApiName,
      recordId: change.recordId,
      replayId: change.replayId,
      ...(change.earlierReplayIds.length > 0 ? { earlierReplayIds: change.earlierReplayIds } : {}),
      changeType: change.changeType,
      kind,
      record,
      ...(typeof recordName === 'string' && recordName !== '' ? { recordName } : {}),
      targetId: String(row['Id']),
      targetValues: Object.fromEntries(shown.map((f) => [f, row[f] ?? null])),
      targetLastModified: editedAt(row),
    };
  }

  /**
   * The key of each change's target record, by source record id. A change
   * whose key cannot be known is reported and left out.
   */
  private async keysOf(
    changes: Change[],
    report: (change: Change, result: RecordResult) => void,
    deleted: boolean,
  ): Promise<Map<string, unknown>> {
    const { keySource } = this.plan;
    const missing = changes.filter(
      (c) =>
        keySource !== 'Id' && isBlank(c.values[keySource]) && !(keySource in c.values && c.full),
    );
    if (missing.length > 0) {
      const rows = await this.readSource(
        missing.map((c) => c.recordId),
        `Id, ${assertSoqlIdentifier(keySource)}`,
        deleted,
      );
      for (const change of missing) {
        const row = rows.get(change.recordId);
        if (row) change.values = { ...change.values, [keySource]: row[keySource] ?? null };
      }
    }

    const keys = new Map<string, unknown>();
    for (const change of changes) {
      if (keySource !== 'Id' && !(keySource in change.values)) {
        report(change, {
          outcome: 'failed',
          error: deleted
            ? this.say(SESSION_TEXTS.deletedUnreadable)
            : this.say(SESSION_TEXTS.sourceUnreadable),
        });
        continue;
      }
      const key =
        this.plan.keyField === 'Id' ? change.recordId : this.mapped(change)[this.plan.keyField];
      if (isBlank(key)) {
        report(change, {
          outcome: 'failed',
          error: this.say(SESSION_TEXTS.sourceKeyBlank, { field: keySource }),
        });
        continue;
      }
      keys.set(change.recordId, key);
    }
    return keys;
  }

  /**
   * The change as the plan's mapping, transforms and add-ons make it, without
   * the fields the platform copies from another of the record: an email's
   * second sender, which it writes itself (`isCopiedByThePlatform`).
   */
  private mapped(change: Change): Record<string, unknown> {
    const values =
      this.masked.size > 0
        ? Object.fromEntries(Object.entries(change.values).filter(([f]) => !this.masked.has(f)))
        : change.values;
    const sourceShaped: Record<string, unknown> = { ...values, Id: change.recordId };
    let record = this.mapping.apply(
      sourceShaped,
      this.plan.fieldMappings,
      this.plan.excludedFields,
    );
    if (this.plan.keySource !== 'Id' && record[this.plan.keyField] === undefined) {
      record[this.plan.keyField] = sourceShaped[this.plan.keySource];
    }
    record = this.transforms.transformRecord(record, this.objectConfig);
    const { objectApiName, addOnFields } = this.plan;
    return Object.fromEntries(
      Object.entries(this.mapping.applyAddOns(record, addOnFields)).filter(
        ([field]) => !isCopiedByThePlatform(objectApiName, field),
      ),
    );
  }

  /**
   * What a change writes: the fields the target lets the running user write —
   * update them when the record exists, create them when it does not — and the
   * key the write is addressed by.
   *
   * A record created goes without the lookups the platform fills in itself,
   * as every other write of a copy does: an email's task, unless the email is
   * on a case. Sent with the id read from the source, the email is refused,
   * "you cannot modify this field". See `lookupsThePlatformFills`.
   */
  private recordFor(
    change: Change,
    key: unknown,
    fields: ReadonlyMap<string, DescribedField>,
    exists: boolean,
  ): Record<string, unknown> {
    const mapped = this.mapped(change);
    const filled = exists ? [] : lookupsThePlatformFills(this.plan.objectApiName, mapped);
    const record: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(mapped)) {
      if (value === undefined || field === 'Id' || field === this.plan.keyField) continue;
      if (filled.includes(field)) continue;
      const described = fields.get(field);
      if (!described) continue;
      if (exists ? described.updateable !== true : described.createable !== true) continue;
      record[field] = value;
    }
    record[this.plan.keyField] = key;
    return exists ? record : withoutItsSeries(this.plan.objectApiName, record);
  }

  /**
   * The changes left to write once the copies of events are reported, and by
   * the source record's id, what one is told whose record the target does not
   * have, and no session creates. A change of an event the source does not
   * tell from a copy is reported as failed; under a common Id, the target's
   * own record tells.
   */
  private async leftInTheCalendar(
    changes: Change[],
    report: (change: Change, result: RecordResult) => void,
    deleted: boolean,
  ): Promise<{ left: Change[]; notCreated: ReadonlyMap<string, RecordResult> }> {
    const object = this.plan.objectApiName;
    const { notWritten, untold } = await calendarChangesNotWritten(object, changes, {
      fields: async () =>
        new Set((await this.deps.source.describe(object)).fields.map(({ name }) => name)),
      read: (ids, select) => this.readSource(ids, select, deleted),
    });
    const notCreated = new Map<string, RecordResult>();
    const left = changes.filter((change) => {
      const { recordId } = change;
      const is = notWritten.get(recordId);
      if (is === 'series') notCreated.set(recordId, { outcome: 'series' });
      if (is === 'event-copy') report(change, { outcome: 'event-copy' });
      const why = this.plan.keyField === 'Id' ? undefined : untold.get(recordId);
      if (why === undefined) return is !== 'event-copy';
      const failed: RecordResult = { outcome: 'failed', error: untoldWords(object, why, this.say) };
      if (why.about === 'series') {
        notCreated.set(recordId, failed);
        return true;
      }
      report(change, failed);
      return false;
    });
    return { left, notCreated };
  }

  /** The fields some change will write, for the target read to fetch alongside. */
  private writtenFieldsOf(changes: Change[], keys: Map<string, unknown>): string[] {
    const names = new Set<string>();
    for (const change of changes) {
      if (!keys.has(change.recordId)) continue;
      for (const [field, value] of Object.entries(this.mapped(change))) {
        if (value !== undefined) names.add(field);
      }
    }
    return [...names];
  }

  /** Read whole records back from the source; a change whose record is gone is reported. */
  private async readWhole(
    changes: Change[],
    report: (change: Change, result: RecordResult) => void,
  ): Promise<void> {
    if (changes.length === 0) return;
    const rows = await this.readSource(
      changes.map((c) => c.recordId),
      'FIELDS(ALL)',
      false,
    );
    for (const change of changes) {
      const row = rows.get(change.recordId);
      if (!row) {
        report(change, {
          outcome: 'failed',
          error: this.say(SESSION_TEXTS.sourceDeletedSince),
        });
        continue;
      }
      change.values = { ...withoutAttributes(row), ...change.values };
      change.full = true;
    }
  }

  /**
   * Read from the source the fields each change got as a difference, into
   * its values; a change whose record is gone is reported.
   *
   * @returns The ids of the changes left to write.
   */
  private async readDiffs(
    changes: Change[],
    report: (change: Change, result: RecordResult) => void,
  ): Promise<Set<string>> {
    const left = new Set(changes.map((c) => c.recordId));
    const diffed = changes.filter((c) => c.diffFields.size > 0);
    if (diffed.length === 0) return left;
    const fields = [...new Set(diffed.flatMap((c) => [...c.diffFields]))].map(assertSoqlIdentifier);
    const rows = await this.readSource(
      diffed.map((c) => c.recordId),
      ['Id', ...fields].join(', '),
      false,
    );
    for (const change of diffed) {
      const row = rows.get(change.recordId);
      if (!row) {
        report(change, {
          outcome: 'failed',
          error: this.say(SESSION_TEXTS.sourceDeletedSince),
        });
        left.delete(change.recordId);
        continue;
      }
      for (const field of change.diffFields) change.values[field] = row[field] ?? null;
    }
    return left;
  }

  /** Source records by id. */
  private async readSource(
    ids: string[],
    select: string,
    includeDeleted: boolean,
  ): Promise<Map<string, Record<string, unknown>>> {
    const object = sanitizeSoqlObjectName(this.plan.objectApiName);
    const rows = new Map<string, Record<string, unknown>>();
    for (let i = 0; i < ids.length; i += READ_CHUNK) {
      const chunk = ids.slice(i, i + READ_CHUNK);
      const list = chunk.map((id) => `'${sanitizeSoqlValue(id)}'`).join(', ');
      const limit = select === 'FIELDS(ALL)' ? ` LIMIT ${READ_CHUNK}` : '';
      const found = await this.deps.source.query(
        `SELECT ${select} FROM ${object} WHERE Id IN (${list})${limit}`,
        { includeDeleted },
      );
      for (const row of found) rows.set(String(row['Id']), row);
    }
    return rows;
  }

  /** Target records by key, with their name, their last edit and the fields asked for. */
  private async readTarget(
    keys: unknown[],
    fields: ReadonlyMap<string, DescribedField>,
    alongside: string[],
  ): Promise<Map<string, Array<Record<string, unknown>>>> {
    const object = sanitizeSoqlObjectName(this.plan.objectApiName);
    const keyField = assertSoqlIdentifier(this.plan.keyField);
    const numeric = NUMERIC_TYPES.has(fields.get(this.plan.keyField)?.type ?? '');
    const named = nameFieldAmong(fields);
    const extra = [
      ...new Set([...alongside, MODIFIED_BY, ...(named === undefined ? [] : [named])]),
    ].filter(
      (f) => f !== 'Id' && f !== this.plan.keyField && f !== 'LastModifiedDate' && fields.has(f),
    );
    const select = ['Id', ...(keyField === 'Id' ? [] : [keyField]), 'LastModifiedDate', ...extra];
    const byKey = new Map<string, Array<Record<string, unknown>>>();
    for (let i = 0; i < keys.length; i += READ_CHUNK) {
      const chunk = keys.slice(i, i + READ_CHUNK);
      const list = chunk
        .map(
          (k) =>
            (numeric ? soqlNumber(String(k)) : undefined) ?? `'${sanitizeSoqlValue(String(k))}'`,
        )
        .join(', ');
      const where = `WHERE ${keyField} IN (${list})`;
      let found: Record<string, unknown>[];
      try {
        found = await this.deps.target.query(
          `SELECT ${select.map(assertSoqlIdentifier).join(', ')} FROM ${object} ${where}`,
        );
      } catch {
        // A field the running user cannot read in the target: the collision
        // check needs only the key and the last edit.
        found = await this.deps.target.query(
          `SELECT Id${keyField === 'Id' ? '' : `, ${keyField}`}, LastModifiedDate FROM ${object} ${where}`,
        );
      }
      for (const row of found) {
        const key = keyOf(row[this.plan.keyField]);
        byKey.set(key, [...(byKey.get(key) ?? []), withoutAttributes(row)]);
      }
    }
    return byKey;
  }

  /**
   * When someone else last edited `row`, the session's own writes set aside: 0
   * when nobody is known to have, or the row says no date.
   */
  private async editedByAnother(row: Readonly<Record<string, unknown>>): Promise<number> {
    const edited = parseSalesforceDate(row['LastModifiedDate']);
    if (edited === null) return 0;
    if (await this.modifiedByAnother(row)) return edited;
    return this.deps.ownWrites.editedAt(String(row['Id']), edited);
  }

  /** Whether another user than the session's last modified `row`; false when either is not told. */
  private async modifiedByAnother(row: Readonly<Record<string, unknown>>): Promise<boolean> {
    const by = row[MODIFIED_BY];
    if (typeof by !== 'string') return false;
    const user = await this.deps.user?.();
    return user !== undefined && user.slice(0, 15) !== by.slice(0, 15);
  }

  /**
   * Note the edit the session's writes left, so they never count as a collision.
   *
   * @param written - The records written, by Id, each with when someone else
   *   had last edited what the write found there: 0 when nobody had.
   * @param alongside - Fields to read with their dates.
   * @returns Those the session left as they are, as the target holds them.
   */
  private async rememberWrites(
    written: ReadonlyMap<string, number>,
    alongside: readonly string[] = [],
  ): Promise<Array<Record<string, unknown>>> {
    const own: Array<Record<string, unknown>> = [];
    const ids = [...written.keys()];
    if (ids.length === 0) return own;
    const object = sanitizeSoqlObjectName(this.plan.objectApiName);
    try {
      const stamps = stampsAmong((await this.deps.target.describe(object)).fields);
      for (let i = 0; i < ids.length; i += READ_CHUNK) {
        const list = ids
          .slice(i, i + READ_CHUNK)
          .map((id) => `'${sanitizeSoqlValue(id)}'`)
          .join(', ');
        const read = (names: readonly string[]): Promise<Array<Record<string, unknown>>> =>
          this.deps.target.query(
            `SELECT ${['Id', stamps, ...names.map(assertSoqlIdentifier)].join(', ')} ` +
              `FROM ${object} WHERE Id IN (${list})`,
          );
        // One the running user cannot read: the dates alone.
        const rows = await (alongside.length > 0
          ? read(alongside).catch(() => read([]))
          : read([]));
        own.push(...(await this.noteOwn(rows, ({ Id: id }) => written.get(String(id)))));
      }
      await this.rememberBeside(written);
    } catch {
      // Without the stamp a later change to the same record may be taken for
      // a collision with the session's own write; it is still written or held,
      // never lost.
    }
    return own;
  }

  /**
   * Note the edit those writes left on what the platform changes with them, a
   * person account and its contact: the source publishes a change of each, and
   * the second one written met the first as someone's edit.
   */
  private async rememberBeside(written: ReadonlyMap<string, number>): Promise<void> {
    const object = this.plan.objectApiName;
    if (object !== ACCOUNT && object !== CONTACT) return;
    const ids = [...written.keys()];
    /** What names, on each, the record written: an edit of one is an edit of the other. */
    const link = object === ACCOUNT ? ACCOUNT_FIELD : PERSON_CONTACT_FIELD;
    const described = await this.deps.target.describe(ACCOUNT);
    if (!described.fields.some(({ name }) => name === PERSON_CONTACT_FIELD)) return;
    const stamps = stampsAmong(described.fields);
    for (let i = 0; i < ids.length; i += READ_CHUNK) {
      const soql = changedBesideSoql(object, ids.slice(i, i + READ_CHUNK), stamps);
      if (!soql) continue;
      await this.noteOwn(await this.deps.target.query(soql), (row) =>
        written.get(String(row[link])),
      );
    }
  }

  /**
   * Note the date of each record, but of one someone else modified since the
   * session wrote it, with when someone had last edited what its write found.
   *
   * @returns The records noted.
   */
  private async noteOwn(
    rows: ReadonlyArray<Record<string, unknown>>,
    theirs: (row: Readonly<Record<string, unknown>>) => number | undefined,
  ): Promise<Array<Record<string, unknown>>> {
    const noted: Array<Record<string, unknown>> = [];
    for (const row of rows) {
      const edited = parseSalesforceDate(row['LastModifiedDate']);
      if (edited === null || (await this.modifiedByAnother(row))) continue;
      this.deps.ownWrites.record(String(row['Id']), edited, theirs(row));
      noted.push(row);
    }
    return noted;
  }
}

/**
 * Whether a relation the platform made as the target took its contact, after
 * the change of it at times, is as it made it: no one's edit until then.
 */
function asThePlatformMadeIt(row: Readonly<Record<string, unknown>>): boolean {
  return parseSalesforceDate(row['LastModifiedDate']) === parseSalesforceDate(row['CreatedDate']);
}

/** When the records to leave in the target if someone edits them meanwhile had last been edited, by Id. */
function readAtOf({ toDelete }: DeletionsFound): Map<string, number> {
  return new Map(
    toDelete.flatMap(({ targetId, unlessEdited }) =>
      unlessEdited ? [[targetId, unlessEdited.readAt] as const] : [],
    ),
  );
}

/** The field a record is named by, among those of its object; undefined when the describe says none. */
function nameFieldAmong(fields: ReadonlyMap<string, DescribedField>): string | undefined {
  return [...fields.values()].find((field) => field.nameField === true)?.name;
}

/** The fields that say when a record was last edited, and by whom where the object has it. */
function stampsAmong(fields: readonly DescribedField[]): string {
  const named = fields.some(({ name }) => name === MODIFIED_BY);
  return named ? `LastModifiedDate, ${MODIFIED_BY}` : 'LastModifiedDate';
}

/**
 * What tells, of a record found otherwise than by its key, whether someone
 * edited it since it was made: read without who did, an edit made in the
 * second of the session's own write was taken for that write.
 */
function stampFieldsOf(fields: ReadonlyMap<string, DescribedField>): string[] {
  return ['CreatedDate', 'LastModifiedDate', ...(fields.has(MODIFIED_BY) ? [MODIFIED_BY] : [])];
}

/** When a record was last edited, ISO. */
function editedAt(row: Readonly<Record<string, unknown>>): string {
  return new Date(parseSalesforceDate(row['LastModifiedDate']) ?? 0).toISOString();
}

/** What a held change says of a record its key does not find. */
function byIdIn(found: unknown): Pick<HeldChange, 'byItsId'> {
  return found === undefined ? {} : { byItsId: true };
}

/** The ledger of a flush, nothing settled yet. */
function ledgerOf(events: readonly ChangeEvent[]): Ledger {
  return {
    perEvent: events.map(({ recordIds }) => ({ recordIds, settled: new Map() })),
    held: [],
    written: [],
  };
}

/** Says what a change came to, for each event it stands for. */
function reportIn({ perEvent }: Ledger): (change: Change, result: RecordResult) => void {
  return ({ eventIndexes, recordId }, result) => {
    for (const index of eventIndexes) perEvent[index].settled.set(recordId, result);
  };
}

/** Whether what became of a change is told already. */
function isSettled({ eventIndexes, recordId }: Change, { perEvent }: Ledger): boolean {
  return eventIndexes.every((index) => perEvent[index].settled.has(recordId));
}
