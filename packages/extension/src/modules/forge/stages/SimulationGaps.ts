/**
 * What a simulation finds the target would refuse or change in the rows a
 * real run would write, row by row, once they went through every stage a real
 * run puts them through: the gaps of `ForgeExecutionResult.gaps`.
 *
 * A gap is about the target and a field, never about a record: it carries a
 * picklist value, a currency code or a record type's name at most, otherwise
 * lengths and counts. The rows it touches are counted; which rows, and what
 * they hold, stay out of it.
 */

import type {
  ForgeGap,
  ForgeGapDecisionKind,
  ForgeGapKind,
  ForgeGapSeverity,
} from '@sandforge/shared';
import { accountNamesOf, forgeGapId, ignoredGapEntry, mergeGaps } from '@sandforge/shared';
import type { FieldInfo } from '../ForgeExecutor.js';
import { allowsControllingValue } from '../describeBounds.js';
import {
  accountKindOf,
  heldToAccountKind,
  leftOutForAccountKind,
} from '../../../core/common/platformRecords.js';
import type { PicklistChange, PicklistField, RecordTypeValues } from './RecordTypePicklists.js';
import { CURRENCY_FIELD } from '../../../core/common/recordCurrencies.js';
import {
  partsOfRecordType,
  type RecordTypeAvailability,
} from '../../../core/metadata/recordTypeAvailability.js';
import {
  partsOfRecordTypeName,
  qualifiedRecordTypeName,
  type RecordTypeNameParts,
} from '../../../core/metadata/recordTypeNames.js';
import {
  isAccountOfAnOrder,
  orderWithoutItsAccount,
  requiredInTarget,
} from './targetRequiredLookups.js';

/** A gap as a detector finds it: its id and source are the collector's to give. */
export type FoundGap = Omit<ForgeGap, 'id' | 'source'>;

/**
 * What the user may decide about each kind of gap a simulation finds, in the
 * order offered — only what the run's config can hold and the run applies.
 * Holding back the rows (`skip_rows`) is offered where they are exactly those
 * holding the gap's value (`RunDecisions.SKIPPABLE_GAP_KINDS`); a picklist
 * value refused by its controlling value is not such a gap
 * ({@link picklistGapsOf}).
 */
export const SIMULATION_DECISIONS: Readonly<Partial<Record<ForgeGapKind, ForgeGapDecisionKind[]>>> =
  {
    picklist_value_refused: ['map_value', 'leave_empty', 'skip_rows', 'exclude_object', 'ignore'],
    dependent_value_invalid: ['map_value', 'leave_empty', 'exclude_object', 'ignore'],
    picklist_value_absent: ['map_value', 'skip_rows', 'ignore'],
    required_field_missing: ['set_default', 'exclude_object', 'ignore'],
    value_too_long: ['truncate', 'exclude_object', 'ignore'],
    number_out_of_range: ['exclude_object', 'ignore'],
    record_type_unmapped: ['map_record_type', 'exclude_object', 'ignore'],
    record_type_unavailable: ['map_record_type', 'exclude_object', 'ignore'],
    currency_inactive: ['map_value', 'skip_rows', 'exclude_object', 'ignore'],
    unique_value_collision: ['exclude_object', 'ignore'],
  };

/** The decisions of a kind, as a gap carries them. */
function decisionsOf(kind: ForgeGapKind): ForgeGapDecisionKind[] {
  return [...(SIMULATION_DECISIONS[kind] ?? ['ignore'])];
}

/** The most values a gap's detail lists: a picklist can hold hundreds. */
const LISTED_VALUES = 100;

/**
 * Detail entries the collector keeps the largest of, rather than the first:
 * the counts a gap's finder keeps over the whole run (`accountsToAdd`,
 * `targetContactsWithoutAccount`, `PrivateContacts`) are the latest so.
 */
const LARGEST_KEPT: ReadonlySet<string> = new Set([
  'longest',
  'colliding',
  'accountsToAdd',
  'targetContactsWithoutAccount',
]);

