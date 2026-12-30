/**
 * What a seed reads of an object's describe, each object described once for
 * the run: the fields the org takes on a write, the active values of its
 * picklists, and the fields it refuses a record without. The panel and the
 * command line read them the same way.
 */

import type { DescribedSeedField, FieldOnCreate, SeedObjectConfig } from '@sandforge/shared';
import { accountNamesOf, integerDigitsOf, leftOutForAccountKind } from '@sandforge/shared';
import { addressPicklistsOf, type AddressPicklist } from './addressPicklists.js';
import { writtenAsPersons } from './seedRecordTypes.js';

/** One field of an object's describe, the part a seed reads. */
export interface SeedDescribeField {
  name: string;
  type?: string;
  createable?: boolean;
  /** A formula field: the org computes it, and no user sets it. */
  calculated?: boolean;
  /** An auto-number field: the org numbers it, and no user sets it. */
  autoNumber?: boolean;
  nillable?: boolean;
  defaultedOnCreate?: boolean;
  /** The value the org gives the field of a record that leaves it out; null for none. */
  defaultValue?: unknown;
  /** Whether the org refuses a value another record holds. */
  unique?: boolean;
  length?: number;
  precision?: number;
  scale?: number;
  digits?: number;
  referenceTo?: readonly string[] | null;
  picklistValues?: ReadonlyArray<{
    value?: string | null;
    label?: string | null;
    active?: boolean;
    /** Of a dependent picklist's value, the values of its controlling field it is valid for, a bitmap in base64. */
    validFor?: string | null;
  }> | null;
  /** The field a dependent picklist's values depend on: a state's country. */
  controllerName?: string | null;
}

/** The part of an object's describe a seed reads. */
export interface SeedDescribe {
  fields: readonly SeedDescribeField[];
  /** The first three characters of the object's ids; none for an object whose ids have no fixed prefix. */
  keyPrefix?: string | null;
}

/** The describe types whose values a pick is kept to. */
const PICKLIST_TYPES: ReadonlySet<string> = new Set(['picklist', 'multipicklist']);

/** The fields a seed reads of each object, from one describe of it. */
export interface DescribedFields {
  /** The fields the org lets a write set. */
  createable(objectApiName: string): Promise<ReadonlySet<string>>;
  /**
   * Every field the describe lists, settable or not: those the connected user
   * can see. A field it leaves out is one the org lacks, or one field-level
   * security hides from that user.
   */
  visible(objectApiName: string): Promise<ReadonlySet<string>>;
  /**
   * The fields the org fills itself, a formula's or an auto-number's: no
   * user sets them, whatever their field-level security says.
   */
  computed(objectApiName: string): Promise<ReadonlySet<string>>;
  /** The active values of each picklist that has any, by field. */
  picklistValues(objectApiName: string): Promise<ReadonlyMap<string, readonly string[]>>;
  /**
   * The fields the org refuses a record without and fills none of itself,
   * lookups apart, as the wizard describes a field before giving it a rule.
   */
  required(objectApiName: string): Promise<DescribedSeedField[]>;
  /**
   * The fields a new record may give, lookups among them, each with whether
   * the org refuses a record that leaves it empty.
   */
  onCreate(objectApiName: string): Promise<FieldOnCreate[]>;
  /**
   * The first three characters of the object's ids, which a relation's
   * parents named by id are checked against; undefined when the describe
   * gives none.
   */
  keyPrefix(objectApiName: string): Promise<string | undefined>;
  /** The most characters each field that holds text takes, by field: what a row's text is cut to. */
  lengths(objectApiName: string): Promise<ReadonlyMap<string, number>>;
  /** The type and the length of each field, by field: which of them hold an email or a phone. */
  types(objectApiName: string): Promise<ReadonlyMap<string, { type: string; length?: number }>>;
  /**
   * The addresses whose state and country the org holds to its picklists,
   * each with the countries it lists and the states of each: none on an org
   * without state and country picklists.
   */
  addressPicklists(objectApiName: string): Promise<readonly AddressPicklist[]>;
  /**
   * What a record created with no value of a field holds there: `empty`, the
   * lookups the org leaves empty — nillable, given nothing on create, a
   * lookup taking no default value of its own —; `filled`, the fields the
   * org refuses a record without or fills itself. A field the org may give a
   * default value of its own is in neither.
   */
  unset(objectApiName: string): Promise<SeedUnsetFields>;
}

/** What a record created with no value of a field holds there ({@link DescribedFields.unset}). */
export interface SeedUnsetFields {
  empty: ReadonlySet<string>;
  filled: ReadonlySet<string>;
}

/** A field's active picklist values. */
export function activeValues(field: Pick<SeedDescribeField, 'picklistValues'>): string[] {
  return (field.picklistValues ?? [])
    .filter((p) => p.active !== false && typeof p.value === 'string' && p.value !== '')
    .map((p) => p.value as string);
}

/**
 * Read each object's fields from one describe, kept for the run. A describe
 * that fails fails each read of it, which the orchestrator takes for "cannot
 * tell" and leaves the object's rules as written.
 */
