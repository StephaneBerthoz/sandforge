/**
 * Target schema alignment: brings every record of the frozen
 * dataset in line with what the TARGET org actually accepts, listing every
 * divergence in the report — never a silent exclusion:
 *
 *   - fields absent from the target describe (or not createable) are
 *     REMOVED and listed;
 *   - fields the target encrypts, of a dataset whose manifest does not say
 *     its extraction left out what it read masked, are REMOVED and listed,
 *     unless the load is told to write them (`leaveOutEncrypted`);
 *   - restricted picklist values inactive at the global level are
 *     cleared/replaced per the DECLARED rule and listed. Of a field the
 *     target requires, none is cleared: the record would be refused, with
 *     what hangs from it. It takes the default declared for the field when
 *     its list holds it, else the first value the list gives, as a clone
 *     writes it, and is listed as replaced. So does a record that holds none
 *     in a picklist the target requires, restricted or not: the extraction
 *     empties a value its source no longer lists, on some records of an
 *     object alone. Each is listed with scope 'empty', but for one the
 *     declared default fills, which the load gives and lists itself;
 *   - RecordType assignment gaps: a value active globally may be
 *     unassigned to the record's RecordType — invisible to describe, which
 *     the UI API `picklist-values/{recordTypeId}/{field}` tells. Rejected
 *     values follow the same declared rule and are listed with scope
 *     'record-type'. A record type never given values of the field is a gap
 *     the UI API does not see: it answers the field's whole value set for it,
 *     and the record type takes none. The target refuses such a value at
 *     insert, and the loader writes the record again on the declared rule;
 *   - a field the platform copies from another of its record is left to it,
 *     and not listed: the target writes the value itself
 *     (`isCopiedByThePlatform`);
 *   - required fields missing from EVERY record the load writes (a lookup
 *     turned required after the source data was created) are
 *     reported for the placeholder pattern; records are never dropped. One
 *     record without is enough for a field a default is declared for, and for
 *     a picklist no value could be found for.
 */

import { exclusiveFieldToFill, isCopiedByThePlatform } from '@sandforge/shared';

import {
  ACCOUNT,
  accountKindRequiring,
  heldToAccountKind,
  isPersonAccountField,
  leftOutForAccountKind,
  type AccountKind,
} from '../../core/common/platformRecords.js';
import { asListed } from '../../core/common/listedSpelling.js';
import { CURRENCY_FIELD } from '../../core/common/recordCurrencies.js';
import { COPY_FLAG, EVENT } from '../../core/common/calendarRows.js';
import { ENCRYPTED_FIELD_TYPE } from '../sync/encryptedFields.js';
import { leftEmpty } from './keyedLookup.js';
import type { FrozenRecord } from './types.js';
import type {
  FieldRemoval,
  MissingRequiredField,
  PicklistAdjustment,
  PicklistRule,
  SchemaAlignObjectResult,
  TargetFieldDescribe,
  TargetObjectDescribe,
  TargetOrgAccess,
} from './loadTypes.js';

/** Inputs of one object's alignment. */
export interface SchemaAlignObjectInput {
  orgId: string;
  objectApiName: string;
  /** Frozen records — RecordTypeId already resolved to a target ID (or absent). */
  records: FrozenRecord[];
  /** Target describe of the object. */
  describe: TargetObjectDescribe;
  /** referenceId → resolved target RecordType ID (records without RT are absent). */
  resolvedRecordTypes: ReadonlyMap<string, string>;
  /** Declared picklist rule lookup (`Object.field` specific, else default). */
  ruleFor: (objectApiName: string, field: string) => PicklistRule;
  /** The default the configuration declares for a field the target requires (`requiredFieldDefaults`). */
  defaultFor?: (objectApiName: string, field: string) => unknown;
  /**
   * The records, by referenceId, the load links to what the target already
   * holds and never writes: the standard price book, a selling model found by
   * its natural key, a record a reload reuses. Aligned like the others; left
   * out of the required-field check, which is about what an insert sends.
   */
  linked?: ReadonlySet<string>;
  /**
   * For the accounts, the kind each record goes in as, by referenceId: what
   * it leaves out (`leftOutForAccountKind`) and what it is held to
   * (`accountKindRequiring`). Absent for any other object.
   */
  accountKindOf?: (referenceId: string) => AccountKind;
  /**
   * Leave out the values of the fields the target encrypts, each listed with
   * the records that held one (`may-hold-masks`): the dataset's manifest does
   * not say its extraction left out the encrypted fields its user read
   * masked, and a dataset extracted before it did holds the masks, such as
   * `****1234`, as values a load would write.
   */
  leaveOutEncrypted?: boolean;
}