/**
 * The gaps of a simulation, each once however many rows found it: rows added
 * up, the detail of the first row kept — save the largest length met.
 */
export class SimulationGaps {
  private readonly gaps = new Map<string, ForgeGap>();
  /** Per object, each org's record types by namespace and DeveloperName, as the run named them. */
  private readonly recordTypes = new Map<
    string,
    Partial<Record<RecordTypesOf, RecordTypeNameParts[]>>
  >();

  /** How many gaps were found. */
  get size(): number {
    return this.gaps.size;
  }

  /**
   * The record types of `objectApiName` in one org, as the run's describe of
   * it gives them: what the gap of a package's record type there says of the
   * others that carry its DeveloperName (`detail.sameDeveloperName`). Nothing
   * is kept when one of them was not named by its `RecordType` row, as the
   * run then tells the org's own from a package's by nothing either.
   *
   * @param org - The target's, for the record types rows go in with; the
   *   source's, for one the target has no counterpart of.
   */
  knowRecordTypes(
    objectApiName: string,
    org: RecordTypesOf,
    types: readonly RecordTypeAvailability[],
  ): void {
    const named = recordTypesNamed(types);
    if (named === undefined) return;
    this.recordTypes.set(objectApiName, {
      ...this.recordTypes.get(objectApiName),
      [org]: named,
    });
  }

  /** Count a gap found, on `found.rows` rows. */
  add(found: FoundGap): void {
    const id = forgeGapId(
      found.kind,
      found.objectApiName,
      found.field,
      found.recordType,
      found.value,
    );
    const known = this.gaps.get(id);
    if (!known) {
      this.gaps.set(id, { ...found, id, source: 'simulation', decisions: [...found.decisions] });
      return;
    }
    known.rows += found.rows;
    // Rows held back by the value alone hold back the rows of every reason
    // the gap was found for: one row whose controlling value refused it, and
    // the value is no longer one whose rows are all refused.
    if (!found.decisions.includes('skip_rows')) {
      known.decisions = known.decisions.filter((kind) => kind !== 'skip_rows');
    }
    // Nothing done of the rows found first, whose records the target holds
    // with a value of their own: what is done of the others is said.
    if (known.defaultDecision === 'ignore' && found.defaultDecision !== undefined) {
      known.defaultDecision = found.defaultDecision;
    }
    const detail = { ...(found.detail ?? {}), ...(known.detail ?? {}) };
    for (const key of LARGEST_KEPT) {
      const was = known.detail?.[key];
      const now = found.detail?.[key];
      if (typeof was === 'number' && typeof now === 'number') detail[key] = Math.max(was, now);
    }
    known.detail = detail;
  }

  /**
   * Every gap found, gravest first, those the user chose to leave as they are
   * marked so in their detail: reported still, never applied. The gap of a
   * package's record type says which others of its org carry its
   * DeveloperName ({@link withSameDeveloperName}).
   */
  list(ignored: ReadonlySet<string>): ForgeGap[] {
    const read = [...this.gaps.keys()];
    const gaps = [...this.gaps.values()]
      .map((gap) => this.withSameDeveloperName(gap))
      .map((gap) =>
        ignoredGapEntry(ignored, gap, read) !== undefined
          ? { ...gap, detail: { ...(gap.detail ?? {}), ignored: true } }
          : gap,
      );
    return mergeGaps(gaps);
  }

