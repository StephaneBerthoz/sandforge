/**
 * The people and the companies the records of a replay in the mode
 * `everything` point at and that it does not set up: the contact of a case,
 * the account of an opportunity, where the contacts or the accounts were left
 * out of the replay or of the checkpoint. A text of the replay may say their
 * name all the same, which the names of the records replayed alone do not
 * find.
 *
 * The checkpoint's own org is never asked: it may be gone. Whom a record
 * points at is read from the checkpoint, by its lookups and by the relations
 * the checkpoint holds (`tiesOf`), and their names from the records it holds
 * of them. Those it does not hold are asked of the other org, which a sandbox
 * of the same production holds under the same Id; a user, by the user found
 * there under the same Id or the same username. Two hundred of an object are
 * asked for first, and the others only where some of them are there.
 *
 * A record on another is about the company of that one and the people it points
 * at, an email about those of its case. The replay sets the case up with its
 * account and its contact, or it is read here the same way: in the checkpoint,
 * or in the other org.
 *
 * A name read in the other org is that org's, not the checkpoint's: a sandbox
 * masked before holds a made-up one under the same Id, and a person may have
 * changed name since. It is looked for all the same, the one name there is,
 * and whom it stands for is counted apart: a text may still say the real one.
 *
 * Someone neither gives the name of, or past {@link REPLAY_PEOPLE_MOST}, is
 * counted, for the replay to say: a text may still hold it. A name leaves here
 * for the replay's own anonymizer alone.
 */

import { REPLAY_MAX_RECORDS } from '@sandforge/shared';

import {
  PEOPLE_OBJECTS,
  PeoplePointedAt,
  Wanted,
  lookupsBetween,
  othersNamedBy,
  peopleObjectOf,
  tiesOf,
  type PeopleRead,
} from '../../dataops/peoplePointedAt.js';
import { isPersonAccountRow } from '../../../core/common/platformRecords.js';
import { isOtherFirstNameField } from '../../dataops/firstNameFields.js';
import { isCalledAPerson } from '../../dataops/personObjects.js';
import { fieldsOfAPerson, namedAsAContact } from '../../dataops/personRecords.js';
import { idLists, RECORDS_PER_CALL } from '../../dataops/RecordRemoval.js';
import {
  AccountsOfRecords,
  lookupsThrough,
  objectsBetween,
  type AccountsUnseen,
  type CompaniesReads,
  type PointingField,
} from '../../dataops/recordsWithAnAccount.js';
import { idKey, mayBeAnId, RUN_NAMES_MOST } from '../../dataops/runNames.js';

type Row = Readonly<Record<string, unknown>>;

const ACCOUNT = 'Account';
const CONTACT = 'Contact';
const USER = 'User';

/** People of an object, or companies, with the fields their names are read from. */
export interface ReplayPeopleNamed {
  objectApiName: string;
  selected: readonly string[];
  rows: readonly Row[];
}

/** The people of a replay: see the module's comment. */
export interface ReplayPeople {
  named: readonly ReplayPeopleNamed[];
  /** Whom each record replayed points at, or through which it leads to a company and to people, by the first fifteen characters of its Id. */
  pointedAtBy: ReadonlyMap<string, readonly string[]>;
  /** The records they lead to those through that it does not set up: each by its `Id` and its lookups at them. */
  between?: readonly Row[];
  /** By object, how many of them, companies among them, neither the checkpoint nor the other org gave the name of. */
  notRead: ReadonlyArray<{ object: string; people: number }>;
  /** By object, how many of them the other org alone named, by the name they have there. */
  namedThere: ReadonlyArray<{ object: string; people: number }>;
  /** The requests the other org was sent. */
  requests: number;
}

/** What the people are read from. */
export interface ReplayPeopleRead {
  /** The records of an object, as the checkpoint holds them. */
  records: (objectApiName: string) => AsyncIterable<Row>;
  /** Every object the checkpoint holds, and those of them the replay sets up. */
  held: readonly string[];
  replayed: readonly string[];
  /** Whether the names of users are looked for: not by a replay that keeps the owners by name. */
  users: boolean;
  /** The Id, in the other org, of a user of the checkpoint found there. */
  userThere: (id: string) => string | undefined;
  /** The other org. */
  describe: PeopleRead['describe'];
  query: PeopleRead['query'];
}

