/**
 * What a record goes in with in a picklist the target requires, once its
 * restricted list has refused the record's own value: the first value the
 * record type it goes in with takes.
 *
 * What a list takes is read before a write where a run reads it, and checked
 * then (`RecordTypePicklists.ts`). What gets past that is told by the refusal
 * alone: a value of the field's list the record's type does not keep, of a
 * type the run did not read or a record that names none. Such a value was
 * left out, as one of a field that may be empty is, and the record refused
 * for want of it, with what hangs from it; or it was given the first value of
 * the field's list, which its type may refuse as it did the first one. So the
 * target is asked, once a run for each record type a refusal is of, what that
 * type keeps.
 *
 * Every engine that writes records decides it here: Clone, Sync and Real-Time,
 * Seed's copy, Autopilot, a frozen load and a checkpoint's replay.
 */

import type { ForgeFirstOf } from '@sandforge/shared';
import type { SaveErrorDetail } from '../../../core/common/existingRecordMatch.js';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import type { FieldToLeaveOut } from '../../../core/common/refusedFields.js';
import type {
  RecordTypePicklist,
  RecordTypePicklists,
} from '../../../core/metadata/recordTypePicklists.js';
import { logger } from '../../../logger.js';
import type { PicklistChange } from './RecordTypePicklists.js';
import type { RefusalReads } from './refusalReads.js';

/** The code a target refuses a record with for a field it requires and was sent none of. */
const REQUIRED_MISSING = 'REQUIRED_FIELD_MISSING';

const RECORD_TYPE = 'RecordTypeId';

/** A field of the target, as far as its list goes: described by the org, or as a run holds it. */
export interface ListedField {
  readonly name: string;
  /** The values it lists, those in use alone or each with whether it is. */
  readonly picklistValues?: ReadonlyArray<
    string | { readonly value: string; readonly active?: boolean }
  > | null;
  /** The field whose value decides which of them a record may hold. */
  readonly controllerName?: string | null;
}

/** A field a record went without, a list of the target having refused its value. */
export type LeftOut = FieldToLeaveOut;

/** A value to give in place of another, and what it is the first of. */
export interface ValueToGive {
  readonly value: string;
  readonly firstOf: ForgeFirstOf;
}

/** The record type of the target a record goes in with. */
export interface TypeOfARecord {
  readonly id: string;
  readonly developerName: string;
}

const isSame = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * Of a record refused for want of fields the target requires, those it went
 * without for a value their list refused: what it may go again with a value
 * in. Nothing when it lacks any other field, or was refused one given already.
 */
export function wantedOfALeftOut(
  details: readonly SaveErrorDetail[] | undefined,
  left: readonly LeftOut[],
): LeftOut[] | undefined {
  if (!details || details.length === 0) return undefined;
  if (details.some(({ statusCode }) => statusCode !== REQUIRED_MISSING)) return undefined;
  const wanted = new Map<string, LeftOut>();
  for (const named of details.flatMap(({ fields }) => fields)) {
    const mine = left.find(({ field }) => isSame(field, named));
    if (mine?.refusedBy !== 'restricted-picklist' || isGiven(left, named)) return undefined;
    wanted.set(mine.field, mine);
  }
  return wanted.size > 0 ? [...wanted.values()] : undefined;
}

/** The values a field lists that are in use, in the order its admin gave them. */
function listedOf(field: ListedField | undefined): string[] {
  return (field?.picklistValues ?? []).flatMap((each) =>
    typeof each === 'string' ? [each] : each.active === false ? [] : [each.value],
  );
}

/** Whether a check gave a record the first of a field's list, what its type takes not known to it. */
const isTheFirstOfTheList = ({ replacement, recordType, firstOf }: PicklistChange): boolean =>
  replacement === 'first' && recordType === undefined && firstOf === undefined;

/** The id of the record type a record names; none for one the target gives its default. */
function recordTypeOf(payload: Readonly<Record<string, unknown>>): string | undefined {
  const id = payload[RECORD_TYPE];
  return typeof id === 'string' && id !== '' ? id : undefined;
}

/** A record the target refused, as what it goes again with is decided on. */
export interface RefusedForAList {
  /** Every error the target refused it with. */
  readonly details: readonly SaveErrorDetail[] | undefined;
  /** The record as it was last sent. */
  readonly payload: Readonly<Record<string, unknown>>;
  /** The fields it went without, as each refusal had it go. */
  readonly left: readonly LeftOut[];
}

