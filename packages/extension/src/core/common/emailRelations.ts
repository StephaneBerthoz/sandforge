/**
 * The relations of an email: one to each address it carries, and, for some of
 * them, the contact, the lead or the user of that address.
 *
 * The platform writes the first kind itself as it takes the email, from its
 * addresses, and looks nobody up: run for real, the clone of a case whose
 * email was tied to two contacts wrote the email with its four relations, all
 * by address alone, and neither contact showed it any more. An email already
 * saved takes a relation that names a record, and ties the one it holds of
 * that address to it rather than add a second; a second record of the same
 * address has a relation of its own.
 *
 * It takes no address it does not hold: a relation that gives another one
 * would have it added to the email's own, which an org does only as it makes
 * the email. It then refuses every relation of the call for that one: eight of
 * the nine of a real clone were lost, the email's recipients having been left
 * out of the copy. A relation that gives none goes by the `Email` of the
 * record it names, and is refused with the others of its call where the email
 * does not hold that one, or where the record has none.
 */

import type { EmailRelationMissing } from '@sandforge/shared';
import { addressesOf } from './contactPointLists.js';
import type { EmailsAsSent } from './emailsAsSent.js';
import type { LeftToThePlatform, SoqlQuery } from './platformRecords.js';
import { sanitizeSoqlValue } from './soqlValidator.js';

/** The object of an email's relations. */
export const EMAIL_RELATION = 'EmailMessageRelation';

/** The lookup of a relation at the contact, the lead or the user it is tied to. */
export const TIED_TO = 'RelationId';

/** The address a relation is of, beside the record it is tied to. */
export const RELATION_ADDRESS = 'RelationAddress';

/** The lookup of a relation at its email. */
const EMAIL = 'EmailMessageId';

/** The fields of an email that hold its addresses: each names the kind of relation it makes of them. */
export const RECIPIENTS = ['FromAddress', 'ToAddress', 'CcAddress', 'BccAddress'] as const;

/** Ids per `IN` list when the target is asked what it holds. */
const ID_CHUNK = 200;

/** A Salesforce id: a dataset names its records otherwise. */
const SALESFORCE_ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;

/**
 * The relation of an email that cannot be tied to the contact, the lead or the
 * user it names, for what is missing: it is left with those by address alone,
 * which the platform writes, and said apart, as the email shows on no record.
 * One whose address the target's email does not hold is not in the target at
 * all: the platform writes a relation for each address the email holds.
 */
export const emailRelationUntied = (untied: EmailRelationMissing): LeftToThePlatform => ({
  rows: { field: TIED_TO, empty: true, noun: 'email relation', from: "the email's addresses" },
  untied,
});

/** {@link emailRelationUntied} for a record with no match in the target. */
export const EMAIL_RELATION_UNTIED: LeftToThePlatform = emailRelationUntied('target');

/**
 * What a command prints, under the records a run counts to write, of the
 * relations of emails among them that may be tied to nobody, at most.
 */
export const mayBeUntiedLine = (relations: number): string =>
  `  of them, up to ${relations} ${EMAIL_RELATION} record(s) tied to a contact, a lead or a user ` +
  'the run may not copy: one with no match in the target is not sent';

/** An id as it compares, whichever of its two lengths a row holds. */
const idKey = (value: unknown): string => String(value ?? '').slice(0, 15);

const text = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

/** The endings a run makes an address unreachable with: the second, when a rule of the target refuses the first. */
const UNREACHABLE_ENDING = /\.(?:invalid|test)$/;

/** An address a run made unreachable without its ending; nothing of any other. */
const unreachableAddress = (value: unknown): string | undefined => {
  const address = text(value);
  return UNREACHABLE_ENDING.test(address) ? address.replace(UNREACHABLE_ENDING, '') : undefined;
};

/** The objects a relation can tie an email to, by the first characters of their ids. */
const TIED_OBJECTS: Readonly<Record<string, string>> = {
  '003': 'Contact',
  '00Q': 'Lead',
  '005': 'User',
};