  /**
   * `gap`, of a package's record type, with the names of the other record
   * types of its org that carry its DeveloperName in its detail
   * (`sameDeveloperName`): the target's for the record type its rows go in
   * with, the source's for one unmapped. A bare name names one of those, as
   * the run reads it, and never the package's: a decision kept before
   * namespaces under the bare name is not the gap's.
   *
   * Told by the gaps of the read alone, the org's own Retail of the target
   * taking a value the package's refused had no gap of it, and Review read a
   * hold-back kept under `Retail` as the package's gap's, said it decided,
   * and Execute no longer asked: the run held back the org's own rows, and
   * sent the package's, which the target refused.
   */
  private withSameDeveloperName(gap: ForgeGap): ForgeGap {
    const unmapped = gap.kind === 'record_type_unmapped';
    return withSameDeveloperName(
      gap,
      this.recordTypes.get(gap.objectApiName)?.[unmapped ? 'source' : 'target'],
    );
  }
}

/** The org whose record types a gap names: see {@link SimulationGaps.knowRecordTypes}. */
type RecordTypesOf = 'source' | 'target';

/**
 * An org's record types of an object by namespace and DeveloperName, its
 * master left out — or undefined when one of them was not named by its
 * `RecordType` row, as the run then tells the org's own from a package's by
 * nothing either.
 */
export function recordTypesNamed(
  types: readonly RecordTypeAvailability[],
): RecordTypeNameParts[] | undefined {
  const named = types.filter((type) => !type.master);
  if (named.some((type) => type.namespacePrefix === undefined)) return undefined;
  return named.map(partsOfRecordType);
}

/**
 * `gap`, of a package's record type, with the names of the other record
 * types of its org that carry its DeveloperName in its detail
 * (`sameDeveloperName`), from `types` ({@link recordTypesNamed}): the
 * target's for the record type its rows go in with, the source's for one
 * unmapped. A bare name names one of those, as the run reads it, and never
 * the package's: a decision kept before namespaces under the bare name is not
 * the gap's ({@link ignoredGapEntry}). `gap` as it is without them, or for
 * the org's own record type.
 */
export function withSameDeveloperName(
  gap: ForgeGap,
  types: readonly RecordTypeNameParts[] | undefined,
): ForgeGap {
  const name = gap.kind === 'record_type_unmapped' ? gap.value : gap.recordType;
  if (name === undefined || types === undefined) return gap;
  const parts = partsOfRecordTypeName(name);
  if (!parts.namespacePrefix) return gap;
  const others = types
    .filter(
      (type) =>
        type.developerName === parts.developerName &&
        type.namespacePrefix !== parts.namespacePrefix,
    )
    .map((type) => qualifiedRecordTypeName(type.namespacePrefix, type.developerName));
  if (others.length === 0) return gap;
  return {
    ...gap,
    detail: { ...(gap.detail ?? {}), sameDeveloperName: [...new Set(others)].sort() },
  };
}

/** A list of values as a gap's detail lists them: sorted, at most {@link LISTED_VALUES}. */
function listed(values: Iterable<string>): string[] {
  return [...new Set(values)].sort().slice(0, LISTED_VALUES);
}

/**
 * The gaps the picklist check of one row found: a value the target, or the
 * row's record type there, or its controlling value, would refuse, and what
 * the run writes instead — the record type's default, the first value it
 * allows, or nothing. The currency code is left out: its own check says it
 * (`currencyGapOf`).
 *
 * @param allowedOf - The values the target allows of a field, for the row's
 *   record type when it was read.
 * @param required - Whether the target requires a field: left empty, it would
 *   cost the rows what is written in its place has go in.
 */
