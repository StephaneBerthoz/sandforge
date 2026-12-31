/**
 * The decisions a run's config holds about what the target would refuse or
 * change in its rows — taken on Review's Gaps tab, kept in templates — applied
 * once to each row before it is written, in a simulation as in a real run, and
 * counted for the run's summary.
 *
 * - A picklist value written as another (`picklistValueMappings`), or left
 *   out (`to: null`), for every row of the object or for the rows that go in
 *   with one record type of the target.
 * - A value given to a field the row leaves empty (`defaultValues`).
 * - A text cut to the length the target's field holds (`truncateFields`).
 * - A source record type written as a target one, or as the object's default
 *   (`recordTypeMappings`): resolved to ids once a run, by
 *   {@link recordTypeDecisionMappings}, and applied with the run's own mapping.
 *
 * - The rows that hold a value a gap names, held back rather than written
 *   (`skippedRows`), on the gaps whose rows are exactly those
 *   ({@link SKIPPABLE_GAP_KINDS}).
 *
 * What the run leaves out by name (`excludedObjects`) goes with the objects
 * the user unchecked, and the gaps the user chose to leave (`ignoredGaps`)
 * change no write: a simulation reports them still, marked ignored.
 */

import type {
  ForgeConfig,
  ForgeDecisionApplied,
  ForgeDefaultValue,
  ForgeGapKind,
  ForgePicklistValueMapping,
  ForgeRecordTypeMapping,
  ForgeSkippedRows,
} from '@sandforge/shared';
import { forgeGapParts } from '@sandforge/shared';
import { MASTER_RECORD_TYPE_NAME, type PicklistChange } from './RecordTypePicklists.js';
import { leftOutForAccountKind, type AccountKind } from '../../../core/common/platformRecords.js';
import { withinLength } from '../../dataops/textRedaction.js';
import type { RecordTypeMapping } from '../../sync/RecordTypeMapper.js';
import {
  partsOfRecordType,
  type RecordTypeAvailability,
} from '../../../core/metadata/recordTypeAvailability.js';
import {
  ambiguousRecordTypeReason,
  findRecordTypeByName,
  partsOfRecordTypeName,
  qualifiedRecordTypeName,
  type RecordTypeNameParts,
} from '../../../core/metadata/recordTypeNames.js';

/** The decisions of a run's config, as the executor is handed them. */
export type ForgeRunDecisions = Pick<
  ForgeConfig,
  | 'picklistValueMappings'
  | 'recordTypeMappings'
  | 'defaultValues'
  | 'truncateFields'
  | 'ignoredGaps'
  | 'skippedRows'
>;

/**
 * The decisions of a config the executor applies to the rows, or nothing when
 * it holds none. The panel's runs and the command's take them from here, so a
 * decision one of them applies the other does not drop.
 */
export function runDecisionsOf(config: ForgeRunDecisions): ForgeRunDecisions | undefined {
  const decisions: ForgeRunDecisions = {
    ...(config.picklistValueMappings?.length
      ? { picklistValueMappings: config.picklistValueMappings }
      : {}),
    ...(config.recordTypeMappings?.length ? { recordTypeMappings: config.recordTypeMappings } : {}),
    ...(config.defaultValues?.length ? { defaultValues: config.defaultValues } : {}),
    ...(config.truncateFields?.length ? { truncateFields: config.truncateFields } : {}),
    ...(config.ignoredGaps?.length ? { ignoredGaps: config.ignoredGaps } : {}),
    ...(config.skippedRows?.length ? { skippedRows: config.skippedRows } : {}),
  };
  return Object.keys(decisions).length > 0 ? decisions : undefined;
}

/**
 * The kinds of gap whose rows a run can hold back exactly: each is about one
 * value of one field, for one record type when it names one, and every row
 * holding that value is a row the gap is about. A dependent value is not: the
 * rows holding it under a controlling value that allows it go in as they are.
 * Nor is a refusal a rehearsal saw: it judged a sample, and the rows of the
 * run its sample stood for are alike in shape, not in what the target makes
 * of them.
 */
export const SKIPPABLE_GAP_KINDS: ReadonlySet<ForgeGapKind> = new Set<ForgeGapKind>([
  'picklist_value_refused',
  'picklist_value_absent',
  'currency_inactive',
]);

/** Rows held back by a decision: those holding `value` in `field`, for `recordType` when set. */
interface SkippedValue {
  readonly field: string;
  readonly recordType?: string;
  readonly value: string;
}

/**
 * What a decision to hold back rows comes to: the rows it holds back, or why
 * it holds back none — its gap id is no gap's, names another object, names
 * no field and value, or is of a kind whose rows are not exactly those
 * holding its value ({@link SKIPPABLE_GAP_KINDS}).
 */
