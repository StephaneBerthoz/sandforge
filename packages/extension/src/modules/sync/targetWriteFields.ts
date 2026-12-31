/**
 * What a sync may send an object in the target org, read from one describe.
 *
 * The panel and the command line describe each target object once per run
 * and read everything a write needs from that answer: the fields the running
 * user may write, the lookups among them, and the record types that user may
 * use. Kept apart from `DataSync` so the handler can build it without loading
 * the sync engine before a run starts.
 */

import {
  parseRecordTypeInfos,
  type RecordTypeAvailability,
} from '../../core/metadata/recordTypeAvailability.js';
import type { SyncObjectConfig, SyncOperation, SyncUnwritableReason } from '@sandforge/shared';
import { syncMatchKeyOf } from '@sandforge/shared';
import { ACCOUNT, PERSON_CONTACT_FIELD } from '../../core/common/platformRecords.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { KeyPrefixesRead } from '../../core/common/keyPrefixes.js';
import { checkboxLabelOf } from '../forge/describeBounds.js';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import type { ListedField } from '../forge/stages/requiredLists.js';
import { isNotFound } from '../forge/ForgeMetadataDiff.js';
import { takesOneOfItsList } from '../dataops/requiredValues.js';
import { selectedFieldsOf } from '../migration/sfdmuQuery.js';
import { MOVES_ITS_SOURCE } from './FieldMapping.js';

/** What the target's describe of an object says a write may send. */
export interface TargetWriteFields {
  /**
   * Fields the target lets the running user write: those they may set on a
   * record they create or, for one who may only edit the object's records,
   * those they may edit.
   */
  creatable: ReadonlySet<string>;
  /** The lookups among them. */
  references: ReadonlySet<string>;
  /**
   * Whether the target lets the running user create the object's records at
   * all, and edit them, as its describe says: a profile without Create on
   * Case answers false here while it may still read every field. Absent when
   * the describe did not say.
   */
  objectCreateable?: boolean;
  objectUpdateable?: boolean;
  /**
   * The object's record types as the running user sees them. Optional: a
   * describe that does not carry them leaves record types to the platform.
   */
  recordTypes?: readonly RecordTypeAvailability[];
  /**
   * Of the account: whether the target has person accounts — its describe
   * names `PersonContactId`, the lookup at the contact the platform writes with
   * one, as Forge tells it. Absent for any other object, and when it cannot
   * be told.
   */
  personAccounts?: boolean;
  /**
   * Every field the describe names, with what a simulation checks a row
   * against before the write: whether the target requires it, how long a text
   * it holds, how many digits a number, whether it takes a value once. Absent
   * when the describe did not say.
   */
  fields?: readonly FieldInfo[];
  /**
   * The fields an upsert may match on, in lower case: an External ID, or one
   * the describe marks `idLookup`, as `Id` is on every object, `Contact.Email`
   * and `Opportunity.Name`. A field that is merely indexed is none of them,
   * whatever the org's refusal says: `Field name provided, Name does not
   * match an External ID, Salesforce Id, or indexed field for Account`.
   * Absent when the describe did not say.
   */
  upsertKeys?: ReadonlySet<string>;
  /** The External IDs among them, in lower case: `Contact.Email` is none. Absent when there is none. */
  externalIds?: ReadonlySet<string>;
  /**
   * The fields the running user may edit, as the describe says of each:
   * what an update may carry. A field set once, as it is created — a price's
   * product — is creatable and not here. Absent when the describe did not say.
   */
  updatable?: ReadonlySet<string>;
  /**
   * The fields a WHERE may name, as the describe says of each: what a key of
   * fields can be read by (`SyncObjectConfig.matchKey`). A long text is not
   * one. Absent when the describe did not say.
   */
  filterable?: ReadonlySet<string>;
  /**
   * The lookups at the object, each `Child.Field`, whose record the platform
   * deletes with the one it names (`cascadeDelete`): a contact with its
   * account. Absent when the describe did not say.
   */
  deletedWith?: ReadonlySet<string>;
  /**
   * The lookups at the object, each `Child.Field`, whose record keeps the
   * platform from deleting the one it names (`restrictedDelete`): a case, its
   * account. Absent when the describe did not say.
   */
  heldBy?: ReadonlySet<string>;
  /**
   * False when the recycle bin gives a record of the object back only with one
   * it hangs from, never on its own: the relation of a contact to an account.
   * Absent when it does, or when the describe did not say.
   */
  undeletable?: false;
  /**
   * Each picklist the target requires of a record it creates and gives no
   * value of itself, with the values its list holds: a record whose own the
   * list refuses, or the run's anonymization empties, goes in with one of them
   * (`requiredLists.ts`). Absent when there is none.
   */
  requiredLists?: ReadonlyMap<string, ListedField>;
  /**
   * Of each restricted picklist the target may be sent, the values its list
   * takes: a value it holds in another case is sent as it spells it. Absent
   * when there is none.
   */
  listedValues?: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * What reads the key prefixes of the org's objects: which of them an id of a
   * lookup that may name several custom ones is of. Absent, it is not told.
   */
  keyPrefixes?: KeyPrefixesRead;
}

