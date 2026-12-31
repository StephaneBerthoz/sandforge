/**
 * The picklist values a row goes into the target with, checked against what
 * the target allows for the record type the row goes in with.
 *
 * Run for real between two orgs, six of a clone's seven failed rows were
 * `INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist
 * field`, on two custom objects whose rows carry a record type. Each value was
 * active in the target, so the check against the describe let it through; the
 * row's record type did not keep it. A restricted picklist refuses a value its
 * record's type does not keep, and a dependent one a value its controlling
 * value does not allow. Only the UI API says either
 * (`core/metadata/recordTypePicklists.ts`), in one request per record type for
 * every picklist field of the object.
 *
 * A value the target would refuse is replaced by the record type's default for
 * the field; for a field the target requires and the record type sets no
 * default for, by the first value the record type allows — the first of the
 * field's list where nothing says what the record type keeps —, as the row
 * cannot go in without one; and otherwise it is left out. Each is counted per
 * object and field, with why, for the object's line and the run's result.
 */

import type {
  ForgeFirstOf,
  ForgePicklistChangeReason,
  ForgePicklistRefusal,
  ForgePicklistReplacement,
  ForgePicklistValuesChanged,
} from '@sandforge/shared';
import type {
  RecordTypePicklist,
  RecordTypePicklists,
} from '../../../core/metadata/recordTypePicklists.js';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { asListed } from '../../../core/common/listedSpelling.js';
import type { RecordTypeAvailability } from '../../../core/metadata/recordTypeAvailability.js';
import type { RecordTypeMapping } from '../../sync/RecordTypeMapper.js';
import type { ExecutionErrorSample, FieldInfo } from '../ForgeExecutor.js';
import { defaultTypeOf } from './refusalReads.js';
import { reachesSomeone } from '../../frozendataset/schemaWords.js';

/** What the target describe says of one picklist field, its values aside. */
export interface PicklistField {
  /** A multi-select picklist: a value is several, `;`-separated, each checked on its own. */
  readonly multi: boolean;
  /** Restricted: the target refuses a value the row's record type does not keep. */
  readonly restricted: boolean;
  /** Required at insert, and given no value by the platform when left out. */
  readonly required: boolean;
  /** For a dependent picklist, the field whose value decides what it allows. */
  readonly controllerName?: string;
  /**
   * Set when the target takes any value of the field: an unrestricted
   * picklist or multi-select picklist, as its describe says, or a combobox.
   * "The API doesn't enforce the list of values for advisory (unrestricted)
   * picklist fields on create() or update()", and one it does not hold goes
   * in as an inactive value of the field (Object Reference for the
   * Salesforce Platform, Picklist Field Type). Absent when the describe does
   * not say, and the value is checked as a restricted one's is; absent too of
   * a picklist whose values are records of their own (`VALUES_OF_THEIR_OWN`).
   */
  readonly anyValue?: boolean;
  /**
   * The values the target lists, of a required picklist that is restricted or
   * whose values are records of their own: a row that holds another takes one
   * its record type keeps, which is read for such a row.
   */
  readonly listed?: ReadonlySet<string>;
}

/**
 * The standard picklists whose values are records of an object of their own —
 * a case's status a CaseStatus, an opportunity's stage an OpportunityStage —
 * each carrying more than its name: whether it closes the case, the
 * probability it gives (Object Reference for the Salesforce Platform,
 * Picklist Field Type, which names CaseStatus, ContractStatus, LeadStatus,
 * OpportunityStage, PartnerRole, SolutionStatus, TaskPriority and
 * TaskStatus). The describe calls them unrestricted, and the org takes a value
 * they do not hold as any unrestricted picklist does: written to the status of
 * a case, a lead and a task and to the stage of an opportunity, one was kept
 * as written. But no record says what such a value does — whether it closes
 * the case, the probability it gives —, where one of the list does: the status
 * left out takes the target's default, and the stage of an opportunity, which
 * the target requires and gives none, the first its record type keeps. A copy
 * therefore has their values checked as a restricted picklist's are. Left out
 * as a status is, a stage off the list since cost the opportunity and what
 * hangs from it. So are the statuses whose values each carry
 * a category the platform acts on — an order's draft or activated, a work
 * order's, a work order line item's or a service appointment's status category
 * — and a campaign member's, whose values are the statuses its campaign holds.
 */
const VALUES_OF_THEIR_OWN: Readonly<Record<string, readonly string[]>> = {
  AccountPartner: ['Role'],
  CampaignMember: ['Status'],
  Case: ['Status'],
  Contract: ['Status'],
  Lead: ['Status'],
  Opportunity: ['StageName'],
  OpportunityPartner: ['Role'],
  Order: ['Status'],
  Partner: ['Role'],
  ServiceAppointment: ['Status'],
  Solution: ['Status'],
  Task: ['Priority', 'Status'],
  WorkOrder: ['Status'],
  WorkOrderLineItem: ['Status'],
};