function skippedValueOf(entry: ForgeSkippedRows): { held: SkippedValue } | { ignored: string } {
  const gap = forgeGapParts(entry.gapId);
  if (!gap) return { ignored: 'not the id of a gap' };
  if (gap.objectApiName !== entry.object) {
    return { ignored: `the gap is of ${gap.objectApiName}, not of ${entry.object}` };
  }
  if (gap.field === undefined || gap.value === undefined) {
    return { ignored: 'the gap names no field and value whose rows to hold back' };
  }
  if (!SKIPPABLE_GAP_KINDS.has(gap.kind as ForgeGapKind)) {
    return {
      ignored: `a ${gap.kind} gap does not offer it: its rows are not exactly those holding its value`,
    };
  }
  return {
    held: {
      field: gap.field,
      ...(gap.recordType !== undefined ? { recordType: gap.recordType } : {}),
      value: gap.value,
    },
  };
}

/**
 * Why a run holds back none of the rows a decision to hold them back names,
 * or undefined when it holds them back. A command line's choices listed such
 * a decision among those it holds, with nothing to tell it did nothing.
 */
export function whySkippedRowsIgnored(entry: ForgeSkippedRows): string | undefined {
  const outcome = skippedValueOf(entry);
  return 'ignored' in outcome ? outcome.ignored : undefined;
}

/**
 * Whether a decision scoped to the target record type `scoped` holds for a
 * row going in with `recordType`. A row of an object without record types
 * goes in with its master, which the run knows by no name of the row's: a
 * decision taken on a gap found on such rows names it
 * {@link MASTER_RECORD_TYPE_NAME}, and it holds for them.
 *
 * Matched by the row's name alone, "Hold back these rows" on a gap of an
 * object without record types held back none of them, and wrote them with
 * the value left out.
 *
 * A row's record type is named with its namespace (`ns__Retail`). A decision
 * taken before it was named so a package's record type by its DeveloperName
 * alone (`Retail`), and a bare name holds for a namespaced row of that
 * DeveloperName still, where it names that one among the target's record
 * types (`findRecordTypeByName`). Where the org's own Retail is there too, a
 * bare name is the org's own, as Review reads it: held for both, a decision
 * taken on the org's own Retail remapped, or held back, the rows of the
 * package's, which nobody had decided. Where two packages carry it and the
 * org none, it holds for neither.
 *
 * @param targetTypes - The target's record types of the object, by namespace
 *   and DeveloperName, when the run read them with their namespaces. Unread,
 *   a bare name holds for a namespaced row of its DeveloperName, as it did
 *   before namespaces were read.
 */
function holdsForRecordType(
  scoped: string | undefined,
  recordType: string | undefined,
  targetTypes: readonly RecordTypeNameParts[] | undefined,
): boolean {
  if (scoped === undefined) return true;
  const row = recordType ?? MASTER_RECORD_TYPE_NAME;
  if (scoped === row) return true;
  const named = partsOfRecordTypeName(scoped);
  const rowParts = partsOfRecordTypeName(row);
  if (
    named.namespacePrefix !== undefined ||
    rowParts.namespacePrefix === undefined ||
    rowParts.developerName !== scoped
  ) {
    return false;
  }
  if (targetTypes === undefined) return true;
  const found = findRecordTypeByName(scoped, targetTypes, (type) => type);
  return 'found' in found && found.found.namespacePrefix === rowParts.namespacePrefix;
}

/** Whether a row leaves a field empty: absent, null, or an empty text. */
function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

/** What tells one decision of a run from another. */
const keyOf = (applied: Omit<ForgeDecisionApplied, 'rows'>): string =>
  [
    applied.kind,
    applied.objectApiName,
    applied.field ?? '',
    applied.recordType ?? '',
    applied.from ?? '',
    applied.to ?? '',
  ].join('\u0000');

/** A default given to a field a row leaves empty, as a text. */
export interface DefaultGiven {
  readonly field: string;
  readonly to: string;
}

/**
 * The rows each decision changed, by what it did, in the order first met: the
 * run's summary says each once, with its count.
 */
export class DecisionTally {
  private readonly entries = new Map<string, ForgeDecisionApplied>();

  /** How many decisions changed a row. */
  get size(): number {
    return this.entries.size;
  }

  /** Count one row a decision changed. */
  add(applied: Omit<ForgeDecisionApplied, 'rows'>, rows = 1): void {
    const key = keyOf(applied);
    const known = this.entries.get(key);
    if (known) {
      known.rows += rows;
      return;
    }
    this.entries.set(key, { ...applied, rows });
  }

