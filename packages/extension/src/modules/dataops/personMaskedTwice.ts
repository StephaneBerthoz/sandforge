/**
 * A person account a masking goes over twice: as a contact, then as an account.
 *
 * Salesforce keeps one value under both names, `Contact.Email` and
 * `Account.PersonEmail`. Once its contacts are masked, every person account
 * holds something else than the snapshot read of it, and nobody typed it:
 * taken for typed, the masked name was to be given back in place of the real
 * one. And what a colleague did type on the account in between went back with
 * the account, then under what the contact had held before the run.
 *
 * So the contacts go first, and what each holds once the run is done with it
 * is kept beside its snapshot: a digest of each value, never the value. An
 * account that holds that is as the run left it. One that holds something
 * else was changed since, and the value is kept with its contact too, which a
 * restore writes last (`slices/restoreOrder.ts`). A contact the org refused
 * is tried again once its account is masked: what that put on it is kept as
 * sent.
 */

import {
  ACCOUNT,
  CONTACT,
  isPersonAccountRow,
  PERSON_CONTACT_FIELD,
} from '../../core/common/platformRecords.js';
import { idKey } from '../forge/sample/sampleRank.js';
import type { SinceLine } from './keptSince.js';
import { valueDigest } from './MaskingCheckpointStore.js';
import { sameObject } from './maskedRows.js';
import { contactFieldHeldIn, personAccountFieldOf } from './personAccountMasking.js';

type Row = Record<string, unknown>;

/** The two objects of a run that hold its people, in the order it masks them. */
export interface PeopleTwice {
  first: string;
  second: string;
}

/**
 * The contacts and the accounts of a run in an org with person accounts, the
 * contacts put before the accounts in `work`, where they are not. A run that
 * carries another on keeps the order of that one.
 *
 * @param work - The objects of the run, in the order it masks them: put in order in place.
 * @param hasPersons - Asked of the org when the run masks both.
 * @param before - The objects of the run it carries on, in its order.
 * @returns Undefined when the run masks one of the two, or the org has no person account.
 */
export async function peopleTwiceIn(
  work: Array<{ tally: { objectApiName: string } }>,
  hasPersons: () => Promise<boolean>,
  before?: ReadonlyArray<{ objectApiName: string }>,
): Promise<PeopleTwice | undefined> {
  const at = (name: string): number =>
    work.findIndex(({ tally }) => sameObject(tally.objectApiName, name));
  const contacts = at(CONTACT);
  const accounts = at(ACCOUNT);
  if (contacts < 0 || accounts < 0 || !(await hasPersons())) return undefined;
  const place = (name: string): number =>
    (before ?? []).findIndex(({ objectApiName }) => sameObject(objectApiName, name));
  const accountsFirst = place(ACCOUNT) >= 0 && place(ACCOUNT) < place(CONTACT);
  if (accounts < contacts !== accountsFirst) {
    const [moved] = work.splice(Math.max(accounts, contacts), 1);
    work.splice(Math.min(accounts, contacts), 0, moved);
  }
  const [first, second] = (accountsFirst ? [ACCOUNT, CONTACT] : [CONTACT, ACCOUNT]).map(
    (name) => work[at(name)].tally.objectApiName,
  );
  return { first, second };
}

/** A snapshot that holds contacts of the run: every one, or those of a slice. */
export interface ContactsHeld {
  snapshotId: string;
  afterId?: string;
  lastId?: string;
}

/** What {@link PersonMaskedTwice} is given of a run. */
export interface PeopleOfARun {
  twice: PeopleTwice;
  /** The lines kept of an object of a snapshot. */
  lines: (snapshotId: string, objectApiName: string) => Promise<AsyncIterable<readonly Row[]>>;
  keep: (snapshotId: string, objectApiName: string, lines: readonly SinceLine[]) => Promise<void>;
  /** Where its contacts are held, the slices taken last at the end. */
  held: () => readonly ContactsHeld[];
  /** Whether it carries another on, which may have kept nothing of the contacts it masked. */
  carriesOn: boolean;
}

/** What is kept of the contacts of one snapshot. */
interface PartRead {
  /** The fields a digest is kept of, in the order {@link PartRead.left} has them. */
  fields: Map<string, number>;
  /** By contact, eight characters a field: a million of them being held. */
  left: Map<string, string>;
  /** Those the org refused, to be tried again. */
  refused: Set<string>;
}

/** What is known of the contact a person account is. */
export interface ContactOfPerson {
  id: string;
  snapshotId: string;
  /** The digest of what the run left in a field, by its name on the account; undefined when it read none. */
  left: (accountField: string) => string | undefined;
  /** Whether the org refused to mask it as a contact: it is tried again. */
  refused: boolean;
}

/** What the org answered of a row of an update. */
export interface AnswerOfRow {
  /** Whether it is masked, and nothing of it is left to try again. */
  done: boolean;
  /** Whether it may hold what was sent. */
  wrote: boolean;
}

