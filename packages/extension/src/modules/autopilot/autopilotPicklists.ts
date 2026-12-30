/**
 * The picklist values an Autopilot run does not write as it read them: Forge's
 * rule (`forge/stages/RecordTypePicklists.ts`), on the records of a plan.
 *
 * Run for real between two sandboxes, no email went in: the address each was
 * sent from is a value of a restricted picklist (`ValidatedFromAddress`) that
 * holds the addresses of the org it is in, and the target refused every email,
 * INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST, their relations held back with
 * them. That one is Salesforce's to write ({@link isWrittenByThePlatform}).
 *
 * A value a list of the target does not take is left out, or replaced by the
 * default of the record type the record goes in with, and counted per object
 * and field once the target took the record. In a field the target requires
 * and gives no default for, it is replaced by the first value its list holds,
 * whether or not the object has record types: left out, it cost the record and
 * what hangs from it. One the describe and the record type let through and the
 * target refuses all the same goes again without it.
 */

import type { ForgePicklistValuesChanged } from '@sandforge/shared';
import type { RecordTypePicklists } from '../../core/metadata/recordTypePicklists.js';
import { CURRENCY_FIELD } from '../../core/common/recordCurrencies.js';
import type { FieldToLeaveOut } from '../../core/common/refusedFields.js';
import {
  sendWithoutRefusedValues,
  type SaveAnswer,
} from '../../core/common/restrictedValuesAgain.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import {
  contactPointFieldInfos,
  type DescribedContactPoint,
} from '../forge/stages/ContactPointNeutralizer.js';
import { targetFieldSetsOf, type TargetFieldSets } from '../forge/stages/RecordCleaner.js';
import { requiredChoices } from '../forge/stages/requiredPicklists.js';
import {
  checkRowPicklists,
  describePicklistChange,
  MASTER_RECORD_TYPE_NAME,
  PicklistChangeTally,
  RecordTypePicklistReads,
  recordTypeReadSample,
  recordTypeValuesOf,
  type PicklistChange,
} from '../forge/stages/RecordTypePicklists.js';
import type { RecordTypeMapping } from '../sync/RecordTypeMapper.js';
import { logger } from '../../logger.js';

const RECORD_TYPE = 'RecordTypeId';

/** The currency of a record is settled by the currencies of the two orgs, not as a picklist. */
const NOT_CHECKED: ReadonlySet<string> = new Set([CURRENCY_FIELD]);

/**
 * Whether Salesforce writes a picklist itself from another field of its
 * record: the second sender of an email, copied from its `FromAddress` as the
 * email is taken. Never sent, and nothing is lost for it: the address read,
 * beside a `FromAddress` made up, had the email refused, "An email can't have
 * more than 1 sender", where the target lists it, and by the list where it
 * does not.
 */
export function isWrittenByThePlatform(objectApiName: string, field: string): boolean {
  return objectApiName === 'EmailMessage' && field === 'ValidatedFromAddress';
}

/** A field of the target's describe, with what it says of the values it takes. */
export interface DescribedTargetField extends DescribedContactPoint {
  readonly restrictedPicklist?: boolean | null;
  readonly controllerName?: string | null;
  readonly picklistValues?: ReadonlyArray<{
    readonly value?: string | null;
    readonly active?: boolean | null;
  }> | null;
}

/**
 * The fields of a target describe as a run reads them: what an email or a
 * phone number is found by, and what each picklist takes.
 */
export function targetFieldInfosOf(fields: readonly DescribedTargetField[]): FieldInfo[] {
  return contactPointFieldInfos(fields).map((info, index) => {
    const { nillable, defaultedOnCreate, restrictedPicklist, controllerName, picklistValues } =
      fields[index];
    return {
      ...info,
      nillable: nillable !== false,
      defaultedOnCreate: defaultedOnCreate === true,
      ...(Array.isArray(picklistValues) && (picklistValues.length > 0 || isPicklist(info))
        ? {
            picklistValues: picklistValues.flatMap(({ value, active }) =>
              active !== false && typeof value === 'string' ? [value] : [],
            ),
          }
        : {}),
      ...(typeof restrictedPicklist === 'boolean' ? { restrictedPicklist } : {}),
      ...(controllerName ? { controllerName } : {}),
    };
  });
}

const isPicklist = ({ type }: Pick<FieldInfo, 'type'>): boolean =>
  type === 'picklist' || type === 'multipicklist';

/** What the rule reads of the target. */
export interface PicklistReads {
  /** The target's fields of an object, as {@link targetFieldInfosOf} gives them. */
  readonly describeFields?: (objectApiName: string) => Promise<readonly FieldInfo[]>;
  /** What a record type of the target allows of an object's picklists, in one request. */
  readonly recordTypePicklists?: (
    objectApiName: string,
    recordTypeId: string,
  ) => Promise<RecordTypePicklists>;
}