  /** Count one row less of a decision: the row went without what it gave. */
  takeBack(applied: Omit<ForgeDecisionApplied, 'rows'>): void {
    const key = keyOf(applied);
    const known = this.entries.get(key);
    if (known && --known.rows === 0) this.entries.delete(key);
  }

  /** The decisions applied, each with the rows it changed. */
  list(): ForgeDecisionApplied[] {
    return [...this.entries.values()].map((entry) => ({ ...entry }));
  }
}

/** The decisions of a run, indexed by object for the rows written. */
export class RunDecisions {
  private readonly picklists = new Map<string, ForgePicklistValueMapping[]>();
  private readonly defaults = new Map<string, ForgeDefaultValue[]>();
  private readonly truncated = new Map<string, Set<string>>();
  private readonly skipped = new Map<string, SkippedValue[]>();
  /** The gaps the user chose to leave as they are, by id. */
  readonly ignoredGaps: ReadonlySet<string>;

  /**
   * @param everything - The run is in the mode `everything`: a text it cuts
   *   ends on no half entity and no half tag, as those it redacts.
   */
  constructor(
    decisions: ForgeRunDecisions | undefined,
    private readonly everything = false,
  ) {
    for (const mapping of decisions?.picklistValueMappings ?? []) {
      const list = this.picklists.get(mapping.object) ?? [];
      list.push(mapping);
      this.picklists.set(mapping.object, list);
    }
    for (const value of decisions?.defaultValues ?? []) {
      const list = this.defaults.get(value.object) ?? [];
      list.push(value);
      this.defaults.set(value.object, list);
    }
    for (const { object, field } of decisions?.truncateFields ?? []) {
      const fields = this.truncated.get(object) ?? new Set<string>();
      fields.add(field);
      this.truncated.set(object, fields);
    }
    this.ignoredGaps = new Set(decisions?.ignoredGaps ?? []);
    // A gap of a kind whose rows are not exactly those holding its value holds
    // nothing back, nor one whose id says nothing of a field and a value: the
    // rows it would take are not the ones anybody chose.
    for (const entry of decisions?.skippedRows ?? []) {
      const outcome = skippedValueOf(entry);
      if (!('held' in outcome)) continue;
      const list = this.skipped.get(entry.object) ?? [];
      list.push(outcome.held);
      this.skipped.set(entry.object, list);
    }
  }

  /** Whether a decision holds back rows of `objectApiName`. */
  skipsRowsOf(objectApiName: string): boolean {
    return this.skipped.has(objectApiName);
  }

  /**
   * Whether a decision on rows of `objectApiName` names their record type
   * without a namespace: the org's own, or a package's as a decision kept
   * before namespaces named it, which the target's record types tell apart.
   */
  namesARecordTypeBare(objectApiName: string): boolean {
    const scoped = [
      ...(this.picklists.get(objectApiName) ?? []).map((mapping) => mapping.recordType),
      ...(this.skipped.get(objectApiName) ?? []).map((skip) => skip.recordType),
    ];
    return scoped.some(
      (name) =>
        name !== undefined &&
        name !== MASTER_RECORD_TYPE_NAME &&
        partsOfRecordTypeName(name).namespacePrefix === undefined,
    );
  }

  /**
   * Whether a decision holds back a row of `objectApiName`: it holds the value
   * a skipped gap names in its field — one selection of a multi-select among
   * others too, as a mapping reads it — and goes in with the record type the
   * gap names, when it names one: the master of an object without record
   * types for a row the run knows no record type of. Counted once, under the
   * first that holds it.
   *
   * @param valueOf - The row's value of a field, by the name the target gives
   *   the field: a gap names it so.
   * @param recordType - The DeveloperName of the target record type the row
   *   goes in with, when the run knows it.
   * @param targetTypes - The target's record types of the object, when the
   *   run read them with their namespaces: what a bare name names there.
   */
  holdsBack(
    objectApiName: string,
    valueOf: (field: string) => unknown,
    recordType: string | undefined,
    tally: DecisionTally,
    targetTypes?: readonly RecordTypeNameParts[],
  ): boolean {
    for (const skip of this.skipped.get(objectApiName) ?? []) {
      if (!holdsForRecordType(skip.recordType, recordType, targetTypes)) continue;
      const value = valueOf(skip.field);
      if (typeof value !== 'string' || !value.split(';').includes(skip.value)) continue;
      tally.add({
        kind: 'skip_rows',
        objectApiName,
        field: skip.field,
        ...(skip.recordType !== undefined ? { recordType: skip.recordType } : {}),
        from: skip.value,
      });
      return true;
    }
    return false;
  }

