/**
 * The people the records of a run point at, whether the run copies them or
 * not: their names are read in the org the records come from, for the texts of
 * the run to be read for them too (`RunNames`).
 *
 * A clone whose contacts were left out wrote a case whose `ContactId` named
 * one of them with their full name in its subject: the names looked for were
 * those of the records copied, and nobody read who the case was about.
 *
 * Who a record points at: the contact, the lead, the person account or the
 * user one of its lookups names, its owner and who made or last changed it
 * among them; the contacts of an account, by their own account and by the
 * relations that tie them to it; the contacts of a case's and an
 * opportunity's roles; the members of a campaign; who is invited to an event
 * or named by a task; who an email was sent to. A contact the platform makes
 * of a person account is read as that account, the person themselves. A user
 * no one is, "Integration User", is no name to look for.
 *
 * Someone who is a record of an object an admin added too, the patient of a
 * case: an object whose own fields say its records are people
 * (`personRecords.ts`), by a lookup at that object alone. A lookup that may
 * name any object, a task's `WhatId`, is read for the ones called as a person
 * is, `Patient__c`: describing every object of an org to find them would cost
 * a request each.
 *
 * And, for a run that looks for them ({@link PeopleRead.companies}), the
 * companies a lookup names, the accounts that are no one: an opportunity kept
 * the name of its account in its own where the accounts were left out. And of
 * the case or the opportunity a record is on, read where the run does not hold
 * it (`recordsWithAnAccount.ts`), its account and the people it points at: an
 * email kept the name of the company, and the first name of the contact,
 * where the cases were left out.
 *
 * They are read by their ids, each once, as many as a request takes, up to a
 * bound; or, for a run that writes before it has read every record, the whole
 * table of the object, when its names fit in the bound. What a relation ties
 * is read a page at a time in the order of its ids, as a table is: one account
 * may have more contacts than a run reads of an object, and a read cut there
 * is taken up past its last row, never taken for all of them. Nothing of a name is
 * kept here, logged or told: an object the org refuses is told with why and
 * how many people it leaves unread, and the read goes on without it.
 */

import { askedAgain } from '../../core/common/passingFailure.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { isOtherFirstNameField } from './firstNameFields.js';
import { NAME_HIDDEN } from './hiddenNames.js';
import { LOOKUP_NOT_VISIBLE, RECORD_NOT_VISIBLE } from './parentsOfTexts.js';
import { isCalledAPerson, mayBePeople } from './personObjects.js';
import {
  columnsOfAPerson,
  fieldsOfAPerson,
  namedAsAContact,
  type FieldsOfAPerson,
} from './personRecords.js';
import { idLists, isRecordId, RECORDS_PER_CALL } from './RecordRemoval.js';
import {
  AccountsOfRecords,
  lookupsAtAccounts,
  lookupsThrough,
  type PointingField,
} from './recordsWithAnAccount.js';
import { idKey, mayBeAnId, RUN_NAMES_MOST } from './runNames.js';

export type { PointingField } from './recordsWithAnAccount.js';

type Row = Readonly<Record<string, unknown>>;

const CONTACT = 'Contact';
const LEAD = 'Lead';
const ACCOUNT = 'Account';
const USER = 'User';

/** The objects whose records are people, by what the platform begins the ids of their records with. */
const PEOPLE_BY_PREFIX: ReadonlyMap<string, string> = new Map([
  ['001', ACCOUNT],
  ['003', CONTACT],
  ['00Q', LEAD],
  ['005', USER],
]);

/** The objects of the platform whose records are people, or may be: an account is one in an org of person accounts. */
export const PEOPLE_OBJECTS: readonly string[] = [ACCOUNT, CONTACT, LEAD, USER];

/** Whether the records of an object are people, or may be: of one an admin added, its fields say (`isPersonObject`). */
export const holdsPeopleOrMay = (objectApiName: string): boolean =>
  PEOPLE_OBJECTS.includes(objectApiName) || mayBePeople(objectApiName);

/**
 * The objects a lookup names whose records are people, or may be. Of one that
 * names many, what a task is about, those an admin added are read where they
 * are called as a person is: the others would each be described for nothing.
 */
export const peopleNamedBy = ({ referenceTo }: PointingField, users = true): string[] =>
  (referenceTo ?? []).filter((name) =>
    PEOPLE_OBJECTS.includes(name)
      ? users || name !== USER
      : referenceTo?.length === 1
        ? mayBePeople(name)
        : isCalledAPerson(name),
  );

/** Objects with those of the platform first, in the order they are read. */
export const inTheOrderRead = (objects: ReadonlySet<string>): string[] => [
  ...PEOPLE_OBJECTS.filter((name) => objects.has(name)),
  ...[...objects].filter((name) => !PEOPLE_OBJECTS.includes(name)),
];

/** How many rows a page of a table read whole holds: what one request answers. */
export const PEOPLE_PER_PAGE = 2_000;

/** An object whose records tie people to those of another. */
interface Relation {
  /** The object whose records it ties people to. */
  of: string;
  objectApiName: string;
  /** Its lookup at them. */
  by: string;
  /** Its lookups at the people; none where its records are the people. */
  at: readonly string[];
  /** The people it leads to. */
  people: readonly string[];
  /** An org may not have it: one that says so has no such record. */
  mayBeAbsent?: true;
}

const RELATIONS: readonly Relation[] = [
  { of: ACCOUNT, objectApiName: CONTACT, by: 'AccountId', at: [], people: [CONTACT] },
  {
    of: ACCOUNT,
    objectApiName: 'AccountContactRelation',
    by: 'AccountId',
    at: ['ContactId'],
    people: [CONTACT],
    mayBeAbsent: true,
  },
  {
    of: 'Case',
    objectApiName: 'CaseContactRole',
    by: 'CasesId',
    at: ['ContactId'],
    people: [CONTACT],
  },
  {
    of: 'Opportunity',
    objectApiName: 'OpportunityContactRole',
    by: 'OpportunityId',
    at: ['ContactId'],
    people: [CONTACT],
  },
  {
    of: 'Campaign',
    objectApiName: 'CampaignMember',
    by: 'CampaignId',
    at: ['ContactId', 'LeadId'],
    people: [CONTACT, LEAD],
  },
  {
    of: 'Event',
    objectApiName: 'EventRelation',
    by: 'EventId',
    at: ['RelationId'],
    people: PEOPLE_OBJECTS,
    mayBeAbsent: true,
  },
  {
    of: 'Task',
    objectApiName: 'TaskRelation',
    by: 'TaskId',
    at: ['RelationId'],
    people: PEOPLE_OBJECTS,
    mayBeAbsent: true,
  },
  {
    of: 'EmailMessage',
    objectApiName: 'EmailMessageRelation',
    by: 'EmailMessageId',
    at: ['RelationId'],
    people: PEOPLE_OBJECTS,
    mayBeAbsent: true,
  },
];

/** The kinds of user the platform makes for itself, or for a site: none is someone. */
const NO_ONE_USER_TYPES: ReadonlySet<string> = new Set([
  'AutomatedProcess',
  'CloudIntegrationUser',
  'Guest',
]);

/**
 * The words a user no one is goes by, in lower case: what they are for, the
 * product they serve. A name every word of which is one of them is nobody's —
 * "Integration User", "System Administrator", "Chatter Expert" —; one word
 * that is not, "Grace Support", and it may be someone's.
 */
const NO_ONE_WORDS: ReadonlySet<string> = new Set(
  (
    'admin administrator administrateur administrador amministratore administratie analytics api ' +
    'app automated automation b2bma backup batch bot chatter clean cloud crm data default demo ' +
    'dev developer einstein etl expert external guest insights integration intégration job jobs ' +
    'license marketing migration partner platform portal process profile queue release robot ' +
    'sales salesforce sandbox security service services sfdc site support sync system système ' +
    'team test tester user users utilisateur benutzer usuario usuário utente web'
  ).split(' '),
);