export function describedFieldsOf(
  describe: (objectApiName: string) => Promise<SeedDescribe>,
): DescribedFields {
  const described = new Map<string, Promise<SeedDescribe>>();
  const describeOnce = (objectApiName: string): Promise<SeedDescribe> => {
    let answer = described.get(objectApiName);
    if (!answer) {
      answer = describe(objectApiName);
      described.set(objectApiName, answer);
    }
    return answer;
  };
  return {
    async createable(objectApiName) {
      const { fields } = await describeOnce(objectApiName);
      return new Set(fields.filter((f) => f.createable === true).map((f) => f.name));
    },
    async visible(objectApiName) {
      const { fields } = await describeOnce(objectApiName);
      return new Set(fields.map((f) => f.name));
    },
    async computed(objectApiName) {
      const { fields } = await describeOnce(objectApiName);
      return new Set(
        fields.filter((f) => f.calculated === true || f.autoNumber === true).map((f) => f.name),
      );
    },
    async picklistValues(objectApiName) {
      const { fields } = await describeOnce(objectApiName);
      const values = new Map<string, readonly string[]>();
      for (const field of fields) {
        if (!PICKLIST_TYPES.has(field.type ?? '')) continue;
        const active = activeValues(field);
        if (active.length > 0) values.set(field.name, active);
      }
      return values;
    },
    async keyPrefix(objectApiName) {
      const { keyPrefix } = await describeOnce(objectApiName);
      return typeof keyPrefix === 'string' && keyPrefix.length === 3 ? keyPrefix : undefined;
    },
    async lengths(objectApiName) {
      const { fields } = await describeOnce(objectApiName);
      // A field that holds no text, a number or a date, has a length of 0.
      return new Map(
        fields.flatMap((f) =>
          typeof f.length === 'number' && f.length > 0 ? [[f.name, f.length] as const] : [],
        ),
      );
    },
    async types(objectApiName) {
      const { fields } = await describeOnce(objectApiName);
      return new Map(
        fields.flatMap((f) =>
          f.type
            ? [
                [
                  f.name,
                  {
                    type: f.type,
                    ...(f.length !== undefined && f.length > 0 ? { length: f.length } : {}),
                  },
                ] as const,
              ]
            : [],
        ),
      );
    },
    async addressPicklists(objectApiName) {
      const { fields } = await describeOnce(objectApiName);
      return addressPicklistsOf(fields);
    },
    async unset(objectApiName) {
      const { fields } = await describeOnce(objectApiName);
      const lookup = (f: SeedDescribeField): boolean =>
        f.type === 'reference' || (f.referenceTo ?? []).length > 0;
      return {
        empty: new Set(
          fields
            .filter((f) => lookup(f) && f.nillable === true && f.defaultedOnCreate !== true)
            .map((f) => f.name),
        ),
        filled: new Set(
          fields
            .filter((f) => f.nillable === false || f.defaultedOnCreate === true)
            .map((f) => f.name),
        ),
      };
    },
    async onCreate(objectApiName) {
      const { fields } = await describeOnce(objectApiName);
      return fields
        .filter((f) => f.createable === true)
        .map((f) => ({
          name: f.name,
          label: f.name,
          needsValue:
            f.nillable === false &&
            f.defaultedOnCreate !== true &&
            (f.defaultValue ?? null) === null,
        }));
    },
    async required(objectApiName) {
      const { fields } = await describeOnce(objectApiName);
      // An org with person accounts calls the name of either kind optional.
      const names = accountNamesOf(objectApiName, fields);
      return fields
        .filter(
          (f) =>
            f.createable === true &&
            ((f.nillable === false && f.defaultedOnCreate !== true) ||
              f === names?.business ||
              f === names?.person) &&
            (f.referenceTo ?? []).length === 0,
        )
        .map((f) => ({
          fieldApiName: f.name,
          type: f.type ?? 'string',
          picklistValues: activeValues(f),
          referenceTo: [],
          length: f.length ?? 0,
          integerDigits: integerDigitsOf({ ...f, type: f.type ?? 'string' }),
          objectApiName,
          required: true,
          unique: f.unique === true,
        }));
    },
  };
}

/**
 * The fields the org requires of each object, as `fields` reads them, less
 * those the kind of account written leaves out: what a seed's run gives a
 * rule of its own (`describeRequiredFields`), and what its gate cuts the
 * run's slices by, both asked the same way.
 *
 * @param personObjects - The objects written as person accounts, looked at as each object is asked.
 */
export function requiredForAccountKinds(
  fields: Pick<DescribedFields, 'required'>,
  personObjects: readonly string[],
): (
  objectApiName: string,
  entry?: Pick<SeedObjectConfig, 'accountKind'>,
) => Promise<DescribedSeedField[]> {
  return async (objectApiName, entry) =>
    (await fields.required(objectApiName)).filter(
      (field) =>
        !leftOutForAccountKind(
          objectApiName,
          field.fieldApiName,
          writtenAsPersons(personObjects, objectApiName, entry) ? 'person' : 'business',
        ),
    );
}