  /** Whether any decision may change a row of `objectApiName` before its picklists are checked. */
  changesRowsOf(objectApiName: string): boolean {
    return this.picklists.has(objectApiName) || this.defaults.has(objectApiName);
  }

  /**
   * The value a decision gives `field` of `objectApiName` where a row leaves
   * it empty, as a text; undefined when none does.
   */
  defaultOf(objectApiName: string, field: string): string | undefined {
    const given = this.defaults.get(objectApiName)?.find((value) => value.field === field);
    return given === undefined ? undefined : String(given.value);
  }

  /**
   * Count the defaults given to a row in place of a picklist value the target
   * does not take ({@link defaultOf}), as those given to the fields it left
   * empty are ({@link applyToRow}).
   */
  countGiven(
    objectApiName: string,
    changes: readonly Pick<PicklistChange, 'field' | 'replacedBy' | 'replacement'>[],
    tally: DecisionTally,
  ): void {
    for (const { field, replacedBy, replacement } of changes) {
      if (replacement !== 'decision' || replacedBy === undefined) continue;
      tally.add({ kind: 'set_default', objectApiName, field, to: replacedBy });
    }
  }

  /**
   * Apply to one cleaned row of `objectApiName` the picklist mappings that hold
   * for it, then the defaults of the fields it leaves empty. Changes `row` in
   * place, before its picklist values are checked: a value mapped to one the
   * target still refuses is caught there as any other.
   *
   * A mapping scoped to a record type holds for the rows that go in with it,
   * by its DeveloperName — the master of an object without record types for
   * a row the run knows no record type of; one with none, for every row. A
   * multi-select value is mapped one selection at a time.
   *
   * @param recordType - The DeveloperName of the target record type the row
   *   goes in with, when the run knows it.
   * @param tally - Where each row changed is counted.
   * @param targetTypes - As for {@link holdsBack}.
   * @param kind - The kind an account goes in as: a field its kind cannot hold
   *   is given no default. Sent with one, a company's account was refused for
   *   a default meant for the person accounts.
   * @returns The defaults given.
   */
  applyToRow(
    objectApiName: string,
    row: Record<string, unknown>,
    recordType: string | undefined,
    tally: DecisionTally,
    targetTypes?: readonly RecordTypeNameParts[],
    kind?: AccountKind,
  ): DefaultGiven[] {
    for (const mapping of this.picklists.get(objectApiName) ?? []) {
      if (!holdsForRecordType(mapping.recordType, recordType, targetTypes)) continue;
      const value = row[mapping.field];
      if (typeof value !== 'string' || value === '') continue;
      const parts = value.split(';');
      if (!parts.includes(mapping.from)) continue;
      const kept = parts.flatMap((part) =>
        part !== mapping.from ? [part] : mapping.to === null ? [] : [mapping.to],
      );
      if (kept.length === 0) delete row[mapping.field];
      else row[mapping.field] = [...new Set(kept)].join(';');
      tally.add({
        kind: mapping.to === null ? 'leave_empty' : 'map_value',
        objectApiName,
        field: mapping.field,
        ...(mapping.recordType !== undefined ? { recordType: mapping.recordType } : {}),
        from: mapping.from,
        ...(mapping.to !== null ? { to: mapping.to } : {}),
      });
    }
    const given: DefaultGiven[] = [];
    for (const { field, value } of this.defaults.get(objectApiName) ?? []) {
      if (!isEmpty(row[field])) continue;
      if (kind !== undefined && leftOutForAccountKind(objectApiName, field, kind)) continue;
      row[field] = value;
      given.push({ field, to: String(value) });
      tally.add({ kind: 'set_default', objectApiName, field, to: String(value) });
    }
    return given;
  }

  /**
   * Cut, in a payload about to be written, each text the user chose to cut to
   * the length its field holds in the target. Changes `payload` in place.
   *
   * The cut falls as a redacted text's does (`withinLength`): at a word, never
   * within an address or a token the run wrote, at a character where no word
   * ends near the length. Cut at a character, an address a target shorter
   * than the source took was left in two.
   *
   * @param lengths - The most characters each field takes in the target, by name.
   */
  truncate(
    objectApiName: string,
    payload: Record<string, unknown>,
    lengths: ReadonlyMap<string, number>,
    tally: DecisionTally,
  ): void {
    for (const field of this.truncated.get(objectApiName) ?? []) {
      const value = payload[field];
      const length = lengths.get(field);
      if (typeof value !== 'string' || length === undefined || length <= 0) continue;
      if (value.length <= length) continue;
      payload[field] = withinLength(value, length, { everyForm: this.everything });
      tally.add({ kind: 'truncate', objectApiName, field });
    }
  }