/** Whether a picklist's values are records of their own: see {@link VALUES_OF_THEIR_OWN}. */
function hasValuesOfItsOwn(objectApiName: string, field: string): boolean {
  return (
    Object.prototype.hasOwnProperty.call(VALUES_OF_THEIR_OWN, objectApiName) &&
    VALUES_OF_THEIR_OWN[objectApiName].includes(field)
  );
}

/**
 * The picklist fields of a target describe, by name.
 *
 * @param objectApiName - The object described: what says a picklist's values
 *   are records of their own (`VALUES_OF_THEIR_OWN`). Absent, none is.
 */
export function picklistFieldsOf(
  fields: readonly FieldInfo[],
  objectApiName?: string,
): Map<string, PicklistField> {
  const picklists = new Map<string, PicklistField>();
  for (const field of fields) {
    const multi = field.type === 'multipicklist';
    if (field.type !== 'picklist' && !multi && !field.picklistValues?.length) continue;
    const ofItsOwn = objectApiName !== undefined && hasValuesOfItsOwn(objectApiName, field.name);
    const anyValue = (field.type === 'combobox' || field.restrictedPicklist === false) && !ofItsOwn;
    const restricted = field.restrictedPicklist === true;
    const required = field.nillable === false && field.defaultedOnCreate !== true;
    picklists.set(field.name, {
      multi,
      restricted,
      required,
      ...(field.controllerName ? { controllerName: field.controllerName } : {}),
      ...(anyValue ? { anyValue } : {}),
      ...((ofItsOwn || (restricted && field.picklistValues?.length)) && required
        ? { listed: new Set(field.picklistValues ?? []) }
        : {}),
    });
  }
  return picklists;
}

/** What one record type of the target allows, under the name it goes by. */
export interface RecordTypeValues {
  /** The record type's API name, as the record type mapping gives it. */
  readonly recordType: string;
  /** What it allows of each picklist field the target's answer covers. */
  readonly picklists: RecordTypePicklists;
  /**
   * Set of the type the target gives a row that names none it knows: asked for
   * what stands in the place of a value the field does not list alone, and not
   * named, as a gap or a decision names the types the rows are read with.
   */
  readonly given?: true;
}

/** A picklist value a row was not written with as it was read, and what it got instead. */
export interface PicklistChange {
  /** The field, by the name it is written under. */
  readonly field: string;
  /** Why the target would refuse the values. */
  readonly reason: ForgePicklistChangeReason;
  /** The values read that it would refuse. */
  readonly values: readonly string[];
  /** The record type the row goes in with, when its values were read. */
  readonly recordType?: string;
  /** For `controlling-value`, the field whose value decides. */
  readonly controllingField?: string;
  /** What the row is written with instead; absent when the value was left out. */
  readonly replacedBy?: string;
  /** How `replacedBy` was chosen. */
  readonly replacement?: ForgePicklistReplacement;
  /** What a `first` value is the first of, where `recordType` does not say it: `ForgePicklistValuesChanged.firstOf`. */
  readonly firstOf?: ForgeFirstOf;
  /** Set where nothing was sent as the record an upsert finds in the target holds a value there. */
  readonly keptInTarget?: true;
}

/** No field written under a rename. */
const NONE: ReadonlySet<string> = new Set();

/**
 * The keys of a row, each controlling field before the fields that depend on
 * it: a dependent value is checked against its controlling value as written,
 * after that one was checked in turn.
 */
function controllersFirst(
  keys: readonly string[],
  fields: ReadonlyMap<string, PicklistField>,
): string[] {
  const present = new Set(keys);
  const ordered: string[] = [];
  const placed = new Set<string>();
  const place = (key: string, depth: number): void => {
    if (placed.has(key)) return;
    const controller = fields.get(key)?.controllerName;
    // A chain is as long as the row has keys; past that it is a loop.
    if (controller && present.has(controller) && depth < keys.length) place(controller, depth + 1);
    if (placed.has(key)) return;
    placed.add(key);
    ordered.push(key);
  };
  for (const key of keys) place(key, 0);
  return ordered;
}

