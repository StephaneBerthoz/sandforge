/**
 * The records the platform writes itself as a rewind makes a record again:
 * the direct relation of a contact made under its account, in an org with
 * Contacts to Multiple Accounts; the contact role of an opportunity made with
 * its contact; the contact of a person account; the relation of an email to
 * each address it carries.
 *
 * The checkpoint holds one of its own for each, under the Id it had. Sent
 * beside the platform's, the relation is refused — "the contact already has a
 * relationship with this account" — and no rewind of that contact ends clean;
 * the role goes in a second time; what named the person's contact names a
 * contact that is gone; and a relation by address alone is refused, as the
 * email has it. So the platform's is taken for the checkpoint's, as a record
 * made again is, and gets the values the checkpoint holds.
 */

import type { CheckpointObject } from '@sandforge/shared';
import { calendarRowNotSent } from '../../core/common/calendarRows.js';
import {
  EMAIL_RELATION,
  listsItsAddress,
  refusedForWantOfAnAddress,
  settleEmailRelations,
} from '../../core/common/emailRelations.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { OrgClock } from '../../core/common/orgClock.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import { limitSplitting, sendSplittingOnLimits } from '../../core/common/governorLimit.js';
import {
  ACCOUNT_CONTACT_RELATION,
  CONTACT,
  CONTACT_FIELD,
  OPPORTUNITY_CONTACT_ROLE,
  RowsLeftToThePlatform,
  directAccountContactRelations,
  isPersonAccountRow,
  leftToThePlatformNote,
  personContactsOfAccounts,
  rolesThePlatformWrote,
  type SoqlQuery,
} from '../../core/common/platformRecords.js';
import { sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import type { CountedPage, OrgRow } from './compositeQueries.js';
import type { CheckpointFolder } from './OrgCheckpointStore.js';
import { madeWithoutRefused, type MadeAnswer } from './madeWithoutRefused.js';
import { giveOwedValues, type RemadeValuesOrg } from './remadeValues.js';
import type { RewindJournal } from './rewindJournal.js';
import { Recreated, SnapshotIndex, type RecreatedPair } from './snapshotIndex.js';

/** What the reads need of the org: a query and its next pages. */
export interface PlatformRecordsOrg {
  query(soql: string): Promise<CountedPage>;
  queryMore(nextRecordsUrl: string): Promise<CountedPage>;
}

/** What the inserts need of the org: a collection insert. */
export interface PlatformRecordsWriter {
  create(objectApiName: string, records: Array<Record<string, unknown>>): Promise<unknown>;
}

/** A batch of records a rewind is about to make again, and those of it the platform wrote already. */
export class PlatformRecords {
  constructor(
    private readonly objectApiName: string,
    private readonly records: ReadonlyArray<Record<string, unknown>>,
    /** The platform's record of each, by its place in the batch. */
    private readonly found: ReadonlyMap<number, string> = new Map(),
    /** Why the org could not be asked, when it could not: the batch goes as the checkpoint holds it. */
    readonly unread?: string,
    /** Why the org would refuse a record of the batch, and others with it, by its place: not sent. */
    private readonly refused: ReadonlyMap<number, string> = new Map(),
    /** The platform's records that were there before the rewind began: its undo leaves them. */
    private readonly there: ReadonlySet<string> = new Set(),
  ) {}

  /** Of `list`, one entry a record of the batch, those of the records an insert makes. */
  others<T>(list: readonly T[]): T[] {
    return list.filter((_, place) => !this.found.has(place) && !this.refused.has(place));
  }

  /** Whether `id` is a record the platform wrote. */
  holds(id: string): boolean {
    return [...this.found.values()].includes(id);
  }

  /**
   * Of the records the batch made, those its undo deletes, as the journal
   * names them: all but the platform's direct relations, which Salesforce
   * deletes only with their contact, and the undo sends to the bin with it,
   * and what was there before the rewind began.
   * The platform's contact role goes before its opportunity, as a role the
   * rewind inserted does: left out, it held the opportunity in the org. So
   * does its relation of an email, before the email.
   */
  journaled(pairs: readonly RecreatedPair[]): Array<{ from: string; id: string }> {
    const along = this.objectApiName === ACCOUNT_CONTACT_RELATION;
    return pairs.flatMap(({ from, to }) =>
      (along && this.holds(to)) || this.there.has(to) ? [] : [{ from, id: to }],
    );
  }

  /** An answer a record of the batch, in its order, from the `inserted` ones of {@link others}. */
  among(inserted: readonly MadeAnswer[]): Array<MadeAnswer | undefined> {
    let next = 0;
    return this.records.map((_, place) => {
      const id = this.found.get(place);
      if (id !== undefined) return { success: true, id };
      const error = this.refused.get(place);
      return error === undefined ? inserted[next++] : { success: false, error };
    });
  }

  /**
   * Insert the records of the batch the platform did not write, once the
   * journal names the checkpoint's Ids of them, and give the answer of each
   * record of the batch, in its order: the platform's as made. One refused for
   * some of its values is made without them. An insert that made none, or never
   * reached the org, is said over: the journal ending on its name, the rewind
   * would read as stopped while the org was at it (`remakingUnderway`). The
   * relations of emails refused for one of them go again apart from it
   * (`SplitRun.refusedWithOthers`). What a call of those throws is given as
   * the answer of each record left (`MadeAnswer.lost`), beside those made
   * before it: thrown, they were named nowhere, and stayed in the org as the
   * undo of the rewind said it had taken it all back.
   */
  async create(
    org: PlatformRecordsWriter,
    from: readonly string[],
    journal: Pick<RewindJournal, 'recreating' | 'wrote'>,
  ): Promise<Array<MadeAnswer | undefined>> {
    const sent = this.others(this.records);
    if (sent.length === 0) return this.among([]);
    await journal.recreating(this.objectApiName, this.others(from));
    const answers: MadeAnswer[] = [];
    const places = sent.map((_, place) => place);
    try {
      await sendSplittingOnLimits<number, MadeAnswer>(places, {
        ...limitSplitting(),
        key: { objectApiName: this.objectApiName, op: 'insert' },
        // The rewind stops on a call that got no answer: none goes after it.
        beforeEachSend: () => (answers.some((answer) => answer.lost) ? 'stop' : undefined),
        send: async (part) => ({
          answers: await madeWithoutRefused(
            (records) => org.create(this.objectApiName, records),
            part.map((place) => sent[place]),
          ),
        }),
        limited: () => undefined,
        refusedWithOthers: (answer) =>
          answer?.lost === undefined &&
          refusedForWantOfAnAddress(
            this.objectApiName,
            answer?.error ? [[answer.error, ...(answer.named ?? [])].join(' ')] : [],
          ),
        settle: (part, given, again) => {
          part.forEach((place, at) => {
            const answer = given[at];
            if (answer && !again.has(at)) answers[place] = answer;
          });
        },
      });
    } catch (err: unknown) {
      if (!answers.some(({ success }) => success)) {
        if (whatTheWriteLeft(err) !== 'may-have-written') await journal.wrote();
        throw err;
      }
      const lost = err instanceof Error ? err : new Error(String(err));
      const error = extractErrorMessage(err);
      for (const place of places) answers[place] ??= { success: false, error, lost };
    }
    if (!answers.some(({ success, lost }) => success || lost)) await journal.wrote();
    return this.among(answers);
  }

  /**
   * Give the platform's records the values the checkpoint holds
   * ({@link values}), and why for each it did not: the org's words, or that
   * someone changed it before.
   */
  async giveValues(
    org: RemadeValuesOrg,
    updateable: readonly string[],
    isNew: (id: string) => boolean,
    clock: OrgClock,
  ): Promise<string[]> {
    const owed = this.values(updateable, isNew).map(({ Id, ...values }) => ({
      id: String(Id),
      values,
    }));
    const said = await giveOwedValues(org, this.objectApiName, 'platform', owed, clock);
    return said.flatMap((why) => (why === undefined ? [] : [why]));
  }

  /**
   * The updates that give the platform's records the values the checkpoint
   * holds: of those whose contact or opportunity the pass made, as `isNew`
   * tells it from an Id. Undo deletes that parent, and them with it.
   *
   * Another one was in the org before the rewind: the pass after this one
   * reads what differs of it, and keeps its values before it writes over them.
   */
  values(
    updateable: readonly string[],
    isNew: (id: string) => boolean,
  ): Array<Record<string, unknown>> {
    const parentField =
      this.objectApiName === ACCOUNT_CONTACT_RELATION ? CONTACT_FIELD : 'OpportunityId';
    return [...this.found].flatMap(([place, id]) => {
      const record = this.records[place];
      const parent = record[parentField];
      if (typeof parent !== 'string' || !isNew(parent)) return [];
      const values = updateable.filter((field) => field in record);
      if (values.length === 0) return [];
      return [{ ...Object.fromEntries(values.map((field) => [field, record[field]])), Id: id }];
    });
  }
}

/**
 * What a rewind leaves out of the records it makes again: the copies of an
 * event in its invitees' calendars, which the org makes with their relations,
 * the row of a series, from which it would make every occurrence beside those
 * the rewind makes, and the relations of either. An event it makes again goes
 * without the pattern the org would make its whole series from.
 */
export class NotMadeAgain {
  private readonly left = new RowsLeftToThePlatform(calendarRowNotSent);

  /** @param notes - What the rewind says at its end. */
  constructor(private readonly notes: string[]) {}

  /** Take them out of `rows`, a page of the records to make again, say them, and answer how many went. */
  takeOut(objectApiName: string, rows: OrgRow[]): number {
    const before = new Set(this.wordsOf(objectApiName));
    const kept = this.left.keep(objectApiName, rows);
    const taken = rows.length - kept.length;
    for (const [i, row] of kept.entries()) rows[i] = row;
    rows.length = kept.length;
    if (taken > 0) {
      const others = this.notes.filter((note) => !before.has(note));
      this.notes.splice(0, this.notes.length, ...others, ...this.wordsOf(objectApiName));
    }
    return taken;
  }

  private wordsOf(objectApiName: string): string[] {
    return this.left
      .counts(objectApiName)
      .map(({ why, count }) => `${objectApiName}: ${leftToThePlatformNote(count, why)}.`);
  }
}

/** Why a relation of an email is not made again, as the org would refuse it. */
const NOT_HELD =
  'The email in the org does not hold the address of this relation, and Salesforce takes no new ' +
  'one on an email already saved';

/** {@link NOT_HELD}, of an email the rewind leaves there: nothing gives it that address. */
export const RELATION_NOT_REMADE_WORDS = `${NOT_HELD}: the relation cannot be made again.`;

/**
 * {@link NOT_HELD}, of an email a rewind made again without an address the
 * checkpoint holds of it: made once more, by a user who may write it, the
 * email has it. No other email is to be deleted for one of its relations.
 */
export const EMAIL_WITHOUT_ADDRESS_WORDS =
  `${NOT_HELD}. A rewind made that email again without it. To have it, let the user who rewinds ` +
  'read and write the addresses of emails (FromAddress, ToAddress, CcAddress, BccAddress), delete ' +
  'that email and empty it from the recycle bin, then rewind again: it is made with the addresses ' +
  'the checkpoint holds of it. The content of its attachments is lost, as no checkpoint holds it.';

/** What a checkpoint holds of emails. */
export interface EmailsHeld {
  /** Its rows of the emails of `ids`, the Ids they have now. */
  heldOf(
    ids: readonly string[],
    made: Recreated,
  ): Promise<ReadonlyArray<Readonly<Record<string, unknown>>>>;
}

/** Of `places`, relations whose email does not hold their address, those {@link EMAIL_WITHOUT_ADDRESS_WORDS} is true of. */
async function ofEmailsMadeWithoutIt(
  records: ReadonlyArray<Record<string, unknown>>,
  places: Iterable<number>,
  made: Recreated,
  emails: EmailsHeld | undefined,
): Promise<Set<number>> {
  const emailOf = (place: number): string => String(records[place]['EmailMessageId']);
  const again = [...places].filter((place) => made.originalOf(keyOf(emailOf(place))) !== undefined);
  if (again.length === 0 || !emails) return new Set();
  try {
    const rows = await emails.heldOf([...new Set(again.map(emailOf))], made);
    const held = new Map(rows.map((row) => [keyOf(String(row['Id'])), row]));
    return new Set(
      again.filter((place) => listsItsAddress(records[place], held.get(keyOf(emailOf(place))))),
    );
  } catch {
    // Not read: nothing says that making the email again would give it the address.
    return new Set();
  }
}

/** The key the org knows a record by, whichever length its Id is written in. */
const keyOf = (id: string): string => id.slice(0, 15);

/** Every row `soql` selects, its next pages read. */
export function allRowsOf(org: PlatformRecordsOrg): SoqlQuery {
  return async (soql) => {
    const rows: OrgRow[] = [];
    let page = await org.query(soql);
    for (;;) {
      rows.push(...page.records);
      if (page.done || !page.nextRecordsUrl) return rows;
      page = await org.queryMore(page.nextRecordsUrl);
    }
  };
}

/** Records an `IN` list names. */
const IDS_PER_READ = 200;

/** The rows `ask` selects for a list of ids, as many lists as `ids` fill. */
export async function byIds(
  query: SoqlQuery,
  ids: Iterable<string>,
  ask: (list: string) => string,
): Promise<OrgRow[]> {
  const all = [...new Set(ids)];
  const rows: OrgRow[] = [];
  for (let at = 0; at < all.length; at += IDS_PER_READ) {
    const list = all.slice(at, at + IDS_PER_READ).map((id) => `'${sanitizeSoqlValue(id)}'`);
    for (const row of await query(ask(list.join(', ')))) rows.push(row);
  }
  return rows;
}

/** How far apart the org's dates are kept, in milliseconds: it dates to the second. */
const ORG_DATE_GRAIN_MS = 1_000;

/** Of `rows`, the Ids of those made before `begun`, epoch milliseconds on the org's clock. */
export function writtenBefore(
  rows: Iterable<Readonly<Record<string, unknown>>>,
  begun: number,
): Set<string> {
  const before = new Set<string>();
  for (const { Id: id, CreatedDate: made } of rows) {
    if (Date.parse(String(made)) + ORG_DATE_GRAIN_MS <= begun) before.add(String(id));
  }
  return before;
}

/** The contact each opportunity of `ids` holds now, by the opportunity's key. */
async function contactsOfOpportunities(
  query: SoqlQuery,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const contacts = new Map<string, string>();
  if (ids.length === 0) return contacts;
  const list = ids.map((id) => `'${sanitizeSoqlValue(id)}'`).join(', ');
  for (const row of await query(
    `SELECT Id, ${CONTACT_FIELD} FROM Opportunity WHERE Id IN (${list})`,
  )) {
    const contact = row[CONTACT_FIELD];
    if (typeof row.Id === 'string' && typeof contact === 'string') {
      contacts.set(keyOf(row.Id), contact);
    }
  }
  return contacts;
}

/** The roles of `records` the platform wrote with an opportunity a rewind made again. */
async function rolesWritten(
  query: SoqlQuery,
  records: ReadonlyArray<Record<string, unknown>>,
  made: Recreated,
): Promise<Map<number, string>> {
  const opportunities = new Set<string>();
  for (const { OpportunityId: id } of records) {
    if (typeof id === 'string' && made.originalOf(keyOf(id)) !== undefined) opportunities.add(id);
  }
  const contacts = await contactsOfOpportunities(query, [...opportunities]);
  if (contacts.size === 0) return new Map();
  const { found } = await rolesThePlatformWrote(query, records, (id) => contacts.get(keyOf(id)));
  return new Map([...found].map(([place, role]) => [place, String(role.Id)]));
}

/**
 * Of `records`, a batch of `objectApiName` a rewind is about to make again,
 * those the platform wrote already with a record made before them. Of the
 * relations of emails, those of an address their email does not hold are not
 * sent, and each of the others goes with that address as the email holds it.
 *
 * One that already stands for another record of the checkpoint is left out:
 * a second role of the same contact goes in as the checkpoint holds it.
 *
 * @param made - The records made again so far, those of this pass included.
 * @param begun - When the rewind began, epoch milliseconds.
 * @param emails - What the checkpoint holds of the emails a rewind made again.
 */
export async function platformRecordsOf(
  org: PlatformRecordsOrg,
  objectApiName: string,
  records: ReadonlyArray<Record<string, unknown>>,
  made: Recreated,
  begun: number,
  emails?: EmailsHeld,
): Promise<PlatformRecords> {
  const reads: Partial<Record<string, () => Promise<Map<number, string>>>> = {
    [ACCOUNT_CONTACT_RELATION]: () => directAccountContactRelations(query, records),
    [OPPORTUNITY_CONTACT_ROLE]: () => rolesWritten(query, records, made),
    [EMAIL_RELATION]: async () => {
      const { held, untied } = await settleEmailRelations(query, records);
      const without = await ofEmailsMadeWithoutIt(records, untied.keys(), made, emails);
      for (const place of untied.keys()) {
        refused.set(
          place,
          without.has(place) ? EMAIL_WITHOUT_ADDRESS_WORDS : RELATION_NOT_REMADE_WORDS,
        );
      }
      const dated = await byIds(
        query,
        held.values(),
        (list) => `SELECT Id, CreatedDate FROM ${EMAIL_RELATION} WHERE Id IN (${list})`,
      );
      there = writtenBefore(dated, begun);
      return held;
    },
  };
  const read = reads[objectApiName];
  if (read === undefined) return new PlatformRecords(objectApiName, records);
  const query = allRowsOf(org);
  const refused = new Map<number, string>();
  let there: ReadonlySet<string> = new Set();
  try {
    const found = await read();
    const free = [...found].filter(([, id]) => made.originalOf(keyOf(id)) === undefined);
    return new PlatformRecords(objectApiName, records, new Map(free), undefined, refused, there);
  } catch (err: unknown) {
    return new PlatformRecords(
      objectApiName,
      records,
      new Map(),
      `What the platform wrote itself could not be read (${extractErrorMessage(err)}): ` +
        'made as the checkpoint holds it.',
    );
  }
}

/** The checkpoint a rewind makes records again from, as far as its contacts are sought. */
interface HeldContacts {
  snapshotId: string;
  objects: ReadonlyArray<Pick<CheckpointObject, 'objectApiName'>>;
}

/** The contact of each person account of `accounts`, the checkpoint's beside the platform's new one. */
async function personContactPairs(
  org: PlatformRecordsOrg,
  folder: CheckpointFolder,
  checkpoint: HeldContacts,
  accounts: ReadonlyArray<Pick<RecreatedPair, 'from' | 'to'>>,
  notes: string[],
): Promise<RecreatedPair[]> {
  if (accounts.length === 0) return [];
  if (!checkpoint.objects.some((object) => object.objectApiName === CONTACT)) return [];
  let contacts: Map<string, string>;
  try {
    contacts = await personContactsOfAccounts(
      allRowsOf(org),
      accounts.map(({ to }) => to),
    );
  } catch (err: unknown) {
    notes.push(
      `The contacts of the person accounts made again could not be read (${extractErrorMessage(err)}): ` +
        'a record that named one of them keeps the Id it had, which the org refuses.',
    );
    return [];
  }
  const now = new Map<string, string>();
  for (const { from, to } of accounts) {
    const contact = contacts.get(to);
    if (contact !== undefined) now.set(keyOf(from), contact);
  }
  if (now.size === 0) return [];
  const pairs: RecreatedPair[] = [];
  // Read by the Ids the checkpoint holds: the pairs sought are its own.
  const index = await SnapshotIndex.read(folder, checkpoint.snapshotId, CONTACT, Recreated.none);
  for await (const row of index.records()) {
    if (!isPersonAccountRow(row) || typeof row.AccountId !== 'string') continue;
    const to = now.get(keyOf(row.AccountId));
    if (to !== undefined) pairs.push({ objectApiName: CONTACT, from: String(row.Id), to });
  }
  return pairs;
}

/**
 * `made`, with the contacts the platform wrote with the person accounts a pass
 * made again, each paired with the one the checkpoint holds of that person,
 * in the checkpoint's folder too: a case that named the first contact is made
 * again naming the second. Read only when the pass made such an account.
 *
 * @param accounts - The person accounts made again, by the Ids the checkpoint
 *   holds them by and the ones they have now.
 * @param notes - Told when the org would not say which contacts those are.
 */
export async function withPersonContacts(
  org: PlatformRecordsOrg,
  folder: CheckpointFolder,
  checkpoint: HeldContacts,
  accounts: ReadonlyArray<Pick<RecreatedPair, 'from' | 'to'>>,
  made: Recreated,
  notes: string[],
): Promise<Recreated> {
  const pairs = await personContactPairs(org, folder, checkpoint, accounts, notes);
  if (pairs.length === 0) return made;
  await Recreated.add(folder, pairs);
  return Recreated.read(folder);
}