/** A relation about to be sent, and whom the source tied it to. */
export interface RelationToTie {
  /** The payload: its {@link TIED_TO} is the target's id, the source's, or none. */
  readonly sent: Record<string, unknown>;
  /** The id the source's relation names. */
  readonly read: unknown;
}

/**
 * What the target answers of the contacts, the leads and the users of `ids`,
 * their `fields`: each statement's ids, and the rows it gave. One it refuses
 * is given nothing of.
 */
async function* answersAbout(
  query: SoqlQuery,
  ids: Iterable<string>,
  fields: string,
): AsyncGenerator<{ asked: readonly string[]; rows: Awaited<ReturnType<SoqlQuery>> }> {
  const byObject = new Map<string, string[]>();
  for (const id of new Set(ids)) {
    const objectApiName = TIED_OBJECTS[id.slice(0, 3)];
    if (objectApiName === undefined || !SALESFORCE_ID.test(id)) continue;
    const all = byObject.get(objectApiName);
    if (all) all.push(id);
    else byObject.set(objectApiName, [id]);
  }
  for (const [objectApiName, all] of byObject) {
    for (let i = 0; i < all.length; i += ID_CHUNK) {
      const asked = all.slice(i, i + ID_CHUNK);
      const inList = asked.map((id) => `'${id}'`).join(', ');
      let rows: Awaited<ReturnType<SoqlQuery>>;
      try {
        rows = await query(`SELECT ${fields} FROM ${objectApiName} WHERE Id IN (${inList})`);
      } catch {
        continue;
      }
      yield { asked, rows };
    }
  }
}

/**
 * The `Email` the target holds of each contact, lead or user of `ids`, by the
 * key of its id: blank of one that has none, nothing of one the target does
 * not answer for.
 */
async function addressesOfThem(
  query: SoqlQuery,
  ids: Iterable<string>,
): Promise<ReadonlyMap<string, string>> {
  const addresses = new Map<string, string>();
  for await (const { rows } of answersAbout(query, ids, 'Id, Email')) {
    for (const row of rows) addresses.set(idKey(row['Id']), text(row['Email']));
  }
  return addresses;
}

/**
 * Tie each relation to a record the target holds, and say which cannot be,
 * by the index of each: not sent, they are the platform's as those by
 * address alone are.
 *
 * A relation names in the target the copy of whom it named in the source. One
 * whose contact, lead or user has no copy there keeps the source's id when
 * the target holds a record under it, as two sandboxes of one production do,
 * and is tied to nobody otherwise. An id the target could not be asked about
 * goes as read, for the target to answer.
 *
 * @param carried - Whether the run sends {@link TIED_TO} at all: left out by
 *   the user or not open to the user the run writes as, no relation is tied.
 */
export async function untiedRelations(
  relations: readonly RelationToTie[],
  query: SoqlQuery | undefined,
  carried = true,
): Promise<Map<number, LeftToThePlatform>> {
  const untied = new Map<number, LeftToThePlatform>();
  /** The source's ids with no copy. */
  const toAsk = new Map<number, string>();
  relations.forEach(({ sent, read }, index) => {
    if (!carried) {
      untied.set(index, { rows: EMAIL_RELATION_UNTIED.rows });
      return;
    }
    const named = text(sent[TIED_TO]);
    const source = typeof read === 'string' ? read : '';
    if (named !== '' && idKey(sent[TIED_TO]) !== idKey(source)) return;
    if (TIED_OBJECTS[source.slice(0, 3)] === undefined || !SALESFORCE_ID.test(source) || !query) {
      if (named === '') untied.set(index, EMAIL_RELATION_UNTIED);
      return;
    }
    toAsk.set(index, source);
  });
  const lacking = new Set<string>();
  if (query) {
    // One not answered about goes as read, and the target says what it makes of it.
    for await (const { asked, rows } of answersAbout(query, toAsk.values(), 'Id')) {
      const held = new Set(rows.map((row) => idKey(row['Id'])));
      for (const id of asked) if (!held.has(idKey(id))) lacking.add(id);
    }
  }
  for (const [index, source] of toAsk) {
    if (lacking.has(source)) untied.set(index, EMAIL_RELATION_UNTIED);
    else relations[index].sent[TIED_TO] = source;
  }
  return untied;
}