/** A controlling value as the UI API keys it: a checkbox by `true` and `false`. */
function controllingValueOf(value: unknown): string | undefined {
  if (typeof value === 'boolean') return String(value);
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** The values, each once, grouped by why they are refused, in the order met. */
function byReason(
  refused: readonly string[],
  reasonOf: (value: string) => ForgePicklistRefusal,
): Array<[ForgePicklistRefusal, string[]]> {
  const groups = new Map<ForgePicklistRefusal, string[]>();
  for (const value of refused) {
    const reason = reasonOf(value);
    const values = groups.get(reason) ?? [];
    if (!values.includes(value)) values.push(value);
    groups.set(reason, values);
  }
  return [...groups];
}

/**
 * The values of a field as the first of `lists` that holds each spells it, one
 * no list holds as it was read, and the row written so: a value the two orgs
 * write in two cases is one the target has.
 */
function asSpelled(
  row: Record<string, unknown>,
  field: string,
  read: readonly string[],
  lists: readonly ReadonlySet<string>[],
): readonly string[] {
  const spelled = read.map((part) => {
    for (const list of lists) {
      const listed = asListed(part, list);
      if (listed !== undefined) return listed;
    }
    return part;
  });
  if (spelled.every((part, i) => part === read[i])) return read;
  const parts = [...new Set(spelled)];
  row[field] = parts.join(';');
  return parts;
}

/**
 * What a row takes in a field in place of a value the target does not: the
 * record type's default for it; else, where the target requires the field,
 * the value the user chose for the rows that leave it empty, when it is taken
 * there; else the first of the values that are — no one chose one, and left
 * out it costs the row —, which comes first in the order its admin gave them.
 * Nothing when there is none to give, and the value is left out.
 */
function inItsPlace(
  takes: readonly string[],
  byDefault: string | null,
  info: Pick<PicklistField, 'required' | 'multi'> | undefined,
  chosen: string | undefined,
): Pick<PicklistChange, 'replacedBy' | 'replacement'> {
  if (byDefault !== null && takes.includes(byDefault)) {
    return { replacedBy: byDefault, replacement: 'default' };
  }
  if (!info?.required || takes.length === 0) return {};
  if (chosen && (info.multi ? chosen.split(';') : [chosen]).every((part) => takes.includes(part))) {
    return { replacedBy: chosen, replacement: 'decision' };
  }
  return { replacedBy: takes[0], replacement: 'first' };
}

/**
 * Check one field of a row against what its record type allows, and replace
 * or leave out what it does not. A value the target lists in another case is
 * written as it lists it.
 */
function checkAgainstRecordType(
  row: Record<string, unknown>,
  field: string,
  read: readonly string[],
  info: PicklistField,
  allowed: RecordTypePicklist,
  recordType: string,
  known: ReadonlySet<string> | undefined,
  chosen: string | undefined,
): PicklistChange[] {
  const kept = new Set(allowed.values);
  const parts = asSpelled(row, field, read, [kept, ...(known ? [known] : [])]);
  let allows: ReadonlySet<string> = kept;
  let controllingField: string | undefined;
  // A controlling value the UI API names says which of the values it allows;
  // one it does not name, or none at all, leaves the record type's values.
  const controlling = info.controllerName
    ? controllingValueOf(row[info.controllerName])
    : undefined;
  const byControlling =
    controlling === undefined ? undefined : allowed.allowedByControllingValue?.get(controlling);
  if (byControlling) {
    allows = new Set(allowed.values.filter((value) => byControlling.has(value)));
    controllingField = info.controllerName;
  }
  const refused = parts.filter((part) => !allows.has(part));
  if (refused.length === 0) return [];
  const reasonOf = (value: string): ForgePicklistRefusal => {
    if (known && !known.has(value)) return 'not-in-target';
    return kept.has(value) ? 'controlling-value' : 'record-type';
  };

  const rest = parts.filter((part) => allows.has(part));
  const takes = allowed.values.filter((value) => allows.has(value));
  const instead = withoutRefused(
    row,
    field,
    info.multi ? rest : [],
    inItsPlace(takes, allowed.defaultValue, info, chosen),
  );
  return byReason(refused, reasonOf).map(([reason, values]) => ({
    field,
    reason,
    values,
    recordType,
    ...(reason === 'controlling-value' && controllingField ? { controllingField } : {}),
    ...instead,
  }));
}

/**
 * Write `rest` of a selection in a field some of whose values are refused, or,
 * with nothing left of it, what stands in their place, or nothing at all.
 *
 * @returns What stands in their place, when it was written.
 */
function withoutRefused(
  row: Record<string, unknown>,
  field: string,
  rest: readonly string[],
  instead: ReturnType<typeof inItsPlace>,
): ReturnType<typeof inItsPlace> {
  const written = rest.length > 0 ? rest.join(';') : instead.replacedBy;
  if (written === undefined) delete row[field];
  else row[field] = written;
  return rest.length > 0 ? {} : instead;
}

/**
 * Check one field of a row against the values the target lists of it, and
 * replace or leave out what it does not hold. The record type's answer, where
 * it came, says which of them comes first for the row and is its default.
 */
function checkAgainstTheList(
  row: Record<string, unknown>,
  field: string,
  read: readonly string[],
  info: PicklistField | undefined,
  known: ReadonlySet<string>,
  typed: RecordTypeValues | undefined,
  chosen: string | undefined,
): PicklistChange[] {
  const parts = asSpelled(row, field, read, [known]);
  const refused = parts.filter((part) => !known.has(part));
  if (refused.length === 0) return [];
  const rest = info?.multi ? parts.filter((part) => known.has(part)) : [];
  const ofItsType = info?.required ? typed?.picklists.get(field) : undefined;
  const kept = ofItsType?.values.filter((value) => known.has(value)) ?? [];
  const instead = withoutRefused(
    row,
    field,
    rest,
    info?.required
      ? inItsPlace(
          kept.length > 0 ? kept : [...known],
          (!typed?.given && ofItsType?.defaultValue) || null,
          info,
          chosen,
        )
      : {},
  );
  const ofAType = kept.length > 0 && instead.replacedBy !== undefined ? typed : undefined;
  return [
    {
      field,
      reason: 'not-in-target',
      values: [...new Set(refused)],
      ...(ofAType && !ofAType.given ? { recordType: ofAType.recordType } : {}),
      ...instead,
      ...(ofAType?.given && instead.replacement === 'first'
        ? { firstOf: 'record-type' as const }
        : {}),
    },
  ];
}

/**
 * Check the picklist values of one cleaned row, and replace or leave out those
 * the target would refuse. Changes `row` in place.
 *
 * A restricted picklist of a row whose record type was read is checked
 * against what that record type allows: see the module's comment. Any other
 * restricted picklist with values in the target describe — the row's record
 * type unknown there or unread, or the field missing from the record type's
 * answer — is checked against the field's active values, and a value it does
 * not hold is left out, or, in a field the target requires, replaced by the
 * first it does; so is a picklist whose describe does not say whether it is
 * restricted. A picklist the target takes any
 * value of (`PicklistField.anyValue`) keeps the value read: checked against
 * the field's active values, a value the target would have taken was lost. A
 * multi-select value is checked one selection at a time. A value the target
 * lists in another case is none of these: it is written as listed, and no
 * change is said.
 *
 * @param fieldValues - The active values of each picklist field in the target.
 * @param fields - The target's picklist fields.
 * @param typed - What the row's record type allows, when it was read.
 * @param renamed - Fields the row is written with under a rename: the field
 *   map's to answer for, never checked.
 * @param chosenFor - The value the user gives a field a row leaves empty, if
 *   any: what a required one takes in place of a value refused.
 */
export function checkRowPicklists(
  row: Record<string, unknown>,
  fieldValues: ReadonlyMap<string, ReadonlySet<string>> | null,
  fields: ReadonlyMap<string, PicklistField>,
  typed: RecordTypeValues | undefined,
  renamed: ReadonlySet<string> = NONE,
  chosenFor?: (field: string) => string | undefined,
): PicklistChange[] {
  const changes: PicklistChange[] = [];
  for (const field of controllersFirst(Object.keys(row), fields)) {
    const value = row[field];
    if (typeof value !== 'string' || renamed.has(field)) continue;
    const info = fields.get(field);
    const known = fieldValues?.get(field);
    const allowed = info?.restricted && !typed?.given ? typed?.picklists.get(field) : undefined;
    if (!known && !allowed) continue;
    // Empty is no value: nothing to check, and nothing lost by not sending it.
    if (value === '') {
      delete row[field];
      continue;
    }
    const parts = info?.multi ? value.split(';') : [value];
    const chosen = chosenFor?.(field);
    if (info && allowed && typed) {
      changes.push(
        ...checkAgainstRecordType(
          row,
          field,
          parts,
          info,
          allowed,
          typed.recordType,
          known,
          chosen,
        ),
      );
      continue;
    }
    if (!known || info?.anyValue) continue;
    changes.push(...checkAgainstTheList(row, field, parts, info, known, typed, chosen));
  }
  return changes;
}

/** Inputs of {@link RecordTypePicklistReads.forRows}. */
export interface RecordTypeReadInput {
  /** The object the rows belong to. */
  readonly objectApiName: string;
  /** The rows as read: `RecordTypeId` is the source's. */
  readonly rows: readonly Record<string, unknown>[];
  /** The target's picklist fields of the object. */
  readonly fields: ReadonlyMap<string, PicklistField>;
  /**
   * Whether the rows are written with a field under its own name: createable
   * in both orgs, neither excluded nor renamed.
   */
  readonly written: (field: string) => boolean;
  /** The run's record type mapping; absent, no row's record type is known in the target. */
  readonly recordTypeMappings: readonly RecordTypeMapping[] | undefined;
  /**
   * The target object has no record types: its describe has no
   * `RecordTypeId`. Every row goes in under the master record type, which the
   * UI API answers for too.
   */
  readonly withoutRecordTypes?: boolean;
}

/**
 * The record type id the UI API answers for on an object without record
 * types: the master record type's.
 */
export const MASTER_RECORD_TYPE_ID = '012000000000000AAA';

/**
 * The name the master record type goes by on an object without record types:
 * a gap found on its rows, and a decision taken on that gap, name it so.
 */
export const MASTER_RECORD_TYPE_NAME = 'Master';

/** The key of {@link RecordTypePicklistReads.forRows}'s answer for rows without a record type. */
const WITHOUT_RECORD_TYPE = '';

/**
 * What the record type a row goes in with allows, from
 * {@link RecordTypePicklistReads.forRows}'s answer: by the row's source
 * `RecordTypeId`, or, for a row without one, the master record type's.
 */
export function recordTypeValuesOf(
  byRecordType: ReadonlyMap<string, RecordTypeValues> | undefined,
  recordTypeId: unknown,
): RecordTypeValues | undefined {
  return byRecordType?.get(typeof recordTypeId === 'string' ? recordTypeId : WITHOUT_RECORD_TYPE);
}

/**
 * Something to say once of a record type whose values the check could not
 * use: its read failed, or its answer left out fields its rows hold a value
 * in. Those are checked against the values of each field instead.
 */
export interface RecordTypeReadNote {
  /** The record type, by API name. */
  readonly recordType: string;
  /** The read's error, when it failed. */
  readonly error?: string;
  /** The fields the answer left out, when it came. */
  readonly leftOut?: readonly string[];
}

/** What reading a record type's values gave: them, or why not. */
type RecordTypeRead = { picklists: RecordTypePicklists } | { error: string };

/** Read a record type's values, a failure — thrown or rejected — kept as its message. */
async function readOnce(
  read: (objectApiName: string, recordTypeId: string) => Promise<RecordTypePicklists>,
  objectApiName: string,
  recordTypeId: string,
): Promise<RecordTypeRead> {
  try {
    return { picklists: await read(objectApiName, recordTypeId) };
  } catch (error: unknown) {
    return { error: extractErrorMessage(error) };
  }
}

/**
 * Whether what a record type keeps of a picklist may decide what a row goes in
 * with: of a restricted one, whatever its value; of a required one whose
 * values are records of their own, for a value the target does not list.
 */
export function mayAskItsRecordType(field: PicklistField): boolean {
  return field.restricted || field.listed !== undefined;
}

/** Whether what the record type of a row keeps of a picklist decides of `value`: {@link mayAskItsRecordType}. */
function asksItsRecordType(field: PicklistField | undefined, value: unknown): boolean {
  if (field === undefined || typeof value !== 'string' || value === '') return false;
  return (
    field.restricted || (field.listed !== undefined && asListed(value, field.listed) === undefined)
  );
}

/**
 * The picklists of the rows a record type's values are read for
 * ({@link mayAskItsRecordType}), written, those another field controls alone
 * on an object without record types.
 */
function checkedFieldsOf(
  input: Pick<RecordTypeReadInput, 'fields' | 'written' | 'withoutRecordTypes'>,
): string[] {
  return [...input.fields]
    .filter(
      ([name, field]) =>
        mayAskItsRecordType(field) &&
        (!input.withoutRecordTypes || field.controllerName) &&
        input.written(name),
    )
    .map(([name]) => name);
}

/** Whether a row holds, in a required picklist, a value its list does not. */
function isOffItsList(field: PicklistField | undefined, value: unknown): boolean {
  const listed = field?.listed;
  if (!listed || typeof value !== 'string' || value === '') return false;
  return (field.multi ? value.split(';') : [value]).some(
    (part) => asListed(part, listed) === undefined,
  );
}

/**
 * The rows that go in with the type the target gives a row that names none it
 * knows, by the key of {@link recordTypeValuesOf}, and the required picklists
 * one of them holds a value off its list in: what stands in its place is the
 * first that type takes.
 */
function givenAType(input: RecordTypeReadInput): { keys: Set<string>; fields: Set<string> } {
  const keys = new Set<string>();
  const fields = new Set<string>();
  const withTheirs = input.written('RecordTypeId');
  const known = new Set((input.recordTypeMappings ?? []).map((m) => m.sourceId));
  const checked = checkedFieldsOf(input).filter((name) => input.fields.get(name)?.listed);
  for (const row of checked.length > 0 ? input.rows : []) {
    const id = row['RecordTypeId'];
    const named = withTheirs && typeof id === 'string';
    if (named && known.has(id)) continue;
    const off = checked.filter((name) => isOffItsList(input.fields.get(name), row[name]));
    if (off.length === 0) continue;
    keys.add(named ? id : WITHOUT_RECORD_TYPE);
    for (const name of off) fields.add(name);
  }
  return { keys, fields };
}

/** Per record type the mapping translates, by its source id, the checked picklists its rows hold a value in. */
function heldByRecordType(input: RecordTypeReadInput): {
  mapping: Map<string, RecordTypeMapping>;
  held: Map<string, Set<string>>;
} {
  // Matched as the mapping matches when the row is translated.
  const mapping = new Map((input.recordTypeMappings ?? []).map((m) => [m.sourceId, m]));
  const held = new Map<string, Set<string>>();
  const checked = input.written('RecordTypeId') ? checkedFieldsOf(input) : [];
  for (const row of checked.length > 0 ? input.rows : []) {
    const recordTypeId = row['RecordTypeId'];
    if (typeof recordTypeId !== 'string' || !mapping.has(recordTypeId)) continue;
    for (const field of checked) {
      if (!asksItsRecordType(input.fields.get(field), row[field])) continue;
      const fields = held.get(recordTypeId) ?? new Set<string>();
      fields.add(field);
      held.set(recordTypeId, fields);
    }
  }
  return { mapping, held };
}

/**
 * What the record types of the target allow of the objects' picklists, read
 * once a run per object and record type, however many times rows of them are
 * written.
 */
export class RecordTypePicklistReads {
  private readonly reads = new Map<string, Promise<RecordTypeRead>>();
  /** What has been said of each object and record type, and of each field left out of an answer. */
  private readonly said = new Set<string>();

  /**
   * @param read - The target's UI API read; absent, no record type is read and
   *   every value is checked against the values of its field.
   * @param typesOf - The target's record types of an object, as the user the
   *   run writes as has them; absent, the one a row that names none goes in
   *   with is not known, and what it takes is not asked.
   */
  constructor(
    private readonly read?: (
      objectApiName: string,
      recordTypeId: string,
    ) => Promise<RecordTypePicklists>,
    readonly typesOf?: (objectApiName: string) => Promise<readonly RecordTypeAvailability[]>,
  ) {}

  /**
   * By `RecordTypeId` as the rows carry it, what the record type each goes in
   * with allows: read for a record type the mapping translates — the row's
   * record type is then known in the target — and only when one of its rows
   * holds a value in a restricted picklist the rows are written with, or one a
   * required list of its own does not hold (`PicklistField.listed`). With the
   * notes not yet said of the record types read.
   *
   * On an object without record types, the master record type's, read only
   * when a row holds a value in a restricted dependent picklist: it keeps
   * every active value, and only its answer says which a controlling value
   * allows. Checked against the field's values alone, a subcategory its
   * category does not allow went to the target and was refused.
   *
   * A row that names no record type the target knows goes in with the one it
   * gives the run's user, read when such a row holds, in a field the target
   * requires, a value the field does not list: given the first of the list,
   * which that type may refuse, a simulation named a value the run did not
   * write.
   */
  async forRows(
    input: RecordTypeReadInput,
  ): Promise<{ byRecordType: Map<string, RecordTypeValues>; notes: RecordTypeReadNote[] }> {
    const byRecordType = new Map<string, RecordTypeValues>();
    const notes: RecordTypeReadNote[] = [];
    const { read } = this;
    if (!read) return { byRecordType, notes };
    if (input.withoutRecordTypes) {
      const fields = new Set(
        checkedFieldsOf(input).filter((field) =>
          input.rows.some((row) => typeof row[field] === 'string' && row[field] !== ''),
        ),
      );
      if (fields.size > 0) {
        const master = { targetId: MASTER_RECORD_TYPE_ID, developerName: MASTER_RECORD_TYPE_NAME };
        const answer = await this.readFor(read, input.objectApiName, master.targetId);
        this.keep(
          byRecordType,
          notes,
          input.objectApiName,
          WITHOUT_RECORD_TYPE,
          fields,
          master,
          answer,
        );
      }
      return { byRecordType, notes };
    }
    const { mapping, held } = heldByRecordType(input);
    const answers = await Promise.all(
      [...held].map(async ([sourceId, fields]) => {
        const target = mapping.get(sourceId)!;
        return {
          sourceId,
          fields,
          target,
          answer: await this.readFor(read, input.objectApiName, target.targetId),
        };
      }),
    );
    for (const { sourceId, fields, target, answer } of answers) {
      this.keep(byRecordType, notes, input.objectApiName, sourceId, fields, target, answer);
    }
    const given = givenAType(input);
    const type = given.keys.size > 0 ? await this.givenTypeOf(input.objectApiName) : undefined;
    if (type) {
      const answer = await this.readFor(read, input.objectApiName, type.targetId);
      for (const key of given.keys) {
        this.keep(byRecordType, notes, input.objectApiName, key, given.fields, type, answer);
        const values = byRecordType.get(key);
        if (values) byRecordType.set(key, { ...values, given: true });
      }
    }
    return { byRecordType, notes };
  }

  /** The record type the target gives a row that names none; nothing where it does not say. */
  private async givenTypeOf(
    objectApiName: string,
  ): Promise<{ targetId: string; developerName: string } | undefined> {
    try {
      const types = (await this.typesOf?.(objectApiName)) ?? [];
      const targetId = defaultTypeOf(types);
      const named = types.find(({ recordTypeId }) => recordTypeId === targetId);
      return { targetId, developerName: named?.developerName ?? MASTER_RECORD_TYPE_NAME };
    } catch {
      return undefined;
    }
  }

  /**
   * How many record types {@link forRows} would read for `rows` that it has
   * not read yet: for a gate that prices the run before its write.
   *
   * @param ofTheObject - The target's record types of an object whose rows
   *   were counted and not read: each the mapping translates may be read.
   */
  toRead(input: RecordTypeReadInput, ofTheObject?: readonly string[]): number {
    const checked = checkedFieldsOf(input);
    if (!this.read || checked.length === 0) return 0;
    let targets: string[];
    // The one a row that names none goes in with, which is not named here: one
    // of those of the object, where they are not all counted.
    let given = 0;
    if (input.withoutRecordTypes) {
      const holds = (row: Record<string, unknown>): boolean =>
        checked.some((field) => typeof row[field] === 'string' && row[field] !== '');
      targets = ofTheObject || input.rows.some(holds) ? [MASTER_RECORD_TYPE_ID] : [];
    } else if (ofTheObject) {
      const translated = new Set((input.recordTypeMappings ?? []).map((m) => m.targetId));
      targets = ofTheObject.filter((id) => translated.has(id));
      const required = checked.some((name) => input.fields.get(name)?.listed);
      given = required && this.typesOf && targets.length < ofTheObject.length ? 1 : 0;
    } else {
      const { mapping, held } = heldByRecordType(input);
      targets = [...held.keys()].map((sourceId) => mapping.get(sourceId)!.targetId);
      given = this.typesOf && givenAType(input).keys.size > 0 ? 1 : 0;
    }
    const unread = targets.filter((id) => !this.reads.has(`${input.objectApiName}|${id}`));
    return new Set(unread).size + given;
  }

  /** A record type's values, read once a run per object and record type. */
  private readFor(
    read: (objectApiName: string, recordTypeId: string) => Promise<RecordTypePicklists>,
    objectApiName: string,
    targetId: string,
  ): Promise<RecordTypeRead> {
    const key = `${objectApiName}|${targetId}`;
    let pending = this.reads.get(key);
    if (!pending) {
      pending = readOnce(read, objectApiName, targetId);
      this.reads.set(key, pending);
    }
    return pending;
  }

  /**
   * A record type's answer kept under `rowKey` for the rows it covers, and the
   * notes not yet said of it: its read failed, or it left out fields the rows
   * hold a value in.
   */
  private keep(
    byRecordType: Map<string, RecordTypeValues>,
    notes: RecordTypeReadNote[],
    objectApiName: string,
    rowKey: string,
    fields: ReadonlySet<string>,
    target: { readonly targetId: string; readonly developerName: string },
    answer: RecordTypeRead,
  ): void {
    const key = `${objectApiName}|${target.targetId}`;
    if ('error' in answer) {
      if (!this.said.has(key)) {
        this.said.add(key);
        notes.push({ recordType: target.developerName, error: answer.error });
      }
      return;
    }
    byRecordType.set(rowKey, { recordType: target.developerName, picklists: answer.picklists });
    const leftOut = [...fields].filter(
      (field) => !answer.picklists.has(field) && !this.said.has(`${key}|${field}`),
    );
    if (leftOut.length === 0) return;
    for (const field of leftOut) this.said.add(`${key}|${field}`);
    notes.push({ recordType: target.developerName, leftOut });
  }
}

/** A note on a record type, as a sample of the object's report. */
export function recordTypeReadSample(note: RecordTypeReadNote): ExecutionErrorSample {
  return note.error !== undefined
    ? {
        recordSummary:
          `(picklist values of record type ${note.recordType} could not be read — ` +
          "checked against each field's values)",
        messages: [note.error],
      }
    : {
        recordSummary:
          `(picklist values of record type ${note.recordType} not given for ` +
          `${(note.leftOut ?? []).join(', ')} — checked against each field's values)`,
        messages: [
          `The target's answer for record type ${note.recordType} leaves out ` +
            `${(note.leftOut ?? []).join(', ')}.`,
        ],
      };
}

/**
 * The values of a change a result may say, for someone to add them to the
 * target's list: not one that reaches a person, an address or a number to
 * dial, whose field and rows alone are said.
 */
const valuesToSay = ({ values }: PicklistChange): string[] =>
  values.filter((value) => reachesSomeone(value) === undefined);

/**
 * The picklist changes of many rows, by object, field, reason and outcome,
 * rows counted, in the order first met.
 */
export class PicklistChangeTally {
  private readonly entries = new Map<
    string,
    { entry: ForgePicklistValuesChanged; values: Set<string> }
  >();

  /** How many entries the tally holds. */
  get size(): number {
    return this.entries.size;
  }

  /** Count the changes of one row of `objectApiName`. */
  add(objectApiName: string, changes: readonly PicklistChange[]): void {
    for (const change of changes) {
      const key = [
        objectApiName,
        change.field,
        change.reason,
        change.recordType ?? '',
        change.controllingField ?? '',
        change.replacement ?? '',
        change.replacedBy ?? '',
        change.firstOf ?? '',
        change.keptInTarget ?? '',
      ].join('\u0000');
      const known = this.entries.get(key);
      if (known) {
        known.entry.rows++;
        for (const value of valuesToSay(change)) known.values.add(value);
        continue;
      }
      this.entries.set(key, {
        entry: {
          objectApiName,
          field: change.field,
          reason: change.reason,
          values: [],
          rows: 1,
          ...(change.recordType !== undefined ? { recordType: change.recordType } : {}),
          ...(change.controllingField !== undefined
            ? { controllingField: change.controllingField }
            : {}),
          ...(change.replacedBy !== undefined ? { replacedBy: change.replacedBy } : {}),
          ...(change.replacement !== undefined ? { replacement: change.replacement } : {}),
          ...(change.firstOf !== undefined ? { firstOf: change.firstOf } : {}),
          ...(change.keptInTarget ? { keptInTarget: true } : {}),
        },
        values: new Set(valuesToSay(change)),
      });
    }
  }

  /** The entries, each with its values sorted. */
  list(): ForgePicklistValuesChanged[] {
    return [...this.entries.values()].map(({ entry, values }) => ({
      ...entry,
      values: [...values].sort(),
    }));
  }
}

/**
 * One entry, as a line or the command's summary says it: `Status__c on 2 rows:
 * "Old" not allowed for record type Retail, replaced by "New", the default of
 * record type Retail`.
 */
export function describePicklistChange(change: ForgePicklistValuesChanged): string {
  const rows = `${change.rows} row${change.rows === 1 ? '' : 's'}`;
  // Without a value to say, each reaches a person ({@link valuesToSay}).
  const values =
    change.values.length > 0
      ? change.values.map((value) => `"${value}"`).join(', ')
      : 'an address or a phone number, not shown here,';
  const why =
    change.reason === 'anonymized'
      ? 'emptied by the anonymization'
      : change.reason === 'not-in-target'
        ? `${values} not a value of the field in the target`
        : change.reason === 'record-type'
          ? `${values} not allowed for record type ${change.recordType ?? ''}`
          : `${values} not allowed with the value of ${change.controllingField ?? 'its controlling field'}`;
  const outcome =
    change.replacedBy === undefined
      ? change.keptInTarget
        ? 'the field left as the target holds it'
        : 'left out'
      : change.replacement === 'first'
        ? change.firstOf === 'record-type'
          ? `replaced by "${change.replacedBy}", the first value its record type takes: the field ` +
            'is required and has no default there'
          : change.recordType && change.firstOf !== 'list'
            ? `replaced by "${change.replacedBy}", the first value record type ` +
              `${change.recordType} allows: the field is required and has no default there`
            : `replaced by "${change.replacedBy}", the first value of its list: the field is ` +
              'required and has no default there'
        : change.replacement === 'decision'
          ? `replaced by "${change.replacedBy}", the default you chose for the field`
          : `replaced by "${change.replacedBy}", the default of record type ${change.recordType ?? ''}`;
  return `${change.field} on ${rows}: ${why}, ${outcome}`;
}

/**
 * What an object's line says of the picklist values its write did not send as
 * read — `, picklist values not written as read: Status__c on 2 rows: …` —
 * or nothing.
 */
export function picklistChangesNote(changes: readonly ForgePicklistValuesChanged[]): string {
  if (changes.length === 0) return '';
  return `, picklist values not written as read: ${changes.map(describePicklistChange).join('; ')}`;
}