/** Why a field is removed, as its removal says it. */
type RemovalReason = FieldRemoval['reason'];

/** Whether the target refuses a record sent without the field, and gives it no value itself. */
function isRequired(fd: TargetFieldDescribe): boolean {
  return fd.createable && !fd.nillable && !fd.defaultedOnCreate;
}

/**
 * Whether the target requires a value of a list there: the currency of a
 * record is not one to choose, its amounts being in it.
 */
function isRequiredPicklist(fd: TargetFieldDescribe): boolean {
  return (
    isRequired(fd) &&
    (fd.type === 'picklist' || fd.type === 'multipicklist') &&
    fd.name !== CURRENCY_FIELD
  );
}

/** The values a picklist takes, in the order its describe gives them. */
function listedOf(fd: TargetFieldDescribe): string[] {
  return (fd.picklistValues ?? []).filter((p) => p.active).map((p) => p.value);
}

/**
 * Aligns dataset records with the target schema. Holds a per-run cache of
 * UI API picklist reads keyed by (object, recordTypeId, field).
 */
export class SchemaAligner {
  private readonly uiApiCache = new Map<string, string[] | null>();
  /** The values of each picklist met, by its describe. */
  private readonly values = new WeakMap<TargetFieldDescribe, ReadonlySet<string>>();

  constructor(private readonly orgAccess: Omit<TargetOrgAccess, 'count'>) {}

  /** Align one object's records against its target describe. */
  async alignObject(input: SchemaAlignObjectInput): Promise<SchemaAlignObjectResult> {
    const fieldsByName = new Map(input.describe.fields.map((f) => [f.name, f]));
    const removalCounts = new Map<string, { reason: RemovalReason; count: number }>();
    const adjustments: PicklistAdjustment[] = [];
    const uiApiWarnings: string[] = [];
    const alignedRecords: Array<Record<string, unknown>> = [];
    const requiredPicklists = input.describe.fields.filter(isRequiredPicklist);

    for (const record of input.records) {
      const out: Record<string, unknown> = {};
      const kind = input.accountKindOf?.(record.referenceId);
      for (const [field, value] of Object.entries(record.fields)) {
        // What the kind of account the record goes in as cannot hold is the
        // platform's, never the dataset's: a person account's name, computed
        // from its first and last names, and refused from an insert; a
        // business account's person fields, which it holds empty.
        if (kind !== undefined && leftOutForAccountKind(ACCOUNT, field, kind)) continue;
        // An email's second sender, whatever the dataset holds in it, is
        // written by the platform from its first: no value is lost.
        if (isCopiedByThePlatform(input.objectApiName, field)) continue;
        // What tells the copy of an event from the event is no value a load
        // loses: a copy is not loaded, and of an event it says so.
        if (input.objectApiName === EVENT && field === COPY_FLAG) continue;
        const fd = fieldsByName.get(field);
        if (!fd) {
          this.countRemoval(removalCounts, field, 'not-in-target');
          continue;
        }
        if (!fd.createable) {
          this.countRemoval(removalCounts, field, 'not-createable');
          continue;
        }
        if (input.leaveOutEncrypted === true && fd.type === ENCRYPTED_FIELD_TYPE) {
          // An empty one writes nothing, mask or not.
          if (value !== null && value !== undefined && value !== '') {
            this.countRemoval(removalCounts, field, 'may-hold-masks');
          }
          continue;
        }
        let aligned = value;
        if (
          typeof aligned === 'string' &&
          aligned !== '' &&
          fd.restrictedPicklist === true &&
          (fd.type === 'picklist' || fd.type === 'multipicklist')
        ) {
          aligned = await this.alignPicklistValue(
            input,
            fd,
            record,
            aligned,
            adjustments,
            uiApiWarnings,
          );
        }
        out[field] = aligned;
      }
      for (const fd of input.linked?.has(record.referenceId) ? [] : requiredPicklists) {
        if (!leftEmpty(out[fd.name]) || (kind && !this.isHeldTo(fd.name, kind))) continue;
        const { value, declared } = await this.valueToGive(input, fd, record, uiApiWarnings);
        if (value === undefined || declared) continue;
        out[fd.name] = value;
        adjustments.push({
          objectApiName: input.objectApiName,
          field: fd.name,
          referenceId: record.referenceId,
          value: '',
          rule: { action: 'replace', value },
          scope: 'empty',
        });
      }
      alignedRecords.push(out);
    }

    return {
      objectApiName: input.objectApiName,
      alignedRecords,
      removals: [...removalCounts.entries()].map(([field, r]) => ({
        objectApiName: input.objectApiName,
        field,
        reason: r.reason,
        affectedRecords: r.count,
      })),
      adjustments,
      missingRequired: this.detectMissingRequired(input, alignedRecords),
      uiApiWarnings,
    };
  }