/** Whether a user's first and last names say what they are for, and nobody. */
export function isNoOne(first: unknown, last: unknown): boolean {
  const words = `${typeof first === 'string' ? first : ''} ${typeof last === 'string' ? last : ''}`
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '');
  return words.length > 0 && words.every((word) => /^\d+$/.test(word) || NO_ONE_WORDS.has(word));
}

/** The fields the name of an object's people is read from. */
export interface PersonFields<F extends PointingField = PointingField> {
  objectApiName: string;
  /** Their first name, their last name, and the other first names they go by. */
  selected: string[];
  /** Their middle name, which only helps find the others. */
  unselected: string[];
  /** The object's fields, as described. */
  described: readonly F[];
  /** The user does not see their first or their last name. */
  hidden?: true;
  /**
   * The fields an object an admin added names its people by: its rows are
   * given with those, and with the name they say under `FirstName` and
   * `LastName`.
   */
  own?: FieldsOfAPerson;
}

/** How the companies the records point at are read, beside their people. */
export interface CompaniesRead<F extends PointingField = PointingField> {
  /** Take the accounts read that are no one, each by its `Id` and its `Name`. */
  take: (rows: readonly Row[], described: readonly F[]) => void;
  /** How many more companies are taken. */
  room: () => number;
  /** Told that companies the records point at were left unread, the bound met. */
  leftOut: () => void;
  /**
   * Take the records others lead to a company and to people through, of those
   * the run did not hold, each by its `Id` and its lookups at them, once those
   * they name are taken. Absent, none is read.
   */
  tie?: (rows: readonly Row[]) => void;
  /** Whether the companies of those records are read elsewhere: they are read for the people alone. */
  directOnly?: boolean;
}

/** How the people are read, and who is told of them. */
export interface PeopleRead<F extends PointingField = PointingField> {
  /** The fields of an object, in the org the records come from. */
  describe: (objectApiName: string) => Promise<readonly F[]>;
  /**
   * The rows a statement answers.
   *
   * @param onCut - Told that the org holds more of them than were given.
   * @param objectApiName - The object they are records of, of those read for a name.
   */
  query: (soql: string, onCut: () => void, objectApiName?: string) => Promise<readonly Row[]>;
  /**
   * The fewest rows of an answer that may be cut there without the query
   * telling it from one that ends there: one more page is read past it.
   */
  cutAt?: number;
  /** How many rows a statement counts; undefined when no count answers. */
  count?: (soql: string) => Promise<number | undefined>;
  /** Whether the users are looked for: not by a run that keeps the owners by their name. */
  users: boolean;
  /**
   * Whether the run holds itself every record of the object that is tied to
   * those it copies: whom a relation ties is then read by its own lookups.
   */
  held?: (objectApiName: string) => boolean;
  /** Told, before a request goes, the object it is about: one that throws stops the run. */
  before?: (objectApiName: string) => void;
  /** Take the names of people read. */
  take: (person: PersonFields<F>, rows: readonly Row[]) => void;
  /** How the companies are read. Absent, no account is read for the one it is. */
  companies?: CompaniesRead<F>;
  /** How many more people are taken. */
  room: () => number;
  /** Told that people of an object, or whom its records tie, were left unread, the bound met. */
  leftOut: (objectApiName: string) => void;
  /**
   * Told an object the org refused, or people of it whose name it did not
   * give, how many more of them, and why; none of an object that leads to
   * others, of which how many is not known.
   */
  refused: (objectApiName: string, err: unknown, people: number) => void;
  /** Whether the run was cancelled. */
  stopped: () => boolean;
}

/** Rows read a page at a time, for the people they are or name. */
interface PagesOfPeople {
  objectApiName: string;
  columns: readonly string[];
  take: (page: readonly Row[]) => void;
  /** Whether no more of them are held. */
  full?: () => boolean;
}

/** The first or the last name of an object's people is hidden from the user, as a refusal says it. */
const HIDDEN = Object.assign(new Error('The user does not see the first or the last name.'), {
  errorCode: NAME_HIDDEN,
});

/** Whether an org answered that it has no such object, or shows none to the user. */
function hasNoSuchObject(err: unknown): boolean {
  const code = (err as { errorCode?: unknown } | null)?.errorCode;
  return code === 'INVALID_TYPE' || code === 'NOT_FOUND';
}

/** The accounts the records of an object name. */
const accountsNamedBy = (rows: readonly Row[], fields: readonly PointingField[]): unknown[] =>
  lookupsAtAccounts(fields).flatMap((lookup) => rows.map((row) => row[lookup]));

/** The lookups of an object's records at people, by name. */
export function lookupsAtPeople<F extends PointingField>(
  fields: readonly F[],
  users: boolean,
): F[] {
  return fields.filter(
    (field) => field.queryable !== false && peopleNamedBy(field, users).length > 0,
  );
}

/**
 * The people an object's records may point at, by the objects they are
 * records of: by its lookups, and by the relations that tie them to it.
 *
 * @param held - Whether the run holds a relation's records itself.
 */
export function peopleReachedFrom(
  objectApiName: string,
  fields: readonly PointingField[],
  { users, held }: Pick<PeopleRead, 'users' | 'held'>,
): Set<string> {
  const reached = new Set<string>();
  for (const field of lookupsAtPeople(fields, users)) {
    for (const name of peopleNamedBy(field, users)) reached.add(name);
  }
  for (const relation of RELATIONS) {
    if (relation.of !== objectApiName || held?.(relation.objectApiName) === true) continue;
    for (const name of relation.people) reached.add(name);
  }
  if (!users) reached.delete(USER);
  return reached;
}

/** The object an id's record is of, where its records are people, or may be. */
export function peopleObjectOf(id: string): string | undefined {
  return PEOPLE_BY_PREFIX.get(id.slice(0, 3));
}

/** What the records of an object tie people to: whose they are, by which lookup, and the people, its own records for none. */
export function tiesOf(objectApiName: string): ReadonlyArray<Pick<Relation, 'of' | 'by' | 'at'>> {
  return RELATIONS.filter((relation) => relation.objectApiName === objectApiName);
}

/** The relations that tie people to the records of an object, each with the objects they are records of. */
export function relationsOf(objectApiName: string): ReadonlyArray<Pick<Relation, 'people'>> {
  return RELATIONS.filter(({ of }) => of === objectApiName);
}

/** The relations that tie people to the records of an object, read for those not known already. */
function relationsRead(
  objectApiName: string,
  { users, held }: Pick<PeopleRead, 'users' | 'held'>,
  known: ReadonlySet<string>,
): Relation[] {
  return RELATIONS.filter(
    (relation) =>
      relation.of === objectApiName &&
      held?.(relation.objectApiName) !== true &&
      relation.people.some((name) => !known.has(name) && (users || name !== USER)),
  );
}

/**
 * The objects {@link requestsForThePeopleOf} asks a count of: whose people the
 * records of an object may point at, and whose rows tie people to them.
 */
export function countedForThePeopleOf(
  objectApiName: string,
  fields: readonly PointingField[],
  read: Pick<PeopleRead, 'users' | 'held'>,
  known: ReadonlySet<string> = new Set(),
  through: ReadonlyMap<string, number> = new Map(),
): { people: string[]; relations: string[] } {
  const reached = new Set([...peopleReachedFrom(objectApiName, fields, read), ...through.keys()]);
  return {
    people: [...reached].filter((name) => !known.has(name)),
    relations: relationsRead(objectApiName, read, known).map((relation) => relation.objectApiName),
  };
}

