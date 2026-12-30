/**
 * The picklist values a copy from another org does not write as it read them,
 * its target's lists not holding them: Forge's rule
 * (`forge/stages/RecordTypePicklists.ts`), on the records of a copy.
 *
 * Sent as read, one value a restricted picklist of the target lacks had the
 * whole record refused, INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST, and what
 * hangs from it held back, after a preview that said nothing of it. Such a
 * value is left out of the record, or, in a field the target requires and
 * gives no value of its own, replaced by the first the record type it goes in
 * with takes: the first of the field's list, which that type may not keep,
 * had it refused as the value read. And it is said with its field and how
 * many records held one, before Execute as after.
 *
 * A value the field's list holds and the record type does not take is not
 * looked for: it is the target that says so of the record (`cloneInsert.ts`).
 */

import {
  isCopiedByThePlatform,
  type ClonePreviewResult,
  type ForgePicklistValuesChanged,
} from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { asListed } from '../../core/common/listedSpelling.js';
import { CURRENCY_FIELD } from '../../core/common/recordCurrencies.js';
import { sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import { MAX_STATEMENT_URI_CHARS, uriLength } from '../../core/common/wideRead.js';
import { inPool } from '../dataops/RecordRemoval.js';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import {
  checkRowPicklists,
  picklistFieldsOf,
  PicklistChangeTally,
  type PicklistChange,
  type PicklistField,
} from '../forge/stages/RecordTypePicklists.js';
import type { RequiredLists } from '../forge/stages/requiredLists.js';
import { fieldsACloneReads, type CloneField } from './cloneFields.js';
import {
  recordTypesRead,
  recordTypesWritten,
  typeWrittenOf,
  type RecordTypesDescribed,
} from './cloneRecordTypes.js';

type Row = Record<string, unknown>;

const RECORD_TYPE = 'RecordTypeId';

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
  /** Its record types, as the describe gives them; none said, no value is one's. */
  readonly recordTypeInfos?: unknown;
}

/** The picklists of an object whose values the target holds to its list, and what each lists. */
interface CheckedPicklists {
  readonly infos: readonly FieldInfo[];
  readonly fields: ReadonlyMap<string, PicklistField>;
  readonly values: ReadonlyMap<string, ReadonlySet<string>>;
  /** The names of the target's record types, by id; empty for an object that has none. */
  readonly types: ReadonlyMap<string, string>;
  /** The type the target gives a record that names none. */
  readonly givenType: string | undefined;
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
  const listed = recordTypesRead(target);
  const types = new Map(listed.map((type) => [type.recordTypeId, type.developerName]));
  const givenType = listed.find((type) => type.defaultRecordTypeMapping)?.recordTypeId;
  return { infos, fields, values, types, givenType };
}

/** The rule over the records of one copy, and what it changed. */
export class ClonePicklists {
  private readonly checked = new Map<string, CheckedPicklists>();
  private readonly tallies = new Map<string, PicklistChangeTally>();

  /** @param lists - What the target's record types take, read for a value to replace alone. */
  constructor(private readonly lists: RequiredLists) {}

  /**
   * Leave out of rows about to be written the values the target's lists do not
   * hold, or replace them where the target requires one. Changes them in place.
   *
   * @param target - The object as the target describes it; one it did not
   *   describe has nothing checked.
   * @param counted - The fields whose changes are counted; absent, every one.
   */
  async settle(
    objectApiName: string,
    target: PicklistsDescribed | undefined,
    rows: Row[],
    counted?: readonly string[],
  ): Promise<void> {
    let checked = this.checked.get(objectApiName);
    if (!checked) {
      checked = checkedPicklistsOf(objectApiName, target);
      this.checked.set(objectApiName, checked);
    }
    const { fields, values } = checked;
    if (values.size === 0) return;
    const tally = this.tallies.get(objectApiName) ?? new PicklistChangeTally();
    this.tallies.set(objectApiName, tally);
    const changes = rows.map((row) => checkRowPicklists(row, values, fields, undefined));
    await this.asTheirTypeTakes(objectApiName, checked, rows, changes);
    for (const change of changes) {
      tally.add(objectApiName, counted ? change.filter((c) => counted.includes(c.field)) : change);
    }
  }