/** Each field a record went without, once, as the last refusal on it left it. */
export function asLastLeft<T extends { readonly field: string }>(left: readonly T[]): T[] {
  return [...new Map(left.map((each) => [each.field, each])).values()];
}

/** Whether a record was given a value in `field` already: refused with that one too, it stays so. */
export function isGiven(left: readonly LeftOut[], field: string): boolean {
  return left.some((each) => isSame(each.field, field) && each.replacedWith !== undefined);
}

const isHeld = (value: unknown): boolean => value !== null && value !== undefined && value !== '';

/**
 * Of the picklists `lists` names, those each record holds a value in now and
 * no longer does once asked, by its place: what a run emptied in between.
 */
export function emptiedSince(
  records: readonly Readonly<Record<string, unknown>>[],
  lists: Iterable<string>,
): (index: number) => string[] {
  const named = new Set([...lists].map((name) => name.toLowerCase()));
  if (named.size === 0) return () => [];
  const held = records.map((record) =>
    Object.keys(record).filter((key) => named.has(key.toLowerCase()) && isHeld(record[key])),
  );
  return (index) => (held[index] ?? []).filter((key) => !isHeld(records[index][key]));
}

/** The value each of these fields went in with in place of its own; none went without. */
export function givenIn(left: readonly LeftOut[]): Record<string, string> {
  return Object.fromEntries(
    left.flatMap(({ field, replacedWith }) =>
      replacedWith === undefined ? [] : [[field, replacedWith]],
    ),
  );
}

/** What the record types of the target take of its lists, read as refusals ask for it. */
export class RequiredLists {
  private readonly read = new Map<string, Promise<RecordTypePicklists | undefined>>();
  private readonly kept = new Map<string, RecordTypePicklists>();
  private readonly fields = new Map<string, readonly ListedField[]>();

  constructor(
    private readonly reads: Pick<RefusalReads, 'describe' | 'recordTypePicklists'> = {},
  ) {}

  /**
   * Read, each once, what the record types take of the records refused for
   * want of a value a list refused: before {@link inTheirPlace} of them. A
   * read the target will not answer leaves the field's own list to say it, and
   * never stops a write.
   *
   * @param fields - The object's fields, when the caller holds them, its
   *   record type among them; else described.
   */
  async load(
    objectApiName: string,
    refused: readonly RefusedForAList[],
    fields?: readonly ListedField[],
  ): Promise<void> {
    const wanting = refused.filter(({ details, left }) => wantedOfALeftOut(details, left));
    await this.readFor(
      objectApiName,
      wanting.map(({ payload }) => payload),
      fields,
    );
  }

  /**
   * What a record refused for want of a value a list refused goes again with:
   * each field, with the value in the place of its own. Nothing when it was
   * refused for anything else, or when one of them has no value to give.
   *
   * @param refusedIn - The value the list of a field refused.
   */
  inTheirPlace(
    objectApiName: string,
    { details, payload, left }: RefusedForAList,
    refusedIn: (field: string) => unknown,
  ): LeftOut[] | undefined {
    const given: LeftOut[] = [];
    for (const each of wantedOfALeftOut(details, left) ?? []) {
      const sent = { ...payload, ...givenIn(given) };
      const first = this.firstFor(objectApiName, sent, each.field, refusedIn(each.field));
      if (!first) return undefined;
      given.push({ ...each, replacedWith: first.value, firstOf: first.firstOf });
    }
    return given.length > 0 ? given : undefined;
  }

  /**
   * What a record goes again with, once its lists refused the value of each
   * field `named`: without it, or, in a field the target requires, with the
   * value in the place of its own. Nothing when such a field has no other
   * value to give, or was given one already: the record keeps its refusal.
   *
   * @param requires - Whether the target takes no record without a field.
   * @param left - What the record went without, or was given, before.
   */
  async withoutOrGiven(
    objectApiName: string,
    record: Readonly<Record<string, unknown>>,
    named: readonly LeftOut[],
    requires: (field: string) => boolean,
    left: readonly LeftOut[] = [],
    fields?: readonly ListedField[],
  ): Promise<LeftOut[] | undefined> {
    if (named.some(({ field }) => isGiven(left, field))) return undefined;
    if (named.some(({ field }) => requires(field))) {
      await this.readFor(objectApiName, [record], fields);
    }
    const sent = { ...record };
    for (const { field } of named) delete sent[field];
    const settled: LeftOut[] = [];
    for (const each of named) {
      if (!requires(each.field)) {
        settled.push(each);
        continue;
      }
      const first = this.firstFor(objectApiName, sent, each.field, record[each.field]);
      if (!first) return undefined;
      sent[each.field] = first.value;
      settled.push({ ...each, replacedWith: first.value, firstOf: first.firstOf });
    }
    return settled;
  }