export function picklistGapsOf(
  objectApiName: string,
  changes: readonly PicklistChange[],
  allowedOf: (change: PicklistChange) => readonly string[] | undefined,
  required: (field: string) => boolean = () => false,
): FoundGap[] {
  const found: FoundGap[] = [];
  for (const change of changes) {
    if (change.field === CURRENCY_FIELD) continue;
    const allowed = allowedOf(change);
    for (const value of change.values) {
      found.push({
        kind: 'picklist_value_refused',
        severity: 'warning',
        objectApiName,
        field: change.field,
        ...(change.recordType !== undefined ? { recordType: change.recordType } : {}),
        value,
        rows: 1,
        detail: {
          reason: change.reason,
          ...(allowed ? { allowed: listed(allowed) } : {}),
          ...(change.controllingField ? { controllingField: change.controllingField } : {}),
          ...(change.replacedBy !== undefined ? { replacement: change.replacedBy } : {}),
        },
        // Refused by its controlling value, the value goes in on the rows
        // whose controlling value allows it: holding back every row holding
        // it would take those too.
        decisions: decisionsOf('picklist_value_refused').filter(
          (kind) =>
            (kind !== 'skip_rows' || change.reason !== 'controlling-value') &&
            (kind !== 'leave_empty' || !required(change.field)),
        ),
        ...(change.replacedBy !== undefined
          ? { defaultDecision: 'map_value' as const }
          : change.keptInTarget
            ? { defaultDecision: 'ignore' as const }
            : required(change.field)
              ? {}
              : { defaultDecision: 'leave_empty' as const }),
      });
    }
  }
  return found;
}

/**
 * What {@link picklistGapsOf} finds of each row of a write: the values allowed
 * are those its record type takes, when the change names it, or those of the
 * field's list.
 */
export function picklistGapsOfRows(
  objectApiName: string,
  rows: {
    readonly cleanedRecords: ReadonlyArray<{
      readonly picklistChanges?: readonly PicklistChange[];
    }>;
    readonly recordTypes: ReadonlyMap<string, RecordTypeValues> | undefined;
    readonly picklistValuesByField: ReadonlyMap<string, ReadonlySet<string>> | null;
    readonly picklistFields: ReadonlyMap<string, PicklistField> | undefined;
  },
): FoundGap[] {
  const typedByName = new Map(
    [...(rows.recordTypes?.values() ?? [])].map((typed) => [typed.recordType, typed]),
  );
  const allowedOf = ({ recordType, field }: PicklistChange): readonly string[] | undefined => {
    if (recordType !== undefined) return typedByName.get(recordType)?.picklists.get(field)?.values;
    const known = rows.picklistValuesByField?.get(field);
    return known ? [...known] : undefined;
  };
  const required = (field: string): boolean => rows.picklistFields?.get(field)?.required ?? false;
  return rows.cleanedRecords.flatMap(({ picklistChanges = [] }) =>
    picklistGapsOf(objectApiName, picklistChanges, allowedOf, required),
  );
}

export { CURRENCY_FIELD };

/** One row about to be written, as the row checks read it. */
export interface RowToCheck {
  /** What is sent: cleaned, mapped, anonymized, cut. */
  readonly payload: Readonly<Record<string, unknown>>;
  /** The row as it was read. */
  readonly source: Readonly<Record<string, unknown>>;
  /** Whether its record type's picklist values were read, and its dependent values checked against them. */
  readonly typed: boolean;
  /** The fields it goes without as the target holds a value there. */
  readonly kept?: readonly string[];
}

/** What {@link rowGapsOf} checks the rows of one object against. */
export interface RowChecksInput {
  readonly objectApiName: string;
  readonly rows: readonly RowToCheck[];
  /** The target's describe of the object. */
  readonly targetFields: readonly FieldInfo[];
  /** The active values of each picklist field in the target. */
  readonly picklistValuesByField: ReadonlyMap<string, ReadonlySet<string>> | null;
  /** The target's picklist fields. */
  readonly picklistFields: ReadonlyMap<string, PicklistField>;
}

/** Field types whose values are texts bound by the field's length. */
const TEXT_TYPES: ReadonlySet<string> = new Set([
  'string',
  'textarea',
  'email',
  'phone',
  'url',
  'encryptedstring',
]);

/** Field types whose values are numbers bound by precision and scale. */
const DECIMAL_TYPES: ReadonlySet<string> = new Set(['double', 'currency', 'percent']);

/** Whether a row leaves a field empty. */
function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