/** The snapshots whose contacts are held at once: the accounts of a slice are about those of one of the contacts. */
const PARTS_AT_ONCE = 4;

const DIGEST = 8;
const NONE = ' '.repeat(DIGEST);

/** See the module's comment. */
export class PersonMaskedTwice {
  /** The contacts read and not said yet, with the fields the run writes of each. */
  private reading: { snapshotId: string; rows: Map<string, { row: Row; fields: string[] }> } = {
    snapshotId: '',
    rows: new Map(),
  };
  private readonly parts = new Map<string, PartRead>();
  private readonly names = new Map<string, string | undefined>();

  constructor(private readonly run: PeopleOfARun) {}

  /** Whether the rows of an object are the contacts, whose accounts come after them. */
  private isFirst(objectApiName: string): boolean {
    return this.contactsFirst && sameObject(objectApiName, this.run.twice.first);
  }

  private get contactsFirst(): boolean {
    return sameObject(this.run.twice.first, CONTACT);
  }

  /** Rows of an object, about to be written: of contacts, those before them are said. */
  async read(
    snapshotId: string,
    objectApiName: string,
    rows: readonly Row[],
    fieldsOf: (row: Row) => string[],
    readAgain: boolean,
  ): Promise<void> {
    if (!this.isFirst(objectApiName)) return;
    if (!readAgain) {
      await this.sayTheRest();
      this.reading = { snapshotId, rows: new Map() };
    }
    for (const row of rows) {
      this.reading.rows.set(idKey(String(row.Id)), { row, fields: fieldsOf(row) });
    }
  }

  /**
   * An update the org answered. Of contacts, what each one holds from then on
   * is kept; of accounts, what was sent to one whose contact is tried again.
   *
   * @param rowOf - The row an update was made from, as the org held it.
   */
  async answered(
    objectApiName: string,
    batch: readonly Row[],
    answerOf: (at: number) => AnswerOfRow,
    rowOf: (id: string) => Row | undefined,
  ): Promise<void> {
    if (!this.isFirst(objectApiName)) return this.sentToRefused(objectApiName, batch, rowOf);
    await this.say(
      batch.flatMap((sent, at) => {
        const key = idKey(String(sent.Id));
        const read = this.reading.rows.get(key);
        this.reading.rows.delete(key);
        if (!read) return [];
        const { done, wrote } = answerOf(at);
        const line = leftBy(read.row, read.fields, wrote ? sent : {});
        return [done ? line : { ...line, refused: true as const }];
      }),
    );
  }

  private async sentToRefused(
    objectApiName: string,
    batch: readonly Row[],
    rowOf: (id: string) => Row | undefined,
  ): Promise<void> {
    for (const { Id, ...values } of batch) {
      const row = rowOf(String(Id));
      const contact = row && this.contactOf(objectApiName, row);
      if (!contact?.refused) continue;
      const sent = Object.fromEntries(
        Object.entries(this.onContact(contact, values)).map(([field, value]) => [
          field,
          valueDigest(value),
        ]),
      );
      if (Object.keys(sent).length === 0) continue;
      await this.run.keep(contact.snapshotId, this.run.twice.first, [{ Id: contact.id, sent }]);
    }
  }

  /** Contacts read back that hold what an update whose answer was lost had sent. */
  async readBack(
    snapshotId: string,
    objectApiName: string,
    rows: readonly Row[],
    fieldsOf: (row: Row) => string[],
  ): Promise<void> {
    if (!this.isFirst(objectApiName) || rows.length === 0) return;
    const lines = rows.map((row) => leftBy(row, fieldsOf(row), {}));
    await this.run.keep(snapshotId, objectApiName, lines);
  }

  /** The contacts read that no update went for: they hold what they held. */
  async sayTheRest(): Promise<void> {
    const rest = [...this.reading.rows.values()];
    this.reading.rows.clear();
    await this.say(rest.map(({ row, fields }) => leftBy(row, fields, {})));
  }

  private async say(lines: readonly SinceLine[]): Promise<void> {
    if (lines.length === 0) return;
    await this.run.keep(this.reading.snapshotId, this.run.twice.first, lines);
  }

  /** Read what is kept of the contacts of these accounts; of every one without them. */
  async load(objectApiName: string, accounts?: readonly Row[]): Promise<void> {
    if (!this.contactsFirst || !sameObject(objectApiName, this.run.twice.second)) return;
    const held = this.run.held();
    const needed = accounts
      ? held.filter((part) =>
          accounts.some((row) => isPersonAccountRow(row) && holds(part, contactIdOf(row))),
        )
      : held;
    const missing = needed.filter(({ snapshotId }) => !this.parts.has(snapshotId));
    for (const snapshotId of this.parts.keys()) {
      if (this.parts.size + missing.length <= PARTS_AT_ONCE) break;
      if (!needed.some((part) => part.snapshotId === snapshotId)) this.parts.delete(snapshotId);
    }
    for (const { snapshotId } of missing) {
      this.parts.set(snapshotId, await this.partOf(snapshotId));
    }
  }

