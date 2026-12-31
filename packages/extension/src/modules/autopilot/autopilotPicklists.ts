/**
 * The picklist values an Autopilot run does not write as it read them: Forge's
 * rule (`forge/stages/RecordTypePicklists.ts`), on the records of a plan.
 *
 * Run for real between two sandboxes, no email went in: the address each was
 * sent from is a value of a restricted picklist (`ValidatedFromAddress`) that
 * holds the addresses of the org it is in, and the target refused every email,
 * INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST, their relations held back with
 * them. That one is Salesforce's to write (`isCopiedByThePlatform`).
 *
 * A value a list of the target does not take is left out, or replaced by the
 * default of the record type the record goes in with, and counted per object
 * and field once the target took the record. In a field the target requires
 * and gives no default for, it is replaced by the first value the record type
 * it goes in with takes (`requiredLists.ts`), or the first of its list on an
 * object without any: left out, it cost the record and what hangs from it. One
 * the describe and the record type let through and the target refuses all the
 * same goes again without it, or, in such a field, with that first value. One
 * the run's anonymization emptied takes that value too, and is counted with
 * them, as emptied by the run.
 */

import { isCopiedByThePlatform, type ForgePicklistValuesChanged } from '@sandforge/shared';
import type { RecordTypeAvailability } from '../../core/metadata/recordTypeAvailability.js';
import type { RecordTypePicklists } from '../../core/metadata/recordTypePicklists.js';
import { CURRENCY_FIELD } from '../../core/common/recordCurrencies.js';
import type { SaveErrorDetail } from '../../core/common/existingRecordMatch.js';
import type { FieldToLeaveOut } from '../../core/common/refusedFields.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import {
  contactPointFieldInfos,
  type DescribedContactPoint,
} from '../forge/stages/ContactPointNeutralizer.js';
import { targetFieldSetsOf, type TargetFieldSets } from '../forge/stages/RecordCleaner.js';
import {
  checkRowPicklists,
  describePicklistChange,
  MASTER_RECORD_TYPE_ID,
  MASTER_RECORD_TYPE_NAME,
  PicklistChangeTally,
  RecordTypePicklistReads,
  recordTypeReadSample,
  recordTypeValuesOf,
  type PicklistChange,
} from '../forge/stages/RecordTypePicklists.js';
import { defaultTypeOf } from '../forge/stages/refusalReads.js';
import {
  emptiedSince,
  RequiredLists,
  type LeftOut,
  type TypeOfARecord,
} from '../forge/stages/requiredLists.js';
import type { RecordTypeMapping } from '../sync/RecordTypeMapper.js';
import { logger } from '../../logger.js';

const RECORD_TYPE = 'RecordTypeId';

/** The currency of a record is settled by the currencies of the two orgs, not as a picklist. */
const NOT_CHECKED: ReadonlySet<string> = new Set([CURRENCY_FIELD]);

/** What a save answered of a record, as far as the refusal of a value goes. */
interface SaveAnswer {
  readonly success: boolean;
  readonly errorDetails?: SaveErrorDetail[];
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
  /** The target's record types of an object: which one it gives a record that names none. */
  readonly describeRecordTypes?: (
    objectApiName: string,
  ) => Promise<readonly RecordTypeAvailability[]>;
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
  /** What a record a list refused in a required field goes again with. */
  private readonly lists: RequiredLists;
  private readonly tally = new PicklistChangeTally();
  private readonly changes = new WeakMap<Record<string, unknown>, PicklistChange[]>();
  /** What each record was given in the required picklists the anonymization emptied, by its id. */
  private readonly inEmptied = new Map<string, PicklistChange[]>();
  /** What each record sent again went without, or was given, for a refusal. */
  private readonly given = new WeakMap<Record<string, unknown>, LeftOut[]>();
  private readonly unread: Array<{ objectApiName: string; why: string }> = [];
  /** The target's record types by id, as the matching of the two orgs names them. */
  private readonly recordTypeNames = new Map<string, string>();
  /** By object, the type a record that names none goes in with, asked once one needs it. */
  private readonly givenTypes = new Map<string, Promise<TypeOfARecord | undefined>>();
  private sent = 0;