  /** The fields of `objectApiName` the user chose to cut. */
  truncatedFieldsOf(objectApiName: string): ReadonlySet<string> {
    return this.truncated.get(objectApiName) ?? new Set<string>();
  }
}

/** The record types of one object in both orgs, as their describes give them. */
export interface RecordTypesOfAnObject {
  readonly objectApiName: string;
  readonly source: readonly RecordTypeAvailability[];
  readonly target: readonly RecordTypeAvailability[];
}

/** What the record type decisions of a run come to, in ids. */
export interface RecordTypeDecisionMappings {
  /** Source to target record type, by id: added to, or put over, the run's own mapping. */
  readonly mappings: RecordTypeMapping[];
  /**
   * The decision each source record type a decision names is under, by its
   * id: `to: null` sends its rows to the object's default, written without
   * `RecordTypeId`, which the platform gives the running user's.
   */
  readonly bySource: ReadonlyMap<string, ForgeRecordTypeMapping>;
  /** The decisions that could not be applied, and why: said once, as notes of the run. */
  readonly unresolved: Array<{ decision: ForgeRecordTypeMapping; reason: string }>;
}

/**
 * The ids the record type decisions of a run name, from the record types of
 * each object in both orgs. A decision whose source record type the source
 * does not have, or whose target one the target does not have, is not
 * applied, and says why.
 */
export function recordTypeDecisionMappings(
  decisions: readonly ForgeRecordTypeMapping[],
  recordTypes: readonly RecordTypesOfAnObject[],
): RecordTypeDecisionMappings {
  const byObject = new Map(recordTypes.map((types) => [types.objectApiName, types]));
  const mappings: RecordTypeMapping[] = [];
  const bySource = new Map<string, ForgeRecordTypeMapping>();
  const unresolved: Array<{ decision: ForgeRecordTypeMapping; reason: string }> = [];
  for (const decision of decisions) {
    const types = byObject.get(decision.object);
    const source = named(decision.object, decision.from, types?.source ?? [], 'the source');
    if ('reason' in source) {
      unresolved.push({ decision, reason: source.reason });
      continue;
    }
    if (decision.to === null) {
      bySource.set(source.type.recordTypeId, decision);
      continue;
    }
    const target = named(decision.object, decision.to, types?.target ?? [], 'the target');
    if ('reason' in target) {
      unresolved.push({ decision, reason: target.reason });
      continue;
    }
    bySource.set(source.type.recordTypeId, decision);
    mappings.push({
      sourceId: source.type.recordTypeId,
      targetId: target.type.recordTypeId,
      developerName: target.type.developerName,
    });
  }
  return { mappings, bySource, unresolved };
}

/**
 * The record type of an object a decision names in one org, or why it names
 * none: `ns__Retail` names package `ns`'s and no other; a bare name the one
 * record type that carries it, a package's as a decision kept before record
 * types were named with their namespace named it, and the org's own when a
 * package's carries it too (`findRecordTypeByName`). Two packages' carrying
 * it, and the org's own none, it names neither, and says which to write.
 */
function named(
  objectApiName: string,
  name: string,
  types: readonly RecordTypeAvailability[],
  where: string,
): { type: RecordTypeAvailability } | { reason: string } {
  const found = findRecordTypeByName(
    name,
    types.filter((t) => !t.master),
    partsOfRecordType,
  );
  if ('found' in found) return { type: found.found };
  if ('ambiguous' in found) {
    const carriers = found.ambiguous.map(partsOfRecordType);
    const packaged = carriers.find((parts) => parts.namespacePrefix);
    return {
      reason:
        ambiguousRecordTypeReason(objectApiName, name, where, carriers) +
        (packaged
          ? `; a package's is named with its namespace: ` +
            qualifiedRecordTypeName(packaged.namespacePrefix, packaged.developerName)
          : ''),
    };
  }
  return { reason: `${where} has no ${objectApiName} record type named ${name}` };
}

/**
 * The run's record type mapping with its decisions over it: a source record
 * type a decision names goes where the decision says, whatever the names
 * matched; those sent to the object's default leave the mapping.
 *
 * @param base - The mapping matched by DeveloperName, when it was read.
 */
export function withRecordTypeDecisions(
  base: readonly RecordTypeMapping[] | undefined,
  decided: RecordTypeDecisionMappings,
): RecordTypeMapping[] | undefined {
  if (decided.bySource.size === 0) return base ? [...base] : undefined;
  return [...(base ?? []).filter((m) => !decided.bySource.has(m.sourceId)), ...decided.mappings];
}