  /**
   * Required-at-insert fields (createable, non-nillable, no platform
   * default) absent from every record the load writes. Reported for the
   * placeholder pattern — partial presence is left to per-record DML
   * outcomes, but for a field the configuration declares a default for, which
   * each record without a value takes, and for a picklist, which has none left
   * empty but where its list gives no value.
   */
  private detectMissingRequired(
    input: SchemaAlignObjectInput,
    alignedRecords: Array<Record<string, unknown>>,
  ): MissingRequiredField[] {
    // A record the load only links is never sent, so what an insert requires
    // says nothing of it. Checked with the others, the selling model a load
    // found by its key made it ask for a default for the name the rules had
    // cleared — and refuse to write anything until one was declared.
    const written = alignedRecords.filter(
      (_, i) => !input.linked?.has(input.records[i].referenceId),
    );
    // "Absent from every record" is only a finding when there is a record.
    // With none, every required field of the object qualified, and the load
    // asked for a default — or created a placeholder in the target — for an
    // object it had nothing to write to.
    if (written.length === 0) return [];
    const missing: MissingRequiredField[] = [];
    // An account's name is required of a business account and its last name
    // of a person account, which an org with person accounts does not
    // describe as required: each is checked on the records of its kind. So is
    // a field only a person account holds: one the target requires of its
    // contacts is described as required of an account too (`__pc`), and a
    // load of companies was refused until given a default no company takes.
    const kindOf = input.accountKindOf;
    const writtenKinds = kindOf
      ? input.records
          .filter((r) => !input.linked?.has(r.referenceId))
          .map((r) => kindOf(r.referenceId))
      : [];
    for (const fd of input.describe.fields) {
      const undescribed = kindOf ? accountKindRequiring(ACCOUNT, fd.name) : undefined;
      if (!fd.createable || (fd.nillable && undescribed === undefined) || fd.defaultedOnCreate) {
        continue;
      }
      const ofKind =
        undescribed ?? (kindOf && isPersonAccountField(fd.name) ? 'person' : undefined);
      const held = written.filter(
        (_, i) => ofKind === undefined || heldToAccountKind(ofKind, writtenKinds[i]),
      );
      if (held.length === 0) continue;
      const isLookup = (fd.referenceTo?.length ?? 0) > 0;
      const onAnyRecord =
        isRequiredPicklist(fd) ||
        (!isLookup && input.defaultFor?.(input.objectApiName, fd.name) !== undefined);
      const lacking = held.filter((r) => leftEmpty(r[fd.name])).length;
      if (onAnyRecord ? lacking > 0 : lacking === held.length) {
        // What a default for it must do: give each record a value of its own
        // for a field the target keeps unique, or for the object's name.
        const distinct = fd.unique ? 'unique' : fd.nameField ? 'name' : undefined;
        // What a default for it must hold, as the describe types it: a
        // lookup takes a placeholder, never a default.
        const activeValues = listedOf(fd);
        missing.push({
          objectApiName: input.objectApiName,
          field: fd.name,
          isLookup,
          referenceTo: fd.referenceTo ?? [],
          ...(distinct ? { distinct } : {}),
          ...(ofKind ? { accountKind: ofKind } : {}),
          ...(!isLookup && fd.type ? { fieldType: fd.type } : {}),
          ...(!isLookup && activeValues.length > 0 ? { activeValues } : {}),
        });
      }
    }
    // Two fields the describe leaves nillable, of which the platform needs
    // one: rules that cleared both counted the lines to insert, and the org
    // refused each. Asked here as any required field: said before the first
    // write, and settled by a declared default.
    const toFill = exclusiveFieldToFill(
      input.objectApiName,
      (name) => input.describe.fields.some((fd) => fd.name === name && fd.createable),
      (name) => written.some((r) => !leftEmpty(r[name])),
    );
    if (toFill !== undefined && !missing.some((m) => m.field === toFill)) {
      const fieldType = input.describe.fields.find((fd) => fd.name === toFill)?.type;
      missing.push({
        objectApiName: input.objectApiName,
        field: toFill,
        isLookup: false,
        referenceTo: [],
        ...(fieldType ? { fieldType } : {}),
      });
    }
    return missing;
  }