/**
 * The fields the target requires at insert that a row leaves empty, as a run
 * sends it: what a `required_field_missing` gap counts, and what a simulation
 * counts the row refused for (`ForgeExecutor.simulateWrite`), as the target
 * refuses it — `REQUIRED_FIELD_MISSING`.
 *
 * An account is held to the fields of its kind alone (`leftOutForAccountKind`):
 * a person account leaves its name to the platform, which computes it, and a
 * company's holds no field of a person — one the target requires of its
 * contacts, shown on an account as `__pc`, counted every company's account
 * refused, which the run then created. A person account sent with its name is
 * one the target takes as a business account. The name of its kind is asked of
 * each, though the describe of an org with person accounts calls both optional.
 * So is the account of an order (`orderWithoutItsAccount`): a dry run said two
 * orders inserted whose account it had just counted refused.
 *
 * @param fields - The target's describe of the object.
 * @param kept - The fields the target holds a value in, of a record an upsert
 *   finds there: it goes without them and loses nothing.
 */
export function requiredLeftEmpty(
  objectApiName: string,
  payload: Readonly<Record<string, unknown>>,
  source: Readonly<Record<string, unknown>>,
  fields: readonly FieldInfo[],
  kept: readonly string[] = [],
): FieldInfo[] {
  const kind = accountKindOf(source, !isEmpty(payload['Name']));
  const names = accountNamesOf(objectApiName, fields);
  const nameOfItsKind = heldToAccountKind('person', kind) ? names?.person : names?.business;
  const wantsItsAccount = orderWithoutItsAccount(objectApiName, payload);
  return fields.filter(
    (field) =>
      (requiredInTarget(field) ||
        (field === nameOfItsKind && field.createable) ||
        (wantsItsAccount && field.createable && isAccountOfAnOrder(objectApiName, field.name))) &&
      isEmpty(payload[field.name]) &&
      !kept.includes(field.name) &&
      !leftOutForAccountKind(objectApiName, field.name, kind),
  );
}