/** The most lists of ids `ids` make, shared out over no more than `reads` reads. */
function listsOver(ids: number, reads: number): number {
  const read = Math.min(ids, reads);
  return read + Math.floor((ids - read) / RECORDS_PER_CALL);
}

/**
 * The most requests that read whom `rows` records of an object point at: its
 * relations', of as many records as a request takes, and of as many pages more
 * as the rows that tie people to them fill, a campaign of thousands of members
 * among them; then the people of each object they reach, one for each lookup
 * of a record and each row of a relation, none twice.
 *
 * @param known - The objects every one of whose people is known already.
 * @param counted - How many records an object holds, of the people and of the
 *   relations ({@link countedForThePeopleOf}), where that was asked: a hundred
 *   thousand cases of ten owners ask for ten. Of a relation no count answered
 *   for, whom it ties past one page a request, and one a record where no
 *   lookup leads to them, is not in the requests: they are no maximum then.
 * @param perRead - The records of the object read together, whose people are asked for together.
 * @param through - How many people of each object the records it points at
 *   name for each of its own, of those read for it ({@link ReadBetween}).
 */
export function requestsForThePeopleOf(
  objectApiName: string,
  fields: readonly PointingField[],
  rows: number,
  read: Pick<PeopleRead, 'users' | 'held' | 'cutAt'>,
  known: ReadonlySet<string> = new Set(),
  counted: ReadonlyMap<string, number> = new Map(),
  perRead: number = RECORDS_PER_CALL,
  through: ReadonlyMap<string, number> = new Map(),
): number {
  if (rows <= 0) return 0;
  const per = Math.max(1, perRead);
  const reads = Math.ceil(rows / per);
  /** The lists of two hundred that so many ids a record make. */
  const listsOf = (each: number): number =>
    Math.floor(rows / per) * Math.ceil((per * each) / RECORDS_PER_CALL) +
    Math.ceil(((rows % per) * each) / RECORDS_PER_CALL);
  const lists = listsOf(1);
  const relations = relationsRead(objectApiName, read, known);
  let requests = 0;
  for (const relation of relations) {
    const ties = counted.get(relation.objectApiName) ?? 0;
    requests += lists + Math.floor(ties / PEOPLE_PER_PAGE);
    if (read.cutAt) requests += Math.min(lists, Math.floor(ties / read.cutAt));
  }
  const lookups = lookupsAtPeople(fields, read.users);
  for (const name of countedForThePeopleOf(objectApiName, fields, read, known, through).people) {
    const its = lookups.filter((lookup) => peopleNamedBy(lookup).includes(name)).length;
    const named = listsOf(its + (through.get(name) ?? 0));
    const by = relations.filter(({ at, people }) => at.length > 0 && people.includes(name));
    const ties = by.map((relation) => counted.get(relation.objectApiName));
    const tied = ties.reduce<number>((sum, each) => sum + (each ?? 0), 0);
    let asked = named + listsOver(tied, reads);
    if (ties.includes(undefined)) asked = Math.max(asked, lists);
    const held = counted.get(name);
    // One list more may begin before as many are asked for as a run takes.
    const most = Math.min(held ?? Infinity, RUN_NAMES_MOST + RECORDS_PER_CALL);
    requests += Math.min(asked, listsOver(most, reads));
  }
  return requests;
}

/**
 * The objects whose records lead others to a company and to people and are
 * read for them: how many lookups at accounts each has, and at the people of
 * each object, and how many records the org holds of it, where that was asked.
 */
export type ReadBetween = ReadonlyMap<
  string,
  { accounts: number; people?: ReadonlyMap<string, number>; records?: number }
>;

/** The lookups read of a record others lead to a company and to people through, by its object: of someone, their account alone. */
export function lookupsBetween(
  objectApiName: string,
  fields: readonly PointingField[],
  { users, companies = true }: { users: boolean; companies?: boolean },
): string[] {
  const isSomeone = PEOPLE_OBJECTS.includes(objectApiName) && objectApiName !== ACCOUNT;
  const people = isSomeone ? [] : lookupsAtPeople(fields, users);
  return [
    ...new Set([
      ...(companies ? lookupsAtAccounts(fields) : []),
      ...people.map(({ name }) => name),
    ]),
  ];
}

/** How many of those lookups are at accounts, and how many at the people of each object. */
export function namedBetween(
  objectApiName: string,
  fields: readonly PointingField[],
  read: { users: boolean; companies?: boolean },
): { accounts: number; people: ReadonlyMap<string, number> } {
  const lookups = new Set(lookupsBetween(objectApiName, fields, read));
  const people = new Map<string, number>();
  for (const field of lookupsAtPeople(fields, read.users)) {
    if (!lookups.has(field.name)) continue;
    for (const to of peopleNamedBy(field)) people.set(to, (people.get(to) ?? 0) + 1);
  }
  return { accounts: read.companies === false ? 0 : lookupsAtAccounts(fields).length, people };
}

/** How many people of each object the records an object points at name for each of its own, the most of any they may be. */
export function peopleThrough(
  fields: readonly PointingField[],
  between: ReadBetween,
): Map<string, number> {
  const through = new Map<string, number>();
  for (const { objects } of lookupsThrough(fields)) {
    const named = objects.flatMap((to) => [...(between.get(to)?.people?.keys() ?? [])]);
    for (const people of new Set(named)) {
      const most = Math.max(0, ...objects.map((to) => between.get(to)?.people?.get(people) ?? 0));
      if (most > 0) through.set(people, (through.get(people) ?? 0) + most);
    }
  }
  return through;
}

/**
 * The most requests that read the companies `rows` records of an object point
 * at: two hundred a request, none twice; and those of the records they point
 * at, where they have none of their own, with those records.
 *
 * @param accounts - How many accounts the org holds, where that was asked.
 * @param perRead - The records of the object read together, whose companies
 *   are asked for together.
 * @param between - Those records' objects, of those the run does not hold.
 * @param direct - Whether the accounts they point at themselves are counted.
 */
export function requestsForTheCompaniesOf(
  fields: readonly PointingField[],
  rows: number,
  accounts: number | undefined,
  perRead: number = RECORDS_PER_CALL,
  between: ReadBetween = new Map(),
  direct = true,
): number {
  const lookups = lookupsThrough(fields).map(({ objects }) => objects);
  if (rows <= 0 || lookups.length === 0) return 0;
  const per = Math.max(1, perRead);
  const reads = Math.ceil(rows / per);
  const listsOf = (each: number): number =>
    Math.floor(rows / per) * Math.ceil((per * each) / RECORDS_PER_CALL) +
    Math.ceil(((rows % per) * each) / RECORDS_PER_CALL);
  // One record a lookup, on as many accounts as its object has lookups at them.
  const each = lookups.reduce(
    (sum, objects) =>
      sum +
      Math.max(
        direct && objects.includes(ACCOUNT) ? 1 : 0,
        ...objects.map((name) => between.get(name)?.accounts ?? 0),
      ),
    0,
  );
  const most = Math.min(accounts ?? Infinity, RUN_NAMES_MOST + RECORDS_PER_CALL);
  let shared = 0;
  const byObject = new Map<string, number>();
  for (const objects of lookups) {
    const read = objects.filter((name) => between.has(name));
    if (read.length === 0) continue;
    for (const name of read) byObject.set(name, (byObject.get(name) ?? 0) + 1);
    // What one lookup names is shared out over the objects it may name.
    shared +=
      Math.floor(rows / per) * listsOver(per, read.length) + listsOver(rows % per, read.length);
  }
  let apart = 0;
  for (const [name, by] of byObject) {
    const held = between.get(name)?.records ?? Infinity;
    apart += Math.min(listsOf(by), listsOver(held, reads));
  }
  return Math.min(listsOf(each), listsOver(most, reads)) + Math.min(shared, apart);
}