  /** Apply the global and record-type picklist checks to one value. */
  private async alignPicklistValue(
    input: SchemaAlignObjectInput,
    fd: TargetFieldDescribe,
    record: FrozenRecord,
    value: string,
    adjustments: PicklistAdjustment[],
    uiApiWarnings: string[],
  ): Promise<string> {
    const isMulti = fd.type === 'multipicklist';
    const listed = this.valuesOf(fd);
    // A value the target lists in another case is one it takes: as its list spells it.
    const components = (isMulti ? value.split(';') : [value]).map(
      (each) => asListed(each, listed) ?? each,
    );

    const inactiveGlobal = components.filter((c) => !listed.has(c));
    // RecordType assignment gap — only visible through the UI API, only when the record carries a resolved RecordType.
    // A failed read is conservative: the value is kept, the warning listed.
    const uiValues =
      inactiveGlobal.length > 0 ? null : await this.typeTakes(input, fd, record, uiApiWarnings);
    const rejected =
      inactiveGlobal.length > 0
        ? inactiveGlobal
        : components.filter((c) => uiValues !== null && !uiValues.includes(c));
    if (rejected.length === 0) return [...new Set(components)].join(';');

    const declared = input.ruleFor(input.objectApiName, fd.name);
    let rule = declared;
    let written = this.applyRule(declared, components, rejected, isMulti);
    if (written === '' && isRequired(fd)) {
      const { value: replacement } = await this.valueToGive(input, fd, record, uiApiWarnings);
      if (replacement !== undefined) {
        rule = { action: 'replace', value: replacement };
        written = replacement;
      }
    }
    adjustments.push({
      objectApiName: input.objectApiName,
      field: fd.name,
      referenceId: record.referenceId,
      value,
      rule,
      scope: inactiveGlobal.length > 0 ? 'global' : 'record-type',
    });
    return written;
  }