/** The most requests asking about so many records, by the object of each, sends the target. */
function readsByObject(records: number): number {
  return records === 0 ? 0 : Math.ceil(records / ID_CHUNK) + Object.keys(TIED_OBJECTS).length - 1;
}

/**
 * The most requests settling so many relations sends the target: the
 * relations it holds of their emails, the addresses of those emails, and the
 * `Email` of whom those `withoutAddress` name. A list of addresses hidden from
 * the user of the run takes up to four more, once, which no estimate can
 * foresee.
 */
export function settlingReads(relations: number, withoutAddress = 0): number {
  return 2 * Math.ceil(relations / ID_CHUNK) + readsByObject(withoutAddress);
}

/** {@link settlingReads}, and those of whom the relations name, asked first whether the target holds them. */
export function emailRelationReads(relations: number, withoutAddress = 0): number {
  return settlingReads(relations, withoutAddress) + readsByObject(relations);
}

/**
 * {@link emailRelationReads} for relations in hand, as the source holds them:
 * of the records the run copies, `copied`, the target is asked nothing but the
 * `Email` of those a relation without an address names.
 */
export function readsOfRelations(
  relations: readonly Readonly<Record<string, unknown>>[],
  copied: ReadonlySet<unknown>,
): number {
  const asked = new Map<string, Set<unknown>>();
  const ask = (what: string, id: unknown): void => {
    asked.set(what, (asked.get(what) ?? new Set()).add(id));
  };
  for (const row of relations) {
    ask(EMAIL, row[EMAIL]);
    const named = row[TIED_TO];
    const objectApiName = TIED_OBJECTS[String(named ?? '').slice(0, 3)];
    if (objectApiName === undefined) continue;
    ask(RELATION_ADDRESS, row[EMAIL]);
    if (!copied.has(named)) ask(objectApiName, named);
    if (text(row[RELATION_ADDRESS]) === '') ask(`${objectApiName}.Email`, named);
  }
  return [...asked.values()].reduce((sum, { size }) => sum + Math.ceil(size / ID_CHUNK), 0);
}

/** What settling the relations about to be sent with the target found, each by the index of its payload. */
export interface SettledRelations {
  /** The relation the target holds already: linked to, never sent. */
  readonly held: Map<number, string>;
  /** Those the target could not take, not sent, and why. */
  readonly untied: Map<number, LeftToThePlatform>;
}

/** An address an email of the target holds. */
interface AddressHeld {
  readonly address: string;
  /** The relation it holds of it by address alone, which one relation sent takes. */
  readonly id?: string;
  taken?: true;
}

/** The addresses the emails of the target hold. */
class AddressesHeld {
  private readonly byPlace = new Map<string, AddressHeld[]>();

  /** An address held, at the places it is asked for by. */
  hold(held: AddressHeld, places: readonly string[]): void {
    for (const place of places) {
      this.byPlace.set(place, [...(this.byPlace.get(place) ?? []), held]);
    }
  }

  /** The first relation by address alone at one of `places` that none was given yet, given to the one that asks. */
  take(places: readonly string[]): AddressHeld | undefined {
    const free = this.at(places).find(({ id, taken }) => id !== undefined && !taken);
    if (free) free.taken = true;
    return free;
  }

  /**
   * The address held at one of `places`: that of a relation {@link take}
   * gives, or, each being given, the same again, as the platform adds a
   * relation for a second record of an address.
   */
  give(places: readonly string[]): string | undefined {
    return (this.take(places) ?? this.at(places)[0])?.address;
  }

  private at(places: readonly string[]): AddressHeld[] {
    return places.flatMap((place) => this.byPlace.get(place) ?? []);
  }
}