/** The fields of a record that hold its person's first and last names. */
const namedBy = (field: string): boolean =>
  field === 'FirstName' || field === 'LastName' || isOtherFirstNameField(field);

/** The most people and companies it names beside the records it sets up: as many names as a run holds. */
export const REPLAY_PEOPLE_MOST = RUN_NAMES_MOST - REPLAY_MAX_RECORDS;

const isName = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';

/**
 * Read the people of a replay.
 *
 * @param most - The most of them it names.
 */
export async function peopleOfAReplay(
  read: ReplayPeopleRead,
  most: number = REPLAY_PEOPLE_MOST,
): Promise<ReplayPeople> {
  /** Those whose name is still to read, by the key of their Id. */
  const wanted = new Map<string, string>();
  /** Those of them that are a record of an object an admin added, by the lookups that name them. */
  const others = new Wanted();
  const pointedAtBy = new Map<string, readonly string[]>();
  const want = (id: unknown): void => {
    if (mayBeAnId(id) && peopleObjectOf(id) !== undefined) wanted.set(idKey(id), id);
  };

  const replayedIds = new Map<string, Set<string>>();
  /** Of the objects whose records are on others, them by the lookups that lead to an account and to people. */
  const leading: Array<{ fields: readonly PointingField[]; rows: Row[] }> = [];
  for (const objectApiName of read.replayed) {
    const ids = new Set<string>();
    replayedIds.set(objectApiName, ids);
    const fields = await read.describe(objectApiName).catch(() => []);
    const lookups = objectsBetween(fields).length > 0 ? lookupsThrough(fields) : [];
    const atOthers = othersNamedBy(fields);
    const rows: Row[] = [];
    if (lookups.length > 0) leading.push({ fields, rows });
    for await (const row of read.records(objectApiName)) {
      const id = row['Id'];
      if (!mayBeAnId(id)) continue;
      ids.add(idKey(id));
      const leads = lookups.flatMap(({ field }) =>
        mayBeAnId(row[field]) ? [[field, row[field]] as const] : [],
      );
      if (leads.length > 0) rows.push(Object.fromEntries(leads));
      const through = new Set(leads.map(([field]) => field));
      const at = Object.entries(row).flatMap(([field, value]) => {
        if (field === 'Id' || !mayBeAnId(value)) return [];
        const isOther = wantAnother(others, atOthers.get(field), value);
        return isOther || through.has(field) || isSought(value, read.users) ? [value] : [];
      });
      if (at.length === 0) continue;
      pointedAtBy.set(idKey(id), at);
      at.forEach(want);
    }
  }
  // Whom a relation the checkpoint holds ties to them, replayed or not.
  for (const objectApiName of read.held) {
    const ties = tiesOf(objectApiName).filter(({ of }) => replayedIds.has(of));
    if (ties.length === 0) continue;
    for await (const row of read.records(objectApiName)) {
      for (const { of, by, at } of ties) {
        const parent = row[by];
        if (!mayBeAnId(parent) || !replayedIds.get(of)?.has(idKey(parent))) continue;
        for (const name of at.length > 0 ? at : ['Id']) {
          if (isSought(row[name], read.users)) want(row[name]);
        }
      }
    }
  }

  const { between, by, unseen, requests } = await accountsBetween(read, leading, replayedIds);
  const atOthers = othersNamedBy(by);
  // The accounts they are on and whom they point at, not the records themselves.
  for (const row of between) {
    for (const [field, value] of Object.entries(row)) {
      if (field === 'Id') continue;
      want(value);
      wantAnother(others, atOthers.get(field), value);
    }
  }

  const named = await namesHeld(read, wanted, most);
  const roomOf = (taken: readonly ReplayPeopleNamed[]): number =>
    most - taken.reduce((sum, { rows }) => sum + rows.length, 0);
  named.push(...(await othersHeld(read, others, roomOf(named))));
  const there = await namesThere(read, [...wanted.values()], others, roomOf(named));
  return {
    named: [...named, ...there.named],
    pointedAtBy,
    ...(between.length > 0 ? { between } : {}),
    notRead: [
      ...there.notRead,
      ...unseen.map(({ objectApiName, ids }) => ({ object: objectApiName, people: ids.length })),
    ],
    namedThere: peopleOfEach(there.named),
    requests: there.requests + requests,
  };
}