/** The records of a call, as the rule checks them. */
export interface PicklistRows {
  /** The source's `RecordTypeId` of the record at an index of the call. */
  readonly recordTypeIdOf: (index: number) => unknown;
  /** Whether the run writes a field; absent, every one it holds. */
  readonly writable?: ReadonlySet<string> | null;
  /** The record types of the two orgs matched; absent, none is known in the target. */
  readonly recordTypeMappings: readonly RecordTypeMapping[] | undefined;
}

/** The changes of one record, each as a line says it, without the count of its row. */
function changesOfOne(objectApiName: string, changes: readonly PicklistChange[]): string {
  const tally = new PicklistChangeTally();
  tally.add(objectApiName, changes);
  return tally
    .list()
    .map((change) => describePicklistChange(change).replace(' on 1 row:', ':'))
    .join('; ');
}

/** The picklist rule over one run, and what it changed. */
export class AutopilotPicklists {
  private readonly sets = new Map<string, Promise<TargetFieldSets | undefined>>();
  private readonly byRecordType: RecordTypePicklistReads;
  private readonly tally = new PicklistChangeTally();
  private readonly changes = new WeakMap<Record<string, unknown>, PicklistChange[]>();
  private readonly unread: Array<{ objectApiName: string; why: string }> = [];
  /** The target's record types by id, as the matching of the two orgs names them. */
  private readonly recordTypeNames = new Map<string, string>();
  private sent = 0;

  constructor(private readonly reads: PicklistReads) {
    const read = reads.recordTypePicklists;
    this.byRecordType = new RecordTypePicklistReads(
      read &&
        ((objectApiName, recordTypeId) => {
          this.sent++;
          return read(objectApiName, recordTypeId);
        }),
    );
  }

  /** The requests sent to the target for what its record types allow. */
  get requests(): number {
    return this.sent;
  }

  /** The record types whose values could not be read, which were checked by each field's. */
  get notRead(): ReadonlyArray<{ objectApiName: string; why: string }> {
    return this.unread;
  }

  /**
   * Check the picklist values of records about to go, and leave out or replace
   * those the target would refuse. Changes `records` in place, and remembers
   * what it changed of each until {@link wrote} counts it. What Salesforce
   * writes itself is taken out, and is no change.
   */
  async settle(
    objectApiName: string,
    records: readonly Record<string, unknown>[],
    { recordTypeIdOf, writable, recordTypeMappings }: PicklistRows,
  ): Promise<void> {
    for (const record of records) {
      for (const field of Object.keys(record)) {
        if (isWrittenByThePlatform(objectApiName, field)) delete record[field];
      }
    }
    const sets = await this.setsOf(objectApiName);
    if (!sets || (sets.picklistFields.size === 0 && !sets.picklistValuesByField)) return;
    for (const { targetId, developerName } of recordTypeMappings ?? []) {
      this.recordTypeNames.set(targetId, developerName);
    }
    const read = records.map((record, index) => ({
      ...record,
      [RECORD_TYPE]: recordTypeIdOf(index),
    }));
    const { byRecordType, notes } = await this.byRecordType.forRows({
      objectApiName,
      rows: read,
      fields: sets.picklistFields,
      written: (field) => !NOT_CHECKED.has(field) && (writable?.has(field) ?? true),
      recordTypeMappings,
      withoutRecordTypes: !sets.fields.some(({ name }) => name === RECORD_TYPE),
    });
    for (const note of notes) {
      const { recordSummary, messages } = recordTypeReadSample(note);
      this.unread.push({ objectApiName, why: `${recordSummary}: ${messages.join(' ')}` });
      logger.warn(`[autopilot] ${objectApiName}: ${recordSummary}: ${messages.join(' ')}`);
    }
    const choiceOf = requiredChoices(sets.fields, read, byRecordType);
    records.forEach((record, index) => {
      const changes = checkRowPicklists(
        record,
        sets.picklistValuesByField,
        sets.picklistFields,
        recordTypeValuesOf(byRecordType, read[index][RECORD_TYPE]),
        NOT_CHECKED,
      ).map((change): PicklistChange => {
        const { field } = change;
        if (record[field] !== undefined || !sets.picklistFields.get(field)?.required) return change;
        const replacedBy = choiceOf(index, field, record);
        if (replacedBy === undefined) return change;
        record[field] = replacedBy;
        return { ...change, replacedBy, replacement: 'first' };
      });
      if (changes.length > 0) this.changes.set(record, changes);
    });
  }

  /** What {@link settle} changed of a record. */
  changesOf(record: Record<string, unknown>): readonly PicklistChange[] {
    return this.changes.get(record) ?? [];
  }

  /**
   * The fields the target takes no record without that {@link settle} left
   * out of one: it is refused for them.
   */
  async requiredLeftOutOf(
    objectApiName: string,
    record: Record<string, unknown>,
  ): Promise<PicklistChange[]> {
    const changes = this.changesOf(record);
    if (changes.length === 0) return [];
    const sets = await this.setsOf(objectApiName);
    return changes.filter(
      ({ field }) =>
        sets?.picklistFields.get(field)?.required === true && record[field] === undefined,
    );
  }