/**
 * How many records the org holds of each of `objects`, of those a count
 * answers for: people, all the accounts of an org some of whose are, or rows
 * that tie people to others, none in an org that has no such object.
 */
export async function countsOfPeople(
  objects: Iterable<string>,
  { count, stopped }: Pick<PeopleRead, 'count' | 'stopped'>,
): Promise<Map<string, number>> {
  const counted = new Map<string, number>();
  if (!count) return counted;
  for (const objectApiName of objects) {
    // Which of the accounts a record names is someone, their own read says.
    const soql =
      `SELECT COUNT() FROM ${assertSoqlIdentifier(objectApiName)}` +
      (objectApiName === ACCOUNT ? ' WHERE IsPersonAccount = true OR IsPersonAccount = false' : '');
    const records = await askedAgain(() => count(soql), stopped).catch((err: unknown) => {
      // An org without person accounts has no such field, and no one among its accounts.
      const none =
        objectApiName === ACCOUNT &&
        (err as { errorCode?: unknown } | null)?.errorCode === NAME_HIDDEN;
      const absent = RELATIONS.some(
        (relation) => relation.objectApiName === objectApiName && relation.mayBeAbsent,
      );
      return none || (absent && hasNoSuchObject(err)) ? 0 : undefined;
    });
    if (records !== undefined) counted.set(objectApiName, records);
  }
  return counted;
}

/** The objects an admin added that each lookup names, where their records may be people: by its field, of every object that has one so called. */
export function othersNamedBy(fields: readonly PointingField[]): Map<string, string[]> {
  const others = new Map<string, string[]>();
  for (const field of fields) {
    const named = peopleNamedBy(field).filter((name) => !PEOPLE_OBJECTS.includes(name));
    if (named.length === 0) continue;
    others.set(field.name, [...new Set([...(others.get(field.name) ?? []), ...named])]);
  }
  return others;
}

/** The people some records name, those to read, by the first fifteen characters of their ids. */
export class Wanted {
  /** Those of an object of the platform, which their ids tell. */
  readonly byObject = new Map<string, Map<string, string>>();

  /** Those of an object an admin added, each with the ones its lookup names. */
  readonly oneOf = new Map<string, { id: string; objects: readonly string[] }>();

  add(objectApiName: string, key: string, id: string): void {
    const ids = this.byObject.get(objectApiName);
    if (ids) ids.set(key, id);
    else this.byObject.set(objectApiName, new Map([[key, id]]));
  }

  addOneOf(objects: readonly string[], key: string, id: string): void {
    const held = this.oneOf.get(key);
    // Named by two lookups: the one that names the fewest objects says most.
    if (held && held.objects.length <= objects.length) return;
    this.oneOf.set(key, { id, objects });
  }

  /** The objects of those, one a lookup names alone before the others: what it reads tells whose the next ids are. */
  get objects(): string[] {
    const lists = [...this.oneOf.values()].map(({ objects }) => objects);
    return [...new Set(lists.sort((a, b) => a.length - b.length).flat())];
  }

  get size(): number {
    let size = this.oneOf.size;
    for (const ids of this.byObject.values()) size += ids.size;
    return size;
  }
}

/** The people of one run: see the module's comment. */
export class PeoplePointedAt<F extends PointingField = PointingField> {
  /** The records whose names were asked for, or are those of the run. */
  private readonly known = new Set<string>();

  /** The objects nobody of whom is to look for: none of whose records is someone, or whose names the run writes as read. */
  private readonly whole = new Set<string>();

  /** The objects every record of which the org shows had its names taken: one it does not show is told all the same. */
  private readonly tables = new Set<string>();

  /** The records whose relations were read, as many as are kept. */
  private readonly tied = new Set<string>();

  /** The objects the org refused, with why. */
  private readonly refusals = new Map<string, unknown>();

  /** The people whose names the org did not give, and the records whose relations it refused. */
  private readonly notGiven = new Set<string>();

  /** How the people of each object are read, once asked; undefined where none of its records is one. */
  private readonly objects = new Map<string, PersonFields<F> | undefined>();

  /** The objects an admin added that lookups named, whose records may be people. */
  private readonly met = new Set<string>();

  /** The object of the ids that begin so, for those an admin added, once a record of it was read. */
  private readonly prefixes = new Map<string, string>();

  /** How many people were asked for. */
  private asked = 0;

  /** The accounts whose company was asked for, or is the run's own to take. */
  private readonly companiesKnown = new Set<string>();

  /** The accounts whose company the org did not give. */
  private readonly companiesMissing = new Set<string>();

  /** Whether no company is to ask for: the run took them all, or as many as it takes. */
  private companiesOver = false;

  /** Whether no company is looked for. */
  private withoutCompanies = false;

  /** The records whose accounts the run holds itself, as many as are kept. */
  private readonly passed = new Set<string>();

  /** The accounts of the records others point at, that the run does not hold. */
  private readonly between: AccountsOfRecords;

  /** The objects of those the org refused, with why. */
  private readonly betweenRefused = new Map<string, unknown>();

  /** Those whose account, or whose company, the org did not give. */
  private readonly betweenMissing = new Set<string>();

  /** The fields of the accounts, once described. */
  private accountFields: readonly F[] = [];

  /** Whether it took the name of someone no record of the run was read to point at. */
  beyond = false;

  /** @param most - The most people it asks for. */
  constructor(
    private readonly org: PeopleRead<F>,
    private readonly most: number = RUN_NAMES_MOST,
  ) {
    this.between = new AccountsOfRecords(
      {
        describe: (objectApiName) =>
          this.askedBetween(objectApiName, async () => ({
            fields: await askedAgain(() => org.describe(objectApiName), org.stopped),
          })),
        rows: (objectApiName, ids, statement) => this.rowsBetween(objectApiName, ids, statement),
        held: (objectApiName, key) =>
          this.passed.has(key) ||
          (this.passed.size >= this.most && org.held?.(objectApiName) === true),
      },
      {
        // Someone a record points at leads to their company alone.
        leads: (fields) =>
          this.noneThrough
            ? lookupsThrough(fields).map(({ field, objects }) => ({
                field,
                objects: objects.filter((name) => !PEOPLE_OBJECTS.includes(name)),
              }))
            : lookupsThrough(fields),
        lookups: (objectApiName, fields) =>
          lookupsBetween(objectApiName, fields, {
            users: org.users,
            companies: !this.noneThrough,
          }),
      },
    );
  }

  /** Note the records the run holds of an object: their names are its own to take. */
  hold(objectApiName: string, rows: readonly Row[]): void {
    if (!holdsPeopleOrMay(objectApiName)) return;
    for (const { Id } of rows) if (typeof Id === 'string') this.known.add(idKey(Id));
    if (objectApiName === ACCOUNT) this.holdCompanies(rows);
  }

  /** Note accounts whose company the run takes itself, or that were asked for. */
  holdCompanies(rows: readonly Row[]): void {
    if (!this.org.companies) return;
    for (const { Id } of rows) if (typeof Id === 'string') this.companiesKnown.add(idKey(Id));
  }

  /** Note an object nobody of whom is to look for. */
  holdWhole(objectApiName: string): void {
    this.whole.add(objectApiName);
  }

  /** Note an object whose every record the org shows was held ({@link hold}). */
  holdTable(objectApiName: string): void {
    this.tables.add(objectApiName);
    if (objectApiName === ACCOUNT) this.companiesOver = true;
  }

  /** Note that the run took every company the org shows. */
  holdEveryCompany(): void {
    this.companiesOver = true;
  }

  /** Note that no company is to look for: a run that writes the accounts' names as read. */
  lookForNoCompany(): void {
    this.companiesOver = true;
    this.withoutCompanies = true;
  }