  constructor(private readonly reads: PicklistReads) {
    const read = this.onceEach(reads.recordTypePicklists);
    this.byRecordType = new RecordTypePicklistReads(read);
    this.lists = new RequiredLists({
      ...(read
        ? {
            recordTypePicklists: async (objectApiName, recordTypeId) => {
              const id = recordTypeId ?? (await this.givenTypeOf(objectApiName))?.id;
              if (id === undefined) throw new Error('The record type it gives was not read');
              return read(objectApiName, id);
            },
          }
        : {}),
    });
  }

  /** The read, sent once for an object and a record type: before a write or after a refusal. */
  private onceEach(
    read: PicklistReads['recordTypePicklists'],
  ): NonNullable<PicklistReads['recordTypePicklists']> | undefined {
    if (!read) return undefined;
    const answers = new Map<string, Promise<RecordTypePicklists>>();
    return (objectApiName, recordTypeId) => {
      const key = `${objectApiName}|${recordTypeId}`;
      let answer = answers.get(key);
      if (!answer) {
        this.sent++;
        answer = read(objectApiName, recordTypeId);
        answers.set(key, answer);
      }
      return answer;
    };
  }

  /**
   * The type the target gives a record that names none: the default of the
   * user the run writes as, or Master on an object without record types.
   * Undefined where the target did not say.
   */
  private givenTypeOf(objectApiName: string): Promise<TypeOfARecord | undefined> {
    let given = this.givenTypes.get(objectApiName);
    if (!given) {
      given = (async () => {
        const sets = await this.setsOf(objectApiName);
        if (!sets?.fields.some(({ name }) => name === RECORD_TYPE)) {
          return { id: MASTER_RECORD_TYPE_ID, developerName: MASTER_RECORD_TYPE_NAME };
        }
        const types = (await this.reads.describeRecordTypes?.(objectApiName)) ?? [];
        const id = defaultTypeOf(types);
        const developerName = types.find((type) => type.recordTypeId === id)?.developerName;
        return { id, developerName: developerName ?? MASTER_RECORD_TYPE_NAME };
      })().catch(() => undefined);
      this.givenTypes.set(objectApiName, given);
    }
    return given;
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
        if (isCopiedByThePlatform(objectApiName, field)) delete record[field];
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
    const changes = records.map((record, index) =>
      checkRowPicklists(
        record,
        sets.picklistValuesByField,
        sets.picklistFields,
        recordTypeValuesOf(byRecordType, read[index][RECORD_TYPE]),
        NOT_CHECKED,
      ),
    );
    if (sets.fields.some(({ name }) => name === RECORD_TYPE)) {
      await this.lists.asTheirTypeTakes(
        objectApiName,
        records,
        changes,
        this.typesOf(objectApiName, recordTypeIdOf, recordTypeMappings),
        sets.fields,
      );
    }
    records.forEach((record, index) => {
      if (changes[index].length > 0) this.changes.set(record, changes[index]);
    });
  }

  /**
   * Run the anonymization of a page of records, then give each a value in the
   * picklists it emptied that the target requires: the first its record type
   * takes, the same for every record of the type (`requiredLists.ts`). Left
   * empty, a gender or a country cost the record, and what hangs from it.
   * {@link wrote} counts what each was given.
   */
  async anonymizedWith(
    objectApiName: string,
    records: readonly Record<string, unknown>[],
    recordTypeMappings: readonly RecordTypeMapping[] | undefined,
    anonymize: () => Promise<unknown>,
  ): Promise<void> {
    const sets = await this.setsOf(objectApiName);
    const required = [...(sets?.picklistFields ?? [])].flatMap(([name, field]) =>
      field.required && !NOT_CHECKED.has(name) ? [name] : [],
    );
    const emptied = emptiedSince(records, required);
    await anonymize();
    const given = await this.lists.fillEmptied(
      objectApiName,
      records,
      emptied,
      this.typesOf(objectApiName, (index) => records[index][RECORD_TYPE], recordTypeMappings),
      sets?.fields ?? [],
    );
    for (const [index, changes] of given) this.inEmptied.set(String(records[index]['Id']), changes);
  }

  /** What a record still holds of the values given in the picklists the anonymization emptied. */
  private givenInEmptied(record: Record<string, unknown>): PicklistChange[] {
    const given = this.inEmptied.get(String(record['Id'])) ?? [];
    return given.filter(({ field, replacedBy }) => record[field] === replacedBy);
  }