  /**
   * Put the first value its record type takes in each record a check gave the
   * first of a field's list, before any write: that type may not keep it, and
   * refuses it as it would have the value read. A type the target would not
   * say, or that takes none, leaves the record as it is: the target answers
   * for it. Changes `records` and `changes` in place.
   *
   * @param changes - What the check changed of each record, by its place.
   * @param typeOf - The type a record goes in with, by its place; none known,
   *   the record is left as it is.
   */
  async asTheirTypeTakes(
    objectApiName: string,
    records: readonly Record<string, unknown>[],
    changes: PicklistChange[][],
    typeOf: (index: number) => TypeOfARecord | undefined | Promise<TypeOfARecord | undefined>,
    fields?: readonly ListedField[],
  ): Promise<void> {
    const given: Array<{ index: number; type: TypeOfARecord; sent: Record<string, unknown> }> = [];
    for (const [index, record] of records.entries()) {
      if (!changes[index].some(isTheFirstOfTheList)) continue;
      const type = await typeOf(index);
      if (type) given.push({ index, type, sent: { ...record, [RECORD_TYPE]: type.id } });
    }
    await this.readFor(
      objectApiName,
      given.map(({ sent }) => sent),
      fields,
    );
    for (const { index, type, sent } of given) {
      changes[index] = changes[index].map((change) => {
        const { field, values } = change;
        const replacedBy = isTheFirstOfTheList(change)
          ? this.valueOfItsType(objectApiName, sent, field, values.join(';'))
          : undefined;
        if (replacedBy === undefined) return change;
        sent[field] = replacedBy;
        records[index][field] = replacedBy;
        return { ...change, replacedBy, recordType: type.developerName };
      });
    }
  }

  /**
   * Give each record the first value its record type takes in each picklist the
   * target requires and the run's anonymization emptied — a gender, a country:
   * left empty, the target refused the record for it. No value can be made up,
   * a list takes its own alone, and one drawn from the value read would say
   * something of it: every record of a type takes the same. Changes `records`
   * in place; a list with no value to give leaves its field empty, which the
   * target names in refusing the record.
   *
   * @param emptied - The fields so emptied of each record, by its place ({@link emptiedSince}).
   * @param typeOf - The type a record goes in with, by its place; none known,
   *   the one the target gives a record that names none.
   * @returns The values given, by the place of the record, for the results to name.
   */
  async fillEmptied(
    objectApiName: string,
    records: readonly Record<string, unknown>[],
    emptied: (index: number) => readonly string[],
    typeOf: (index: number) => TypeOfARecord | undefined | Promise<TypeOfARecord | undefined>,
    fields: readonly ListedField[],
  ): Promise<Map<number, PicklistChange[]>> {
    const sent = new Map<
      number,
      { fields: readonly string[]; as: Record<string, unknown>; type: TypeOfARecord | undefined }
    >();
    for (const [index, record] of records.entries()) {
      const empty = emptied(index);
      if (empty.length === 0) continue;
      const type = await typeOf(index);
      sent.set(index, { fields: empty, as: { ...record, [RECORD_TYPE]: type?.id }, type });
    }
    await this.readFor(
      objectApiName,
      [...sent.values()].map(({ as }) => as),
      fields,
    );
    const typed = !!this.describedOf(objectApiName, RECORD_TYPE);
    const given = new Map<number, PicklistChange[]>();
    for (const [index, { fields: empty, as, type }] of sent) {
      const changes: PicklistChange[] = [];
      // The one that controls a list before it: which values go with its own.
      const filled = new Set<string>();
      const fill = (field: string): void => {
        if (filled.has(field)) return;
        filled.add(field);
        const controller = this.describedOf(objectApiName, field)?.controllerName;
        const above = controller && empty.find((name) => isSame(name, controller));
        if (above) fill(above);
        const first = this.firstFor(objectApiName, as, field, undefined);
        if (!first) return;
        as[field] = first.value;
        records[index][field] = first.value;
        changes.push({
          field,
          reason: 'anonymized',
          values: [],
          replacedBy: first.value,
          replacement: 'first',
          ...(typed && first.firstOf === 'record-type'
            ? type
              ? { recordType: type.developerName }
              : { firstOf: first.firstOf }
            : {}),
        });
      };
      for (const field of empty) fill(field);
      if (changes.length > 0) given.set(index, changes);
    }
    return given;
  }