  /** Whether the records that lead others to a company and to people are read, those the run does not hold. */
  get looksBetween(): boolean {
    return this.org.companies?.tie !== undefined;
  }

  /** Whether the companies of the records others are on are left out. */
  private get noneThrough(): boolean {
    return this.withoutCompanies || this.org.companies?.directOnly === true;
  }

  /** Whether companies the records point at may still be asked for. */
  get companiesStillAsked(): boolean {
    return this.org.companies !== undefined && !this.companiesOver && !this.refusals.has(ACCOUNT);
  }

  /** Note the objects an admin added that the lookups of an object name, for {@link stillAsked} to tell. */
  meet(fields: readonly PointingField[]): void {
    for (const field of lookupsAtPeople(fields, true)) {
      for (const name of peopleNamedBy(field))
        if (!PEOPLE_OBJECTS.includes(name)) this.met.add(name);
    }
  }

  /** The objects every one of whose people is known. */
  get knownWhole(): ReadonlySet<string> {
    return new Set([...this.whole, ...this.tables]);
  }

  /**
   * The objects some of whose people may not be known yet: not those of an
   * object read whole, refused, or none of whose records is one.
   */
  get stillAsked(): ReadonlySet<string> {
    return new Set(
      [...PEOPLE_OBJECTS, ...this.met].filter(
        (name) =>
          (name !== USER || this.org.users) &&
          !this.isOver(name) &&
          !(this.objects.has(name) && this.objects.get(name) === undefined),
      ),
    );
  }

  /** Note an object the org refused already, and the run has told. */
  gaveUp(objectApiName: string, err: unknown): void {
    this.refusals.set(objectApiName, err);
  }

  /**
   * Read who the records of an object point at, those not known yet, and
   * their companies: those they point at, and those of the case or the
   * opportunity they are on, with the people it points at. The run holds the
   * companies of the records themselves, with their lookups.
   *
   * @param fields - The object's fields, in the org the records come from.
   * @param rows - The records, as that org holds them.
   */
  async readFor(
    objectApiName: string,
    fields: readonly PointingField[],
    rows: readonly Row[],
  ): Promise<void> {
    if (rows.length === 0 || this.org.stopped()) return;
    const wanted = new Wanted();
    this.collect(rows, lookupsAtPeople(fields, this.org.users), wanted);
    for (const relation of RELATIONS) {
      if (relation.of === objectApiName) await this.throughARelation(relation, rows, wanted);
    }
    this.remember(objectApiName, rows);
    await this.readWanted(wanted);
    this.pass(fields, rows);
    const { between, by } = await this.readBetween(fields, rows);
    const further = new Wanted();
    this.collect(between, by, further);
    await this.readWanted(further);
    const accounts = this.noneThrough ? [] : between.flatMap((row) => Object.values(row));
    await this.readCompanies([...accountsNamedBy(rows, fields), ...accounts]);
    if (between.length === 0) return;
    for (const row of between) {
      const own = idKey(String(row['Id']));
      const ids = Object.values(row).filter(mayBeAnId).map(idKey);
      if (ids.some((id) => this.companiesMissing.has(id))) this.betweenMissing.add(own);
      if (ids.some((id) => this.notGiven.has(id))) this.notGiven.add(own);
    }
    this.org.companies?.tie?.(between);
  }

  /**
   * Note records the run holds with their accounts, or reads all at once:
   * whose they are is not to read for those that point at them.
   */
  pass(fields: readonly PointingField[], rows: readonly Row[]): void {
    if (!this.looksBetween) return;
    const atAccounts = lookupsAtAccounts(fields);
    const lookups =
      atAccounts.length > 0
        ? atAccounts
        : lookupsAtPeople(fields, this.org.users).map(({ name }) => name);
    // The account every org has, where the object has it: a user may have left out another.
    const says = lookups.includes('AccountId') ? ['AccountId'] : lookups;
    for (const row of rows) {
      if (this.passed.size >= this.most) return;
      const { Id } = row;
      if (typeof Id === 'string' && says.some((name) => name in row)) this.passed.add(idKey(Id));
    }
  }

  /**
   * Note records the run holds, of those alone it knows whom and which
   * company they are about: one with no text was read for nobody, and a text
   * on it says them all the same.
   */
  passKnown(fields: readonly PointingField[], rows: readonly Row[]): void {
    const lookups = [
      ...new Set([
        ...lookupsAtPeople(fields, this.org.users).map(({ name }) => name),
        ...lookupsAtAccounts(fields),
      ]),
    ];
    const others = othersNamedBy(fields);
    const isKnown = (lookup: string, id: unknown): boolean => {
      if (!mayBeAnId(id)) return true;
      const people = peopleObjectOf(id);
      const key = idKey(id);
      if (people === undefined) {
        const objects = others.get(lookup) ?? [];
        return this.known.has(key) || objects.every((name) => this.isOver(name));
      }
      if (people === USER && !this.org.users) return true;
      if (people === ACCOUNT && !this.companiesOver && !this.companiesKnown.has(key)) return false;
      return this.isOver(people) || this.known.has(key);
    };
    this.pass(
      fields,
      rows.filter((row) => lookups.every((name) => isKnown(name, row[name]))),
    );
  }

  /** The records `rows` lead to an account or to people through that the run does not hold, each with them. */
  private async readBetween(
    fields: readonly PointingField[],
    rows: readonly Row[],
  ): Promise<{ between: readonly Row[]; by: readonly PointingField[] }> {
    if (!this.looksBetween || this.org.stopped()) return { between: [], by: [] };
    const { read, by, unseen } = await this.between.readFor(fields, rows);
    if (this.org.stopped()) return { between: read, by };
    for (const { objectApiName, ids, lookupShown } of unseen) {
      // Of which company they are is nothing to a run that looks for none.
      const isDescribed = !lookupShown && !this.betweenRefused.has(objectApiName);
      if (this.noneThrough && isDescribed) continue;
      for (const id of ids) this.betweenMissing.add(idKey(id));
      const why = lookupShown ? RECORD_NOT_VISIBLE : LOOKUP_NOT_VISIBLE;
      this.org.refused(objectApiName, this.betweenRefused.get(objectApiName) ?? why, 0);
    }
    return { between: read, by };
  }

  /** What a read of an object between answers; undefined once the org refused one. */
  private async askedBetween<T>(
    objectApiName: string,
    read: () => Promise<T>,
  ): Promise<T | undefined> {
    if (this.betweenRefused.has(objectApiName)) return undefined;
    // Refused for the names it holds: its records are not asked for either.
    const refusal = this.refusals.get(objectApiName);
    if (refusal !== undefined) {
      this.betweenRefused.set(objectApiName, refusal);
      return undefined;
    }
    try {
      return await read();
    } catch (err: unknown) {
      this.betweenRefused.set(objectApiName, err);
      return undefined;
    }
  }

  private async rowsBetween(
    objectApiName: string,
    ids: readonly string[],
    statement: (listed: string) => string,
  ): Promise<readonly Row[]> {
    const rows: Row[] = [];
    for (const listed of idLists(ids)) {
      if (this.org.stopped()) return rows;
      this.org.before?.(objectApiName);
      const read = await this.askedBetween(objectApiName, () =>
        askedAgain(() => this.org.query(statement(listed), () => undefined), this.org.stopped),
      );
      if (!read) return rows;
      rows.push(...read);
    }
    return rows;
  }