  /** The target's type each record goes in with, by its place: the source's mapped, or the one it is given. */
  private typesOf(
    objectApiName: string,
    recordTypeIdOf: (index: number) => unknown,
    recordTypeMappings: readonly RecordTypeMapping[] | undefined,
  ): (index: number) => Promise<TypeOfARecord | undefined> {
    const mapped = new Map((recordTypeMappings ?? []).map((type) => [type.sourceId, type]));
    return async (index) => {
      const type = mapped.get(String(recordTypeIdOf(index)));
      return type
        ? { id: type.targetId, developerName: type.developerName }
        : this.givenTypeOf(objectApiName);
    };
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
    this.tally.add(objectApiName, [...this.changesOf(record), ...this.givenInEmptied(record)]);
    this.inEmptied.delete(String(record['Id']));
  }

  /**
   * Leave out of a record, in place, the values restricted picklists of the
   * target refused though the describe and the record type let them through: a
   * record type never given values of a field takes none, and nothing read
   * before the write says so. In a field the target requires, it goes with the
   * first value the record type takes, once. They are counted once the target
   * took it.
   *
   * @param named - The fields refused; none, and the record is left as it is.
   * @returns Whether it may go again: not when such a field has no other value
   *   to give, or was given one already, the record then keeping its refusal.
   */
  async leaveOutRefused(
    objectApiName: string,
    record: Record<string, unknown>,
    named: readonly FieldToLeaveOut[],
  ): Promise<boolean> {
    if (named.length === 0) return true;
    const sets = await this.setsOf(objectApiName);
    const settled = await this.lists.withoutOrGiven(
      objectApiName,
      record,
      named,
      (field) => sets?.picklistFields.get(field)?.required === true,
      this.given.get(record),
      sets?.fields,
    );
    if (!settled) return false;
    await this.leaveOut(objectApiName, record, settled, sets);
    return true;
  }

  /**
   * The answers of a write, one per record: a record refused for want of a
   * field whose value {@link settle} left out, or for the first of its list
   * written instead, has that said after the target's words: they name the
   * field, and not the value the source holds in it.
   */
  async saidOfTheRefused<A extends SaveAnswer>(
    objectApiName: string,
    records: readonly Record<string, unknown>[],
    answers: readonly A[],
  ): Promise<A[]> {
    return Promise.all(
      answers.map((answer, index) =>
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

  /**
   * Leave out of a record the values the target refused, or give it the ones in
   * their place, and remember them. The first of a list {@link settle} wrote
   * and the record's type refused stands for the value read, which is said.
   */
  private async leaveOut(
    objectApiName: string,
    record: Record<string, unknown>,
    settled: readonly LeftOut[],
    sets: TargetFieldSets | undefined,
  ): Promise<void> {
    const changes = [...this.changesOf(record)];
    const inEmptied = this.givenInEmptied(record);
    const recordType =
      this.recordTypeNames.get(String(record[RECORD_TYPE])) ??
      (await this.givenTypeOf(objectApiName))?.developerName ??
      MASTER_RECORD_TYPE_NAME;
    for (const { field, replacedWith, firstOf } of settled) {
      const value = String(record[field]);
      const listed = sets?.picklistValuesByField?.get(field)?.has(value) !== false;
      const before = changes.findIndex(
        (change) => change.field === field && change.replacement === 'first',
      );
      // Of a value the run gave itself, the source's record held none of it.
      const [first] =
        before < 0 ? inEmptied.filter((given) => given.field === field) : changes.splice(before, 1);
      // The describe lists it: what refused it is the record type the record
      // goes in with, whose answer let it through.
      changes.push({
        field,
        reason: first?.reason ?? (listed ? 'record-type' : 'not-in-target'),
        values: first?.values ?? [value],
        ...(listed || firstOf === 'record-type' ? { recordType } : {}),
        ...(listed && firstOf === 'list' ? { firstOf } : {}),
        ...(replacedWith === undefined ? {} : { replacedBy: replacedWith, replacement: 'first' }),
      });
      if (replacedWith === undefined) delete record[field];
      else record[field] = replacedWith;
    }
    this.given.set(record, [...(this.given.get(record) ?? []), ...settled]);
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