/** A number's value, read as a payload holds it: a number, or a numeric text. */
function numberOf(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * The digits before the point a numeric field holds: its precision less its
 * scale, or an integer's digits. Undefined when the describe says neither.
 */
function integerDigitsOf(field: FieldInfo): number | undefined {
  if (field.type === 'int' && field.digits !== undefined) return field.digits;
  if (field.precision === undefined) return undefined;
  return field.precision - (field.scale ?? 0);
}

/** A controlling value as a dependent's `validFor` indexes it, or -1 when the field holds none of them. */
function controllingIndex(controller: FieldInfo | undefined, value: unknown): number {
  if (!controller) return -1;
  if (controller.type === 'boolean') {
    if (value === true || value === 'true') return 1;
    if (value === false || value === 'false') return 0;
    return -1;
  }
  if (typeof value !== 'string' || value === '') return -1;
  return (controller.controllingValues ?? []).indexOf(value);
}

/**
 * The gaps the rows of one object hold against the target's describe, about
 * to be written:
 *
 * - a field the target requires and gives no value of its own, absent or
 *   empty in the row — a field only the target has, or one the source leaves
 *   empty (`required_field_missing`);
 * - a text longer than its field (`value_too_long`), its length and the
 *   longest met said, never the text;
 * - a number with more digits before its point than its field holds
 *   (`number_out_of_range`): the target refuses it, where it rounds decimals;
 * - a value of a picklist the target takes any value of, that its list does
 *   not hold: kept, it goes in as an inactive value (`picklist_value_absent`);
 * - a dependent value its controlling value does not allow, by the describe's
 *   `validFor`, for a row whose record type's values were not read — those
 *   were checked against them (`dependent_value_invalid`).
 */
export function rowGapsOf(input: RowChecksInput, gaps: SimulationGaps): void {
  const { objectApiName, rows, targetFields, picklistValuesByField, picklistFields } = input;
  const byName = new Map(targetFields.map((field) => [field.name, field]));
  const names = accountNamesOf(objectApiName, targetFields);
  const required = targetFields.filter(
    (field) =>
      requiredInTarget(field) ||
      field === names?.business ||
      field === names?.person ||
      isAccountOfAnOrder(objectApiName, field.name),
  );
  const texts = targetFields.filter(
    (f) => f.createable && TEXT_TYPES.has(f.type ?? '') && (f.length ?? 0) > 0,
  );
  const numbers = targetFields.filter(
    (f) =>
      f.createable &&
      (DECIMAL_TYPES.has(f.type ?? '') || f.type === 'int') &&
      integerDigitsOf(f) !== undefined,
  );
  const anyValue = [...picklistFields].filter(
    ([name, info]) => info.anyValue === true && picklistValuesByField?.has(name) === true,
  );
  const dependents = targetFields.filter(
    (f) => f.createable && f.controllerName !== undefined && f.validFor !== undefined,
  );

  for (const { payload, source, typed, kept } of rows) {
    for (const field of requiredLeftEmpty(objectApiName, payload, source, required, kept)) {
      gaps.add({
        kind: 'required_field_missing',
        severity: 'blocking',
        objectApiName,
        field: field.name,
        rows: 1,
        ...(field.type ? { detail: { type: field.type } } : {}),
        decisions: decisionsOf('required_field_missing'),
      });
    }
    for (const field of texts) {
      const value = payload[field.name];
      const length = field.length ?? 0;
      if (typeof value !== 'string' || value.length <= length) continue;
      gaps.add({
        kind: 'value_too_long',
        severity: 'blocking',
        objectApiName,
        field: field.name,
        rows: 1,
        detail: { length, longest: value.length },
        decisions: decisionsOf('value_too_long'),
      });
    }
    for (const field of numbers) {
      const value = numberOf(payload[field.name]);
      const digits = integerDigitsOf(field);
      if (value === undefined || digits === undefined) continue;
      if (Math.abs(Math.trunc(value)) < 10 ** digits) continue;
      gaps.add({
        kind: 'number_out_of_range',
        severity: 'blocking',
        objectApiName,
        field: field.name,
        rows: 1,
        detail: {
          ...(field.precision !== undefined ? { precision: field.precision } : {}),
          ...(field.scale !== undefined ? { scale: field.scale } : {}),
          ...(field.type === 'int' && field.digits !== undefined ? { digits: field.digits } : {}),
        },
        decisions: decisionsOf('number_out_of_range'),
      });
    }
    for (const [name, info] of anyValue) {
      const value = payload[name];
      if (typeof value !== 'string' || value === '') continue;
      const known = picklistValuesByField?.get(name);
      const parts = info.multi ? value.split(';') : [value];
      for (const part of new Set(parts)) {
        if (known?.has(part)) continue;
        gaps.add({
          kind: 'picklist_value_absent',
          severity: 'info',
          objectApiName,
          field: name,
          value: part,
          rows: 1,
          decisions: decisionsOf('picklist_value_absent'),
        });
      }
    }
    if (typed) continue;
    for (const field of dependents) {
      const value = payload[field.name];
      if (typeof value !== 'string' || value === '') continue;
      const controller = byName.get(field.controllerName ?? '');
      const index = controllingIndex(controller, payload[field.controllerName ?? '']);
      const restricted = picklistFields.get(field.name)?.restricted === true;
      const parts = picklistFields.get(field.name)?.multi ? value.split(';') : [value];
      for (const part of new Set(parts)) {
        const validFor = field.validFor?.[part];
        // A value the describe gives no bits for is not one of the field's:
        // the picklist check says it.
        if (validFor === undefined) continue;
        if (index >= 0 && allowsControllingValue(validFor, index)) continue;
        gaps.add({
          kind: 'dependent_value_invalid',
          severity: restricted ? 'blocking' : 'warning',
          objectApiName,
          field: field.name,
          value: part,
          rows: 1,
          detail: {
            controllingField: field.controllerName ?? '',
            allowed: listed(
              (controller?.controllingValues ?? []).filter((_, i) =>
                allowsControllingValue(validFor, i),
              ),
            ),
          },
          decisions: decisionsOf('dependent_value_invalid'),
        });
      }
    }
  }
}

/** What the rows of a currency the target does not hold active go in, as a run writes them. */
export interface CurrencyGapReplacement {
  /** The currencies written in its place: the target's corporate one, or a record type's default. */
  readonly to: readonly string[];
  /** The currency fields whose amounts are converted into it. */
  readonly converted: readonly string[];
  /** Set when no rate converts it: the amounts go as read. */
  readonly asRead: boolean;
}

/**
 * The gap of a currency code the target does not hold active, counted on the
 * rows that carry it: the run writes them in another currency — the one
 * `replacement` names, as the rows were cleaned — and converts their amounts
 * into it (`core/common/recordCurrencies.ts`). A warning, as no row is
 * refused for it; by default the value is replaced. Without `replacement` —
 * a row of it was held back, or the target names no currency to put in its
 * place — nothing is said of what the rows go in.
 */
export function currencyGapOf(
  objectApiName: string,
  code: string,
  rows: number,
  replacement?: CurrencyGapReplacement,
): FoundGap {
  return {
    kind: 'currency_inactive',
    severity: 'warning',
    objectApiName,
    field: CURRENCY_FIELD,
    value: code,
    rows,
    ...(replacement && replacement.to.length > 0
      ? {
          detail: {
            replacement: replacement.to.join(', '),
            ...(replacement.converted.length > 0
              ? { amountsConverted: [...replacement.converted] }
              : {}),
            ...(replacement.asRead ? { amountsAsRead: true } : {}),
          },
        }
      : {}),
    decisions: decisionsOf('currency_inactive'),
    defaultDecision: 'map_value',
  };
}

/**
 * The gap of a unique field whose values the target already holds, on as many
 * rows: it refuses each of them as a duplicate of the record holding the
 * value, which it names, and the write links the row to that record — a
 * warning, as the rehearsal says the same refusal (`linkedGapOf`). Said
 * blocking, it stood beside a run that linked the row and lost nothing
 * under it. Of a field the run writes itself, no row is linked and each is
 * refused: that gap is blocking (`collisionGapOf`).
 *
 * @param colliding - How many distinct values the target already holds.
 * @param optional - Whether the target lets a record leave the field empty:
 *   leaving it out of the rows is then offered, as the rehearsal offers it
 *   for the same refusal.
 */
export function uniqueCollisionGapOf(
  objectApiName: string,
  field: string,
  rows: number,
  colliding: number,
  optional = false,
): FoundGap {
  return {
    kind: 'unique_value_collision',
    severity: 'warning',
    objectApiName,
    field,
    rows,
    detail: { colliding, linkedToTheRecordItNames: true },
    decisions: optional
      ? ['leave_empty', ...decisionsOf('unique_value_collision')]
      : decisionsOf('unique_value_collision'),
    defaultDecision: 'ignore',
  };
}

/**
 * The gap of a record type a row goes in with: one the target does not have
 * under the source's name (`record_type_unmapped`), or one the user the run
 * writes as may not use there (`record_type_unavailable`), with the target's
 * record types that user may map it to.
 *
 * @param name - The source record type's name for one unmapped, the target's
 *   for one unavailable.
 */
export function recordTypeGapOf(
  kind: 'record_type_unmapped' | 'record_type_unavailable',
  objectApiName: string,
  name: string,
  rows: number,
  mapTo: readonly string[],
): FoundGap {
  const severity: ForgeGapSeverity = 'blocking';
  return {
    kind,
    severity,
    objectApiName,
    field: 'RecordTypeId',
    ...(kind === 'record_type_unavailable' ? { recordType: name } : { value: name }),
    rows,
    detail: { mapTo: listed(mapTo) },
    decisions: decisionsOf(kind),
  };
}