/**
 * The records through which those replayed lead to a company and to people and
 * that it does not set up, as the checkpoint holds them, or the other org under the same
 * Id: asked two hundred at first, and for the others where some are there.
 */
async function accountsBetween(
  read: ReplayPeopleRead,
  leading: ReadonlyArray<{ fields: readonly PointingField[]; rows: readonly Row[] }>,
  replayed: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<{
  between: Row[];
  by: PointingField[];
  unseen: AccountsUnseen[];
  requests: number;
}> {
  const between: Row[] = [];
  /** The lookups of those, as their objects describe them. */
  const by: PointingField[] = [];
  const unseen: AccountsUnseen[] = [];
  const described = new Map<string, readonly PointingField[]>();
  let requests = 0;
  const lookupsOf = (objectApiName: string, fields: readonly PointingField[]): string[] =>
    lookupsBetween(objectApiName, fields, { users: read.users });
  const reads: CompaniesReads = {
    held: (objectApiName, key) => replayed.get(objectApiName)?.has(key) === true,
    describe: async (objectApiName) => {
      const fields = await read.describe(objectApiName).catch(() => undefined);
      if (!fields) return undefined;
      described.set(objectApiName, fields);
      return { fields };
    },
    rows: async (objectApiName, ids, statement) => {
      const rows: Row[] = [];
      const wanted = new Map(ids.map((id) => [idKey(id), id]));
      const lookups = lookupsOf(objectApiName, described.get(objectApiName) ?? []);
      if (read.held.includes(objectApiName)) {
        for await (const row of read.records(objectApiName)) {
          const { Id } = row;
          // One it was taken without the account of may say it there.
          if (!mayBeAnId(Id) || !lookups.some((lookup) => lookup in row)) continue;
          if (wanted.delete(idKey(Id))) rows.push(row);
        }
      }
      const [first, ...others] = idLists([...wanted.values()]);
      let there: readonly Row[] = [];
      const ask = async (listed: string): Promise<void> => {
        requests += 1;
        there = await read.query(statement(listed), () => undefined).catch(() => []);
        rows.push(...there);
      };
      if (first !== undefined) await ask(first);
      if (there.length > 0) for (const listed of others) await ask(listed);
      return rows;
    },
  };
  const accounts = new AccountsOfRecords(reads, { leads: lookupsThrough, lookups: lookupsOf });
  for (const { fields, rows } of leading) {
    const found = await accounts.readFor(fields, rows);
    for (const row of found.read) between.push(row);
    by.push(...found.by);
    unseen.push(...found.unseen);
  }
  return { between, by, unseen, requests };
}

/** How many people are named, by object. */
function peopleOfEach(named: readonly ReplayPeopleNamed[]): ReplayPeople['namedThere'] {
  const people = new Map<string, number>();
  for (const { objectApiName, rows } of named) {
    people.set(objectApiName, (people.get(objectApiName) ?? 0) + rows.length);
  }
  return [...people].flatMap(([object, n]) => (n > 0 ? [{ object, people: n }] : []));
}

/** Whether an id is of someone the replay looks for. */
function isSought(id: unknown, users: boolean): boolean {
  const objectApiName = mayBeAnId(id) ? peopleObjectOf(id) : undefined;
  return objectApiName !== undefined && (users || objectApiName !== USER);
}

/**
 * Note someone a lookup names who is a record of an object an admin added.
 *
 * @param objects - The objects the lookup may name them in; undefined for one at none.
 * @returns Whether the id may be one of theirs.
 */
function wantAnother(others: Wanted, objects: readonly string[] | undefined, id: unknown): boolean {
  if (!objects || !mayBeAnId(id) || peopleObjectOf(id) !== undefined) return false;
  others.addOneOf(objects, idKey(id), id);
  return true;
}

/** The names the checkpoint holds of those, each taken off as it is found, and those of an object whose records are nobody. */
async function othersHeld(
  { records, held, describe }: Pick<ReplayPeopleRead, 'records' | 'held' | 'describe'>,
  others: Wanted,
  most: number,
): Promise<ReplayPeopleNamed[]> {
  const named: ReplayPeopleNamed[] = [];
  let taken = 0;
  for (const objectApiName of others.objects) {
    if (!held.includes(objectApiName)) continue;
    const described = await describe(objectApiName).catch(() => undefined);
    let own = described && fieldsOfAPerson(objectApiName, described);
    if (described && !own) continue;
    const rows: Row[] = [];
    for await (const row of records(objectApiName)) {
      const id = row['Id'];
      if (!mayBeAnId(id) || !others.oneOf.has(idKey(id))) continue;
      // The other org may not have the object: what its records hold says what they are.
      own ??= fieldsOfAPerson(
        objectApiName,
        Object.keys(row).map((name) => ({ name })),
      );
      if (!own) break;
      const someone = namedAsAContact(row, own);
      if (taken >= most || !isName(someone['LastName'])) continue;
      taken += 1;
      others.oneOf.delete(idKey(id));
      rows.push({ Id: id, FirstName: someone['FirstName'], LastName: someone['LastName'] });
    }
    if (rows.length > 0) named.push({ objectApiName, selected: ['FirstName', 'LastName'], rows });
  }
  return named;
}

/** Companies, by the accounts they are. */
const companiesNamed = (rows: readonly Row[]): ReplayPeopleNamed => ({
  objectApiName: ACCOUNT,
  selected: ['Name'],
  rows,
});

/** The names the checkpoint holds of those wanted, each taken off as it is found. */
async function namesHeld(
  { records, held }: Pick<ReplayPeopleRead, 'records' | 'held'>,
  wanted: Map<string, string>,
  most: number,
): Promise<ReplayPeopleNamed[]> {
  const named: ReplayPeopleNamed[] = [];
  const companies: Row[] = [];
  let taken = 0;
  // The contacts before the accounts: one of a person account is that account.
  for (const objectApiName of [CONTACT, ...PEOPLE_OBJECTS.filter((name) => name !== CONTACT)]) {
    if (wanted.size === 0 || !held.includes(objectApiName)) continue;
    const rows: Row[] = [];
    const selected = new Set<string>();
    for await (const row of records(objectApiName)) {
      const id = row['Id'];
      const isPerson = isPersonAccountRow({ ...row });
      if (!mayBeAnId(id) || !wanted.has(idKey(id))) continue;
      if (objectApiName === CONTACT && isPerson && mayBeAnId(row['AccountId'])) {
        wanted.delete(idKey(id));
        wanted.set(idKey(row['AccountId']), row['AccountId']);
        continue;
      }
      if (objectApiName === ACCOUNT && !isPerson) {
        // The company it is, unless the user it was taken as did not see its name.
        if (taken >= most || !isName(row['Name'])) continue;
        taken += 1;
        wanted.delete(idKey(id));
        companies.push({ Id: id, Name: row['Name'] });
        continue;
      }
      const fields = Object.keys(row).filter(namedBy);
      // The user it was taken as did not see the name: the other org may show it.
      if (taken >= most || !fields.some((field) => isName(row[field]))) continue;
      taken += 1;
      wanted.delete(idKey(id));
      for (const field of fields) selected.add(field);
      rows.push({
        Id: id,
        MiddleName: row['MiddleName'],
        ...Object.fromEntries(fields.map((field) => [field, row[field]])),
      });
    }
    if (rows.length > 0) named.push({ objectApiName, selected: [...selected], rows });
  }
  if (companies.length > 0) named.push(companiesNamed(companies));
  return named;
}

/** The names the other org holds of those the checkpoint does not, and how many neither gave. */
async function namesThere(
  read: ReplayPeopleRead,
  wanted: readonly string[],
  others: Wanted,
  room: number,
): Promise<Omit<ReplayPeople, 'pointedAtBy' | 'namedThere'>> {
  const named: ReplayPeopleNamed[] = [];
  const notRead = new Map<string, number>();
  let requests = 0;
  const miss = (objectApiName: string, people: number): void => {
    if (people === 0) return;
    notRead.set(objectApiName, (notRead.get(objectApiName) ?? 0) + people);
  };
  /** By the key of a user there, the ids the checkpoint names them by. */
  const users = new Map<string, string[]>();
  let taken = 0;
  const people = new PeoplePointedAt(
    {
      describe: (name) => {
        requests += 1;
        return read.describe(name);
      },
      query: (soql, onCut) => {
        requests += 1;
        return read.query(soql, onCut);
      },
      users: read.users,
      take: ({ objectApiName, selected }, rows) => {
        taken += rows.length;
        named.push({
          objectApiName,
          selected,
          rows:
            objectApiName === USER
              ? rows.flatMap((row) =>
                  (users.get(idKey(String(row['Id']))) ?? []).map((Id) => ({ ...row, Id })),
                )
              : rows,
        });
      },
      companies: {
        take: (rows) => {
          taken += rows.length;
          named.push(companiesNamed(rows));
        },
        room: () => Infinity,
        leftOut: () => undefined,
      },
      room: () => Infinity,
      leftOut: () => undefined,
      refused: (objectApiName, _err, count) => miss(objectApiName, count),
      stopped: () => false,
    },
    Infinity,
  );
  const ask = (
    ids: readonly string[],
    objects: readonly string[] = PEOPLE_OBJECTS,
  ): Promise<void> =>
    // Asked for as one record's lookups would be: `PeoplePointedAt` tells an id's object.
    people.readFor(
      '',
      [{ name: 'who', referenceTo: objects }],
      ids.map((who) => ({ who })),
    );
  let left = room;
  for (const objectApiName of PEOPLE_OBJECTS) {
    const sought = wanted.filter((id) => peopleObjectOf(id) === objectApiName);
    const ids = sought.slice(0, left);
    miss(objectApiName, sought.length - ids.length);
    left -= ids.length;
    if (objectApiName === USER) {
      for (const id of ids) {
        const there = read.userThere(id);
        if (there === undefined) miss(USER, 1);
        else users.set(idKey(there), [...(users.get(idKey(there)) ?? []), id]);
      }
      await ask([...users.keys()]);
      continue;
    }
    taken = 0;
    await ask(ids.slice(0, RECORDS_PER_CALL));
    const rest = ids.slice(RECORDS_PER_CALL);
    if (taken > 0) await ask(rest);
    else miss(objectApiName, rest.length);
  }
  // Those of an object an admin added, by the objects their lookups name.
  const byLookup = new Map<string, { objects: readonly string[]; ids: string[] }>();
  for (const { id, objects } of others.oneOf.values()) {
    const held = byLookup.get(objects.join());
    if (held) held.ids.push(id);
    else byLookup.set(objects.join(), { objects, ids: [id] });
  }
  for (const { objects, ids } of byLookup.values()) {
    const asked = ids.slice(0, left);
    const rest = asked.slice(RECORDS_PER_CALL);
    const [object] = objects;
    /** Told of an object called a person's alone: of any other, whether they are people is not known. */
    const missOf = (count: number): void => miss(object, isCalledAPerson(object) ? count : 0);
    missOf(ids.length - asked.length);
    left -= asked.length;
    taken = 0;
    await ask(asked.slice(0, RECORDS_PER_CALL), objects);
    if (taken > 0) await ask(rest, objects);
    else missOf(rest.length);
  }
  return { named, notRead: [...notRead].map(([object, n]) => ({ object, people: n })), requests };
}