/** One field of a describe, as jsforce returns it, reduced to what is read here. */
interface DescribedField {
  name: string;
  label?: string | null;
  createable?: boolean;
  updateable?: boolean;
  filterable?: boolean;
  type?: string;
  queryable?: boolean;
  nillable?: boolean;
  defaultedOnCreate?: boolean;
  calculated?: boolean;
  length?: number;
  precision?: number;
  scale?: number;
  digits?: number;
  unique?: boolean;
  caseSensitive?: boolean;
  referenceTo?: readonly string[] | null;
  externalId?: boolean;
  idLookup?: boolean;
  compoundFieldName?: string | null;
  restrictedPicklist?: boolean;
  /** As the org describes them, or the values in use alone, as a `FieldInfo` holds them. */
  picklistValues?: ReadonlyArray<string | { value: string; active?: boolean }> | null;
  controllerName?: string | null;
}

/** A count the describe gives, when it gives a positive one. */
function positive(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** A field of the describe as Forge's row checks read it (`rowGapsOf`). */
function fieldInfoOf(field: DescribedField, set: boolean): FieldInfo {
  const length = positive(field.length);
  const precision = positive(field.precision);
  const digits = positive(field.digits);
  return {
    name: field.name,
    queryable: field.queryable !== false,
    createable: set,
    isReference: field.type === 'reference',
    ...(field.type !== undefined ? { type: field.type } : {}),
    ...(length !== undefined ? { length } : {}),
    ...(field.nillable !== undefined ? { nillable: field.nillable } : {}),
    ...(field.defaultedOnCreate !== undefined
      ? { defaultedOnCreate: field.defaultedOnCreate }
      : {}),
    ...(field.calculated === true ? { calculated: true as const } : {}),
    ...(precision !== undefined ? { precision } : {}),
    ...(precision !== undefined && typeof field.scale === 'number' && field.scale >= 0
      ? { scale: field.scale }
      : {}),
    ...(digits !== undefined ? { digits } : {}),
    ...(field.unique === true ? { unique: true as const } : {}),
    // `ABC` and `abc` are two keys of a field that says so, one of any other.
    ...(field.caseSensitive === true ? { caseSensitive: true as const } : {}),
    ...(field.referenceTo ? { referenceTo: [...field.referenceTo] } : {}),
    // What a run that anonymizes tells the part of an address by, and a
    // checkbox that says something of a person.
    ...(field.compoundFieldName ? { compoundFieldName: field.compoundFieldName } : {}),
    ...checkboxLabelOf(field),
  };
}

/** See {@link TargetWriteFields.listedValues} and {@link TargetWriteFields.requiredLists}. */
function listsOf(
  fields: readonly DescribedField[],
): Pick<TargetWriteFields, 'requiredLists' | 'listedValues'> {
  const lists = new Map<string, ReadonlySet<string>>();
  const required = new Map<string, ListedField>();
  for (const field of fields) {
    const restricted = field.restrictedPicklist === true;
    if (!restricted && !takesOneOfItsList(field.type ?? '')) continue;
    if (field.createable !== true && field.updateable !== true) continue;
    const listed = (field.picklistValues ?? [])
      .filter((each) => typeof each === 'string' || each.active !== false)
      .map((each) => (typeof each === 'string' ? each : each.value));
    if (listed.length === 0) continue;
    if (restricted) lists.set(field.name, new Set(listed));
    if (field.createable !== true || field.nillable !== false) continue;
    if (field.defaultedOnCreate === true) continue;
    const { name, controllerName } = field;
    required.set(name, {
      name,
      picklistValues: listed,
      ...(controllerName ? { controllerName } : {}),
    });
  }
  return {
    ...(lists.size > 0 ? { listedValues: lists } : {}),
    ...(required.size > 0 ? { requiredLists: required } : {}),
  };
}

/**
 * {@link TargetWriteFields} from one describe of the target object.
 *
 * @param described - The object's describe, as jsforce returns it.
 * @param keyPrefixes - See {@link TargetWriteFields.keyPrefixes}.
 */
export function targetWriteFieldsOf(
  described: {
    name?: string;
    createable?: boolean;
    updateable?: boolean;
    undeletable?: boolean;
    fields: ReadonlyArray<DescribedField>;
    recordTypeInfos?: unknown;
    childRelationships?: ReadonlyArray<{
      childSObject: string;
      field: string;
      cascadeDelete?: boolean;
      restrictedDelete?: boolean;
    }>;
  },
  keyPrefixes?: KeyPrefixesRead,
): TargetWriteFields {
  // A user who may edit an object's records and create none sees no field of
  // it as creatable: what an update may carry of it is what they may edit.
  const editsAlone =
    described.createable === false && !described.fields.some((f) => f.createable === true);
  const sets = (field: DescribedField): boolean =>
    field.createable === true || (editsAlone && field.updateable === true);
  const writable = described.fields.filter(sets);
  const externalIds = described.fields.filter((f) => f.externalId === true);
  const saysKeys = described.fields.some((f) => typeof f.idLookup === 'boolean');
  const saysEdits = described.fields.some((f) => typeof f.updateable === 'boolean');
  const saysFilters = described.fields.some((f) => typeof f.filterable === 'boolean');
  const lookupsThat = (flag: 'cascadeDelete' | 'restrictedDelete'): Set<string> =>
    new Set(
      (described.childRelationships ?? [])
        .filter((child) => child[flag] === true)
        .map((child) => `${child.childSObject}.${child.field}`),
    );
  return {
    creatable: new Set(writable.map((f) => f.name)),
    references: new Set(writable.filter((f) => f.type === 'reference').map((f) => f.name)),
    ...(typeof described.createable === 'boolean'
      ? { objectCreateable: described.createable }
      : {}),
    ...(typeof described.updateable === 'boolean'
      ? { objectUpdateable: described.updateable }
      : {}),
    recordTypes: parseRecordTypeInfos(described.recordTypeInfos),
    ...(described.name === ACCOUNT
      ? { personAccounts: described.fields.some((f) => f.name === PERSON_CONTACT_FIELD) }
      : {}),
    fields: described.fields.map((field) => fieldInfoOf(field, sets(field))),
    ...(saysKeys
      ? {
          upsertKeys: new Set(
            described.fields
              .filter((f) => f.externalId === true || f.idLookup === true)
              .map((f) => f.name.toLowerCase()),
          ),
        }
      : {}),
    ...(externalIds.length > 0
      ? { externalIds: new Set(externalIds.map((f) => f.name.toLowerCase())) }
      : {}),
    ...(saysEdits
      ? { updatable: new Set(described.fields.filter((f) => f.updateable).map((f) => f.name)) }
      : {}),
    ...(saysFilters
      ? { filterable: new Set(described.fields.filter((f) => f.filterable).map((f) => f.name)) }
      : {}),
    ...(described.childRelationships
      ? { deletedWith: lookupsThat('cascadeDelete'), heldBy: lookupsThat('restrictedDelete') }
      : {}),
    ...(described.undeletable === false ? { undeletable: false as const } : {}),
    ...listsOf(described.fields),
    ...(keyPrefixes ? { keyPrefixes } : {}),
  };
}

/**
 * What {@link RequiredLists} is told of an object the target described: the
 * lists it requires a value of, and its record type when it has one.
 */
export function listedFieldsOf({
  requiredLists,
  fields,
}: Pick<TargetWriteFields, 'requiredLists' | 'fields'>): ListedField[] {
  return [
    ...(requiredLists?.values() ?? []),
    ...(fields ?? []).flatMap(({ name }) => (name === 'RecordTypeId' ? [{ name }] : [])),
  ];
}

/**
 * The fields the target takes only as a record is created — a line's
 * opportunity, a price's product, the parent of a detail that may not move —:
 * creatable, and not updatable. A write to a record it already holds is
 * refused for any of them, at whatever value. None when the describe did not
 * say what may be edited.
 */
export function createOnlyFieldsOf(
  target: Pick<TargetWriteFields, 'creatable' | 'updatable'>,
): ReadonlySet<string> {
  const { creatable, updatable } = target;
  return new Set(updatable ? [...creatable].filter((field) => !updatable.has(field)) : []);
}

/**
 * How a key field's values are compared and written in a statement, by the
 * field's type: text in any case, as the org compares it; a lookup by its
 * record id; a number, a checkbox and a date by value, bare.
 */
export type MatchKeyKind = 'text' | 'reference' | 'number' | 'boolean' | 'date';

/** The types whose values compare as text, in any case. */
const TEXT_KEY_TYPES: ReadonlySet<string> = new Set([
  'string',
  'picklist',
  'combobox',
  'email',
  'phone',
  'url',
]);

/** Why the target cannot find a record by a field of its type, in a few words. */
const NOT_A_KEY_TYPE: Readonly<Record<string, string>> = {
  textarea: 'a text area',
  encryptedstring: 'encrypted',
  multipicklist: 'a multi-select picklist',
  datetime: 'a date and time',
};

/**
 * What a field of the target's describe is as a key of fields, or why it is
 * none: a formula, a type a record cannot be found by — a text area, an
 * encrypted field, a multi-select picklist, a date and time, a number with
 * decimals, whose value a read may round —, or a type of no kind here.
 */
export function matchKeyKindOf(field: FieldInfo): { kind: MatchKeyKind } | { cause: string } {
  if (field.calculated === true) return { cause: 'a formula' };
  const type = field.type ?? 'string';
  if (TEXT_KEY_TYPES.has(type)) return { kind: 'text' };
  if (type === 'reference') return { kind: 'reference' };
  if (type === 'boolean') return { kind: 'boolean' };
  if (type === 'date') return { kind: 'date' };
  if (type === 'int') return { kind: 'number' };
  if (type === 'double' || type === 'currency') {
    return field.scale === 0 ? { kind: 'number' } : { cause: 'a number with decimals' };
  }
  return { cause: NOT_A_KEY_TYPE[type] ?? `of type ${type}` };
}

/** A field of a key, as the target names it, with its kind. */
export interface MatchKeyField {
  name: string;
  kind: MatchKeyKind;
}

/**
 * The fields of an object's key as the target names them, each with its
 * kind, or the first one the target cannot find a record by as the run
 * writes it, and why: not in the target, a formula, a type of none of the
 * kinds, not filterable, not one the running user may set, or one the run
 * leaves out of its write.
 *
 * @param excluded - The fields the configuration leaves out of the write.
 */
export function matchKeyFieldsOf(
  target: Pick<TargetWriteFields, 'creatable' | 'fields' | 'filterable'>,
  key: readonly string[],
  excluded: readonly string[] = [],
): { fields: MatchKeyField[] } | { field: string; cause: string } {
  const left = new Set(excluded.map((field) => field.toLowerCase()));
  const fields: MatchKeyField[] = [];
  for (const given of key) {
    const field = target.fields?.find((f) => f.name.toLowerCase() === given.toLowerCase());
    if (!field) return { field: given, cause: 'not in the target org' };
    const kind = matchKeyKindOf(field);
    if ('cause' in kind) return { field: field.name, cause: kind.cause };
    if (target.filterable && !target.filterable.has(field.name)) {
      return { field: field.name, cause: 'not filterable, so no read can find a record by it' };
    }
    if (!target.creatable.has(field.name)) {
      return { field: field.name, cause: 'not one the user the run writes as may set there' };
    }
    if (left.has(field.name.toLowerCase())) {
      return { field: field.name, cause: 'the run leaves it out of its write' };
    }
    fields.push({ name: field.name, kind: kind.kind });
  }
  return { fields };
}

/** Why a run may not write any record of an object in the target. */
export type TargetRefusalReason = SyncUnwritableReason;

/** An object a run may not write in the target, why, and the sentence each of its records is refused with. */
export interface TargetRefusal {
  why: TargetRefusalReason;
  message: string;
  /** Of `notAKey`: the field the upsert matches on; of `notAMatchKey`, the key's field refused. */
  key?: string;
}

/**
 * The sentence a record of an object the target will not take is refused
 * with. The first two open as Forge's refusals of the same objects do, so
 * the panels give them the same explanation (`error-hints.ts`).
 */
export function targetRefusalMessage(
  objectApiName: string,
  why: TargetRefusalReason,
  detail?: string,
): string {
  switch (why) {
    case 'notInTarget':
      return (
        'Object is not in the target org, or the user the run writes as cannot see it: ' +
        `${objectApiName}. None of its records were sent.`
      );
    case 'notCreateable':
      return (
        'Object is not createable on target org: the user the run writes as may not create ' +
        `${objectApiName} records there. None of its records were sent.`
      );
    case 'notUpdateable':
      return (
        'Object is not updateable on target org: the user the run writes as may not edit ' +
        `${objectApiName} records there. None of its records were sent.`
      );
    case 'unread':
      return (
        `The target org did not describe ${objectApiName}${detail ? ` (${detail})` : ''}, so ` +
        'what it takes could not be told and none of its records were sent.'
      );
    case 'noFieldToSet':
      return (
        `The target org's describe of ${objectApiName} names no field the user the run writes ` +
        'as may set on a record it creates, so which of its fields hold an email address, a ' +
        'phone number or a personal value could not be told. Give that user the right to create ' +
        'the object there and Edit access to its fields, or leave it out of the run. None of ' +
        'its records were sent.'
      );
    case 'notAKey':
      return (
        `The upsert of ${objectApiName} matches on ${detail ?? 'a field'}, which the target org ` +
        'does not match an upsert on: it takes an External ID field, the Id, or a field its ' +
        'describe marks idLookup; or, in a run that writes one way only, match on it as a ' +
        'field. None of its records were sent.'
      );
    case 'notAMatchKey':
      return (
        `${objectApiName} is matched on ${detail ?? 'a field'}, which the target org cannot ` +
        'find a record by as the run writes it. Match on another field, or on an External ID ' +
        'field. None of its records were sent.'
      );
  }
}

/**
 * `objectConfig` with its upsert's key as the target names it. The org takes a
 * key in any case, so {@link targetAccessOf} does; but a record holds the field
 * under the name the org gave it, and what reads the key from the record
 * reads that one: on `legacy_key__c` a simulation counted every record without
 * a key, and a run had every one refused, `External ID is not found in record`.
 */
export function withKeyAsTargetNamesIt(
  objectConfig: SyncObjectConfig,
  target: Pick<TargetWriteFields, 'fields'>,
): SyncObjectConfig {
  // A key of fields, each as the target names it: the rows hold them so.
  const fields = syncMatchKeyOf(objectConfig);
  if (fields) {
    const named = fields.map(
      (field) =>
        target.fields?.find((f) => f.name.toLowerCase() === field.toLowerCase())?.name ?? field,
    );
    return { ...objectConfig, matchKey: named };
  }
  const key = objectConfig.externalIdField?.trim().toLowerCase();
  if (objectConfig.operation !== 'upsert' || !key) return objectConfig;
  const named = target.fields?.find((field) => field.name.toLowerCase() === key)?.name;
  return named === undefined ? objectConfig : { ...objectConfig, externalIdField: named };
}

/**
 * `objectConfig` writing the fields the SELECT of its `query` names alone,
 * as SFDMU writes them, when the query names a list of them
 * (`selectedFieldsOf`): every other field the target lets the run write is
 * left out, as `excludedFields` leaves one out, so the write, its order and
 * a delta run's scope all read it so. Kept beside them: the field an upsert
 * matches on, without which it matches nothing, and the source field of
 * each mapping that reads one.
 *
 * Only an SFDMU import gives an object a query, and Sync never runs it: it
 * reads every field the source's describe lists. An export naming four
 * fields of an account had its upsert write every field the target took,
 * over the target's own values of those the export never named. A query of
 * `Id` alone, `all`, `FIELDS(...)` or another of SFDMU's keywords names no
 * list, and the object writes every field, as the import says.
 *
 * @param target - What the target's describe says the run may write.
 */
export function withFieldsOfItsQuery(
  objectConfig: SyncObjectConfig,
  target: Pick<TargetWriteFields, 'creatable'>,
): SyncObjectConfig {
  if (objectConfig.operation === 'delete' || objectConfig.query === undefined) return objectConfig;
  const selected = selectedFieldsOf(objectConfig.query);
  if (!('list' in selected)) return objectConfig;
  const kept = new Set(
    [
      ...selected.list,
      objectConfig.externalIdField ?? '',
      ...(syncMatchKeyOf(objectConfig) ?? []),
      ...objectConfig.fieldMappings
        .filter((mapping) => MOVES_ITS_SOURCE.has(mapping.type))
        .map((mapping) => mapping.sourceField),
    ].map((field) => field.toLowerCase()),
  );
  const leftOut = [...target.creatable].filter((field) => !kept.has(field.toLowerCase()));
  if (leftOut.length === 0) return objectConfig;
  return {
    ...objectConfig,
    excludedFields: [...new Set([...(objectConfig.excludedFields ?? []), ...leftOut])],
  };
}

/**
 * Whether the target takes an object's records as the run writes them, from
 * its describe: an object it has not — or that the running user cannot see,
 * which its describe answers alike, NOT_FOUND — one that user may not create
 * for an insert or an upsert, or may not edit for an update or an upsert, is
 * refused whole, as is one it would not describe, and an upsert on a field
 * the target matches no upsert on: a simulation counted such records written,
 * and the run had every one refused.
 *
 * A run read a failed describe as "could not say", and sent every row as it
 * was read, every field of it: the target then refused each record, after
 * the objects before it were written, and a simulation counted them written.
 * A delete is not refused here: it sends ids alone.
 *
 * Nor could a run write an object whose describe names no field the user may
 * set: it read that as "could not say" too, and every row went as it was
 * read, the email addresses and the phone numbers in it reachable, the values
 * an anonymization replaces as they stand in the source. What a row holds is
 * told from the describe, and a field it does not name is a field nobody knows
 * the type of.
 *
 * An object matched on fields (`SyncObjectConfig.matchKey`) is refused, the
 * field named with why, when one of them is not a field the target can find
 * a record by as the run writes it (`matchKeyFieldsOf`): before any read,
 * none of its records sent.
 *
 * @param externalIdField - The field an upsert matches on; absent or blank, the Id.
 * @param matchKey - The fields an upsert or an update matches on instead,
 *   and those the configuration leaves out of the write.
 */
export async function targetAccessOf(
  describe: (objectApiName: string) => Promise<TargetWriteFields>,
  objectApiName: string,
  operation: SyncOperation,
  externalIdField?: string,
  matchKey?: { fields: readonly string[]; excluded?: readonly string[] },
): Promise<
  | { target: TargetWriteFields }
  | { refused: TargetRefusal; target?: TargetWriteFields }
  | { notAsked: true }
> {
  let target: TargetWriteFields;
  try {
    target = await describe(objectApiName);
  } catch (err: unknown) {
    if (operation === 'delete') return { notAsked: true };
    const why: TargetRefusalReason = isNotFound(err) ? 'notInTarget' : 'unread';
    return {
      refused: {
        why,
        message: targetRefusalMessage(objectApiName, why, extractErrorMessage(err)),
      },
    };
  }
  const creates = operation === 'insert' || operation === 'upsert';
  const edits = operation === 'update' || operation === 'upsert';
  const why: TargetRefusalReason | undefined =
    creates && target.objectCreateable === false
      ? 'notCreateable'
      : edits && target.objectUpdateable === false
        ? 'notUpdateable'
        : (creates || edits) && target.creatable.size === 0
          ? 'noFieldToSet'
          : undefined;
  if (why) return { refused: { why, message: targetRefusalMessage(objectApiName, why) }, target };
  if (
    matchKey &&
    matchKey.fields.length > 0 &&
    (operation === 'upsert' || operation === 'update')
  ) {
    const fields = matchKeyFieldsOf(target, matchKey.fields, matchKey.excluded);
    if ('cause' in fields) {
      return {
        refused: {
          why: 'notAMatchKey',
          message: targetRefusalMessage(
            objectApiName,
            'notAMatchKey',
            `${fields.field} (${fields.cause})`,
          ),
          key: fields.field,
        },
        target,
      };
    }
    return { target };
  }
  const key = externalIdField?.trim() || 'Id';
  if (operation === 'upsert' && target.upsertKeys && !target.upsertKeys.has(key.toLowerCase())) {
    return {
      refused: {
        why: 'notAKey',
        message: targetRefusalMessage(objectApiName, 'notAKey', key),
        key,
      },
      target,
    };
  }
  return { target };
}