  /**
   * Put the first value its record type takes in each row given the first of a
   * field's list. A type the target would not say, or that takes none, leaves
   * the row as it is: the target answers for it.
   */
  private async asTheirTypeTakes(
    objectApiName: string,
    { infos, types, givenType }: CheckedPicklists,
    rows: readonly Row[],
    changes: PicklistChange[][],
  ): Promise<void> {
    if (types.size === 0) return;
    const typeOf = (row: Row): string | undefined =>
      typeof row[RECORD_TYPE] === 'string' ? row[RECORD_TYPE] : givenType;
    const isGivenTheFirst = ({ replacement }: PicklistChange): boolean => replacement === 'first';
    const given = rows.filter((_, index) => changes[index].some(isGivenTheFirst));
    const asSent = (row: Row): Row => ({ ...row, [RECORD_TYPE]: typeOf(row) });
    await this.lists.readFor(objectApiName, given.map(asSent), infos);
    rows.forEach((row, index) => {
      changes[index] = changes[index].map((change) => {
        const recordType = types.get(String(typeOf(row)));
        if (!isGivenTheFirst(change) || recordType === undefined) return change;
        const { field, values } = change;
        const replacedBy = this.lists.valueOfItsType(
          objectApiName,
          asSent(row),
          field,
          values.join(';'),
        );
        if (replacedBy === undefined) return change;
        row[field] = replacedBy;
        return { ...change, replacedBy, recordType };
      });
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
      ({ field, rows, replacedBy, recordType }) =>
        `${field} on ${rows}${replacedBy === undefined ? ', left out' : `, the first ${recordType === undefined ? 'of the list' : `record type ${recordType} takes`} in its place`}`,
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
  /** The query {@link rowsOf} sends, the object's own conditions in it. */
  readonly statementOf: (
    objectApiName: string,
    columns: string[],
    condition: string | undefined,
  ) => string;
  /** What the target's record types take, read for a value the run replaces alone. */
  readonly lists: RequiredLists;
  /** Told what could not be read, which the preview says too. */
  readonly log: (line: string) => void;
}

/** The objects read at once: a preview shares the source's connection with its samples. */
const OBJECTS_AT_ONCE = 5;

/** One query of a preview: the picklists it reads, and what keeps the records with a value to check. */
interface PicklistQuery {
  readonly columns: string[];
  readonly condition?: string;
}

/** Whether a query of these columns, under this condition, is one the org takes whole. */
type Fits = (columns: string[], condition: string) => boolean;

/** The characters a query takes in the URL that carries it, where a quote goes as three. */
function wireLength(statement: string): number {
  return uriLength(statement) + 2 * (statement.split("'").length - 1);
}

const quoted = (values: Iterable<string>): string =>
  [...values].map((value) => `'${sanitizeSoqlValue(value)}'`).join(', ');

const anyOf = (conditions: readonly string[]): string => `(${conditions.join(' OR ')})`;

/**
 * The conditions that keep the records whose value of `field` the target does
 * not list, one a query: none when no value the source lists is lacking.
 *
 * A picklist is asked by what the target lists, which finds a value the
 * source no longer lists too, and gives no record when every value is there;
 * by what the target lacks of the source's list, in as many queries as that
 * takes, when the target's own fills more than one. A multi-select one has no
 * condition for "holds another value than these": it is asked by what the
 * target lacks, and a value the source no longer lists is the run's to say.
 * One neither fits, or whose list the source does not say, is read of every
 * record that holds a value; so is a multi-select one the target takes one
 * value of, which refuses two it lists.
 */
function conditionsOf(
  field: DescribedField,
  known: ReadonlySet<string>,
  multiInTarget: boolean,
  fits: Fits,
): { together: string } | { apart: string[] } {
  const { name } = field;
  const held = `${name} != null`;
  const lacking = field.picklistValues?.flatMap(({ value }) =>
    typeof value === 'string' && value !== '' && asListed(value, known) === undefined
      ? [value]
      : [],
  );
  const alone = (condition: string): boolean => fits([name], anyOf([condition]));
  if (field.type === 'multipicklist') {
    if (!multiInTarget || !lacking) return { together: held };
    if (lacking.length === 0) return { apart: [] };
    const includes = `${name} INCLUDES (${quoted(lacking)})`;
    return { together: alone(includes) ? includes : held };
  }
  if (known.size === 0) return { together: held };
  const notListed = `(${held} AND ${name} NOT IN (${quoted(known)}))`;
  if (alone(notListed)) return { together: notListed };
  if (!lacking) return { together: held };
  const among = (values: readonly string[]): string => `${name} IN (${quoted(values)})`;
  const chunks: string[][] = [];
  for (const value of lacking) {
    const last = chunks.at(-1);
    if (last && alone(among([...last, value]))) last.push(value);
    else if (alone(among([value]))) chunks.push([value]);
    else return { together: held };
  }
  return { apart: chunks.map(among) };
}

/**
 * The queries that read the records of an object holding a value the target's
 * lists lack: one, as a rule, for every picklist of the object. A picklist
 * the source does not filter by is read of every record, unless the target
 * lists every value of it.
 */
function queriesOf(
  objectApiName: string,
  source: PicklistsDescribed,
  target: PicklistsDescribed,
  fits: Fits,
): PicklistQuery[] {
  const { fields, values } = checkedPicklistsOf(objectApiName, target);
  const read = new Set(fieldsACloneReads(source.fields, target.fields));
  const shared: Array<{ columns: string[]; conditions: string[] }> = [];
  const apart: PicklistQuery[] = [];
  const every: string[] = [];
  for (const field of source.fields) {
    const known = values.get(field.name);
    if (!known || !read.has(field.name)) continue;
    if (field.filterable === false) {
      const lists = field.picklistValues?.map(({ value }) => value ?? '');
      if (!lists?.every((value) => asListed(value, known) !== undefined)) every.push(field.name);
      continue;
    }
    const conditions = conditionsOf(field, known, fields.get(field.name)?.multi === true, fits);
    if ('apart' in conditions) {
      // Read alone: a record is then in one of them, and counted once.
      apart.push(
        ...conditions.apart.map((condition) => ({
          columns: [field.name],
          condition: anyOf([condition]),
        })),
      );
      continue;
    }
    const last = shared.at(-1);
    const together = last && {
      columns: [...last.columns, field.name],
      conditions: [...last.conditions, conditions.together],
    };
    if (together && fits(together.columns, anyOf(together.conditions))) {
      shared[shared.length - 1] = together;
    } else {
      shared.push({ columns: [field.name], conditions: [conditions.together] });
    }
  }
  return [
    ...shared.map(({ columns, conditions }) => ({ columns, condition: anyOf(conditions) })),
    ...apart,
    ...(every.length > 0 ? [{ columns: every }] : []),
  ];
}

/**
 * What else is read of the records some picklists are read of: where the run
 * replaces a value, what its choice goes by, the record type of the record and
 * the value of the field that controls the list.
 */
function besideThem(
  objectApiName: string,
  source: PicklistsDescribed,
  target: PicklistsDescribed,
): (columns: readonly string[]) => string[] {
  const { fields } = checkedPicklistsOf(objectApiName, target);
  const read = new Set(source.fields.map(({ name }) => name));
  const typed = recordTypesRead(source).length > 0 && recordTypesWritten(target).length > 0;
  return (columns) => {
    if (!columns.some((name) => fields.get(name)?.required)) return [];
    const beside = [...columns];
    for (const name of beside) {
      const controller = target.fields.find((field) => field.name === name)?.controllerName;
      if (controller && read.has(controller) && !beside.includes(controller)) {
        beside.push(controller);
      }
    }
    return [...beside.slice(columns.length), ...(typed ? [RECORD_TYPE] : [])];
  };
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
    const written = typeWrittenOf(objectApiName, source, target);
    const picklists = new ClonePicklists(input.lists);
    try {
      const beside = besideThem(objectApiName, source, target);
      const asRead = (columns: string[]): string[] => [
        ...new Set([...columns, ...(heldBack ? [RECORD_TYPE] : []), ...beside(columns)]),
      ];
      const queries = queriesOf(
        objectApiName,
        source,
        target,
        (columns, condition) =>
          wireLength(input.statementOf(objectApiName, asRead(columns), condition)) <=
          MAX_STATEMENT_URI_CHARS,
      );
      const givenATypeOfItsOwn = recordTypesWritten(target).length > 0;
      for (const { columns, condition } of queries) {
        const rows = await input.rowsOf(objectApiName, asRead(columns), condition);
        const sent = rows.flatMap((row) => {
          const type = row[RECORD_TYPE];
          const goesWith = typeof type === 'string' ? written(type) : undefined;
          if (heldBack && goesWith?.held) return [];
          return [{ ...row, [RECORD_TYPE]: givenATypeOfItsOwn ? goesWith?.id : undefined }];
        });
        await picklists.settle(objectApiName, target, sent, columns);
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