  /**
   * Read the people and the companies the lookups of records name, those not
   * known yet, for the texts of those that point at them: {@link readFor}
   * does for the records with a text. Of someone, their company alone: whom
   * they point at, their manager, is nobody the texts about them are about.
   *
   * @param fields - The object's fields, in the org the records come from.
   * @param rows - The records, as that org holds them.
   */
  async readNamedBy(
    objectApiName: string,
    fields: readonly PointingField[],
    rows: readonly Row[],
  ): Promise<void> {
    const wanted = new Wanted();
    const isSomeone = PEOPLE_OBJECTS.includes(objectApiName) && objectApiName !== ACCOUNT;
    if (!isSomeone) this.collect(rows, lookupsAtPeople(fields, this.org.users), wanted);
    await this.readWanted(wanted);
    await this.readCompanies(accountsNamedBy(rows, fields));
  }

  /** Read the companies accounts are, those not known yet. */
  private async readCompanies(accounts: readonly unknown[]): Promise<void> {
    const { companies } = this.org;
    if (!companies || this.companiesOver) return;
    const wanted = new Map<string, string>();
    for (const id of accounts) {
      if (!isRecordId(id) || peopleObjectOf(id) !== ACCOUNT) continue;
      if (!this.companiesKnown.has(idKey(id))) wanted.set(idKey(id), id);
    }
    const ids = [...wanted.values()];
    if (ids.length === 0 || this.org.stopped()) return;
    // Which of them are people, in an org that has some: their name is no company's.
    const person = await this.open(ACCOUNT);
    const columns = ['Id', 'Name', ...(person ? ['IsPersonAccount'] : [])].join(', ');
    for (let at = 0; at < ids.length; at += RECORDS_PER_CALL) {
      if (this.org.stopped()) return;
      if (companies.room() <= 0) {
        this.companiesOver = true;
        companies.leftOut();
        return;
      }
      const asked = ids.slice(at, at + RECORDS_PER_CALL);
      const refusal = this.refusals.get(ACCOUNT);
      if (refusal !== undefined) {
        this.companiesNotGiven(ids.slice(at), refusal);
        return;
      }
      this.org.before?.(ACCOUNT);
      let read: readonly Row[];
      try {
        const soql = `SELECT ${columns} FROM ${ACCOUNT} WHERE Id IN (${idLists(asked)[0]})`;
        read = await askedAgain(
          () => this.org.query(soql, () => undefined, ACCOUNT),
          this.org.stopped,
        );
      } catch (err: unknown) {
        this.refusals.set(ACCOUNT, err);
        this.companiesNotGiven(ids.slice(at), err);
        return;
      }
      this.holdCompanies(asked.map((Id) => ({ Id })));
      const given = new Set(read.map(({ Id }) => idKey(String(Id))));
      this.takeCompanies(read);
      this.companiesNotGiven(
        asked.filter((id) => !given.has(idKey(id))),
        RECORD_NOT_VISIBLE,
      );
    }
  }

  /** Take the companies among accounts read. */
  private takeCompanies(accounts: readonly Row[]): void {
    const companies = accounts.filter((row) => row['IsPersonAccount'] !== true);
    if (companies.length > 0) this.org.companies?.take(companies, this.accountFields);
  }

  /** Tell the accounts whose company the org did not give, each once, but those told as people already. */
  private companiesNotGiven(ids: readonly string[], err: unknown): void {
    this.holdCompanies(ids.map((Id) => ({ Id })));
    for (const id of ids) this.companiesMissing.add(idKey(id));
    const untold = ids.filter((id) => !this.notGiven.has(idKey(id)));
    if (untold.length === 0) return;
    this.missing(untold);
    this.org.refused(ACCOUNT, err, untold.length);
  }

  /** Whose relations were read, no more of them than people are asked for. */
  private remember(objectApiName: string, rows: readonly Row[]): void {
    if (!RELATIONS.some(({ of }) => of === objectApiName)) return;
    for (const { Id } of rows) {
      if (this.tied.size >= this.most) return;
      if (typeof Id === 'string') this.tied.add(idKey(Id));
    }
  }

  /** The people `rows` name by `lookups`, by the object each is a record of. */
  private collect(rows: readonly Row[], lookups: readonly PointingField[], wanted: Wanted): void {
    const others = othersNamedBy(lookups);
    for (const row of rows) {
      for (const { name: lookup } of lookups) {
        const id = row[lookup];
        if (!mayBeAnId(id)) continue;
        const key = idKey(id);
        if (this.known.has(key)) continue;
        const people = PEOPLE_BY_PREFIX.get(id.slice(0, 3));
        if (people === undefined) {
          const objects = others.get(lookup)?.filter((name) => !this.whole.has(name)) ?? [];
          if (objects.length > 0) wanted.addOneOf(objects, key, id);
          continue;
        }
        if (this.whole.has(people)) continue;
        if (people === USER && !this.org.users) continue;
        // Which of the accounts not taken is a person, or is none, a read of each would say.
        if (people === ACCOUNT && this.tables.has(people)) continue;
        wanted.add(people, key, id);
      }
    }
  }

  /** Read the people collected, an object at a time. */
  private async readWanted(wanted: Wanted): Promise<void> {
    for (const [people, ids] of wanted.byObject) await this.readByIds(people, [...ids.values()]);
    // Of a lookup that names one object, its records; of any other, those of
    // each it may name, until one gives them: an id does not say its object.
    for (const objectApiName of wanted.objects) {
      const ids = [...wanted.oneOf.values()].flatMap(({ id, objects }) => {
        const object = this.prefixes.get(id.slice(0, 3));
        const may =
          object === undefined ? objects.includes(objectApiName) : object === objectApiName;
        return may ? [{ id, isSure: objects.length === 1 }] : [];
      });
      await this.readByIds(
        objectApiName,
        ids.map(({ id }) => id),
        new Set(ids.flatMap(({ id, isSure }) => (isSure ? [] : [idKey(id)]))),
      );
    }
    for (const key of wanted.oneOf.keys()) this.known.add(key);
  }

  private async throughARelation(
    relation: Relation,
    rows: readonly Row[],
    wanted: Wanted,
  ): Promise<void> {
    const { objectApiName, by, at, people, mayBeAbsent } = relation;
    if (this.org.held?.(objectApiName) === true) return;
    const parents = rows.flatMap(({ Id }) =>
      isRecordId(Id) && !this.tied.has(idKey(Id)) ? [Id] : [],
    );
    if (parents.length === 0) return;
    // Refused for others already, the relation or the people it leads to:
    // whom these records are tied to is not known either.
    for (const name of new Set([objectApiName, ...people])) {
      const err = this.refusals.get(name);
      if (err === undefined || (name === objectApiName && mayBeAbsent && hasNoSuchObject(err))) {
        continue;
      }
      if (name === USER && !this.org.users) continue;
      this.org.refused(name, err, 0);
      this.missing(parents);
    }
    if (this.refusals.has(objectApiName)) return;
    const sought = people.filter((name) => (this.org.users || name !== USER) && !this.isOver(name));
    if (sought.length === 0) return;
    const theyAre = at.length === 0;
    const person = theyAre ? await this.open(objectApiName) : undefined;
    if (theyAre && !person) {
      // Whether the records have some is not known either.
      this.org.refused(objectApiName, this.refusals.get(objectApiName), 0);
      this.missing(parents);
      return;
    }
    // Of people whose names the user does not see, how many they are.
    const columns = person ? (person.hidden ? ['Id'] : columnsOf(person)) : ['Id', ...at];
    const read: PagesOfPeople = {
      objectApiName,
      columns,
      take: (page) => {
        if (person && !person.hidden) this.give(person, this.unknownOf(page));
        else {
          const lookups = person ? ['Id'] : at;
          this.collect(
            page,
            lookups.map((name) => ({ name, referenceTo: people })),
            wanted,
          );
        }
      },
      // Someone more than would be taken is held already: the others would be for nothing.
      full: () => wanted.size > Math.min(this.org.room(), this.most - this.asked),
    };
    for (const list of idLists(parents)) {
      const end = await this.inPages(read, [`${by} IN (${list})`]);
      if (end === 'read') continue;
      if (end === 'stopped') return;
      this.refusals.set(objectApiName, end.refused);
      if (mayBeAbsent && hasNoSuchObject(end.refused)) return;
      this.org.refused(objectApiName, end.refused, 0);
      this.missing(parents);
      return;
    }
  }