  private async partOf(snapshotId: string): Promise<PartRead> {
    const part: PartRead = { fields: new Map(), left: new Map(), refused: new Set() };
    for await (const batch of await this.run.lines(snapshotId, this.run.twice.first)) {
      for (const { Id, left, refused } of batch as unknown as readonly SinceLine[]) {
        if (!left) continue;
        const key = idKey(String(Id));
        if (refused) part.refused.add(key);
        else part.refused.delete(key);
        for (const field of Object.keys(left)) {
          if (!part.fields.has(field)) part.fields.set(field, part.fields.size);
        }
        part.left.set(key, [...part.fields.keys()].map((field) => left[field] ?? NONE).join(''));
      }
    }
    return part;
  }

  /** What is known of the contact an account is; undefined of a business account, or of one the run did not read. */
  contactOf(objectApiName: string, account: Row): ContactOfPerson | undefined {
    if (!this.contactsFirst || !sameObject(objectApiName, this.run.twice.second)) return undefined;
    const id = isPersonAccountRow(account) ? contactIdOf(account) : undefined;
    if (id === undefined) return undefined;
    const key = idKey(id);
    // A record made late is held by a slice of its own, taken after the one its Id falls in.
    const part = [...this.run.held()]
      .reverse()
      .find((one) => holds(one, id) && this.parts.get(one.snapshotId)?.left.has(key));
    const read = part && this.parts.get(part.snapshotId);
    if (!read) return undefined;
    const left = read.left.get(key) ?? '';
    return {
      id,
      snapshotId: part.snapshotId,
      left: (accountField) => {
        const at = read.fields.get(this.nameOnContact(accountField) ?? '');
        const digest = at === undefined ? '' : left.slice(at * DIGEST, (at + 1) * DIGEST);
        return digest === '' || digest === NONE ? undefined : digest;
      },
      refused: read.refused.has(key),
    };
  }

  /**
   * Whether a record may hold what the run it carries on wrote under its other
   * name, that run having kept nothing of it: an earlier version did not.
   */
  mayBeTheRuns(objectApiName: string, row: Row, fields: readonly string[]): boolean {
    if (!this.run.carriesOn || !sameObject(objectApiName, this.run.twice.second)) return false;
    return this.contactsFirst
      ? isPersonAccountRow(row) && fields.some((field) => this.nameOnContact(field) !== undefined)
      : fields.some((field) => personAccountFieldOf(field) !== undefined);
  }

  /** Keep with a contact what was kept of its account. */
  async alsoOnContact(contact: ContactOfPerson, { now, unsure }: SinceLine): Promise<void> {
    const values = {
      now: this.onContact(contact, now ?? {}),
      unsure: this.onContact(contact, unsure ?? {}),
    };
    const kept = Object.entries(values).filter(([, of]) => Object.keys(of).length > 0);
    if (kept.length === 0) return;
    await this.run.keep(contact.snapshotId, this.run.twice.first, [
      { Id: contact.id, ...Object.fromEntries(kept) },
    ]);
  }

  /** Values of an account by the names its contact has them under: those the run masks on both. */
  private onContact(contact: ContactOfPerson, values: Row): Row {
    return Object.fromEntries(
      Object.entries(values).flatMap(([field, value]) => {
        const held = contact.left(field) === undefined ? undefined : this.nameOnContact(field);
        return held === undefined ? [] : [[held, value]];
      }),
    );
  }

  /** The name a contact holds a field of its account under. */
  private nameOnContact(accountField: string): string | undefined {
    if (!this.names.has(accountField)) {
      this.names.set(accountField, contactFieldHeldIn(accountField));
    }
    return this.names.get(accountField);
  }
}

/** What a contact holds once the run is done with it: what was `sent`, and what it held in the other fields. */
function leftBy(row: Row, fields: readonly string[], sent: Row): SinceLine {
  return {
    Id: String(row.Id),
    left: Object.fromEntries(
      fields.map((field) => [field, valueDigest(field in sent ? sent[field] : row[field])]),
    ),
  };
}

function contactIdOf(account: Row): string | undefined {
  const id = account[PERSON_CONTACT_FIELD];
  return typeof id === 'string' && id !== '' ? id : undefined;
}

/** Whether a contact falls in a snapshot: told by the order of the Ids, and by what is kept in it then. */
function holds({ afterId, lastId }: ContactsHeld, id: string | undefined): boolean {
  if (id === undefined) return false;
  const key = idKey(id);
  return (
    (afterId === undefined || idKey(afterId) < key) &&
    (lastId === undefined || key <= idKey(lastId))
  );
}