  /** Count what was changed of a record the target took. */
  wrote(objectApiName: string, record: Record<string, unknown>): void {
    this.tally.add(objectApiName, this.changesOf(record));
  }

  /**
   * Send again the records a restricted picklist of the target refused on a
   * value the describe and the record type let through, without that value: a
   * record type never given values of a field takes none, and nothing read
   * before the write says so. A record refused on anything else, or on a field
   * the target requires, keeps its refusal.
   *
   * A record refused for want of a field whose value {@link settle} left out,
   * or for the first of its list written instead, has that said after the
   * target's words: they name the field, and not the value the source holds in
   * it.
   *
   * @param send - Sends records again; a stop answers nothing of those it kept.
   * @returns One answer per record, in order, one sent again holding its last.
   */
  async sendWithoutRefused<A extends SaveAnswer>(
    objectApiName: string,
    records: readonly Record<string, unknown>[],
    answers: readonly A[],
    send: (records: Record<string, unknown>[]) => Promise<ReadonlyArray<A | undefined>>,
  ): Promise<A[]> {
    const last = await sendWithoutRefusedValues(
      records,
      answers,
      async (record, named) => {
        const sets = await this.setsOf(objectApiName);
        if (named.some(({ field }) => sets?.picklistFields.get(field)?.required)) return false;
        this.leaveOut(record, named, sets);
        return true;
      },
      send,
    );
    return Promise.all(
      last.map((answer, index) =>
        answer ? this.saidLeftOut(objectApiName, records[index], answer) : answer,
      ),
    );
  }

  /** What the run changed of an object's records, as its outcome carries it. */
  outcomeOf(objectApiName: string): { picklistValuesChanged?: ForgePicklistValuesChanged[] } {
    const entries = this.list().filter((entry) => entry.objectApiName === objectApiName);
    return entries.length > 0 ? { picklistValuesChanged: entries } : {};
  }

  /** Everything counted, per object and field. */
  list(): ForgePicklistValuesChanged[] {
    return this.tally.list();
  }

  /**
   * An answer, with what {@link settle} left out of its record when the target
   * wants it, or wrote in its place when the target refuses that too.
   */
  private async saidLeftOut<A extends SaveAnswer>(
    objectApiName: string,
    record: Record<string, unknown>,
    answer: A,
  ): Promise<A> {
    const { errorDetails } = answer;
    if (answer.success || !errorDetails) return answer;
    const left = await this.requiredLeftOutOf(objectApiName, record);
    const replaced = this.changesOf(record).filter(({ replacement }) => replacement === 'first');
    if (left.length === 0 && replaced.length === 0) return answer;
    const what = (changes: readonly PicklistChange[]): string =>
      `the source's record what the target does not take: ${changesOfOne(objectApiName, changes)}`;
    return {
      ...answer,
      errorDetails: errorDetails.map((detail) => {
        const named = ({ field }: PicklistChange): boolean => detail.fields.includes(field);
        const said = [
          ...(left.some(named) ? [`left out of ${what(left.filter(named))}`] : []),
          ...(replaced.some(named) ? [`replaced in ${what(replaced.filter(named))}`] : []),
        ];
        return said.length === 0
          ? detail
          : { ...detail, message: `${detail.message} (the run ${said.join('; it ')})` };
      }),
    };
  }

  /** Leave out of a record the values the target refused, and remember them. */
  private leaveOut(
    record: Record<string, unknown>,
    named: readonly FieldToLeaveOut[],
    sets: TargetFieldSets | undefined,
  ): void {
    const changes = [...this.changesOf(record)];
    for (const { field } of named) {
      const value = String(record[field]);
      const listed = sets?.picklistValuesByField?.get(field)?.has(value) !== false;
      // The describe lists it: what refused it is the record type the record
      // goes in with, whose answer let it through.
      changes.push({
        field,
        reason: listed ? 'record-type' : 'not-in-target',
        values: [value],
        ...(listed
          ? {
              recordType:
                this.recordTypeNames.get(String(record[RECORD_TYPE])) ?? MASTER_RECORD_TYPE_NAME,
            }
          : {}),
      });
      delete record[field];
    }
    this.changes.set(record, changes);
  }

  /** The target's fields of an object, described once; undefined when nothing can say. */
  private setsOf(objectApiName: string): Promise<TargetFieldSets | undefined> {
    let sets = this.sets.get(objectApiName);
    if (!sets) {
      sets = (async () => {
        const fields = await this.reads.describeFields?.(objectApiName);
        return fields && targetFieldSetsOf(fields, objectApiName);
      })().catch((err: unknown) => {
        logger.warn('Autopilot could not read the lists of the target', {
          objectApiName,
          error: extractErrorMessage(err),
        });
        return undefined;
      });
      this.sets.set(objectApiName, sets);
    }
    return sets;
  }
}