  /**
   * Read rows a page at a time, in the order of their ids: a page as full as
   * one is, or cut short before its end, is followed by the rows past its last.
   */
  private async inPages(
    { objectApiName, columns, take, full }: PagesOfPeople,
    where: readonly string[],
  ): Promise<'read' | 'stopped' | { refused: unknown }> {
    const from = `SELECT ${columns.join(', ')} FROM ${assertSoqlIdentifier(objectApiName)}`;
    let after: string | undefined;
    for (;;) {
      if (this.org.stopped() || this.isFull(objectApiName, full)) return 'stopped';
      const past = [...where, ...(after ? [`Id > '${after}'`] : [])].join(' AND ');
      const soql = `${from}${past ? ` WHERE ${past}` : ''} ORDER BY Id LIMIT ${PEOPLE_PER_PAGE}`;
      this.org.before?.(objectApiName);
      let cut = false;
      let page: readonly Row[];
      try {
        page = await askedAgain(() => {
          cut = false;
          return this.org.query(
            soql,
            () => {
              cut = true;
            },
            objectApiName,
          );
        }, this.org.stopped);
      } catch (err: unknown) {
        return { refused: err };
      }
      take(page);
      if (!cut && page.length < PEOPLE_PER_PAGE) return 'read';
      const last = page.at(-1)?.['Id'];
      if (!isRecordId(last)) {
        // Cut before its first row: nothing to take the read up from.
        this.org.leftOut(objectApiName);
        return 'stopped';
      }
      after = last;
    }
  }

  private missing(ids: readonly string[]): void {
    for (const id of ids) this.notGiven.add(idKey(id));
  }

  /**
   * Whether a record points at someone whose name the org did not give, or is
   * tied to people it did not tell, once {@link readFor} read who it points at.
   */
  lacks(fields: readonly PointingField[], row: Row): boolean {
    if (this.notGiven.size + this.betweenMissing.size === 0) return false;
    const names = new Set([
      'Id',
      ...lookupsAtPeople(fields, this.org.users).map(({ name }) => name),
      ...lookupsThrough(fields).map(({ field }) => field),
    ]);
    return [...names].some((name) => {
      const id = row[name];
      if (!mayBeAnId(id)) return false;
      return this.notGiven.has(idKey(id)) || this.betweenMissing.has(idKey(id));
    });
  }

  /**
   * Whether a record points at an account whose company the org did not give,
   * or, where it has none, at a record of which it did not say whose it is.
   */
  lacksACompany(fields: readonly PointingField[], row: Row): boolean {
    if (this.withoutCompanies) return false;
    if (this.companiesMissing.size + this.betweenMissing.size === 0) return false;
    return (
      lookupsAtAccounts(fields).some((name) => {
        const id = row[name];
        return mayBeAnId(id) && this.companiesMissing.has(idKey(id));
      }) ||
      lookupsThrough(fields).some(({ field }) => {
        const id = row[field];
        return mayBeAnId(id) && this.betweenMissing.has(idKey(id));
      })
    );
  }

  /** Whether nothing more is to be read of an object's people. */
  private isOver(objectApiName: string): boolean {
    return (
      this.whole.has(objectApiName) ||
      this.tables.has(objectApiName) ||
      this.refusals.has(objectApiName)
    );
  }

  /** Whether no more people are taken: said once met. */
  private isFull(objectApiName: string, full?: () => boolean): boolean {
    if (this.org.room() > 0 && this.asked < this.most && full?.() !== true) return false;
    this.org.leftOut(objectApiName);
    return true;
  }

  /** How the people of an object are read; undefined where none of its records is one, or it refused. */
  private async open(objectApiName: string): Promise<PersonFields<F> | undefined> {
    if (this.objects.has(objectApiName)) return this.objects.get(objectApiName);
    let person: PersonFields<F> | undefined;
    try {
      const described = await askedAgain(() => this.org.describe(objectApiName), this.org.stopped);
      person = personFieldsOf(objectApiName, described);
      if (objectApiName === ACCOUNT) this.accountFields = described;
      if (!person) this.whole.add(objectApiName);
    } catch (err: unknown) {
      this.refusals.set(objectApiName, err);
    }
    this.objects.set(objectApiName, person);
    return person;
  }

  /** @param unsure - Of `wanted`, those that may be records of another object, by their keys: one not given is not told. */
  private async readByIds(
    objectApiName: string,
    wanted: readonly string[],
    unsure: ReadonlySet<string> = new Set(),
  ): Promise<void> {
    const ids = wanted.filter((id) => !this.known.has(idKey(id)));
    if (ids.length === 0) return;
    const person = await this.open(objectApiName);
    const isSure = (id: string): boolean =>
      !unsure.has(idKey(id)) || this.prefixes.get(id.slice(0, 3)) === objectApiName;
    if (!person || this.refusals.has(objectApiName)) {
      this.tellRefused(objectApiName, ids.filter(isSure));
      return;
    }
    // Any contact is someone; of accounts, which ones are is read.
    if (person.hidden && objectApiName !== ACCOUNT) {
      for (const id of ids) this.known.add(idKey(id));
      this.missing(ids);
      this.org.refused(objectApiName, HIDDEN, ids.length);
      return;
    }
    // Of an account that is no one, the company it is, asked for with who the others are.
    const companies = objectApiName === ACCOUNT && this.companiesStillAsked;
    const columns = [...columnsOf(person), ...(companies ? ['Name'] : [])];
    const from = `SELECT ${columns.join(', ')} FROM ${objectApiName}`;
    for (let at = 0; at < ids.length; at += RECORDS_PER_CALL) {
      if (this.org.stopped() || this.isFull(objectApiName)) return;
      const asked = ids.slice(at, at + RECORDS_PER_CALL);
      this.org.before?.(objectApiName);
      let read: readonly Row[];
      try {
        read = await askedAgain(
          // As many as the smallest page an org gives: none is cut.
          () =>
            this.org.query(
              `${from} WHERE Id IN (${idLists(asked)[0]})`,
              () => undefined,
              objectApiName,
            ),
          this.org.stopped,
        );
      } catch (err: unknown) {
        this.refusals.set(objectApiName, err);
        this.tellRefused(objectApiName, ids.slice(at).filter(isSure));
        return;
      }
      const given = new Set(read.flatMap(({ Id }) => (typeof Id === 'string' ? [idKey(Id)] : [])));
      if (person.own) for (const key of given) this.prefixes.set(key.slice(0, 3), objectApiName);
      const missed = asked.filter((id) => !given.has(idKey(id)) && isSure(id));
      this.asked += given.size + missed.length;
      for (const id of asked) if (isSure(id)) this.known.add(idKey(id));
      if (companies) {
        this.holdCompanies(asked.map((Id) => ({ Id })));
        this.takeCompanies(read);
        for (const id of missed) this.companiesMissing.add(idKey(id));
      }
      if (person.hidden) {
        const people = read.filter((row) => row['IsPersonAccount'] === true);
        if (people.length > 0) this.org.refused(objectApiName, HIDDEN, people.length);
        this.missing(people.map(({ Id }) => String(Id)));
      } else this.give(person, read);
      this.missing(missed);
      if (missed.length > 0) this.org.refused(objectApiName, RECORD_NOT_VISIBLE, missed.length);
    }
  }

