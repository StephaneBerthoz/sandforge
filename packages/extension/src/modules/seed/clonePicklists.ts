/**
 * The picklist values a copy from another org does not write as it read them,
 * its target's lists not holding them: Forge's rule
 * (`forge/stages/RecordTypePicklists.ts`), on the records of a copy.
 *
 * Sent as read, one value a restricted picklist of the target lacks had the
 * whole record refused, INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST, and what
 * hangs from it held back, after a preview that said nothing of it. Such a
 * value is left out of the record, or, in a field the target requires and
 * gives no value of its own, replaced by the first its list holds; and it is
 * said with its field and how many records held one, before Execute as after.
 *
 * What the record type of a record allows beside the field's own list is not
 * read: it is the target that says so of the record.
 */

import {
  isCopiedByThePlatform,
  type ClonePreviewResult,
  type ForgePicklistValuesChanged,
} from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { CURRENCY_FIELD } from '../../core/common/recordCurrencies.js';
import { sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import { inPool } from '../dataops/RecordRemoval.js';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import { reachesSomeone } from '../frozendataset/schemaWords.js';
import { requiredChoices } from '../forge/stages/requiredPicklists.js';
import {
  checkRowPicklists,
  picklistFieldsOf,
  PicklistChangeTally,
  type PicklistChange,
  type PicklistField,
} from '../forge/stages/RecordTypePicklists.js';
import { fieldsACloneReads, type CloneField } from './cloneFields.js';
import { typesHeldBack, type RecordTypesDescribed } from './cloneRecordTypes.js';

type Row = Record<string, unknown>;

/** A field of an object's describe, with what it says of the values the field takes. */
interface DescribedField extends CloneField {
  readonly nillable?: boolean;
  readonly defaultedOnCreate?: boolean;
  readonly filterable?: boolean;
  readonly restrictedPicklist?: boolean;
  readonly controllerName?: string | null;
  readonly picklistValues?: ReadonlyArray<{
    readonly value?: string | null;
    readonly active?: boolean | null;
  }> | null;
}

/** An object as an org describes it. */
export interface PicklistsDescribed {
  readonly fields: readonly DescribedField[];
}

/** The picklists of an object whose values the target holds to its list, and what each lists. */
interface CheckedPicklists {
  readonly infos: readonly FieldInfo[];
  readonly fields: ReadonlyMap<string, PicklistField>;
  readonly values: ReadonlyMap<string, ReadonlySet<string>>;
}

/** The active values a field lists; undefined when the describe says nothing of them. */
function listOf({ picklistValues }: DescribedField): string[] | undefined {
  return picklistValues?.flatMap(({ value, active }) =>
    active !== false && typeof value === 'string' && value !== '' ? [value] : [],
  );
}

function fieldInfoOf(field: DescribedField): FieldInfo {
  const { restrictedPicklist, controllerName } = field;
  const picklistValues = listOf(field);
  return {
    name: field.name,
    queryable: true,
    createable: field.createable !== false,
    isReference: field.type === 'reference',
    type: field.type,
    nillable: field.nillable !== false,
    defaultedOnCreate: field.defaultedOnCreate === true,
    ...(picklistValues ? { picklistValues } : {}),
    ...(restrictedPicklist !== undefined ? { restrictedPicklist } : {}),
    ...(controllerName ? { controllerName } : {}),
  };
}

/**
 * The picklists of the target's describe whose values are checked: those a
 * record is created with and that take no value but one of their list. The
 * currency of a record is settled with its amounts, and what the platform
 * copies from another field of the record is never sent. A restricted one
 * that lists nothing takes nothing.
 */
function checkedPicklistsOf(
  objectApiName: string,
  target: PicklistsDescribed | undefined,
): CheckedPicklists {
  const infos = (target?.fields ?? []).map(fieldInfoOf);
  const fields = picklistFieldsOf(infos, objectApiName);
  const values = new Map<string, ReadonlySet<string>>();
  for (const { name, createable, picklistValues, restrictedPicklist } of infos) {
    const field = fields.get(name);
    if (!field || field.anyValue || !createable || !picklistValues) continue;
    if (name === CURRENCY_FIELD || isCopiedByThePlatform(objectApiName, name)) continue;
    if (picklistValues.length === 0 && restrictedPicklist !== true) continue;
    values.set(name, new Set(picklistValues));
  }
  return { infos, fields, values };
}

/** The rule over the records of one copy, and what it changed. */
export class ClonePicklists {
  private readonly checked = new Map<string, CheckedPicklists>();
  private readonly tallies = new Map<string, PicklistChangeTally>();

  /**
   * Leave out of rows about to be written the values the target's lists do not
   * hold, or replace them where the target requires one. Changes them in place.
   *
   * @param target - The object as the target describes it; one it did not
   *   describe has nothing checked.
   * @param counted - Whether {@link changedOf} says them: not of rows sent for
   *   a record the platform wrote.
   */
  settle(
    objectApiName: string,
    target: PicklistsDescribed | undefined,
    rows: Row[],
    counted = true,
  ): void {
    let checked = this.checked.get(objectApiName);
    if (!checked) {
      checked = checkedPicklistsOf(objectApiName, target);
      this.checked.set(objectApiName, checked);
    }
    const { infos, fields, values } = checked;
    if (values.size === 0) return;
    const firstOf = requiredChoices(infos, []);
    const tally = this.tallies.get(objectApiName) ?? new PicklistChangeTally();
    if (counted) this.tallies.set(objectApiName, tally);
    rows.forEach((row, at) => {
      const changes = checkRowPicklists(row, values, fields, undefined).map(
        (refused): PicklistChange => {
          // The values are said, for someone to add them to the list, but for
          // one that reaches a person: its field and its records alone are.
          const said = refused.values.filter((value) => reachesSomeone(value) === undefined);
          const change = { ...refused, values: said };
          const { field } = change;
          if (row[field] !== undefined || fields.get(field)?.required !== true) return change;
          const replacedBy = firstOf(at, field, row);
          if (replacedBy === undefined) return change;
          row[field] = replacedBy;
          return { ...change, replacedBy, replacement: 'first' };
        },
      );
      if (counted) tally.add(objectApiName, changes);
    });
  }

  /** The values of an object not written as read, per field, with their rows. */
  changedOf(objectApiName: string): ForgePicklistValuesChanged[] {
    return this.tallies.get(objectApiName)?.list() ?? [];
  }
}

/** What a copy did not write as read, as its log says it: the fields and the records, never the values. */
export function clonePicklistsLine(changes: readonly ForgePicklistValuesChanged[]): string {
  return changes
    .map(
      ({ field, rows, replacedBy }) =>
        `${field} on ${rows}${replacedBy === undefined ? ', left out' : ', the first of the list in its place'}`,
    )
    .join('; ');
}

type PreviewedObject = ClonePreviewResult['objects'][number];

/** What the preview says of an object's picklists: nothing of one whose values all go in. */
export type CloneObjectPicklists = Pick<
  PreviewedObject,
  'picklistValuesChanged' | 'picklistsUnread'
>;

type Described = PicklistsDescribed & RecordTypesDescribed;

/** What {@link picklistsPreviewed} reads. */
export interface ClonePicklistPreviewInput {
  /** The objects counted, in the order the clone writes them. */
  readonly objects: ReadonlyArray<
    Pick<PreviewedObject, 'objectApiName' | 'recordCount' | 'heldBack'>
  >;
  readonly describes: {
    readonly source: ReadonlyMap<string, Described>;
    readonly target: ReadonlyMap<string, Described>;
  };
  /** Reads some columns of the records of an object the clone would send, those a condition keeps. */
  readonly rowsOf: (
    objectApiName: string,
    columns: string[],
    condition: string | undefined,
  ) => Promise<Row[]>;
  /** Told what could not be read, which the preview says too. */
  readonly log: (line: string) => void;
}

/** The objects read at once: a preview shares the source's connection with its samples. */
const OBJECTS_AT_ONCE = 5;

/** The characters of values one query lists at most: it goes in a URL, beside the user's filter. */
const LISTED_PER_QUERY = 4_000;

/** One query of a preview: the picklists it reads, and what keeps the records with a value to check. */
interface PicklistQuery {
  readonly columns: string[];
  readonly condition?: string;
}

/**
 * The queries that read the records of an object holding a value the target's
 * lists lack: one, as a rule, which gives no record when every value is
 * there. A multi-select picklist, and one whose list is too long for a query,
 * are read of every record that holds a value; one the source does not filter
 * by, of every record.
 */
function queriesOf(
  objectApiName: string,
  source: PicklistsDescribed,
  target: PicklistsDescribed,
): PicklistQuery[] {
  const { fields, values } = checkedPicklistsOf(objectApiName, target);
  const read = new Set(fieldsACloneReads(source.fields, target.fields));
  const listed: Array<{ columns: string[]; conditions: string[]; length: number }> = [];
  const held: string[] = [];
  const every: string[] = [];
  for (const field of source.fields) {
    const known = values.get(field.name);
    if (!known || !read.has(field.name)) continue;
    if (field.filterable === false) {
      every.push(field.name);
      continue;
    }
    // A query compares the values in any case, and the rule as they are
    // written: one the two orgs write otherwise is left to the rule.
    const otherwise = new Set(
      (listOf(field) ?? []).flatMap((value) => (known.has(value) ? [] : [value.toLowerCase()])),
    );
    const list = [...known]
      .filter((value) => !otherwise.has(value.toLowerCase()))
      .map((value) => `'${sanitizeSoqlValue(value)}'`)
      .join(', ');
    if (fields.get(field.name)?.multi || list === '' || list.length > LISTED_PER_QUERY) {
      held.push(field.name);
      continue;
    }
    const condition = `(${field.name} != null AND ${field.name} NOT IN (${list}))`;
    const last = listed.at(-1);
    if (last && last.length + list.length <= LISTED_PER_QUERY) {
      last.columns.push(field.name);
      last.conditions.push(condition);
      last.length += list.length;
    } else {
      listed.push({ columns: [field.name], conditions: [condition], length: list.length });
    }
  }
  return [
    ...listed.map(({ columns, conditions }) => ({
      columns,
      condition: `(${conditions.join(' OR ')})`,
    })),
    ...(held.length > 0
      ? [{ columns: held, condition: `(${held.map((name) => `${name} != null`).join(' OR ')})` }]
      : []),
    ...(every.length > 0 ? [{ columns: every }] : []),
  ];
}

/**
 * Per object, the picklist values the clone will not write as read: the rule
 * of the run, on the records themselves. An org's refusal of a read leaves
 * the preview standing and is said on the object: the run checks each record
 * all the same.
 */
export async function picklistsPreviewed(
  input: ClonePicklistPreviewInput,
): Promise<Map<string, CloneObjectPicklists>> {
  const said = new Map<string, CloneObjectPicklists>();
  const of = async ({
    objectApiName,
    recordCount,
    heldBack,
  }: ClonePicklistPreviewInput['objects'][number]): Promise<void> => {
    const source = input.describes.source.get(objectApiName);
    const target = input.describes.target.get(objectApiName);
    if (recordCount === 0 || !source || !target) return;
    const heldBackType = heldBack ? typesHeldBack(objectApiName, source, target) : undefined;
    const picklists = new ClonePicklists();
    try {
      for (const { columns, condition } of queriesOf(objectApiName, source, target)) {
        const rows = await input.rowsOf(
          objectApiName,
          heldBackType ? [...columns, 'RecordTypeId'] : columns,
          condition,
        );
        const sent = rows.filter(
          ({ RecordTypeId: type }) => typeof type !== 'string' || !heldBackType?.(type),
        );
        picklists.settle(objectApiName, target, sent);
      }
    } catch (err: unknown) {
      const picklistsUnread = extractErrorMessage(err);
      input.log(`${objectApiName}: its picklist values could not be read: ${picklistsUnread}`);
      said.set(objectApiName, { picklistsUnread });
      return;
    }
    const picklistValuesChanged = picklists.changedOf(objectApiName);
    if (picklistValuesChanged.length > 0) said.set(objectApiName, { picklistValuesChanged });
  };
  await inPool(
    input.objects.map((object) => () => of(object)),
    OBJECTS_AT_ONCE,
  );
  return said;
}