/** Of the emails asked about, by the key of each: the lists the target let be read, and their addresses. */
type ListsRead = ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>;

/**
 * The addresses each of `emails` lists in `lists`. A list hidden from the user
 * has the read of the others refused with it: each is then asked for alone,
 * and one refused so is asked for no more. A list not read is in no answer.
 */
async function listsOf(
  query: SoqlQuery,
  emails: readonly string[],
  lists: readonly string[],
): Promise<ListsRead> {
  const read = new Map<string, Map<string, readonly string[]>>();
  let open = lists;
  for (let i = 0; i < emails.length && open.length > 0; i += ID_CHUNK) {
    const inList = inListOf(emails.slice(i, i + ID_CHUNK));
    const ask = async (asked: readonly string[]): Promise<boolean> => {
      try {
        const rows = await query(
          `SELECT Id, ${asked.join(', ')} FROM EmailMessage WHERE Id IN (${inList})`,
        );
        for (const row of rows) {
          const of = read.get(idKey(row['Id'])) ?? new Map<string, readonly string[]>();
          for (const list of asked) of.set(list, addressesOf(String(row[list] ?? '')));
          read.set(idKey(row['Id']), of);
        }
        return true;
      } catch {
        return false;
      }
    };
    if (await ask(open)) continue;
    const alone: string[] = [];
    if (open.length > 1) for (const list of open) if (await ask([list])) alone.push(list);
    open = alone;
  }
  return read;
}

const inListOf = (ids: readonly string[]): string =>
  ids.map((id) => `'${sanitizeSoqlValue(id)}'`).join(', ');