  /** Tell people of an object the org refused, each once. */
  private tellRefused(objectApiName: string, ids: readonly string[]): void {
    if (!this.refusals.has(objectApiName)) return;
    if (ids.length === 0) return;
    for (const id of ids) this.known.add(idKey(id));
    this.missing(ids);
    // Whether those of an object that is not called a person's are people is not known either.
    const are = PEOPLE_OBJECTS.includes(objectApiName) || isCalledAPerson(objectApiName);
    this.org.refused(objectApiName, this.refusals.get(objectApiName), are ? ids.length : 0);
  }

  /** Those of records read whose names were not asked for yet, nor are the run's own to take. */
  private unknownOf(read: readonly Row[]): Row[] {
    return read.filter(({ Id }) => typeof Id === 'string' && !this.known.has(idKey(Id)));
  }

  /** Take the names of the people among records read. */
  private give(person: PersonFields<F>, read: readonly Row[]): boolean {
    const { objectApiName } = person;
    const people: Row[] = [];
    const accounts: Row[] = [];
    const accountsKnown = this.knownWhole.has(ACCOUNT);
    for (const row of read) {
      const id = row['Id'];
      if (typeof id !== 'string') continue;
      if (objectApiName === CONTACT && row['IsPersonAccount'] === true) {
        this.known.add(idKey(id));
        const account = row['AccountId'];
        // The account is the person: known by it, whichever of the two was read.
        if (!mayBeAnId(account) || accountsKnown || this.known.has(idKey(account))) continue;
        this.known.add(idKey(account));
        accounts.push({ ...row, Id: account });
        continue;
      }
      this.known.add(idKey(id));
      if (objectApiName === ACCOUNT && row['IsPersonAccount'] !== true) continue;
      if (objectApiName === USER && isNoOnesUser(row)) continue;
      people.push(row);
    }
    const { own } = person;
    if (accounts.length > 0) this.org.take({ ...person, objectApiName: ACCOUNT }, accounts);
    if (people.length > 0) {
      this.org.take(person, own ? people.map((row) => namedAsAContact(row, own)) : people);
    }
    return people.length + accounts.length > 0;
  }

  /**
   * How many people the whole table of an object holds, and the requests that
   * read their names, past the one that counts them; undefined where nothing
   * of it is to be read, and nothing said of either where they are too many
   * to be read so.
   */
  async wholeTableOf(
    objectApiName: string,
  ): Promise<{ people?: number; requests?: number } | undefined> {
    if (this.isOver(objectApiName)) return undefined;
    const person = await this.open(objectApiName);
    if (!person || person.hidden) return undefined;
    let people: number | undefined;
    if (this.org.count) {
      const { count } = this.org;
      const soql = `SELECT COUNT() FROM ${objectApiName}${whereTheyArePeople(objectApiName)}`;
      people = await askedAgain(() => count(soql), this.org.stopped).catch(
        (): undefined => undefined,
      );
    }
    if (people !== undefined && people > this.org.room()) return {};
    const most = people ?? this.org.room();
    // A page as full as one is, is followed by another, were it an empty one.
    return { people: most, requests: Math.floor(most / PEOPLE_PER_PAGE) + 1 };
  }

  /**
   * Take the names of every person of an object, a page at a time in the order
   * of their ids: what a run that writes as it reads knows before its first
   * write. Those of an object of more people than are kept are left, which is
   * told, for {@link readFor} to read those its records point at.
   */
  async readWhole(objectApiName: string): Promise<void> {
    const table = await this.wholeTableOf(objectApiName);
    const person = this.objects.get(objectApiName);
    // Refused, or hidden from the user: told as someone is pointed at.
    if (!table || !person) return;
    if (table.people === undefined) {
      this.org.leftOut(objectApiName);
      return;
    }
    const people = whereTheyArePeople(objectApiName);
    const end = await this.inPages(
      {
        objectApiName,
        columns: columnsOf(person),
        take: (page) => {
          if (this.give(person, this.unknownOf(page))) this.beyond = true;
        },
      },
      people ? [people.replace(' WHERE ', '')] : [],
    );
    if (end === 'stopped') return;
    if (end !== 'read') {
      this.refusals.set(objectApiName, end.refused);
      this.org.refused(objectApiName, end.refused, 0);
      return;
    }
    this.tables.add(objectApiName);
  }
}

/** What keeps an object's records to its people: every record but an account's. */
function whereTheyArePeople(objectApiName: string): string {
  return objectApiName === ACCOUNT ? ' WHERE IsPersonAccount = true' : '';
}

/** A user the platform made for itself, or whose name says what they are for. */
function isNoOnesUser(row: Row): boolean {
  const type = row['UserType'];
  if (typeof type === 'string' && NO_ONE_USER_TYPES.has(type)) return true;
  return isNoOne(row['FirstName'], row['LastName']);
}

/** The columns the people of an object are read by. */
function columnsOf({
  objectApiName,
  selected,
  unselected,
  described,
  own,
}: PersonFields): string[] {
  if (own) return ['Id', ...columnsOfAPerson(own)];
  const shown = new Set(
    described.flatMap(({ name, queryable }) => (queryable === false ? [] : [name])),
  );
  const beside =
    objectApiName === CONTACT
      ? ['IsPersonAccount', 'AccountId']
      : objectApiName === ACCOUNT
        ? ['IsPersonAccount']
        : objectApiName === USER
          ? ['UserType']
          : [];
  return [
    ...new Set(['Id', ...selected, ...unselected, ...beside.filter((name) => shown.has(name))]),
  ];
}

/**
 * The fields an object's people are named by; undefined for an account of an
 * org without person accounts, and for an object of an admin whose records are
 * nobody.
 */
function personFieldsOf<F extends PointingField>(
  objectApiName: string,
  described: readonly F[],
): PersonFields<F> | undefined {
  const shown = described.flatMap(({ name, queryable }) => (queryable === false ? [] : [name]));
  if (objectApiName === ACCOUNT && !shown.includes('IsPersonAccount')) return undefined;
  if (!PEOPLE_OBJECTS.includes(objectApiName)) {
    const own = fieldsOfAPerson(
      objectApiName,
      described.filter(({ queryable }) => queryable !== false),
    );
    return (
      own && { objectApiName, selected: ['FirstName', 'LastName'], unselected: [], described, own }
    );
  }
  const hidden = !shown.includes('FirstName') || !shown.includes('LastName');
  return {
    objectApiName,
    selected: hidden
      ? []
      : shown.filter(
          (name) => name === 'FirstName' || name === 'LastName' || isOtherFirstNameField(name),
        ),
    unselected: hidden ? [] : shown.filter((name) => name === 'MiddleName'),
    described,
    ...(hidden ? { hidden } : {}),
  };
}

/**
 * Of the objects an admin added among `objects`, those whose records are
 * nobody, by their fields: nothing of them is read, nor counted. One that is
 * not described is left out, of which that is not known.
 */
export async function nobodysOf(
  objects: Iterable<string>,
  describe: PeopleRead['describe'],
): Promise<string[]> {
  const nobodys: string[] = [];
  for (const name of new Set(objects)) {
    if (PEOPLE_OBJECTS.includes(name)) continue;
    const described = await describe(name).catch(() => undefined);
    if (described && personFieldsOf(name, described) === undefined) nobodys.push(name);
  }
  return nobodys;
}

/** What counts the rows of a statement in an org, each statement asked once while it answers. */
export function countedOnce(
  countRecords: (orgId: string, soql: string) => Promise<number>,
  orgId: string,
): (soql: string) => Promise<number> {
  const counted = new Map<string, Promise<number>>();
  return (soql) => {
    const held = counted.get(soql);
    if (held) return held;
    const count = countRecords(orgId, soql);
    counted.set(soql, count);
    count.catch(() => counted.delete(soql));
    return count;
  };
}
