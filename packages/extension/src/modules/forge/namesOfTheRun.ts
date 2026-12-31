/**
 * The names a Forge clone in the mode `everything` reads its texts for: the
 * people and the companies of the whole run (`RunNames`), each with what the
 * run writes on their own record, asked of the run's own anonymizer.
 *
 * They come from the source, before anything is anonymized: from the rows a
 * run that reads everything first holds, or read ahead of the first write by
 * one that writes each object as it reads it — an account's note naming one
 * of its contacts goes in before the contact is read, and a name written
 * then corrected stays in the target's history. Read ahead, the objects that
 * hold a first and a last name, the accounts, and those that hold the name
 * whoever wrote in gave with the address that says whether it is theirs, a
 * case's and an email's: their `Id`, their name fields and what these are read
 * with. Any other name held whole is taken as its record is read, and so are
 * those of a parent fetched from outside the graph.
 *
 * And the people and the companies the records point at that the run does not
 * copy, or copies otherwise: the contact of a case cloned without its
 * contacts, the account of an opportunity cloned without its account
 * (`PeoplePointedAt`).
 *
 * Nothing of a name leaves it: what it reports is counts, objects and codes.
 */

import type { NamesInTexts } from '@sandforge/shared';

import { halfOfAName } from '../../core/precheck/fieldsReadTogether.js';
import { isPersonNameField } from '../../core/precheck/PIIDetector.js';
import {
  ABOUT_A_MESSAGE,
  addressOfASender,
  everythingKindOf,
  isTypedByASender,
  namesSomeoneWhole,
  recordsOfTheMessage,
  READ_ALONE,
} from '../dataops/everyPersonalField.js';
import { codeOf } from '../dataops/maskingVerification.js';
import { idLists, isRecordId, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import { namesInTextsOf } from '../dataops/namesInTexts.js';
import { personNamePartsOf } from '../dataops/personNameParts.js';
import {
  ParentsOfTexts,
  type LookupOfTexts,
  type ParentObject,
} from '../dataops/parentsOfTexts.js';
import {
  PEOPLE_OBJECTS,
  PeoplePointedAt,
  countedForThePeopleOf,
  countsOfPeople,
  inTheOrderRead,
  namedBetween,
  nobodysOf,
  peopleReachedFrom,
  peopleThrough,
  requestsForTheCompaniesOf,
  requestsForThePeopleOf,
  type PeopleRead,
} from '../dataops/peoplePointedAt.js';
import { lookupsThrough, objectsBetween } from '../dataops/recordsWithAnAccount.js';
import { RUN_NAMES_MOST, RunNames } from '../dataops/runNames.js';
import { hiddenNamesOf, NAME_HIDDEN } from '../dataops/hiddenNames.js';
import { isFirstNameField, isOtherFirstNameField } from '../dataops/firstNameFields.js';
import type { NamesAround } from '../dataops/textRedaction.js';
import { askedAgain, pagesAskedAgain } from '../../core/common/passingFailure.js';
import {
  atOnce,
  lettingOthersAnswer,
  type RecordByRecord,
} from '../../core/common/recordByRecord.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import type { AnonymizedWrite } from './anonymizedAsWritten.js';
import { personaPartOf } from '../autopilot/SmartAnonymizer.js';
import type {
  CopyOfAPerson,
  ForgeAnonymizationMethods,
  ForgeAnonymizeRequest,
  ForgeRunAnonymization,
  PIIFieldInfo,
} from './ForgeAnonymizer.js';
import type { FieldInfo } from './ForgeExecutor.js';
import {
  NamesAlreadyWritten,
  requestsForTheCopies,
  type CopiesInTheTarget,
  type MadeUpField,
} from './namesAlreadyWritten.js';
import { writtenFieldFacts } from './uniquePersonalFields.js';
import type { ContactPointNeutralizer } from './stages/ContactPointNeutralizer.js';

const ACCOUNT = 'Account';

/** A record as the source holds it. */
type SourceRow = Readonly<Record<string, unknown>>;

/** How a run anonymizes the rows of an object: what it asks its anonymizer with. */
export interface AnonymizedAs {
  objectApiName: string;
  /** The fields anonymized, by their source names. */
  selected: readonly string[];
  /** The same, in the same order, under the names the rows are written by. */
  fields: PIIFieldInfo[];
  /** The object's other fields, written as read. */
  unselected?: readonly string[];
  methods: ForgeAnonymizationMethods;
}

/** What a run that anonymizes nothing selects. */
export const NO_FIELDS: ForgeRunAnonymization = { fields: {}, methods: {} };

/**
 * How a run anonymizes fields of an object.
 *
 * @param selected - The fields, by their source names.
 * @param described - The object's fields in the source, for their types.
 * @param rename - Source to target field names: a renamed field is anonymized
 *   under the name the row holds it by.
 * @param write - The target's fields, when read: one it holds unique takes a
 *   pseudonym per value.
 */
export function anonymizedAs(
  { classes, methods, everything }: ForgeRunAnonymization,
  objectApiName: string,
  selected: readonly string[],
  described: readonly FieldInfo[],
  rename: Readonly<Record<string, string>>,
  write: Pick<AnonymizedWrite, 'targetFields' | 'shown'> = {},
): AnonymizedAs {
  const byName = new Map(described.map((field) => [field.name, field]));
  const chosen = new Set(selected);
  const parts = everything ? personNamePartsOf(objectApiName, described) : undefined;
  return {
    objectApiName,
    selected,
    unselected: described.flatMap(({ name }) => (chosen.has(name) ? [] : [name])),
    // With its length: a fictional number in place of a phone has to fit the
    // field it goes in. With the class the org's classification gives it,
    // which its category falls back on.
    fields: selected.map((name) => {
      const field = byName.get(name);
      const classification = classes?.[objectApiName]?.[name];
      const namePart = parts?.get(name);
      return {
        name: rename[name] ?? name,
        type: field?.type ?? '',
        ...(field?.length !== undefined ? { length: field.length } : {}),
        ...(classification !== undefined ? { classification } : {}),
        ...(namePart !== undefined ? { namePart } : {}),
        ...writtenFieldFacts(field, rename[name] ?? name, write.targetFields, write.shown),
      };
    }),
    methods,
  };
}

/** The fields of an object that hold the names looked for, by their source names. */
export interface NameFields {
  /**
   * A person's first and last name, one at least anonymized, their middle name
   * with them, and the other first names they go by, the one they prefer.
   */
  person?: { first: string; last: string; middle?: string; others?: readonly string[] };
  /** The name of a company. */
  company?: string;
  /** A person's name whole. */
  whole: readonly string[];
  /** The one of them that is the name of the record itself, on an object an admin added that is a person's. */
  own?: string;
}

/** A field that holds a middle name, a contact's as a person account shows it too. */
const MIDDLE_NAME = /^middle[_ ]?name(?:__p?c)?$/i;

/** The fields of the addresses given beside the names of whoever wrote in, among names held whole. */
export function addressesBeside(whole: readonly string[]): string[] {
  return whole.flatMap((name) => addressOfASender(name) ?? []);
}

/** The one element of a list of one. */
function only(names: readonly string[]): string | undefined {
  return names.length === 1 ? names[0] : undefined;
}

/**
 * The fields of a list that hold a first name, and those that hold a last
 * name. Another first name of the person counts as theirs where no field
 * holds a plain one.
 */
function partsOfNames(
  objectApiName: string,
  fields: readonly string[],
): { firsts: string[]; lasts: string[] } {
  const all = fields.filter((name) => isFirstNameField(name));
  const plain = all.filter((name) => !isOtherFirstNameField(name));
  const firsts = plain.length > 0 ? plain : all;
  const lasts = fields.filter(
    (name) =>
      !MIDDLE_NAME.test(name) &&
      !all.includes(name) &&
      !namesSomeoneWhole(objectApiName, name) &&
      name !== 'Suffix' &&
      (isPersonNameField(name) || halfOfAName(name) === 'last'),
  );
  return { firsts, lasts };
}

/**
 * The first and the last name a person of an object is found by, one at least
 * anonymized. The other, written as read, is on the copy as it is: a text that
 * names both would give the first one back beside it.
 */
function pairOf(
  objectApiName: string,
  selected: readonly string[],
  unselected: readonly string[],
): { first: string; last: string } | undefined {
  const { firsts, lasts } = partsOfNames(objectApiName, selected);
  const last = selected.includes('LastName') ? 'LastName' : only(lasts);
  // Their plain first name written as read, one they prefer is not the pair's.
  const plainAsRead = last === 'LastName' && unselected.includes('FirstName');
  const custom = plainAsRead && only(firsts) && isOtherFirstNameField(firsts[0]) ? [] : firsts;
  const first = selected.includes('FirstName') ? 'FirstName' : only(custom);
  if (first && last) return { first, last };
  if (first === 'FirstName' || last === 'LastName') {
    const other = first ? 'LastName' : 'FirstName';
    return unselected.includes(other) ? { first: 'FirstName', last: 'LastName' } : undefined;
  }
  // A custom one goes with the one other custom one.
  const rest = partsOfNames(
    objectApiName,
    unselected.filter((name) => name !== 'FirstName' && name !== 'LastName'),
  );
  const pair = { first: first ?? only(rest.firsts), last: last ?? only(rest.lasts) };
  if (firsts.length > 1 || lasts.length > 1 || !(first || last)) return undefined;
  return pair.first && pair.last ? { first: pair.first, last: pair.last } : undefined;
}

/**
 * Which of an object's fields hold the names looked for: a first and a last
 * name — the platform's, or a custom pair, where one field says each —, a
 * company's, a name whole. One the run writes as read holds none: its name in
 * a text is the one its copy holds.
 */
export function nameFieldsOf({
  objectApiName,
  selected,
  fields,
  unselected = [],
}: Omit<AnonymizedAs, 'methods'>): NameFields {
  const fieldOf = (name: string): PIIFieldInfo | undefined => fields[selected.indexOf(name)];
  const typeOf = (name: string): string => fieldOf(name)?.type || 'string';
  const isTheirWholeName = (name: string): boolean => fieldOf(name)?.namePart === 'wholeName';
  const middle = [...selected, ...unselected].find((name) => MIDDLE_NAME.test(name));
  const whole = selected.filter(
    (name) =>
      (namesSomeoneWhole(objectApiName, name) || isTheirWholeName(name)) && !isFirstNameField(name),
  );
  const own = whole.find((name) => name === 'Name' && isTheirWholeName(name));
  const person = pairOf(objectApiName, selected, unselected);
  const others = person
    ? selected.filter((name) => name !== person.first && isOtherFirstNameField(name))
    : [];
  const companies = selected.filter(
    (name) =>
      everythingKindOf(objectApiName, { name, type: typeOf(name) }, READ_ALONE) === 'company_name',
  );
  // An account's own name, before the one it trades under.
  const company = companies.find((name) => name === 'Name') ?? companies[0];
  return {
    ...(person
      ? {
          person: {
            ...person,
            ...(middle ? { middle } : {}),
            ...(others.length > 0 ? { others } : {}),
          },
        }
      : {}),
    ...(company ? { company } : {}),
    ...(own ? { own } : {}),
    whole,
  };
}

/** How the names of a run are read in its source: what the run's executor gives. */
export interface NamesRead {
  /** Whether the run copies the object: records looked up in the target alone keep their name. */
  copied: (objectApiName: string) => boolean;
  /** The object's fields in the source. */
  describe: (objectApiName: string) => Promise<readonly FieldInfo[]>;
  /** How the run anonymizes the object, of these fields. */
  as: (objectApiName: string, fields: FieldInfo[]) => AnonymizedAs;
  /**
   * The object's rows the run reads, those columns alone, no more than `most`,
   * a page at a time in the order of their ids, from the one past `afterId`.
   */
  pages: (
    objectApiName: string,
    select: readonly string[],
    most: number,
    afterId?: string,
  ) => AsyncIterable<SourceRow[]>;
  /** The rows of the source a statement answers; `onCut` is told that it holds more of them. */
  query: (soql: string, onCut?: () => void) => Promise<SourceRow[]>;
  /** What the ids of the object's records begin with, where it is known. */
  prefixOf: (objectApiName: string) => Promise<string | null | undefined>;
  /**
   * What the run it takes up or retries wrote: whether a record is of it, and
   * how many rows of an object this one reads no more, at most.
   */
  writtenBefore?: { has: (id: string) => boolean; most: (objectApiName: string) => number };
  /** How the copies that run wrote are read, for the names they hold. */
  copies?: CopiesInTheTarget;
  /**
   * The rows of the object the source holds under its filter, for one the run
   * reads part of: `read` rows, under a cap or after those an earlier run
   * read. Its names are read in all of them. Undefined where `read` is them
   * all, or no count says.
   */
  held?: (objectApiName: string, read: number) => Promise<number | undefined>;
  /**
   * Whether the names read ahead of the object are of more records than the
   * run copies: its whole table's, or those its filter keeps past a cap.
   * Absent for a run that reads those of the records it copies alone.
   */
  beyond?: (objectApiName: string) => boolean;
  /** The rows of the object a request of those columns gives. */
  perRequest: (objectApiName: string, select: readonly string[]) => number;
  /** How the people the records point at are read, copied by the run or not. Absent, none of them is. */
  people?: PeopleOfTheRecords;
  stopped: () => boolean;
}

/** How the people a run's records point at are read in its source. */
export interface PeopleOfTheRecords extends Pick<
  PeopleRead,
  'users' | 'held' | 'count' | 'cutAt' | 'before'
> {
  /** Whether the names the run takes of the object's records are those of its whole table. */
  whole: (objectApiName: string) => boolean;
  /** Whether the run reads the object's records by their ids: the few of a sample. */
  few?: (objectApiName: string) => boolean;
  /**
   * Set where whom a record points at is not copied with it: the run takes the
   * first records of each table, a case and not its contact.
   */
  apart?: true;
  /** How the run writes the name of someone it does not copy: these fields, all anonymized. */
  as: (
    objectApiName: string,
    selected: readonly string[],
    described: readonly FieldInfo[],
  ) => AnonymizedAs;
}

/**
 * The statement that reads the names of an object, under the filter its rows
 * are read under.
 *
 * @param afterId - The last row a read that failed gave: the read goes on past it.
 */
export function namesStatement(
  objectApiName: string,
  select: readonly string[],
  filter: string | undefined,
  most: number,
  afterId?: string,
): string {
  const conditions = [
    ...(filter ? [`(${filter})`] : []),
    ...(isRecordId(afterId) ? [`Id > '${afterId}'`] : []),
  ];
  const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
  const from = assertSoqlIdentifier(objectApiName);
  return `SELECT ${select.join(', ')} FROM ${from}${where} ORDER BY Id LIMIT ${most}`;
}

/** An object of the run, as its names are told: see {@link NamesOfTheRun.know}. */
interface Known {
  as: AnonymizedAs;
  names: NameFields;
  fields: readonly FieldInfo[];
}

/** An object whose own names are known already. */
const NO_NAME: NameFields = { whole: [] };

/** The lookups of an object at those of `at`, among the fields the source shows. */
function lookupsAt(
  fields: readonly FieldInfo[],
  at: (objectApiName: string) => boolean,
): LookupOfTexts[] {
  return fields.flatMap(({ name, queryable, referenceTo = [] }) => {
    const objects = queryable === false ? [] : referenceTo.filter(at);
    return objects.length > 0 ? [{ field: name, objects }] : [];
  });
}

/** The fields of an object the source shows. */
function shownOf(fields: readonly FieldInfo[]): ReadonlySet<string> {
  return new Set(fields.flatMap((field) => (field.queryable === false ? [] : [field.name])));
}

/**
 * Whether an object's own names are read ahead whatever wrote in: people by
 * two fields or by their record's `Name`, and the accounts.
 */
function holdsPeople({
  as,
  names: { person, company, own },
}: Pick<Known, 'as' | 'names'>): boolean {
  return (
    person !== undefined ||
    own !== undefined ||
    (company !== undefined && as.objectApiName === 'Account')
  );
}

/**
 * How an object's names are read ahead, and the columns that takes: people by
 * two fields or by their record's `Name`, and the accounts, with what else
 * their records name whole — an assistant, a spouse —; and whoever wrote in, where the source shows the
 * address they gave beside their name, with what the message is about.
 * Undefined for any other object.
 *
 * @param takesUp - Whether the run goes on from one that wrote some of them:
 *   with their addresses and numbers then, which their copy holds made up.
 */
function readAheadOf(object: Known, takesUp: boolean): string[] | undefined {
  const { as, names, fields } = object;
  const { person, company, whole } = names;
  const shown = shownOf(fields);
  const addresses = addressesBeside(whole).filter((name) => shown.has(name));
  if (!holdsPeople(object) && addresses.length === 0) return undefined;
  const columns = [...columnsOf(person), company, ...whole, ...addresses];
  if (takesUp && holdsPeople(object)) {
    columns.push(...addressesOnRecord(as), ...numbersOnRecord(as));
  }
  if (as.objectApiName === 'Contact') columns.push('IsPersonAccount');
  if (addresses.length > 0) columns.push(...ABOUT_A_MESSAGE);
  return ['Id', ...new Set(columns.flatMap((name) => (name && shown.has(name) ? [name] : [])))];
}

/** Whether a field holds the address of the person a record is, not another of theirs. */
const isTheirOwnAddress = ({ objectApiName }: AnonymizedAs, name: string): boolean =>
  personaPartOf(objectApiName, name) === 'email';

/** The type of a field of an object, as its describe gives it. */
const typeOf = ({ selected, fields }: AnonymizedAs, name: string): string =>
  fields[selected.indexOf(name)]?.type.toLowerCase() ?? '';

/**
 * The fields anonymized that hold an address of whoever a record is: theirs
 * first, which a text gives, then those an admin added. One of these the org
 * holds unique took another address for the same one of the source.
 */
const addressesOnRecord = (as: AnonymizedAs): string[] => {
  const own = as.selected.filter((name) => isTheirOwnAddress(as, name));
  return [
    ...own,
    ...as.selected.filter((name) => typeOf(as, name) === 'email' && !own.includes(name)),
  ];
};

/** The fields anonymized that hold a number of theirs. */
const numbersOnRecord = (as: AnonymizedAs): string[] =>
  as.selected.filter((name) => typeOf(as, name) === 'phone');

/** The fields of an object whose values the run makes up and its texts name people by. */
function madeUpFieldsOf(as: AnonymizedAs): MadeUpField[] {
  const named = nameFieldsOf(as);
  const { person, company, whole } = named;
  const names = [person?.first, person?.last, ...(person?.others ?? []), company, ...whole];
  if (holdsPeople({ as, names: named })) {
    names.push(...addressesOnRecord(as), ...numbersOnRecord(as));
  }
  return as.selected.flatMap((name, at) =>
    names.includes(name) ? [{ name, writtenAs: as.fields[at].name }] : [],
  );
}

/** The fields a person's names are read from. */
export function columnsOf(person: NameFields['person']): Array<string | undefined> {
  return person ? [person.first, person.middle, person.last, ...(person.others ?? [])] : [];
}

/**
 * Whether the source hides from its user the first or the last name of an
 * object's people, looked for in no text then. Beside one the user chose to
 * write as read, nothing was to be looked for.
 */
function hidesAName({ as, fields }: Known): boolean {
  const { objectApiName, selected } = as;
  const hidden = hiddenNamesOf(objectApiName, shownOf(fields)).length;
  const chosen = selected.includes('FirstName') || selected.includes('LastName');
  return hidden === 2 || (hidden === 1 && chosen);
}

/** An object the run copies, as its names are told; undefined for any other. */
async function knownOf(
  objectApiName: string,
  { copied, describe, as: asOf }: NamesRead,
): Promise<Known | undefined> {
  if (!copied(objectApiName)) return undefined;
  const fields = await describe(objectApiName);
  const as = asOf(objectApiName, [...fields]);
  return { as, names: nameFieldsOf(as), fields };
}

/**
 * The columns of an object's records that say of whom a text may speak, read
 * by their ids: the names they hold, unless they were read ahead, and their
 * lookups at the objects that hold a company or are people, and at the people
 * and the companies nobody read (`sought`). Undefined where that is nothing.
 */
function parentColumnsOf(
  object: Known,
  objects: ReadonlyMap<string, Known>,
  ahead: boolean,
  sought: ReadonlySet<string>,
): string[] | undefined {
  const { names, fields } = object;
  const { person, company, whole } = ahead && holdsPeople(object) ? NO_NAME : names;
  const shown = shownOf(fields);
  const columns = [
    ...[...columnsOf(person), company, ...whole, ...addressesBeside(whole)].flatMap((name) =>
      name && shown.has(name) ? [name] : [],
    ),
    ...lookupsAt(
      fields,
      (name) =>
        objects.get(name)?.names.company !== undefined ||
        objects.get(name)?.names.person !== undefined ||
        sought.has(name),
    ).map(({ field }) => field),
  ];
  return columns.length > 0 ? ['Id', ...new Set(columns)] : undefined;
}

/** The objects some of whose people, or whose companies, are not known yet. */
function soughtBy(
  people: Pick<PeoplePointedAt, 'stillAsked' | 'companiesStillAsked'>,
): ReadonlySet<string> {
  return people.companiesStillAsked ? new Set([...people.stillAsked, ACCOUNT]) : people.stillAsked;
}

/** Nobody to look for. */
const NOBODY: ReadonlySet<string> = new Set();

/** The people the records of a run's objects may point at, by the objects they are records of. */
function reachedFrom(
  objects: ReadonlyMap<string, Pick<Known, 'fields'>>,
  people: PeopleOfTheRecords,
): Set<string> {
  return new Set(
    [...objects].flatMap(([objectApiName, { fields }]) => [
      ...peopleReachedFrom(objectApiName, fields, people),
    ]),
  );
}

/** An object of a sample, whose people are read before the first write. */
interface SampledObject {
  objectApiName: string;
  fields: readonly FieldInfo[];
  /** Its `Id` and its lookups at people, and at what leads it to a company. */
  select: string[];
}

/**
 * The objects of a sample whose records may point at people it does not copy,
 * with the columns that name them; undefined for a run that is no sample.
 * Those it copies whole are among them: a case is written after the account
 * whose note names the lead it points at. The people a record drawn points at
 * are drawn with it, of an object the sample copies, unless its records are
 * taken apart from one another; of a record copied whole, those of an object
 * copied whole are.
 *
 * Taken apart, a record is copied without the one that says its company: each
 * is asked for with them. Of any other sample, what it copies is known as it
 * writes, and what it does not is read then.
 *
 * @param sought - The objects some of whose people are not known yet.
 */
function sampledAtPeople(
  objects: ReadonlyMap<string, Pick<Known, 'fields'>>,
  people: PeopleOfTheRecords,
  sought: ReadonlySet<string>,
): SampledObject[] | undefined {
  const drawn = (objectApiName: string): boolean => people.few?.(objectApiName) === true;
  if (![...objects.keys()].some(drawn)) return undefined;
  return [...objects].flatMap(([objectApiName, { fields }]) => {
    const reached = [...peopleReachedFrom(objectApiName, fields, people)].filter((name) =>
      sought.has(name),
    );
    const copied = (name: string): boolean =>
      !people.apart && objects.has(name) && (drawn(objectApiName) || !drawn(name));
    const between = people.apart && objectsBetween(fields).length > 0 ? lookupsThrough(fields) : [];
    if (reached.every(copied) && between.length === 0) return [];
    const lookups = lookupsAt(fields, (name) => reached.includes(name));
    const select = new Set(['Id', ...[...lookups, ...between].map(({ field }) => field)]);
    return [{ objectApiName, fields, select: [...select] }];
  });
}

/** The names of one run: see the module's comment. */
export class NamesOfTheRun {
  private readonly names: RunNames;

  /** The objects whose names could not be read ahead, with why. */
  private readonly unread: Array<{ objectApiName: string; code: string }> = [];

  /** The objects of the run, by name. */
  private readonly objects = new Map<string, Known>();

  /** Reads the records an earlier run wrote that the texts' rows point at. */
  private parents: ParentsOfTexts | undefined;

  /** Reads the people the records point at, those the run copies aside. */
  private people: PeoplePointedAt<FieldInfo> | undefined;

  /** Whether the names of the people and the accounts were read before the first write. */
  private ahead = false;

  /** Whether names of records the run does not copy were read with them. */
  private wholeTables = false;

  /** Whether the run keeps the owners by name, and looks for no user. */
  private ownersKept = false;

  /** What the copies the run before this one wrote are named. */
  private copies: NamesAlreadyWritten | undefined;

  /**
   * @param anonymize - The run's own: a name in a text is the one it writes on the record.
   * @param carryOnFrom - Told what the copy of a person holds, before their name is taken.
   */
  constructor(
    private readonly anonymize: (request: ForgeAnonymizeRequest) => Record<string, unknown>[],
    private readonly most: number = RUN_NAMES_MOST,
    private readonly carryOnFrom: (copy: CopyOfAPerson) => void = () => undefined,
  ) {
    this.names = new RunNames(most);
  }

  /**
   * Take the names of an object's rows, as the source holds them, once each.
   */
  take(as: AnonymizedAs, sources: readonly SourceRow[]): void {
    atOnce(this.taking(as, sources));
  }

  /** {@link take}, one record after the other: see `recordByRecord.ts`. */
  *taking(as: AnonymizedAs, sources: readonly SourceRow[]): RecordByRecord<void> {
    const names = nameFieldsOf(as);
    const { person, company, whole } = names;
    if (!person && !company && whole.length === 0) return;
    const { objectApiName, selected, fields, methods } = as;
    const wanted = new Set(
      [person?.first, person?.last, ...(person?.others ?? []), company, ...whole].filter(
        (name) => name !== undefined,
      ),
    );
    const asked = selected.flatMap((name, at) => (wanted.has(name) ? [{ name, at }] : []));
    // Whoever wrote in is named by their address: a text holds the name their message does.
    const beside = addressesBeside(whole).map((name) => ({
      name,
      key: fields[selected.indexOf(name)]?.name ?? name,
    }));
    /**
     * What the run writes for a field of a row, under the name it is written
     * by: what its copy holds already, or as read, unless anonymized.
     */
    const writtenOf = (source: SourceRow): ((name: string) => string | null) => {
      const copy = this.copies?.of(source);
      const [row] = this.anonymize({
        objectApiName,
        records: [
          Object.fromEntries([
            ...beside.map(({ name, key }) => [key, source[name]]),
            ...asked.map(({ name, at }) => [fields[at].name, source[name]]),
          ]),
        ],
        sourceIds: [String(source['Id'] ?? '')],
        fields: asked.map(({ at }) => fields[at]),
        methods,
        // As on its own record: the mode is what reads a name in some fields.
        everything: true,
      });
      return (name) => {
        const held = copy?.get(name);
        if (held !== undefined) return held;
        const at = selected.indexOf(name);
        const value = at < 0 ? source[name] : row?.[fields[at].name];
        return typeof value === 'string' && value !== '' ? value : null;
      };
    };
    for (const source of sources) {
      const id = String(source['Id'] ?? '');
      // The contact the platform makes of a person account: the account is the person.
      if (id === '' || (objectApiName === 'Contact' && source['IsPersonAccount'] === true)) {
        continue;
      }
      if (holdsPeople({ as, names })) this.tellTheCopy(as, id, source, names);
      if (person) {
        const { first, last, middle } = person;
        const held = {
          id,
          first: source[first],
          last: source[last],
          ...(middle ? { middle: source[middle] } : {}),
        };
        this.names.addPerson(held, () => {
          const written = writtenOf(source);
          return { first: written(first), last: written(last) };
        });
        for (const other of person.others ?? []) {
          this.names.addPerson({ ...held, first: source[other], other: true }, () => {
            const written = writtenOf(source);
            return { first: written(other), last: written(last) };
          });
        }
      }
      // A person account's `Name` is the person's, which the org composes.
      if (company && !(objectApiName === 'Account' && source['LastName'])) {
        this.names.addCompany(id, source[company], () => writtenOf(source)(company));
      }
      for (const field of whole) {
        const written = (): string | null => writtenOf(source)(field);
        if (isTypedByASender(field)) {
          const address = source[addressOfASender(field) ?? ''];
          this.names.addSender(recordsOfTheMessage(source), source[field], written, address);
        } else {
          const isNamedThere = field !== 'Name';
          this.names.addWhole(id, source[field], written, { isNamedThere });
        }
      }
      yield undefined;
    }
  }

  /** Tell the run's anonymizer who the copy of a person is, where the target holds one. */
  private tellTheCopy(
    as: AnonymizedAs,
    record: string,
    source: SourceRow,
    { person, own }: NameFields,
  ): void {
    const copy = this.copies?.of(source);
    if (!copy) return;
    // Written whole, a name made up is a first name in one word, then the last.
    const [, first, last] = /^(\S+) (.+)$/.exec((own && copy.get(own)) ?? '') ?? [];
    const inTheCopy = (name: string): Array<{ held: string; made: string }> => {
      const [held, made] = [source[name], copy.get(name)];
      return typeof held === 'string' && made !== undefined ? [{ held, made }] : [];
    };
    this.carryOnFrom({
      record,
      first: person ? copy.get(person.first) : first,
      last: person ? copy.get(person.last) : last,
      addresses: addressesOnRecord(as).flatMap((name) =>
        inTheCopy(name).map((address) => ({ ...address, own: isTheirOwnAddress(as, name) })),
      ),
      numbers: numbersOnRecord(as).flatMap(inTheCopy),
    });
  }

  /** {@link take}, of rows whose copies the run before may have written: what these are named, first. */
  private async takeCopied(as: AnonymizedAs, sources: readonly SourceRow[]): Promise<void> {
    await this.copies?.readFor(as.objectApiName, madeUpFieldsOf(as), sources);
    await lettingOthersAnswer(this.taking(as, sources));
  }

  /**
   * What the texts of an object's rows are read for, row by row: the names of
   * the rows themselves are taken first, and what each points at is noted for
   * those that point at it.
   *
   * @param sources - The rows as the source holds them.
   */
  of(as: AnonymizedAs, sources: readonly SourceRow[]): (row: number) => NamesAround | undefined {
    this.take(as, sources);
    this.note(sources);
    return (row) => {
      const source = sources[row];
      return source && !this.names.empty ? this.names.around(source) : undefined;
    };
  }

  private note(sources: readonly SourceRow[]): void {
    if (this.parents) this.parents.note(sources);
    else this.tie(sources);
  }

  /** Note the companies records are tied to, once taken, for the texts of those that point at them. */
  tie(records: readonly SourceRow[]): void {
    for (const record of records) this.names.tie(record);
  }

  /** How the records an earlier run wrote are read, before any text is. */
  private begin(run: NamesRead): void {
    this.copies = run.copies && new NamesAlreadyWritten(run.copies);
    this.people = this.peopleOf(run);
    this.ownersKept = run.people?.users === false;
    const { writtenBefore } = run;
    if (!writtenBefore) return;
    this.parents = new ParentsOfTexts(
      this.names,
      (objectApiName) => this.openParent(objectApiName, run),
      (objectApiName, err) => this.miss(objectApiName, err),
      run.stopped,
      writtenBefore.has,
    );
  }

  /** How the people the records point at are read; undefined for a run that reads none of them. */
  private peopleOf(run: NamesRead): PeoplePointedAt<FieldInfo> | undefined {
    const { people, describe, query, stopped } = run;
    if (!people) return undefined;
    const { users, held, count, before, as } = people;
    return new PeoplePointedAt<FieldInfo>(
      {
        users,
        ...(held ? { held } : {}),
        ...(count ? { count } : {}),
        ...(before ? { before } : {}),
        describe,
        query: async (soql, onCut, objectApiName) => {
          const rows = await query(soql, onCut);
          const as = objectApiName ? this.objects.get(objectApiName)?.as : undefined;
          if (as && objectApiName)
            await this.copies?.readFor(objectApiName, madeUpFieldsOf(as), rows);
          return rows;
        },
        stopped,
        // Of an object the run copies, as it writes its records.
        companies: {
          take: (rows, described) =>
            this.take(this.objects.get(ACCOUNT)?.as ?? as(ACCOUNT, ['Name'], described), rows),
          room: () => this.names.companiesRoom,
          leftOut: () => this.names.leftOut({ whole: [], company: 'Name' }),
          tie: (rows) => this.tie(rows),
        },
        take: ({ objectApiName, selected, unselected, described }, rows) =>
          this.take(
            this.objects.get(objectApiName)?.as ?? {
              ...as(objectApiName, selected, described),
              unselected,
            },
            rows,
          ),
        room: () => this.names.room,
        leftOut: () => this.names.leftOut({ whole: PEOPLE_OBJECTS }),
        refused: (objectApiName, err) => this.miss(objectApiName, err),
      },
      this.most,
    );
  }

  private async openParent(
    objectApiName: string,
    run: NamesRead,
  ): Promise<ParentObject | undefined> {
    const object = this.objects.get(objectApiName);
    // A sample read whom its records point at by the ids of all of them, those written before too.
    const sampled = run.people?.few?.(objectApiName) === true;
    const sought = (!sampled && this.people && soughtBy(this.people)) || NOBODY;
    const select = object && parentColumnsOf(object, this.objects, this.ahead, sought)?.join(', ');
    if (!select) return undefined;
    const from = `${select} FROM ${assertSoqlIdentifier(objectApiName)}`;
    return {
      prefix: await run.prefixOf(objectApiName),
      atOnce: RECORDS_PER_CALL,
      read: async (ids) => {
        const rows = await run.query(`SELECT ${from} WHERE Id IN (${idLists(ids)[0]})`);
        await this.people?.readFor(objectApiName, object.fields, rows);
        await this.copies?.readFor(objectApiName, madeUpFieldsOf(object.as), rows);
        return rows;
      },
      take: (rows) => this.take(object.as, rows),
    };
  }

  /** Take an object of the run: of one whose people it writes as read, nobody is to look for. */
  private know(objectApiName: string, object: Known): void {
    this.objects.set(objectApiName, object);
    const { person, own } = object.names;
    if (!person && own === undefined) this.people?.holdWhole(objectApiName);
    this.people?.meet(object.fields);
    if (objectApiName === ACCOUNT && !object.names.company) this.people?.lookForNoCompany();
  }

  /** Keep, for the run to say, an object the source refused a read of. */
  private miss(objectApiName: string, err: unknown): void {
    this.notRead(objectApiName, codeOf(err));
  }

  /**
   * Keep, for the run to say, an object whose names cannot be read: the user
   * may not see the fields that hold them.
   */
  notRead(objectApiName: string, code: string): void {
    if (this.unread.some((each) => each.objectApiName === objectApiName)) return;
    this.unread.push({ objectApiName, code });
  }

  /**
   * Read, for the texts of an object's rows, the records they point at that
   * the run this one takes up or retries wrote, and this one did not read:
   * the case of a comment it left to write; and the people they point at,
   * those it knows aside.
   *
   * @param sources - The rows, as the source holds them.
   * @param fields - The object's fields in the source.
   */
  async parentsOf(
    objectApiName: string,
    sources: readonly SourceRow[],
    fields: readonly FieldInfo[],
  ): Promise<void> {
    await this.parents?.readFor(
      sources,
      lookupsAt(fields, (name) => this.objects.has(name)),
    );
    if (!this.people) return;
    await this.people.readFor(objectApiName, fields, sources);
    // Here for an object with no text too, whose rows are read for no name:
    // whom they are on is what the texts that point at them are read for.
    this.tie(sources);
  }

  /**
   * Take the rows of an object an earlier run wrote, read again to link to:
   * no text of theirs is, and one this run writes may say whom they point at,
   * the comment on a case.
   */
  async written(objectApiName: string, sources: readonly SourceRow[]): Promise<void> {
    const object = this.objects.get(objectApiName);
    if (!object || sources.length === 0) return;
    await this.people?.readFor(objectApiName, object.fields, sources);
    // The names of its people were read ahead, with what their copies hold.
    if (this.ahead && holdsPeople(object)) this.take(object.as, sources);
    else await this.takeCopied(object.as, sources);
    this.note(sources);
  }

  /**
   * Take the names of a run that reads everything before it writes, from the
   * rows it holds, and what each points at; and read those of the people they
   * point at that are not among them.
   */
  async takeRead(
    read: ReadonlyMap<string, { fieldInfos: FieldInfo[]; records: readonly SourceRow[] }>,
    run: NamesRead,
  ): Promise<void> {
    this.begin(run);
    for (const [objectApiName, { fieldInfos: fields, records }] of read) {
      if (!run.copied(objectApiName)) continue;
      const as = run.as(objectApiName, fields);
      const object = { as, names: nameFieldsOf(as), fields };
      this.know(objectApiName, object);
      const people =
        objectApiName === 'Account'
          ? records.filter((record) => record['IsPersonAccount'] !== false)
          : records;
      if (people.length > 0 && hidesAName(object)) this.notRead(objectApiName, NAME_HIDDEN);
      await this.takeCopied(as, records);
      this.people?.hold(objectApiName, records);
      this.people?.pass(fields, records);
      if (holdsPeople(object) && run.people?.whole(objectApiName)) {
        this.people?.holdTable(objectApiName);
      }
    }
    for (const [objectApiName, { fields }] of this.objects) {
      await this.people?.readFor(objectApiName, fields, read.get(objectApiName)!.records);
    }
    // Once every company is known: a comment names the account of its case.
    for (const objectApiName of this.objects.keys()) this.note(read.get(objectApiName)!.records);
  }

  /**
   * Read the names of a run that writes each object as it reads it, before
   * its first write. A read whose failure may pass is asked again, from the
   * last row it gave, as those of the records are; one the source refuses is
   * kept, for the run to say ({@link report}), and the run goes on without
   * those names.
   *
   * @param nodes - The objects of the run, in the order it writes them.
   */
  async readAhead(nodes: ReadonlyArray<{ objectApiName: string }>, run: NamesRead): Promise<void> {
    this.ahead = true;
    this.begin(run);
    for (const { objectApiName } of nodes) {
      try {
        const object = await askedAgain(() => knownOf(objectApiName, run), run.stopped);
        if (!object) continue;
        this.know(objectApiName, object);
        await this.tellHidden(object, run);
        const select = readAheadOf(object, run.copies !== undefined);
        if (!select || this.full(object)) continue;
        // One past the bound: the run says it met it. A sample's pages go by
        // its ids, which no statement bounds.
        let rows = 0;
        let allOfThem = true;
        const pages = pagesAskedAgain(
          (afterId) => run.pages(objectApiName, select, this.most + 1, afterId),
          run.stopped,
        );
        for await (const page of pages) {
          if (run.stopped()) return;
          await this.takeCopied(object.as, page);
          this.people?.hold(objectApiName, page);
          this.wholeTables ||= run.beyond?.(objectApiName) === true;
          if ((rows += page.length) > this.most) {
            this.names.leftOut(object.names);
            allOfThem = false;
            break;
          }
          if (this.full(object)) {
            allOfThem = false;
            break;
          }
        }
        if (allOfThem && holdsPeople(object) && run.people?.whole(objectApiName)) {
          this.people?.holdTable(objectApiName);
        }
      } catch (err: unknown) {
        this.miss(objectApiName, err);
        this.people?.gaveUp(objectApiName, err);
      }
    }
    await this.readPeopleAhead(run);
  }

  /**
   * Read, before the first write, the people the records of the run may point
   * at and it does not copy: those of the whole table of each object that
   * holds them, or, of a sample, those its records point at.
   */
  private async readPeopleAhead(run: NamesRead): Promise<void> {
    const { people } = this;
    if (!people || !run.people) return;
    const reached = reachedFrom(this.objects, run.people);
    for (const nobodys of await nobodysOf(reached, run.describe)) people.holdWhole(nobodys);
    const sampled = sampledAtPeople(this.objects, run.people, soughtBy(people));
    if (sampled) {
      for (const { objectApiName, fields, select } of sampled) {
        try {
          const pages = pagesAskedAgain(
            (afterId) => run.pages(objectApiName, select, this.most + 1, afterId),
            run.stopped,
          );
          let rows = 0;
          for await (const page of pages) {
            if (run.stopped()) return;
            await people.readFor(objectApiName, fields, page);
            // One past the bound: whom the records after it point at is not read.
            const all = run.people.few?.(objectApiName) === true && !run.people.apart;
            if (all || (rows += page.length) <= this.most) continue;
            this.names.leftOut({ whole: PEOPLE_OBJECTS });
            break;
          }
        } catch (err: unknown) {
          this.miss(objectApiName, err);
        }
      }
      return;
    }
    for (const objectApiName of inTheOrderRead(reached)) await people.readWhole(objectApiName);
    this.wholeTables ||= people.beyond;
  }

  /**
   * Keep, for the run to say, an object of which the source hides the first or
   * the last name from its user, once it answers one record the run copies: a
   * person account, of the accounts of an org that has some.
   */
  private async tellHidden(object: Known, run: NamesRead): Promise<void> {
    const { objectApiName } = object.as;
    const said = this.unread.some((each) => each.objectApiName === objectApiName);
    if (said || !hidesAName(object)) return;
    const [one] = await askedAgain(async () => {
      if (objectApiName === 'Account') {
        return run.query(namesStatement('Account', ['Id'], 'IsPersonAccount = true', 1));
      }
      for await (const page of run.pages(objectApiName, ['Id'], 1)) return page;
      return [];
    }, run.stopped);
    if (one) this.notRead(objectApiName, NAME_HIDDEN);
  }

  /** Whether it keeps no name more of an object, and says so already: the rest is read for nothing. */
  private full({ names: { company } }: Known): boolean {
    const { room, past, companiesHeld, most } = this.names;
    if (room > 0 || !past.people) return false;
    return company === undefined || (companiesHeld >= most && past.companies === true);
  }

  /** What the run's result says of it: nothing when it held no name and missed none. */
  report(): { namesInTexts?: NamesInTexts } {
    const { wholeTables, ownersKept } = this;
    return namesInTextsOf(this.names, this.unread, { wholeTables, ownersKept });
  }
}

/**
 * The names of a run that anonymizes in the mode `everything`; nothing for any other.
 *
 * @param contactPoints - What draws the numbers of the rows ahead of the
 *   anonymizer, told those the copies hold; none in a run that keeps them.
 */
export function namesOf(
  anonymization: { everything?: boolean } | undefined,
  anonymizer: {
    anonymize: ConstructorParameters<typeof NamesOfTheRun>[0];
    carryOnFrom?: ConstructorParameters<typeof NamesOfTheRun>[2];
  } | null,
  contactPoints: Pick<ContactPointNeutralizer, 'giveAgain'> | null = null,
): { names?: NamesOfTheRun } {
  if (!anonymization?.everything || !anonymizer) return {};
  const { anonymize, carryOnFrom } = anonymizer;
  return {
    names: new NamesOfTheRun(anonymize, undefined, (copy) => {
      carryOnFrom?.(copy);
      for (const { held, made } of copy.numbers ?? []) contactPoints?.giveAgain(held, made);
    }),
  };
}

/** What reading the names ahead comes to, told before anything is read. */
export interface NamesAhead {
  /** The objects whose names are read, in order, and of how many records each: none past the bound. */
  from: Array<{ objectApiName: string; records: number }>;
  /** The requests to the source that takes, at most. */
  requests: number;
  /**
   * Set when the source did not count how many people are tied to the records:
   * those that read them past one page a request are not in the requests.
   */
  tiedNotCounted?: true;
  /** Set when the run copies more people, or more companies, than it keeps the names of. */
  past?: NonNullable<NamesInTexts['past']>;
}

/** How many people, and how many companies, the records of an object are. */
type HeldNames = Readonly<Record<'people' | 'companies', number>>;

/**
 * The names a run keeps, no more than {@link RUN_NAMES_MOST} of people and as
 * many of companies over all its objects, told from their counts as
 * {@link NamesOfTheRun.readAhead} meets them: each record taken to hold a name
 * of its own.
 */
class KeptAhead {
  readonly room = { people: RUN_NAMES_MOST, companies: RUN_NAMES_MOST };
  readonly past: { people?: true; companies?: true } = {};

  /** Of `count` records, those read before the names of a kind they hold are past the bound. */
  private until(kind: keyof HeldNames, count: number, held: HeldNames): number {
    if (this.past[kind]) return 0;
    const room = this.room[kind];
    return held[kind] > room ? Math.floor((room * count) / held[kind]) : Infinity;
  }

  /**
   * Take the names of an object.
   *
   * @param companies - Whether its records hold the name of a company.
   * @returns How many of its records are read; undefined when none is asked for.
   */
  take(count: number, held: HeldNames, companies: boolean): number | undefined {
    if (this.past.people && (!companies || this.past.companies)) return undefined;
    const records = Math.min(
      count,
      RUN_NAMES_MOST,
      Math.max(
        this.until('people', count, held),
        companies ? this.until('companies', count, held) : 0,
      ),
    );
    for (const kind of ['people', 'companies'] as const) {
      if (held[kind] === 0) continue;
      const room = this.room[kind];
      if (held[kind] > room || records < count) this.past[kind] = true;
      this.room[kind] = Math.max(0, room - Math.round((held[kind] * records) / count));
    }
    return records;
  }
}

/** What is read of an object whose records say which company and whom others are about. */
type Between = ReturnType<typeof namedBetween> & { records?: number };

/** What of the companies the records point at is read, as the requests of a run count it. */
interface CompaniesAsked {
  /** Whether companies are looked for. */
  companies: boolean;
  /** Whether some of them are not known. */
  accounts: boolean;
  /** Whether those the records name themselves are asked for apart from the people. */
  direct: boolean;
  /** Whether some records of an object that lead others to one, or to people, are read. */
  between: (objectApiName: string) => boolean;
}

/**
 * How many people the source holds, and how many rows tie some to the records
 * of others, each asked once, by those the requests of a run depend on.
 */
class CountedTies {
  private readonly counted = new Map<string, number>();
  private readonly asked = new Set<string>();

  /** Whether the source did not count the rows that tie people to records the run reads. */
  missed = false;

  /** How many records the source holds of the accounts, and of what leads others to one, once asked. */
  private readonly held = new Map<string, Promise<number | undefined>>();

  /** How many lookups at accounts, and at the people of each object, those read for others have, once described. */
  private readonly lookups = new Map<string, Promise<Between>>();

  constructor(private readonly run: Pick<NamesRead, 'people' | 'stopped' | 'describe'>) {}

  private heldOf(objectApiName: string): Promise<number | undefined> {
    const { people, stopped } = this.run;
    const count = people?.count;
    const known = this.held.get(objectApiName);
    if (known || !count) return known ?? Promise.resolve(undefined);
    const soql = `SELECT COUNT() FROM ${assertSoqlIdentifier(objectApiName)}`;
    const held = askedAgain(() => count(soql), stopped).catch((): undefined => undefined);
    this.held.set(objectApiName, held);
    return held;
  }

  /** The objects some of whose records are read for the company and the people of those of an object: {@link CompaniesAsked}. */
  private async betweenOf(
    fields: readonly FieldInfo[],
    { between, companies }: Pick<CompaniesAsked, 'between' | 'companies'>,
  ): Promise<Map<string, Between>> {
    const read = new Map<string, Between>();
    const { people } = this.run;
    for (const name of new Set(objectsBetween(fields).flat())) {
      if (!between(name)) continue;
      let lookups = this.lookups.get(name);
      if (!lookups) {
        // One the source does not describe is not asked for a record.
        lookups = Promise.resolve(this.run.describe(name)).then(
          async (described) => {
            const read = { users: people?.users === true, companies };
            const { accounts, people: whom } = namedBetween(name, described, read);
            const nobodys = await nobodysOf(whom.keys(), this.run.describe);
            const theirs = [...whom].filter(([to]) => !nobodys.includes(to));
            return { accounts, people: new Map(theirs) };
          },
          () => ({ accounts: 0, people: new Map() }),
        );
        this.lookups.set(name, lookups);
      }
      const named = await lookups;
      if (named.accounts + named.people.size > 0) read.set(name, named);
    }
    return read;
  }

  /** What {@link requestsForTheCompaniesOf} says of `rows` records, by how many the source holds. */
  async forCompanies(
    fields: readonly FieldInfo[],
    rows: number,
    asked: CompaniesAsked,
    perRead?: number,
  ): Promise<number> {
    if (!this.run.people || rows <= 0) return 0;
    const { accounts, direct } = asked;
    const between = await this.betweenOf(fields, asked);
    const requests = (held: number | undefined): number =>
      requestsForTheCompaniesOf(fields, rows, accounts ? held : 0, perRead, between, direct);
    const most = requests(undefined);
    // No count makes it less than one.
    if (most < 2) return most;
    for (const [name, each] of between) {
      const records = await this.heldOf(name);
      if (records !== undefined) between.set(name, { ...each, records });
    }
    return requests(accounts ? await this.heldOf(ACCOUNT) : undefined);
  }

  /**
   * What {@link requestsForThePeopleOf} says of `rows` records, by what the
   * source holds, and the companies they point at with them: an account asked
   * for who it is says in the same answer which company it is.
   */
  async requestsFor(
    objectApiName: string,
    fields: readonly FieldInfo[],
    rows: number,
    known: ReadonlySet<string>,
    companies: Omit<CompaniesAsked, 'direct'>,
    perRead?: number,
  ): Promise<number> {
    const { people, stopped } = this.run;
    if (!people || rows <= 0) return 0;
    const through = peopleThrough(fields, await this.betweenOf(fields, companies));
    const sought = countedForThePeopleOf(objectApiName, fields, people, known, through);
    const names = new Set([...sought.people, ...sought.relations]);
    const more = [...names].filter((name) => !this.asked.has(name));
    for (const name of more) this.asked.add(name);
    for (const [name, records] of await countsOfPeople(more, { ...people, stopped })) {
      this.counted.set(name, records);
    }
    this.missed ||= sought.relations.some((name) => !this.counted.has(name));
    const direct = known.has(ACCOUNT) || this.counted.get(ACCOUNT) === 0;
    return (
      requestsForThePeopleOf(
        objectApiName,
        fields,
        rows,
        people,
        known,
        this.counted,
        perRead,
        through,
      ) + (await this.forCompanies(fields, rows, { ...companies, direct }, perRead))
    );
  }
}

/**
 * The requests that read, before the first write, the people the records may
 * point at and the run does not copy, as {@link NamesOfTheRun.readAhead} reads
 * them: added to `from` where they are read in their whole table, told in
 * `kept` where they are too many to be, read by the ids of the records then:
 * what `counted` holds of the source, the rows that tie people to records among
 * them, bounds those. The companies they point at are read by their ids
 * whatever the tables hold, but where the run copies every account; and with
 * them the records that lead others to one, but those of an object it copies
 * whole before. And the objects of which the records may still point at
 * someone it did not read, and what of the companies they may.
 */
async function peopleAhead(
  rows: ReadonlyMap<string, number>,
  run: NamesRead,
  objects: ReadonlyMap<string, Known>,
  kept: KeptAhead,
  from: NamesAhead['from'],
  counted: CountedTies,
): Promise<{
  requests: number;
  sought: ReadonlySet<string>;
  companies: Omit<CompaniesAsked, 'direct'>;
}> {
  const { people } = run;
  const none = { companies: false, accounts: false, between: () => false };
  if (!people) return { requests: 0, sought: NOBODY, companies: none };
  const known = new Set(
    [...objects].flatMap(([objectApiName, { names }]) => {
      const areNamed = names.person !== undefined || names.own !== undefined;
      const areRead = people.whole(objectApiName) && !kept.past.people;
      return !areNamed || areRead ? [objectApiName] : [];
    }),
  );
  const reached = reachedFrom(objects, people);
  for (const nobodys of await nobodysOf(reached, run.describe)) known.add(nobodys);
  const accounts = objects.get(ACCOUNT);
  const looked =
    !kept.past.companies && (accounts === undefined || accounts.names.company !== undefined);
  const companies = looked && !(accounts !== undefined && people.whole(ACCOUNT));
  const rowsOf = (objectApiName: string): number => rows.get(objectApiName) ?? 0;
  /** What the records of each object lead to, those of an object the run holds by then aside. */
  const askedBy = (held: (objectApiName: string) => boolean): Omit<CompaniesAsked, 'direct'> => ({
    companies: looked,
    accounts: companies,
    between: (name) => !held(name),
  });
  const byTheirRecords = async (whom: 'everyone' | 'companies'): Promise<number> => {
    let requests = 0;
    /** Those the run writes before the object. */
    const before = new Set<string>();
    for (const [objectApiName, { fields }] of objects) {
      const read = rowsOf(objectApiName);
      const asked = askedBy((name) => before.has(name) && people.whole(name));
      requests +=
        whom === 'everyone'
          ? await counted.requestsFor(objectApiName, fields, read, known, asked)
          : await counted.forCompanies(fields, read, { ...asked, direct: true });
      before.add(objectApiName);
    }
    return requests;
  };
  const sampled = sampledAtPeople(
    objects,
    people,
    new Set(
      [...PEOPLE_OBJECTS, ...reached].filter(
        (name) => !known.has(name) || (name === ACCOUNT && companies),
      ),
    ),
  );
  if (sampled) {
    let requests = 0;
    const { apart, few } = people;
    /** Taken apart, whose records are read with the others; or read as they are written. */
    const asked = askedBy(() => apart !== true);
    if (apart !== true) {
      for (const [child, { fields }] of objects) {
        const drawnWithIt = (name: string): boolean =>
          objects.has(name) && (few?.(child) === true || few?.(name) !== true);
        const left = { ...askedBy(drawnWithIt), direct: false };
        requests += await counted.forCompanies(fields, rowsOf(child), left);
      }
    }
    for (const { objectApiName, fields, select } of sampled) {
      const read = rowsOf(objectApiName);
      if (read === 0) continue;
      const per = Math.max(1, run.perRequest(objectApiName, select));
      requests += Math.ceil(read / per);
      requests += await counted.requestsFor(objectApiName, fields, read, known, asked, per);
    }
    return { requests, sought: NOBODY, companies: none };
  }
  const tables = new PeoplePointedAt<FieldInfo>({
    ...people,
    describe: run.describe,
    query: run.query,
    stopped: run.stopped,
    room: () => kept.room.people,
    take: () => undefined,
    leftOut: () => undefined,
    refused: () => undefined,
  });
  for (const objectApiName of known) tables.holdWhole(objectApiName);
  for (const { fields } of objects.values()) tables.meet(fields);
  let requests = 0;
  let tooMany = false;
  for (const objectApiName of inTheOrderRead(reached)) {
    const table = await tables.wholeTableOf(objectApiName);
    if (!table) continue;
    if (table.people === undefined) {
      kept.past.people = true;
      tooMany = true;
      continue;
    }
    requests += table.requests ?? 0;
    if (table.people > 0) {
      from.push({ objectApiName, records: table.people });
      kept.room.people -= table.people;
    }
    known.add(objectApiName);
    tables.holdWhole(objectApiName);
  }
  requests += await byTheirRecords(tooMany ? 'everyone' : 'companies');
  return { requests, sought: tables.stillAsked, companies: askedBy(people.whole) };
}

/** What reading the names ahead comes to, and the objects of the run. */
async function aheadOf(
  rows: ReadonlyMap<string, number>,
  run: NamesRead,
  counted: CountedTies,
  personAccounts: ReadonlyMap<string, number> = new Map(),
): Promise<
  NamesAhead & {
    objects: Map<string, Known>;
    sought: ReadonlySet<string>;
    companies: Omit<CompaniesAsked, 'direct'>;
  }
> {
  const objects = new Map<string, Known>();
  const from: NamesAhead['from'] = [];
  const kept = new KeptAhead();
  let requests = 0;
  for (const [objectApiName, read] of rows) {
    const object = await knownOf(objectApiName, run).catch(() => undefined);
    if (!object) continue;
    objects.set(objectApiName, object);
    const select = readAheadOf(object, run.copies !== undefined);
    if (!select) continue;
    // Its names are read in all its rows, those the run leaves among them.
    const count = Math.max(read, (await run.held?.(objectApiName, read)) ?? 0);
    const { person, company } = object.names;
    const persons = Math.min(count, personAccounts.get(objectApiName) ?? 0);
    // A person account is a person, not a company; its contact is neither.
    const account = objectApiName === 'Account';
    const records = kept.take(
      count,
      {
        people: person ? (account ? persons : count - persons) : 0,
        companies: company ? count - (account ? persons : 0) : 0,
      },
      company !== undefined,
    );
    if (records === undefined) continue;
    if (records > 0) from.push({ objectApiName, records });
    // One record past the bound is read: the run says it met it.
    const per = Math.max(1, run.perRequest(objectApiName, select));
    requests += Math.max(1, Math.ceil(Math.min(count, records + 1) / per));
  }
  const {
    requests: ofPeople,
    sought,
    companies,
  } = await peopleAhead(rows, run, objects, kept, from, counted);
  const { past } = kept;
  return {
    objects,
    sought,
    companies,
    from,
    requests: requests + ofPeople,
    ...(counted.missed ? { tiedNotCounted: true as const } : {}),
    ...(past.people || past.companies ? { past: { most: RUN_NAMES_MOST, ...past } } : {}),
  };
}

/**
 * What a run is to read ahead of the names of its people and its companies,
 * from how many records of each object it copies: a plan of 300,000 contacts
 * said it read the names of them all, where a run keeps 200,000. An object
 * whose describe fails counts for none.
 *
 * @param rows - The rows the run reads, per object, in the order it writes them.
 * @param personAccounts - Of the accounts and the contacts, how many are person
 *   accounts and theirs, where that is known.
 */
export async function namesAheadOf(
  rows: ReadonlyMap<string, number>,
  run: NamesRead,
  personAccounts?: ReadonlyMap<string, number>,
): Promise<NamesAhead> {
  const { from, requests, tiedNotCounted, past } = await aheadOf(
    rows,
    run,
    new CountedTies(run),
    personAccounts,
  );
  return {
    from,
    requests,
    ...(tiedNotCounted ? { tiedNotCounted } : {}),
    ...(past ? { past } : {}),
  };
}

/**
 * The requests reading the names ahead takes: of the rows the source holds of
 * each object, whatever the run reads of them, as far as {@link
 * NamesOfTheRun.readAhead} goes; and of a run that takes up or retries
 * another, reading the records the rows left point at, each once at most. An
 * object whose describe fails counts none: nothing more of it is read.
 *
 * @param rows - The rows the run reads, per object.
 */
export async function namesAheadRequests(
  rows: ReadonlyMap<string, number>,
  run: NamesRead,
): Promise<number> {
  const counted = new CountedTies(run);
  const { objects, sought, companies, requests: ahead } = await aheadOf(rows, run, counted);
  let requests = ahead;
  const { writtenBefore, people } = run;
  if (!writtenBefore) return requests;
  const named = people ? reachedFrom(objects, people) : NOBODY;
  const known = new Set([...PEOPLE_OBJECTS, ...named].filter((name) => !sought.has(name)));
  const asked = companies.accounts ? new Set([...sought, ACCOUNT]) : sought;
  for (const [objectApiName, { fields }] of objects) {
    const parents = new Set(
      lookupsAt(fields, (name) => {
        const parent = objects.get(name);
        return parent !== undefined && parentColumnsOf(parent, objects, true, asked) !== undefined;
      }).flatMap((lookup) => lookup.objects),
    );
    for (const parent of parents) {
      const most = Math.min(rows.get(objectApiName) ?? 0, writtenBefore.most(parent));
      requests += Math.ceil(most / RECORDS_PER_CALL);
      if (!people) continue;
      const { fields: ofParent } = objects.get(parent)!;
      requests += await counted.requestsFor(parent, ofParent, most, known, companies);
    }
  }
  return requests;
}

/**
 * The requests to the target of a part that takes a run up, or retries one,
 * that read what its copies are named ({@link NamesAlreadyWritten}), at most:
 * past its gate, of a run that writes as it reads.
 *
 * @param writtenOf - How many copies of an object the run before wrote.
 */
export async function requestsForTheNamesOfCopies<Node extends { objectApiName: string }>(
  state: {
    names?: unknown;
    readsEverythingFirst: boolean;
    graph: { nodes: readonly Node[] };
    /** The rows of each object this part reads. */
    counted: ReadonlyMap<string, number>;
  },
  run: NamesRead,
  writtenOf: (node: Node) => Promise<number>,
): Promise<number> {
  if (!state.names || state.readsEverythingFirst) return 0;
  let requests = 0;
  for (const node of state.graph.nodes) {
    const { objectApiName } = node;
    const copies = { written: await writtenOf(node), read: state.counted.get(objectApiName) ?? 0 };
    requests += await requestsForTheCopiesOf(objectApiName, copies, run);
  }
  return requests;
}

/**
 * Those that read what the copies of one object of people, companies or
 * senders are named: two hundred copies each, those of a page of the source
 * apart from the next.
 *
 * @param written - The copies of the object the run before wrote.
 * @param read - The rows of it this part reads.
 */
async function requestsForTheCopiesOf(
  objectApiName: string,
  { written, read }: { written: number; read: number },
  run: NamesRead,
): Promise<number> {
  if (written === 0) return 0;
  const object = await knownOf(objectApiName, run).catch(() => undefined);
  if (!object || madeUpFieldsOf(object.as).length === 0) return 0;
  const held = Math.max(read, written, (await run.held?.(objectApiName, read)) ?? 0);
  const select = readAheadOf(object, true) ?? ['Id'];
  const pages = Math.ceil(held / Math.max(1, run.perRequest(objectApiName, select)));
  return requestsForTheCopies(written, pages);
}