  /** Read what the record types of `payloads` take, each once. */
  async readFor(
    objectApiName: string,
    payloads: readonly Readonly<Record<string, unknown>>[],
    fields?: readonly ListedField[],
  ): Promise<void> {
    if (payloads.length === 0) return;
    if (!this.fields.has(objectApiName)) {
      const described =
        fields ?? (await this.reads.describe?.(objectApiName).catch(() => undefined));
      this.fields.set(objectApiName, described ?? []);
    }
    for (const type of new Set(payloads.map(recordTypeOf))) {
      const key = this.keyOf(objectApiName, type);
      if (!this.read.has(key)) this.read.set(key, this.ask(objectApiName, type));
      const answer = await this.read.get(key);
      if (answer) this.kept.set(key, answer);
    }
  }

  /**
   * The value a record goes in with in `field`, in place of `refused`: the
   * first its record type takes, or the first of the field's list where the
   * target did not say. Of a field another controls, one the value it holds
   * there allows. Nothing when there is none but the one refused.
   */
  firstFor(
    objectApiName: string,
    payload: Readonly<Record<string, unknown>>,
    field: string,
    refused: unknown,
  ): ValueToGive | undefined {
    const ofItsType = this.takenByItsType(objectApiName, payload, field);
    const takes = ofItsType ?? listedOf(this.describedOf(objectApiName, field));
    const value = this.firstBut(refused, takes, objectApiName, field);
    // The master type answers for an object that has none: its list, then.
    const typed =
      recordTypeOf(payload) !== undefined || !!this.describedOf(objectApiName, RECORD_TYPE);
    return value === undefined
      ? undefined
      : { value, firstOf: ofItsType && typed ? 'record-type' : 'list' };
  }

  /** The same, by what the record type takes alone: nothing where the target did not say. */
  private valueOfItsType(
    objectApiName: string,
    payload: Readonly<Record<string, unknown>>,
    field: string,
    refused: unknown,
  ): string | undefined {
    const takes = this.takenByItsType(objectApiName, payload, field);
    return takes && this.firstBut(refused, takes, objectApiName, field);
  }

  /** The first of `takes` that is not the value refused, and that the field's list holds. */
  private firstBut(
    refused: unknown,
    takes: readonly string[],
    objectApiName: string,
    field: string,
  ): string | undefined {
    const listed = listedOf(this.describedOf(objectApiName, field));
    const not = new Set(typeof refused === 'string' ? refused.split(';') : []);
    return takes.find(
      (value) => !not.has(value) && (listed.length === 0 || listed.includes(value)),
    );
  }

  /** What a record's type takes of a field; undefined where the target did not say. */
  private takenByItsType(
    objectApiName: string,
    payload: Readonly<Record<string, unknown>>,
    field: string,
  ): readonly string[] | undefined {
    const typed = this.kept.get(this.keyOf(objectApiName, recordTypeOf(payload)));
    const ofItsType = typed && [...typed].find(([name]) => isSame(name, field))?.[1];
    return ofItsType && takenOf(ofItsType, this.describedOf(objectApiName, field), payload);
  }

  private describedOf(objectApiName: string, field: string): ListedField | undefined {
    return this.fields.get(objectApiName)?.find(({ name }) => isSame(name, field));
  }

  private keyOf(objectApiName: string, recordTypeId: string | undefined): string {
    return `${objectApiName}\u0000${recordTypeId ?? ''}`;
  }

  private async ask(
    objectApiName: string,
    recordTypeId: string | undefined,
  ): Promise<RecordTypePicklists | undefined> {
    try {
      return await this.reads.recordTypePicklists?.(objectApiName, recordTypeId);
    } catch (err: unknown) {
      logger.warn('The picklist values of a record type could not be read in the target', {
        objectApiName,
        error: extractErrorMessage(err),
      });
      return undefined;
    }
  }
}

/** The values a record type takes of a field, for the value a record holds in the one that controls it. */
function takenOf(
  { values, allowedByControllingValue }: RecordTypePicklist,
  described: ListedField | undefined,
  payload: Readonly<Record<string, unknown>>,
): readonly string[] {
  const controller = described?.controllerName;
  if (!allowedByControllingValue || !controller) return values;
  // A controlling value the target does not name, or none at all, says nothing
  // of the others: the record type's values stand, as they are checked by.
  const held = Object.keys(payload).find((name) => isSame(name, controller));
  const allowed = allowedByControllingValue.get(String((held && payload[held]) ?? ''));
  return allowed ? values.filter((value) => allowed.has(value)) : values;
}