  /**
   * The value a record takes in a picklist the target requires: the default
   * the configuration declares for the field (`declared`) when the target
   * takes it — on its list for a restricted one, any text for another —, else
   * the first value of the list the record's type takes. Nothing when the list
   * gives none.
   */
  private async valueToGive(
    input: SchemaAlignObjectInput,
    fd: TargetFieldDescribe,
    record: FrozenRecord,
    uiApiWarnings: string[],
  ): Promise<{ value?: string; declared: boolean }> {
    const declared = input.defaultFor?.(input.objectApiName, fd.name);
    if (typeof declared === 'string' && declared !== '' && fd.restrictedPicklist !== true) {
      return { value: declared, declared: true };
    }
    const listed = listedOf(fd);
    const ofItsType = await this.typeTakes(input, fd, record, uiApiWarnings);
    const taken = ofItsType ? listed.filter((each) => ofItsType.includes(each)) : listed;
    const byDefault = typeof declared === 'string' ? asListed(declared, new Set(taken)) : undefined;
    return { value: byDefault ?? taken[0], declared: byDefault !== undefined };
  }

  /** The values a picklist takes, kept from one record to the next. */
  private valuesOf(fd: TargetFieldDescribe): ReadonlySet<string> {
    const values = this.values.get(fd) ?? new Set(listedOf(fd));
    this.values.set(fd, values);
    return values;
  }

  /** Whether an account of `kind` is held to a field: one of a person account's contact, a person's alone. */
  private isHeldTo(field: string, kind: AccountKind): boolean {
    return (
      !leftOutForAccountKind(ACCOUNT, field, kind) &&
      (!isPersonAccountField(field) || heldToAccountKind('person', kind))
    );
  }

  /** What the type of a record takes of a field, as the UI API tells it: `null` when it does not. */
  private async typeTakes(
    input: SchemaAlignObjectInput,
    fd: TargetFieldDescribe,
    record: FrozenRecord,
    uiApiWarnings: string[],
  ): Promise<string[] | null> {
    const recordTypeId = input.resolvedRecordTypes.get(record.referenceId);
    return recordTypeId ? this.uiApiValues(input, recordTypeId, fd.name, uiApiWarnings) : null;
  }

  /** Cached UI API read — `null` (listed once) when the read fails. */
  private async uiApiValues(
    input: SchemaAlignObjectInput,
    recordTypeId: string,
    fieldName: string,
    uiApiWarnings: string[],
  ): Promise<string[] | null> {
    const key = `${input.orgId}|${input.objectApiName}|${recordTypeId}|${fieldName}`;
    const cached = this.uiApiCache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    try {
      const values = await this.orgAccess.picklistValues(
        input.orgId,
        input.objectApiName,
        recordTypeId,
        fieldName,
      );
      this.uiApiCache.set(key, values);
      return values;
    } catch (err) {
      this.uiApiCache.set(key, null);
      uiApiWarnings.push(
        `UI API picklist-values read failed for ${input.objectApiName}.${fieldName} ` +
          `(recordType ${recordTypeId}): ${err instanceof Error ? err.message : String(err)}. ` +
          'Record-type assignment gap check skipped for this field.',
      );
      return null;
    }
  }

  /** Apply a declared rule: replace the whole field, or clear the rejected value(s). */
  private applyRule(
    rule: PicklistRule,
    components: string[],
    rejected: string[],
    isMulti: boolean,
  ): string {
    if (rule.action === 'replace') {
      return rule.value;
    }
    if (!isMulti) {
      return '';
    }
    return components.filter((c) => !rejected.includes(c)).join(';');
  }

  private countRemoval(
    counts: Map<string, { reason: RemovalReason; count: number }>,
    field: string,
    reason: RemovalReason,
  ): void {
    const entry = counts.get(field);
    if (entry) {
      entry.count++;
    } else {
      counts.set(field, { reason, count: 1 });
    }
  }
}