/** The lists of addresses of an email alone, for what holds many of them. */
export const listsOnly = (
  email: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> =>
  Object.fromEntries(RECIPIENTS.map((list) => [list, email[list]]));

/** The field of an email that lists the address of a relation, as the sender or whoever it went to. */
const listOf = (relation: Readonly<Record<string, unknown>>): string | undefined =>
  RECIPIENTS.find((type) => text(type) === text(relation['RelationType']));

/** Whether an email, as read, lists the address of a relation among those of its kind. */
export function listsItsAddress(
  relation: Readonly<Record<string, unknown>>,
  email: Readonly<Record<string, unknown>> | undefined,
): boolean {
  const list = listOf(relation);
  const address = text(relation[RELATION_ADDRESS]);
  return (
    list !== undefined &&
    addressesOf(String(email?.[list] ?? '')).some((listed) => text(listed) === address)
  );
}

/** Whether a relation is of one of the addresses an email lists. */
const isRecipient = (relation: Readonly<Record<string, unknown>>): boolean =>
  listOf(relation) !== undefined;

/**
 * Whether an email about to go in as `email` leaves out the address of a
 * relation, which the target then takes no more: see {@link settleEmailRelations}.
 */
export function goesInWithoutItsAddress(
  relation: Readonly<Record<string, unknown>>,
  email: Readonly<Record<string, unknown>>,
): boolean {
  return isRecipient(relation) && !listsItsAddress(relation, email);
}

/**
 * Whether an email about to go in has a list for the address of a relation. One
 * left without it, the field out of the run or hidden from its user, ties
 * nobody of that kind: see {@link settleEmailRelations}.
 *
 * @param email - As read, or as sent; undefined when the caller holds none of it.
 */
export function hasTheListOf(
  relation: Readonly<Record<string, unknown>>,
  email: Readonly<Record<string, unknown>> | undefined,
): boolean {
  const list = listOf(relation);
  return email === undefined || list === undefined || text(email[list]) !== '';
}

/**
 * Settle the relations about to be sent with what the target holds of their
 * emails: which it already ties to the same record, linked to rather than
 * sent; and, of the others, the address each goes with. That is the one the
 * target's email holds, which the platform then ties, under the ending the
 * email's went in with when a rule of the target refused the first; a second
 * record of the same address goes with it too. One that gives none, its field
 * out of the run, is looked for by the `Email` of whom it names in the target.
 *
 * An email already saved takes no other: a relation whose address it does not
 * hold — left out of the copy, hidden from the user of the run, or written
 * otherwise by an earlier one — is not to be sent, as the platform would
 * refuse it, and every other of its call with it. The email's own list is read
 * of those the relations it holds do not tell of: one whose relation was
 * deleted lists it all the same. What the target does not let be read tells
 * nothing: the relation goes as read, and one refused is told from the others
 * of its call. One by address alone, which a rewind makes again, is the one
 * the email holds of that address, and is not to be sent where it holds none.
 *
 * @param asSent - Given by a dry run, whose emails are not in the target: what
 *   it would send of them, which the target is then not asked about.
 */
export async function settleEmailRelations(
  query: SoqlQuery,
  payloads: ReadonlyArray<Record<string, unknown>>,
  asSent?: Pick<EmailsAsSent, 'listsOf' | 'addressOf'>,
): Promise<SettledRelations> {
  const settled: SettledRelations = { held: new Map(), untied: new Map() };
  const emails = [
    ...new Set(
      payloads.flatMap((row) => {
        const email = row[EMAIL];
        return typeof email === 'string' && email !== '' ? [email] : [];
      }),
    ),
  ];
  const tied = new Map<string, string>();
  const byAddress = new AddressesHeld();
  const place = (row: Readonly<Record<string, unknown>>, of: string): string =>
    [idKey(row[EMAIL]), text(row['RelationType']), of].join('|');
  /**
   * Where a relation is asked for by its address: as it is, then, one that
   * reaches nobody, whatever its ending. A dry run may hold it as read, where
   * the run has it reach nobody.
   */
  const placesOf = (row: Readonly<Record<string, unknown>>): string[] => {
    const asRead = asSent === undefined ? undefined : text(row[RELATION_ADDRESS]);
    const address = unreachableAddress(row[RELATION_ADDRESS]) ?? asRead;
    return [
      place(row, text(row[RELATION_ADDRESS])),
      ...(address === undefined ? [] : [`${place(row, address)}|unreachable`]),
    ];
  };
  const inTarget = emails.filter((email) => asSent?.listsOf(email) === undefined);
  for (let i = 0; i < inTarget.length; i += ID_CHUNK) {
    const inList = inListOf(inTarget.slice(i, i + ID_CHUNK));
    const rows = await query(
      `SELECT Id, ${EMAIL}, ${TIED_TO}, RelationType, ${RELATION_ADDRESS} FROM ${EMAIL_RELATION} ` +
        `WHERE ${EMAIL} IN (${inList})`,
    );
    for (const row of rows) {
      if (typeof row['Id'] !== 'string') continue;
      const named = text(row[TIED_TO]) !== '';
      if (named) tied.set(place(row, idKey(row[TIED_TO])), row['Id']);
      if (text(row[RELATION_ADDRESS]) !== '') {
        const address = String(row[RELATION_ADDRESS]);
        byAddress.hold({ address, ...(named ? {} : { id: row['Id'] }) }, placesOf(row));
      }
    }
  }
  /** The `Email` of whom a relation that gives no address names, by its index. */
  const own = new Map<number, string>();
  /** Give a relation the address its email holds of its own; false when it holds none. */
  const addressed = (row: Record<string, unknown>, index: number): boolean => {
    const address = byAddress.give(
      placesOf({ ...row, [RELATION_ADDRESS]: own.get(index) ?? row[RELATION_ADDRESS] }),
    );
    if (address === undefined) return false;
    if (text(row[RELATION_ADDRESS]) !== text(address)) row[RELATION_ADDRESS] = address;
    return true;
  };
  /** The relations whose address the relations of their email do not hold, by the email. */
  const lacking = new Map<number, string>();
  /** One of another kind than an email's own, or of no email, goes as read: the target answers it. */
  const address = (row: Record<string, unknown>, index: number): void => {
    if (addressed(row, index) || !isRecipient(row) || text(row[EMAIL]) === '') return;
    lacking.set(index, String(row[EMAIL]));
  };
  const toTie = new Map<number, Record<string, unknown>>();
  /** Of those, the ones to be told by the `Email` of whom they name. */
  const without = new Map<number, string>();
  payloads.forEach((row, index) => {
    if (text(row[TIED_TO]) === '') return;
    const id = tied.get(place(row, idKey(row[TIED_TO])));
    if (id !== undefined) {
      settled.held.set(index, id);
      return;
    }
    toTie.set(index, row);
    if (text(row[RELATION_ADDRESS]) === '' && isRecipient(row)) {
      without.set(index, String(row[TIED_TO]));
    }
  });
  const theirs = await addressesOfThem(
    query,
    [...without.values()].filter((named) => asSent?.addressOf(named) === undefined),
  );
  for (const [index, named] of without) {
    const written = asSent?.addressOf(named);
    const theirOwn = written === undefined ? theirs.get(idKey(named)) : text(written);
    if (theirOwn) {
      own.set(index, theirOwn);
      continue;
    }
    // Of nobody the target tells of, it goes as read.
    toTie.delete(index);
    if (theirOwn === '') settled.untied.set(index, emailRelationUntied('address'));
  }
  for (const [index, row] of toTie) address(row, index);
  // Of the addresses no record takes, once those are given.
  payloads.forEach((row, index) => {
    if (text(row[TIED_TO]) !== '') return;
    const held = byAddress.take(placesOf(row));
    if (held?.id !== undefined) settled.held.set(index, held.id);
    else address(row, index);
  });
  if (lacking.size === 0) return settled;
  const toRead = new Set(lacking.values());
  const read = new Map<string, ReadonlyMap<string, readonly string[]>>();
  for (const email of toRead) {
    const lists = asSent?.listsOf(email);
    if (lists === undefined) continue;
    toRead.delete(email);
    const addresses = RECIPIENTS.map(
      (list) => [list, addressesOf(String(lists[list] ?? ''))] as const,
    );
    read.set(idKey(email), new Map(addresses));
  }
  const ofTheTarget = await listsOf(
    query,
    [...toRead],
    RECIPIENTS.filter((list) => [...lacking.keys()].some((at) => listOf(payloads[at]) === list)),
  );
  for (const [email, lists] of ofTheTarget) read.set(email, lists);
  for (const [email, lists] of read) {
    for (const [type, addresses] of lists) {
      for (const address of addresses) {
        const row = { [EMAIL]: email, RelationType: type, [RELATION_ADDRESS]: address };
        byAddress.hold({ address }, placesOf(row));
      }
    }
  }
  for (const [index, email] of lacking) {
    const isRead = read.get(idKey(email))?.has(listOf(payloads[index]) ?? '') === true;
    if (isRead && !addressed(payloads[index], index)) {
      settled.untied.set(index, emailRelationUntied('address'));
    }
  }
  return settled;
}

/** A field of an email that holds addresses, named by a refusal in any language. */
const NAMES_AN_ADDRESS = new RegExp(`\\b(?:${RECIPIENTS.join('|')})\\b`);

/**
 * Whether the target refused a relation of an email for an address, which it
 * answers every relation of a call for one of them: the others go in sent
 * without it. It says so of a record without an address, and, in two ways, of
 * one the email already saved does not hold: that the operation is not
 * allowed, or that the address can only be updated in the draft state. The
 * code of the second is that of a record the user may not write too, so its
 * field tells, or its words where no field comes with them.
 *
 * @param errors - What it answered of the row, its codes among them.
 */
export function refusedForWantOfAnAddress(
  objectApiName: string,
  errors: readonly string[],
): boolean {
  return (
    objectApiName === EMAIL_RELATION &&
    errors.some(
      (error) =>
        error.includes('INVALID_EMAIL_ADDRESS') ||
        error.includes('INVALID_OPERATION') ||
        (error.includes('INSUFFICIENT_ACCESS_OR_READONLY') &&
          (NAMES_AN_ADDRESS.test(error) || error.includes('draft state'))),
    )
  );
}
