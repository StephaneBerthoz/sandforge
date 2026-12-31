/**
 * Records the platform owns or makes, and records it refuses to hold twice
 * without saying which one it holds.
 *
 * A copy learns each of these against a real org, and each module used to
 * learn it again for itself: Forge found the direct account-contact relation
 * and the product selling model's key, Frozen Dataset found the order born a
 * draft. One copy of each rule, so the next module that writes records reads
 * it here instead of rediscovering it on a live run.
 */

import {
  SELLING_MODEL_OPTION_OBJECT,
  accountKindRequiring,
  isInsertOnlyField,
  isPersonAccountField,
  isRequiredLookup,
  isSettableField,
  leftOutForAccountKind,
} from '@sandforge/shared';
import type {
  AccountKind,
  EmailRelationMissing,
  EventInvitesNobody,
  ForgeGraph,
  ForgeGraphEdge,
  LinkedWithoutField,
} from '@sandforge/shared';

// The fields each kind of account takes are the shared package's, where the
// Seed wizard reads them too: the step that sets an account's rules lists
// what the run sends. Exported here for the modules that write accounts.
export { accountKindRequiring, isPersonAccountField, leftOutForAccountKind, type AccountKind };
import {
  assertSoqlIdentifier,
  assertSoqlWhere,
  sanitizeSoqlValue,
  soqlNumber,
} from './soqlValidator.js';
import {
  COPIES_FOR_INVITEES,
  EVENT,
  EVENT_RELATION,
  SERIES,
  COPY_FLAG,
  copiesInWords,
  invitesNobodyInWords,
  relationsOfNoSeries,
  repeatedAs,
  withoutItsSeries,
} from './calendarRows.js';
import {
  EMAIL_RELATION,
  TIED_TO,
  settleEmailRelations,
  type SettledRelations,
} from './emailRelations.js';

/** A SOQL query against the target org, answering the rows it read. */
export type SoqlQuery = (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>;

/** The join Salesforce creates for a contact inserted with an account. */
export const ACCOUNT_CONTACT_RELATION = 'AccountContactRelation';

/** A post of a feed, which the platform writes some of itself: see `FeedPostsOfTheRun`. */
export const FEED_ITEM = 'FeedItem';

/** An email, which the platform gives a task of its own as it takes it. */
export const EMAIL_MESSAGE = 'EmailMessage';

/** The object of an email's task. */
export const TASK = 'Task';

/** A task's relation to its who and to its what. */
export const TASK_RELATION = 'TaskRelation';

/** Contacts per `IN` list when the direct relations are looked up. */
const DIRECT_RELATION_CHUNK = 200;

/**
 * Objects the platform keeps unique on a combination of fields, which a
 * refusal names without naming the record. A product selling model is one
 * per selling model type, pricing term and unit: run for real, a clone was
 * refused "a product selling model already exists for this combination", and
 * every price and line pointing at it lost the link.
 */
export const NATURAL_KEYS: Readonly<Record<string, readonly string[]>> = {
  ProductSellingModel: ['SellingModelType', 'PricingTerm', 'PricingTermUnit'],
};

/**
 * A record's creation, as the platform posts it to a feed the target tracks:
 * a feed item of type `CreateRecordEvent` on the record created (`ParentId`),
 * never seen on the record it was created under, created as the user who
 * created the record, in the same second or the next — the cases a Bulk API
 * job wrote had theirs a second later, lot after lot. Beside the source's
 * own, which a clone copies as any feed item, the platform wrote one under
 * each case and each task of a case a clone wrote to a scratch org: 225 for
 * 150 cases, which a verification counted as written past the run, and which
 * a removal of the last call of a run cut short read, one second past it, as
 * added under its cases since.
 */
export const RECORD_CREATED_POST = {
  objectApiName: FEED_ITEM,
  field: 'Type',
  value: 'CreateRecordEvent',
  parent: 'ParentId',
} as const;

/**
 * The other posts the platform adds to the feed of a record by itself, by
 * their type: those of an email, a comment, an activity or an article put
 * under it, one each, and the lookup that names the record. Read after a clone
 * of cases, one `EmailMessageEvent` an email; the others as Salesforce
 * documents them, a run looking each up before it takes one for written.
 */
export const POSTED_UNDER: Readonly<
  Record<string, ReadonlyArray<{ objectApiName: string; parent: string }>>
> = {
  EmailMessageEvent: [{ objectApiName: EMAIL_MESSAGE, parent: 'ParentId' }],
  CaseCommentPost: [{ objectApiName: 'CaseComment', parent: 'ParentId' }],
  ActivityEvent: [
    { objectApiName: TASK, parent: 'WhatId' },
    { objectApiName: EVENT, parent: 'WhatId' },
  ],
  AttachArticleEvent: [{ objectApiName: 'CaseArticle', parent: 'CaseId' }],
};

/**
 * Rows of an object the platform writes itself: those whose field holds a
 * value, or nothing.
 */
export interface PlatformWrittenRows {
  /** The field that tells them; none when every row of the object is one. */
  readonly field?: string;
  /** Its value on them. */
  readonly value?: string | boolean;
  /** Set when the field is empty on them. */
  readonly empty?: true;
  /** One of them, in words. */
  readonly noun: string;
  /** Several of them, in words, where an `s` after {@link noun} does not say it. */
  readonly plural?: string;
  /**
   * What the platform writes them from, in words — `the task's WhatId` — when
   * it writes them from a record a copy sends. None for a row it makes of
   * nothing a copy sends.
   */
  readonly from?: string;
  /**
   * Set on rows a person made and a copy leaves out all the same: the platform
   * would make from one what the copy writes already, each of them this, in
   * words — `an event of its own`.
   */
  readonly repeats?: string;
}

/**
 * Rows the platform writes itself and refuses from a copy, by object.
 *
 * A tracked change is the org's own record of a change to a tracked field,
 * written as the change is made. Run for real, the clone of an opportunity
 * sent the one feed item it had, a tracked change, and the target refused
 * it: "Cannot directly insert FeedItem with type TrackedChange". The other
 * types the platform generates — a call logged, a record created from the
 * publisher — are ones the API reference asks a copy not to create, not ones
 * it says are refused: a Chatter migration may carry them, so they are left
 * to the insert.
 *
 * A task's what relation is the platform's own record of the task's WhatId,
 * written with the task: in a real source org every one was created the
 * second its task was, by the task's author. Run for real, a frozen load sent
 * the one of an email's task — its `IsWhat` cleared by the dataset's rules —
 * and the target refused it: "RelationId must be a contact or lead when
 * isWhat is false". A task has one what relation, and that one is its
 * WhatId's.
 *
 * An event's what relation is its WhatId's the same way. An event relation
 * takes `IsWhat` at insert and never after, as a task relation does, and in a
 * real sandbox each relation an event held was its who's, written the second
 * the event was last saved, by the event's author, as each task's were: no
 * call wrote them, and no event whose WhatId was empty held a what relation.
 * An event related to an opportunity holds one to the opportunity among its
 * relations, which nothing but its WhatId wrote.
 *
 * An email's relations by address alone are the platform's own record of the
 * addresses the email carries. Salesforce generates one for each address of
 * an email inserted with them. Each email a clone wrote into a sandbox came
 * with the three its addresses make, written the second the email was, by no
 * call of the clone's; a frozen load that sent the email's three from the
 * dataset, their addresses cleared by its rules, had all three refused for
 * want of a RelationId or a RelationAddress. One that names a contact, a lead
 * or a user is not the platform's: it ties no address to anybody by itself,
 * and takes such a relation of an email already sent (`emailRelations.ts`).
 *
 * An event's copies in the calendars of the users it invites are the
 * platform's, made from its relations (`calendarRows.ts`).
 */
export const PLATFORM_WRITTEN_ROWS: Readonly<Record<string, readonly PlatformWrittenRows[]>> = {
  FeedItem: [{ field: 'Type', value: 'TrackedChange', noun: 'tracked change' }],
  [TASK_RELATION]: [
    { field: 'IsWhat', value: true, noun: 'what relation', from: "the task's WhatId" },
  ],
  [EVENT_RELATION]: [
    { field: 'IsWhat', value: true, noun: 'what relation', from: "the event's WhatId" },
  ],
  [EMAIL_RELATION]: [
    { field: TIED_TO, empty: true, noun: 'email relation', from: "the email's addresses" },
  ],
  [EVENT]: [COPIES_FOR_INVITEES],
};

/**
 * A user, whom no copy writes and the platform makes of nothing a copy sends:
 * what a row is left out for by a run that looks for no user in the target,
 * through the lookup that names one and may not be left empty.
 */
export const A_USER: PlatformWrittenRows = { field: 'Id', noun: 'user' };

/** Whether a row holds nothing in a field: empty, or not read. */
const holdsNothing = (value: unknown): boolean =>
  value === undefined || value === null || value === '';

/**
 * Which rows the platform writes itself `row` is one of, or nothing when a
 * copy may write it. A value is compared as its text: a boolean the API
 * answers as `'true'` is the same value as `true`.
 */
export function writtenByThePlatform(
  objectApiName: string,
  row: Record<string, unknown>,
): PlatformWrittenRows | undefined {
  return PLATFORM_WRITTEN_ROWS[objectApiName]?.find((rows) => isOneOfRows(rows, row));
}

/** Whether `row` is one of `rows`. */
function isOneOfRows(rows: PlatformWrittenRows, row: Record<string, unknown>): boolean {
  return (
    rows.field === undefined ||
    (rows.empty === true && holdsNothing(row[rows.field])) ||
    (rows.value !== undefined && String(row[rows.field]) === String(rows.value))
  );
}

/** The rows of an object no copy sends: the platform's own, and the series of events and tasks. */
function rowsNoCopySends(objectApiName: string): PlatformWrittenRows[] {
  return [...(PLATFORM_WRITTEN_ROWS[objectApiName] ?? []), ...(SERIES[objectApiName] ?? [])];
}

/**
 * Which rows no copy sends `row` is one of, or nothing when a copy may write
 * it: those the platform writes itself (`writtenByThePlatform`), and the
 * series of events or tasks whose occurrences the copy writes.
 */
export function notSentByACopy(
  objectApiName: string,
  row: Record<string, unknown>,
): PlatformWrittenRows | undefined {
  return rowsNoCopySends(objectApiName).find((rows) => isOneOfRows(rows, row));
}

/**
 * The fields a read has to select for {@link notSentByACopy} to tell the rows
 * no copy sends: some no insert takes, which a read of the fields a copy
 * writes leaves out.
 */
export function fieldsThatTellRowsNotSent(objectApiName: string): string[] {
  return rowsNoCopySends(objectApiName).flatMap(({ field }) => field ?? []);
}

/**
 * Rows the platform makes with the record they hang from, by the field that
 * tells them, beside those of {@link PLATFORM_WRITTEN_ROWS}: a contact's
 * direct relation to its account, the contact of a person account, the post
 * that says a record was created. Nobody made them, and none stands without
 * that record: `cannot reference person contact` is what deleting the contact
 * of a person account answers.
 */
const MADE_WITH_THEIR_PARENT: Readonly<Record<string, Readonly<Record<string, string | true>>>> = {
  AccountContactRelation: { IsDirect: true },
  Contact: { IsPersonAccount: true },
  FeedItem: { [RECORD_CREATED_POST.field]: RECORD_CREATED_POST.value },
};

/** The fields {@link madeWithItsParent} reads of a row of an object. */
export function fieldsOfMadeWithItsParent(objectApiName: string): string[] {
  if (objectApiName === EMAIL_RELATION) return [];
  const written = (PLATFORM_WRITTEN_ROWS[objectApiName] ?? []).flatMap(({ field }) => field ?? []);
  return [...new Set([...written, ...Object.keys(MADE_WITH_THEIR_PARENT[objectApiName] ?? {})])];
}

/**
 * Whether the platform made this row with the record it hangs from, and
 * deletes it with that record: one it writes itself, or one of
 * {@link MADE_WITH_THEIR_PARENT}. A row read without the fields that tell is
 * taken for one a copy or a person made. An email's relation is one whoever
 * tied it: it says whom the email went to, and nothing without it.
 */
export function madeWithItsParent(objectApiName: string, row: Record<string, unknown>): boolean {
  return (
    objectApiName === EMAIL_RELATION ||
    writtenByThePlatform(objectApiName, row) !== undefined ||
    Object.entries(MADE_WITH_THEIR_PARENT[objectApiName] ?? {}).some(
      ([field, value]) => String(row[field]) === String(value),
    )
  );
}

/**
 * Why a copy leaves a row it read to the platform: the row is one of the rows
 * the platform writes itself, or it cannot go in without one.
 */
export interface LeftToThePlatform {
  /** The rows the platform writes itself the row is one of, or hangs from. */
  readonly rows: PlatformWrittenRows;
  /**
   * The lookup the row may not leave empty and that names the row it hangs
   * from. None for a row the platform writes itself.
   */
  readonly through?: string;
  /**
   * What is missing to tie the relation of an email to the contact, the lead
   * or the user it names: the platform writes it, tied to nobody, but for one
   * whose address the target's email does not hold, which nothing writes.
   */
  readonly untied?: EmailRelationMissing;
  /**
   * Set on a relation whose address the target's email does not hold, in a run
   * that reads only what its source changed: running it again reads neither
   * the email nor the relation, so what to do says to run it in full.
   */
  readonly again?: 'full';
  /**
   * Of the copies of events in invitees' calendars, why the run invites none
   * of those users in the target, where the platform then makes no copy.
   * None when it does.
   */
  readonly invitesNobody?: EventInvitesNobody;
}

/** How many rows of one object a copy left to the platform, for one reason. */
export interface RowsLeftOut {
  readonly objectApiName: string;
  readonly why: LeftToThePlatform;
  readonly count: number;
}

/** One reason's rows of an object, by id. */
interface LeftOutGroup {
  readonly why: LeftToThePlatform;
  readonly ids: Set<string>;
}

/**
 * The rows a copy leaves to the platform, noted as it reads them: those the
 * platform writes itself (`writtenByThePlatform`), and those that hang from
 * one of them through a lookup they may not leave empty.
 *
 * A comment on a tracked change names, in a lookup it may not leave empty, the
 * feed item it answers, which no copy writes: a copy that reads comments whole
 * reads it with the rest, and it goes to the target without its feed item.
 * Read parents first, a row that hangs from a row left out is left out in
 * turn, and so is what hangs from it. Rows are told apart by their id: a row
 * read twice is counted once.
 */
export class RowsLeftToThePlatform {
  /** Why each row left out was, by its id. */
  private readonly reasons = new Map<string, LeftToThePlatform>();
  /** Per object, the rows left out by reason, in the order first met. */
  private readonly byObject = new Map<string, Map<string, LeftOutGroup>>();

  /**
   * @param rowsOf - Which rows are left out for what they are, before what
   *   hangs from them: by default, those no copy sends. A load
   *   of a frozen dataset also leaves out the feed items whose type the
   *   dataset does not carry, which it cannot tell from those.
   * @param invitesNobody - Why the run invites no user in the target, when it
   *   does not: the copies of an event it leaves out are made nowhere then.
   */
  constructor(
    private readonly rowsOf: (
      objectApiName: string,
      row: Record<string, unknown>,
    ) => PlatformWrittenRows | undefined = notSentByACopy,
    readonly invitesNobody?: EventInvitesNobody,
  ) {}

  /**
   * Why `row` is left to the platform, noted under `id` — or nothing, when a
   * copy may write it.
   *
   * @param requiredLookups - The lookups the row may not leave empty.
   */
  leaveOut(
    objectApiName: string,
    id: string,
    row: Record<string, unknown>,
    requiredLookups: readonly string[] = [],
  ): LeftToThePlatform | undefined {
    const known = this.reasons.get(id);
    if (known) return known;
    const why = this.reasonFor(objectApiName, row, requiredLookups);
    if (!why) return undefined;
    return this.leaveOutAs(objectApiName, id, why);
  }

  /**
   * Note the row of `id` left to the platform for `why`, which the caller
   * knows and no field of the row tells: a contact's direct relation, which
   * the platform writes as the run gives the contact its account.
   */
  leaveOutAs(objectApiName: string, id: string, why: LeftToThePlatform): LeftToThePlatform {
    const known = this.reasons.get(id);
    if (known) return known;
    this.reasons.set(id, why);
    const groups = this.byObject.get(objectApiName) ?? new Map<string, LeftOutGroup>();
    const key = `${why.rows.field}=${why.rows.value}|${why.through ?? ''}|${why.untied ?? ''}`;
    const group = groups.get(key) ?? { why, ids: new Set<string>() };
    group.ids.add(id);
    groups.set(key, group);
    this.byObject.set(objectApiName, groups);
    return why;
  }

  /**
   * The rows of `records` a copy may write, in their order: each of the others
   * is noted with why, by its `Id`. An event kept loses what would have the
   * platform make its whole series from it (`withoutItsSeries`).
   *
   * @param requiredLookups - The lookups the rows may not leave empty.
   */
  keep<T extends Record<string, unknown>>(
    objectApiName: string,
    records: readonly T[],
    requiredLookups: readonly string[] = [],
  ): T[] {
    return records
      .filter((row) => !this.leaveOut(objectApiName, String(row['Id']), row, requiredLookups))
      .map((row) => withoutItsSeries(objectApiName, row));
  }

  /**
   * Take back what was noted of the row of `id`: the run links it after all
   * to what the platform wrote, as the relations of contacts given their
   * account once every object is written.
   */
  linked(objectApiName: string, id: string): void {
    if (!this.reasons.delete(id)) return;
    const groups = this.byObject.get(objectApiName);
    for (const [key, group] of groups ?? []) {
      if (group.ids.delete(id) && group.ids.size === 0) groups?.delete(key);
    }
  }

  /** Whether the row of this id was left to the platform. */
  has(id: string): boolean {
    return this.reasons.has(id);
  }

  /** How many rows were left out, per object and reason — of one object when it is named. */
  counts(objectApiName?: string): RowsLeftOut[] {
    const objects =
      objectApiName === undefined
        ? [...this.byObject]
        : [[objectApiName, this.byObject.get(objectApiName)] as const];
    return objects.flatMap(([object, groups]) =>
      [...(groups?.values() ?? [])].map(({ why, ids }) => ({
        objectApiName: object,
        why,
        count: ids.size,
      })),
    );
  }

  private reasonFor(
    objectApiName: string,
    row: Record<string, unknown>,
    requiredLookups: readonly string[],
  ): LeftToThePlatform | undefined {
    const rows = this.rowsOf(objectApiName, row);
    if (rows) {
      const { invitesNobody } = this;
      return areCopies(rows) && invitesNobody ? { rows, invitesNobody } : { rows };
    }
    // A relation is nothing without its activity, whatever a describe says.
    const activity = ACTIVITY_OF_RELATION[objectApiName];
    for (const through of activity ? [activity, ...requiredLookups] : requiredLookups) {
      const value = row[through];
      const parent = typeof value === 'string' ? this.reasons.get(value) : undefined;
      if (parent) {
        // The record named is no user, but names one: the path says so.
        const path = isAUser(parent.rows) && parent.through ? `.${parent.through}` : '';
        return { rows: parent.rows, through: `${through}${path}` };
      }
    }
    return undefined;
  }
}

/** How a run that reads only what changed is had to read the rest. */
const IN_FULL =
  ' in full, as a delta run reads only what changed: "Run full next time" beside the ' +
  'configuration, or its mode set to full';

/**
 * What an object's last word says of `count` of its rows left to the
 * platform: `1 tracked change left out: the platform writes them itself`, or
 * `3 email relations left out: the platform writes them itself, from the
 * email's addresses`, or for rows that hang from one, `1 left out: FeedItemId
 * names a tracked change, which the platform writes itself`. One nothing writes
 * is said so, with what to do: `1 email relation not written: …`.
 */
export function leftToThePlatformNote(count: number, why: LeftToThePlatform): string {
  if (why.through && why.rows.repeats) {
    return `${count} left out: ${why.through} names a ${why.rows.noun}, which is not written, its occurrences are`;
  }
  if (isAUser(why.rows)) {
    return `${count} left out: ${why.through} names a user, and the run copies none`;
  }
  if (why.through) {
    return `${count} left out: ${why.through} names a ${why.rows.noun}, which ${writtenBy(why.rows)}`;
  }
  if (why.rows.repeats) {
    return `${count} ${several(count, why.rows)} left out: ${repeatedAs(count, why.rows.repeats)}`;
  }
  if (areCopies(why.rows)) {
    const made = copiesInWords(why.invitesNobody);
    return `${count} ${several(count, why.rows)} left out${why.invitesNobody ? ', and' : ':'} ${made}`;
  }
  const from = why.rows.from ? `, from ${why.rows.from}` : '';
  const [its, them] = count === 1 ? ['its', 'it'] : ['their', 'them'];
  if (why.untied === 'address') {
    const emails = count === 1 ? 'that email' : 'those emails';
    return (
      `${count} ${several(count, why.rows)} not written: ${its} email in the target ` +
      `does not hold ${its} address, and Salesforce takes no new one on an email already saved — ` +
      "the address was left out of the run or of the dataset, the run's user may not read or " +
      `write it, or the target held ${emails} before; put that right, delete ${emails} from the ` +
      `target, then run again${why.again === 'full' ? IN_FULL : ''}`
    );
  }
  if (why.untied) {
    const missing = {
      type: `the dataset does not carry ${its} type`,
      dataset: 'the dataset does not hold the contact, lead or user named',
      target: 'no match was found in the target for the contact, lead or user named',
    }[why.untied];
    const again =
      why.untied === 'type'
        ? ' — extract the dataset again, with rules that keep EmailMessageRelation.RelationType'
        : '';
    return (
      `${count} ${several(count, why.rows)} tied to nobody: ${missing}, ` +
      `and the platform writes ${them}${from}${again}`
    );
  }
  return `${count} ${several(count, why.rows)} left out: the platform writes them itself${from}`;
}

/** Whether rows are the copies of an event in its invitees' calendars. */
function areCopies({ field }: PlatformWrittenRows): boolean {
  return field === COPY_FLAG;
}

/** Whether a row is left out for the user it names. */
function isAUser({ field, noun }: PlatformWrittenRows): boolean {
  return field === A_USER.field && noun === A_USER.noun;
}

/**
 * Whose the rows no copy sends are to write, after `which`: the platform's,
 * but for a copy in a calendar, which it makes anew for a user invited there.
 */
export function writtenBy(rows: PlatformWrittenRows): string {
  return areCopies(rows) ? 'no run writes' : 'the platform writes itself';
}

/** `count` rows, in words without the number. */
function several(count: number, { noun, plural }: PlatformWrittenRows): string {
  return count === 1 ? noun : (plural ?? `${noun}s`);
}

/**
 * The rows a report says `count` rows left to the platform are:
 * `Type=TrackedChange (1 record)`, or `RelationId empty (3 records)`.
 */
export function leftToThePlatformSummary(count: number, why: LeftToThePlatform): string {
  const records = `${count} record${count === 1 ? '' : 's'}`;
  if (why.through) return `${why.through} → ${why.rows.noun} (${records})`;
  if (why.untied === 'address') {
    return `RelationAddress not held by the email in the target (${records})`;
  }
  if (why.untied) return `${why.rows.field} with no match in the target (${records})`;
  if (why.rows.empty) return `${why.rows.field} empty (${records})`;
  return why.rows.field === undefined
    ? `every ${why.rows.noun} (${records})`
    : `${why.rows.field}=${String(why.rows.value)} (${records})`;
}

/** Why a report says rows left to the platform were not written. */
export function leftToThePlatformReason(why: LeftToThePlatform): string {
  if (why.rows.repeats) {
    return why.through
      ? `Not written: ${why.through} may not be left empty, and the ${why.rows.noun} it names ` +
          'is not written, its occurrences are.'
      : `Not written: Salesforce makes every occurrence of a ${why.rows.noun} as it takes it, and ` +
          `the run writes those it read already, each as ${why.rows.repeats}.`;
  }
  if (isAUser(why.rows)) {
    return `Not written: ${why.through} may not be left empty, and names a user: the run copies none.`;
  }
  if (areCopies(why.rows)) {
    if (why.through) {
      return (
        `Not written: ${why.through} may not be left empty, and the ${why.rows.noun} it names ` +
        `is one ${writtenBy(why.rows)}.`
      );
    }
    return why.invitesNobody
      ? `Not written: no run sends a ${why.rows.noun}, and this one ` +
          `${invitesNobodyInWords(why.invitesNobody)}.`
      : `Not written: the platform makes a ${why.rows.noun} itself, for each user invited in the target.`;
  }
  if (why.through) {
    return (
      `Not written: ${why.through} may not be left empty, and the ${why.rows.noun} it names ` +
      'is one the platform writes itself, which no copy sends.'
    );
  }
  if (why.untied === 'address') {
    return (
      `Not written: the email in the target does not hold the address of the ${why.rows.noun}, ` +
      'and Salesforce takes no new one on an email already saved. The address (FromAddress, ' +
      'ToAddress, CcAddress or BccAddress of the email, RelationAddress of the relation) was left ' +
      "out of the run, the run's user may not read or write it, or the target held that email " +
      'before. Put that right, delete that email from the target, then run again.'
    );
  }
  if (why.untied) {
    return (
      'Not written: no match was found in the target for the contact, lead or user the ' +
      `${why.rows.noun} is tied to. The platform writes it from ${why.rows.from}, tied to nobody. ` +
      'To have it tied, take the contact or the lead with the email. A user is matched by id, or, ' +
      'when the run keeps the owners (--owners same), by username with an active one.'
    );
  }
  return why.rows.from
    ? `Not written: the platform writes each ${why.rows.noun} itself, from ${why.rows.from}.`
    : `Not written: the platform writes each ${why.rows.noun} itself, and refuses one a copy sends.`;
}

/** A lookup the rows of an object may not leave empty, and the objects it can name. */
export interface RequiredLookup {
  readonly name: string;
  readonly referenceTo: readonly string[];
}

/**
 * A rule of {@link PLATFORM_WRITTEN_ROWS} as a SOQL condition: `=` holds for
 * its rows, `!=` for the others. A rule with no field covers every row of the
 * object, one of an empty field compares with null, and a boolean is a SOQL
 * literal, not a quoted string.
 */
function ruleCondition({ field, value, empty }: PlatformWrittenRows, operator: '=' | '!='): string {
  if (field === undefined) return operator === '=' ? 'Id != null' : 'Id = null';
  if (empty) return `${assertSoqlIdentifier(field)} ${operator} null`;
  const literal =
    typeof value === 'boolean' ? String(value) : `'${sanitizeSoqlValue(value ?? '')}'`;
  return `${assertSoqlIdentifier(field)} ${operator} ${literal}`;
}

/**
 * The rows of an object the platform does not write itself, as SOQL
 * conditions: what a count of the records a run made is held to. A series is
 * not left out of it, as someone made any the org holds.
 */
export function rowsNotThePlatforms(objectApiName: string): string[] {
  return (PLATFORM_WRITTEN_ROWS[objectApiName] ?? []).map((rule) => ruleCondition(rule, '!='));
}

/**
 * The rows of an object the platform writes itself, as the SOQL condition that
 * holds of them alone: what a run that counts a table before it reads it takes
 * off it. None for an object that has none, nor for the copies of an event,
 * which are counted with its series (`calendarRowsNotSent`).
 */
export function platformRowsCondition(objectApiName: string): string | undefined {
  const [rule] = PLATFORM_WRITTEN_ROWS[objectApiName] ?? [];
  return rule === undefined || areCopies(rule) ? undefined : ruleCondition(rule, '=');
}

/** A kind of rows no copy that creates records sends, and the SOQL conditions that tell them. */
export interface RowsNotSentRule {
  readonly why: LeftToThePlatform;
  /** What holds of them, of rows the rules before it left. */
  readonly left: string;
  /** What holds of the others. */
  readonly sent: string;
}

/**
 * The rows of an object no copy that creates records sends, in the order a run
 * tells them: those the platform writes itself, the series, and the relations
 * of a series where the run `creates` the activities it leaves the series of.
 *
 * @param invitesNobody - Why the run invites no user in the target, when it does not.
 */
export function rulesOfRowsNotSent(
  objectApiName: string,
  creates: (objectApiName: string) => boolean,
  invitesNobody?: EventInvitesNobody,
): RowsNotSentRule[] {
  const rules = (PLATFORM_WRITTEN_ROWS[objectApiName] ?? []).map((rows): RowsNotSentRule => ({
    why: { rows, ...(areCopies(rows) && invitesNobody ? { invitesNobody } : {}) },
    left: ruleCondition(rows, '='),
    sent: ruleCondition(rows, '!='),
  }));
  const [series] = SERIES[objectApiName] ?? [];
  if (series) {
    const flag = String(series.field);
    rules.push({ why: { rows: series }, left: `${flag} = true`, sent: `${flag} = false` });
  }
  const through = ACTIVITY_OF_RELATION[objectApiName];
  const sent = relationsOfNoSeries(objectApiName);
  const activity = objectApiName.replace(/Relation$/, '');
  const [ofSeries] = SERIES[activity] ?? [];
  if (through && sent && ofSeries && creates(activity)) {
    const left = sent.replace(' = false', ' = true');
    rules.push({ why: { rows: ofSeries, through }, left, sent });
  }
  return rules;
}

/** What hangs from a row the platform writes itself, by the lookup it may not leave empty. */
const HANGING_FROM_THEM: Readonly<Record<string, { through: string; parent: string }>> = {
  FeedComment: { through: 'FeedItemId', parent: 'FeedItem' },
};

/**
 * The rows of an object that hang from one the platform writes itself, the
 * comments on a tracked change: why no copy of both sends them, and the SOQL
 * condition that holds of them alone. None for an object no such row has.
 */
export function hangingFromThePlatforms(
  objectApiName: string,
): { parent: string; why: LeftToThePlatform; condition: string } | undefined {
  const hanging = HANGING_FROM_THEM[objectApiName];
  const [rows] = PLATFORM_WRITTEN_ROWS[hanging?.parent ?? ''] ?? [];
  if (hanging === undefined || rows === undefined) return undefined;
  const { parent, through } = hanging;
  return {
    parent,
    why: { rows, through },
    condition: `${through} IN (SELECT Id FROM ${parent} WHERE ${ruleCondition(rows, '=')})`,
  };
}

/**
 * What a copy sends of an object, as SOQL conditions its filter is joined to
 * with AND: none of the rows the platform writes itself, and none that hang,
 * through a lookup they may not leave empty, from one of those the copy reads
 * of another of its objects. `RowsLeftToThePlatform` leaves them out as the
 * copy reads; these say it before a row is read, so a count or a sample taken
 * with them is of what the copy will send. A Seed Clone's preview counted and
 * sampled every row its filter matched: the tracked changes the clone leaves
 * to the platform, and the comments on them, among the records it said it
 * would clone.
 *
 * One level only: SOQL nests no semi-join in another, so a row that hangs from
 * a row that itself hangs from one the platform writes is left out by the copy
 * and still counted here. SOQL takes no semi-join on Event or Task either:
 * what hangs from a series is told by `relationsOfNoSeries`.
 *
 * @param requiredLookups - The lookups the object's rows may not leave empty.
 * @param copied - Every object of the copy, with the filter it is read by.
 * @param lists - Whether the source's describe holds a field of the object: a
 *   statement that names one it hides is refused whole.
 */
export function rowsACopySends(
  objectApiName: string,
  requiredLookups: readonly RequiredLookup[],
  copied: ReadonlyMap<string, string | undefined>,
  lists: (field: string) => boolean = () => true,
): string[] {
  const isOneOf = (rows: readonly PlatformWrittenRows[]): string =>
    rows.map((rule) => ruleCondition(rule, '=')).join(' OR ');
  // A field SOQL compares with != includes the rows where it is null, as the
  // copy keeps them.
  const own = rowsNoCopySends(objectApiName)
    .filter(({ field }) => field === undefined || lists(field))
    .map((rule) => ruleCondition(rule, '!='));
  const hanging = requiredLookups.flatMap((lookup) =>
    lookup.referenceTo.flatMap((parent) => {
      const rows = SERIES[parent] ? undefined : PLATFORM_WRITTEN_ROWS[parent];
      if (parent === objectApiName || !copied.has(parent) || !rows || rows.length === 0) return [];
      const filter = copied.get(parent);
      const where = filter
        ? `(${assertSoqlWhere(filter)}) AND (${isOneOf(rows)})`
        : `(${isOneOf(rows)})`;
      return [
        `${assertSoqlIdentifier(lookup.name)} NOT IN ` +
          `(SELECT Id FROM ${assertSoqlIdentifier(parent)} WHERE ${where})`,
      ];
    }),
  );
  return [...own, ...hanging];
}

/**
 * Per relation object, what its who can be: a relation to anything else is to
 * its activity's what. An event invites users and resources too.
 */
const WHO_OBJECTS: Readonly<Record<string, ReadonlySet<string>>> = {
  [TASK_RELATION]: new Set(['Contact', 'Lead']),
  [EVENT_RELATION]: new Set(['Contact', 'Lead', 'User', 'Calendar']),
};

/**
 * A task or event relation's row, with `IsWhat` said when the row no longer
 * says it and the record it names does.
 *
 * A frozen dataset's rules clear every field they keep no value of, and a
 * real dataset carried its one task relation with `IsWhat` cleared: sent, it
 * was taken for a relation to a who — "RelationId must be a contact or lead
 * when isWhat is false" — though it named a quote. A relation to anything but
 * a contact or a lead — or, for an event, a user or a resource it invites — is
 * a relation to the activity's what.
 *
 * @param relationObject - The object of the record `RelationId` names, when known.
 */
export function withTheRelationItIs(
  objectApiName: string,
  row: Record<string, unknown>,
  relationObject: string | undefined,
): Record<string, unknown> {
  const whoObjects = WHO_OBJECTS[objectApiName];
  if (!whoObjects) return row;
  const said = row['IsWhat'];
  if (said !== '' && said !== null && said !== undefined) return row;
  if (relationObject === undefined || whoObjects.has(relationObject)) return row;
  return { ...row, IsWhat: true };
}

/** The three characters every case id begins with, in every org. */
const CASE_KEY_PREFIX = '500';

/** `Case` for the id of a case, as the three characters it begins with tell. */
function caseById(id: string): string | undefined {
  return id.startsWith(CASE_KEY_PREFIX) ? 'Case' : undefined;
}

/**
 * Whether an email is on a case — the one kind whose task a copy may name:
 * its `ParentId`, which names nothing but a case, holds one, or its
 * `RelatedToId` names one.
 *
 * An email related to a case through `RelatedToId` alone is on it: inserted
 * with a case there, no `ParentId`, and the task it names, an email goes in,
 * where one related to an account is refused its task,
 * INSUFFICIENT_ACCESS_OR_READONLY. Told by `ParentId` alone, such an email was
 * sent without the task it names.
 *
 * @param objectOf - The object of the record `RelatedToId` holds: by default
 *   the one its id's first three characters tell, and for the reference ids of
 *   a frozen dataset the one the dataset's index knows.
 */
export function emailOnACase(
  row: Record<string, unknown>,
  objectOf: (id: string) => string | undefined = caseById,
): boolean {
  const parent = row['ParentId'];
  if (typeof parent === 'string' && parent !== '') return true;
  const related = row['RelatedToId'];
  return typeof related === 'string' && related !== '' && objectOf(related) === 'Case';
}

/**
 * The lookups of a row, as it is to be sent, that the platform fills in
 * itself and refuses from a copy: an email's task, unless the email is on a
 * case.
 *
 * "ActivityId can only be specified for emails on cases. It's auto-created
 * for other entities" (Object Reference, EmailMessage). Run for real, the
 * clone of an opportunity sent its one email, related to a quote, with the
 * task it names, and the target refused it — INSUFFICIENT_ACCESS_OR_READONLY,
 * "you cannot modify this field" — as it refused the same email from a frozen
 * load; cloned at a cap that left the task out, the email went in.
 *
 * And that of an email on a case that is to be tied to somebody: Salesforce
 * takes it, then deletes the task as it ties the email, and writes one a
 * contact in its place (`emailTasks.ts`).
 *
 * @param tied - Whether a relation the run writes ties the email to somebody.
 */
export function lookupsThePlatformFills(
  objectApiName: string,
  row: Record<string, unknown>,
  tied = false,
): string[] {
  return objectApiName === EMAIL_MESSAGE && (tied || !emailOnACase(row)) ? ['ActivityId'] : [];
}

/**
 * The order emails and tasks are written in, as an edge between the objects a
 * run writes: the emails first, but for those that wait for their task
 * ({@link waitsForItsTask}).
 *
 * The platform writes an email's task itself as it takes the email, when the
 * email is related to a record — none, run for real, for the emails whose
 * related quote the target never got — and refuses the task's id from a copy
 * (`lookupsThePlatformFills`). Written first, the task read from the source
 * would stand beside the platform's: two for one email. Written after, it is
 * found in the target by its email when the platform wrote one
 * ({@link tasksWrittenWithEmails}), and written when it did not.
 *
 * An email on a case names its task from the copy, as a parent, and goes in
 * once the tasks are written. The order is the email's, not the object's: a
 * run that held an email on a case wrote every task first, and the task of
 * each of its other emails related to a record then stood beside the one the
 * platform wrote with it. The order is set here, not left to how the rest of
 * the graph happens to break the tie.
 *
 * An email's relations go after the contacts and the leads they are tied to:
 * the lookup that names one may be left empty, so nothing else held them back.
 * So do the emails themselves: the copies of the people one names tell
 * whether it is to be tied, and so waits for no task.
 *
 * The relations go before the tasks: as it ties an email to its contacts,
 * Salesforce deletes the task the email names and writes one a contact.
 * Written before, the run's tasks were deleted, or stood beside those;
 * written after, they are linked to them (`emailTasks.ts`).
 *
 * And the feed after the emails, the comments and the activities: Salesforce
 * posts each to it as it takes it ({@link POSTED_UNDER}), and the post read is
 * linked to that one (`FeedPostsOfTheRun`), which is there only then.
 *
 * @param objects - The objects the run writes; an edge joins two of them only.
 */
export function emailWriteEdges(objects: ReadonlySet<string>): ForgeGraphEdge[] {
  return [
    [EMAIL_MESSAGE, TASK],
    [CONTACT, EMAIL_MESSAGE],
    [LEAD, EMAIL_MESSAGE],
    [CONTACT, EMAIL_RELATION],
    [LEAD, EMAIL_RELATION],
    [EMAIL_RELATION, TASK],
    ...Object.values(POSTED_UNDER).flatMap((causes) =>
      causes.map(({ objectApiName }) => [objectApiName, FEED_ITEM]),
    ),
  ].flatMap(([first, then]) =>
    objects.has(first) && objects.has(then)
      ? [
          {
            sourceObject: first,
            targetObject: then,
            relationshipName: `${first}Before${then}`,
            type: 'lookup' as const,
            required: true,
          },
        ]
      : [],
  );
}

/**
 * Whether an email goes in after the task it names, rather than before the
 * tasks with the others (`emailWriteEdges`): it is on a case, so it names its
 * task from the copy (`lookupsThePlatformFills`), and it names one. A run that
 * writes tasks after its emails holds such an email back until they are in,
 * when the task it names has an id in the target.
 *
 * @param objectOf - As for {@link emailOnACase}.
 */
export function waitsForItsTask(
  row: Record<string, unknown>,
  objectOf?: (id: string) => string | undefined,
): boolean {
  const task = row['ActivityId'];
  return typeof task === 'string' && task !== '' && emailOnACase(row, objectOf);
}

/** Ids per `IN` list when the target is asked about the records a run wrote. */
const WRITTEN_CHUNK = 200;

/**
 * The task the platform wrote with each of the emails `ids`, by the email's
 * id: the task each names, read from the target once the emails are in. An
 * email the platform gave no task is not listed.
 */
export async function tasksWrittenWithEmails(
  query: SoqlQuery,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (let i = 0; i < ids.length; i += WRITTEN_CHUNK) {
    const inList = ids
      .slice(i, i + WRITTEN_CHUNK)
      .map((id) => `'${sanitizeSoqlValue(id)}'`)
      .join(', ');
    const rows = await query(`SELECT Id, ActivityId FROM ${EMAIL_MESSAGE} WHERE Id IN (${inList})`);
    for (const row of rows) {
      const task = row['ActivityId'];
      if (typeof row['Id'] === 'string' && typeof task === 'string' && task !== '') {
        found.set(row['Id'], task);
      }
    }
  }
  return found;
}

/** An account: a person account is one of a person account record type. */
export const ACCOUNT = 'Account';

/** A contact: the platform writes one with each person account. */
export const CONTACT = 'Contact';

/** A lead: an email can be tied to one, as to a contact. */
export const LEAD = 'Lead';

/** A person account's lookup at the contact the platform writes with it. */
export const PERSON_CONTACT_FIELD = 'PersonContactId';

/** The flag of an account, and of a contact, that tells a person account's. */
export const PERSON_ACCOUNT_FLAG = 'IsPersonAccount';

/**
 * Whether a row read of an account or a contact is a person account's: its
 * `IsPersonAccount`, as the API answers it — a boolean, the text of one, or a
 * number. An org without person accounts has no such field, and none of its
 * rows is one.
 */
export function isPersonAccountRow(row: Record<string, unknown>): boolean {
  const flag = row[PERSON_ACCOUNT_FLAG];
  return flag === true || flag === 'true' || flag === 1;
}

/**
 * The kind a row of an account goes in as.
 *
 * @param row - The row as the source holds it, `IsPersonAccount` included.
 * @param asBusiness - Whether the target takes a person account's row as a business account.
 */
export function accountKindOf(row: Record<string, unknown>, asBusiness: boolean): AccountKind {
  if (!isPersonAccountRow(row)) return 'business';
  return asBusiness ? 'personAsBusiness' : 'person';
}

/**
 * Whether a row of an account that goes in as `kind` is held to a field
 * {@link accountKindRequiring} says `required` of: a person account the target
 * takes as a business one keeps its name, and is held to it.
 */
export function heldToAccountKind(required: 'business' | 'person', kind: AccountKind): boolean {
  return required === 'person' ? kind === 'person' : kind !== 'person';
}

/**
 * The order accounts and contacts are written in, as an edge between the
 * objects a run writes, when the source describes person accounts: the
 * accounts first.
 *
 * The platform writes a person account's contact itself as it takes the
 * account, and links the two by the account's `PersonContactId`, a field
 * neither an insert nor an update sets (Salesforce Help, "Obtain the Contact
 * ID for a Person Account": a person account has an account id and a contact
 * id, the second read as `PersonContactId`). The contact is the account's to
 * create and to delete, though an update may change it: "You can modify a
 * person contact but you can't create or delete a person contact … Instead,
 * delete or modify the account" (SOAP API Developer Guide, "Person Account
 * Record Types"). A copy sent on its own, without its account, would stand as
 * a contact of its own beside the platform's. So the contact of a person
 * account is not sent where the target writes one with the account: written
 * after the accounts, it is found as the platform wrote it
 * (`personContactsOfAccounts`) and linked to it, which written before the
 * accounts it could not be. One the target wrote none for — it has no person
 * accounts, or holds the account as a business one — goes in as a contact of
 * its own. The order is set here, not left to how the rest of the graph
 * happens to break the tie: an account pointing at its key contact puts the
 * two in a cycle.
 *
 * @param objects - The objects the run writes; the edge joins two of them only.
 * @param fieldsOf - The source fields of the objects the run has described:
 *   only an org with person accounts describes the account's lookup at its
 *   contact, or the contact's flag.
 */
export function personAccountWriteEdges(
  objects: ReadonlySet<string>,
  fieldsOf: ReadonlyMap<string, ReadonlyArray<{ readonly name: string }>>,
): ForgeGraphEdge[] {
  if (!objects.has(ACCOUNT) || !objects.has(CONTACT)) return [];
  const described =
    fieldsOf.get(ACCOUNT)?.some((f) => f.name === PERSON_CONTACT_FIELD) === true ||
    fieldsOf.get(CONTACT)?.some((f) => f.name === PERSON_ACCOUNT_FLAG) === true;
  if (!described) return [];
  return [
    {
      sourceObject: ACCOUNT,
      targetObject: CONTACT,
      relationshipName: `${ACCOUNT}Before${CONTACT}`,
      type: 'lookup',
      required: true,
    },
  ];
}

/** A field of a describe, as much as {@link contactRelationWriteEdges} reads of it. */
export interface LookupOfAnAccount {
  readonly name: string;
  readonly isReference?: boolean;
  readonly referenceTo?: readonly string[];
  readonly nillable?: boolean;
  readonly createable?: boolean;
  readonly updateable?: boolean;
}

/**
 * The order accounts and contacts are written in, as an edge between the
 * objects a run writes, when it writes the relations between them too and
 * writes each object as it reads it: the accounts first.
 *
 * A contact without an account is private, and the target takes no relation
 * of it ("You can't associate a private contact with an account"). A run that
 * writes each object as it reads it gives a contact the account it went
 * without only once every object is written, after the relations. An account
 * pointing at one of its contacts puts the two in a cycle, which the graph's
 * order of its nodes broke: a clone of whole tables named from Contact wrote
 * the contacts first, without their account, and the target refused every
 * relation. Written after the accounts, each contact goes in with its
 * account, the platform writes its direct relation as it takes it, and the
 * account's lookup at its contact is the one the second pass fills in: run
 * for real, the same clone from records wrote its accounts first, its
 * contacts with their account, and "2 written by the platform with their
 * contact".
 *
 * None when the account cannot go first: a lookup of it at Contact it may not
 * leave empty, or that only an insert sets, which the second pass could not
 * fill in; a chain of lookups no row may leave empty from Contact to Account;
 * or the account's fields unread, which leaves both unknown.
 *
 * @param objects - The objects the run writes.
 * @param fieldsOf - The source fields of the objects the run has described.
 * @param edges - The graph's edges: those no row may go without order the write.
 */
export function contactRelationWriteEdges(
  objects: ReadonlySet<string>,
  fieldsOf: ReadonlyMap<string, readonly LookupOfAnAccount[]>,
  edges: readonly ForgeGraphEdge[],
): ForgeGraphEdge[] {
  if (![ACCOUNT, CONTACT, ACCOUNT_CONTACT_RELATION].every((object) => objects.has(object))) {
    return [];
  }
  const ofTheAccount = fieldsOf.get(ACCOUNT);
  if (!ofTheAccount) return [];
  const atItsContact = ofTheAccount.filter(
    (f) => f.isReference === true && (f.referenceTo ?? []).includes(CONTACT) && isSettableField(f),
  );
  if (
    atItsContact.some((f) => isRequiredLookup(ACCOUNT, f.name, f.nillable) || isInsertOnlyField(f))
  ) {
    return [];
  }
  // The lookups no row may go without, by parent: Contact must not reach Account through them.
  const children = new Map<string, Set<string>>();
  const needs = (parent: string, child: string): void => {
    if (parent === child || !objects.has(parent) || !objects.has(child)) return;
    children.set(parent, (children.get(parent) ?? new Set()).add(child));
  };
  for (const edge of edges) {
    if (edge.required === true && edge.settable !== false)
      needs(edge.sourceObject, edge.targetObject);
  }
  for (const [child, fields] of fieldsOf) {
    for (const f of fields) {
      if (
        f.isReference !== true ||
        !isSettableField(f) ||
        !isRequiredLookup(child, f.name, f.nillable)
      ) {
        continue;
      }
      for (const parent of f.referenceTo ?? []) needs(parent, child);
    }
  }
  const reached = new Set<string>([CONTACT]);
  for (const object of reached) for (const child of children.get(object) ?? []) reached.add(child);
  if (reached.has(ACCOUNT)) return [];
  return [
    {
      sourceObject: ACCOUNT,
      targetObject: CONTACT,
      relationshipName: `${ACCOUNT}Before${CONTACT}OfTheirRelations`,
      type: 'lookup',
      required: true,
    },
  ];
}

/**
 * {@link contactRelationWriteEdges} from the graph alone, as the plan says the
 * order before any field is described: the account's lookups at Contact as
 * its edges tell them — required, or set by an insert only — and its fields
 * described no further. For the plan of a run that writes each object as it
 * reads it; a clone from records sets no such order.
 */
export function contactRelationWriteEdgesOfTheGraph(
  graph: Pick<ForgeGraph, 'nodes' | 'edges'>,
): ForgeGraphEdge[] {
  const objects = new Set(graph.nodes.filter((n) => n.included).map((n) => n.objectApiName));
  const atItsContact = graph.edges
    .filter((e) => e.sourceObject === CONTACT && e.targetObject === ACCOUNT)
    .map((e): LookupOfAnAccount => ({
      name: e.relationshipName,
      isReference: true,
      referenceTo: [CONTACT],
      nillable: e.required !== true,
      ...(e.settable === false ? { createable: false, updateable: false } : {}),
      ...(e.insertOnly === true ? { createable: true, updateable: false } : {}),
    }));
  return contactRelationWriteEdges(objects, new Map([[ACCOUNT, atItsContact]]), graph.edges);
}

/** The query that reads, for each of the accounts `ids`, the contact the platform wrote with it. */
export function personContactsSoql(ids: readonly string[]): string {
  const inList = ids.map((id) => `'${sanitizeSoqlValue(id)}'`).join(', ');
  return `SELECT Id, ${PERSON_CONTACT_FIELD} FROM ${ACCOUNT} WHERE Id IN (${inList})`;
}

const PERSON_CONTACTS_SOQL_RE = new RegExp(
  `^SELECT Id, ${PERSON_CONTACT_FIELD} FROM ${ACCOUNT} WHERE Id IN \\((.*)\\)$`,
);

/**
 * The accounts a query of {@link personContactsSoql} asks about, in the order
 * it names them; undefined for any other query. What answers that query in
 * place of the target — a rehearsal, which wrote no account — reads it so.
 */
export function accountsOfPersonContactsSoql(soql: string): string[] | undefined {
  const asked = PERSON_CONTACTS_SOQL_RE.exec(soql);
  if (!asked) return undefined;
  return [...asked[1].matchAll(/'([^']*)'/g)].map(([, id]) => id);
}

/**
 * The contact the platform wrote with each of the accounts `ids`, by the
 * account's id, read from the target once they are in: written by the run, or
 * found there and linked. An account that is no person account has none, and
 * is not listed.
 *
 * That contact is the account's for as long as the account is there. A copy
 * can create none and delete none on its own; the platform deletes it with its
 * account, and it "is the only contact record that can be associated directly
 * with the person account" (SOAP API Developer Guide, "Person Account Record
 * Types": "You can modify a person contact but you can't create or delete a
 * person contact … Instead, delete or modify the account"). A removal of a
 * copy's records, or a reload's purge, never sends its delete: it goes when
 * its account does.
 */
export async function personContactsOfAccounts(
  query: SoqlQuery,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (let i = 0; i < ids.length; i += WRITTEN_CHUNK) {
    const rows = await query(personContactsSoql(ids.slice(i, i + WRITTEN_CHUNK)));
    for (const row of rows) {
      const contact = row[PERSON_CONTACT_FIELD];
      if (typeof row['Id'] === 'string' && typeof contact === 'string' && contact !== '') {
        found.set(row['Id'], contact);
      }
    }
  }
  return found;
}

/** An opportunity's team member: a user `UserId` names, with a role and an access. */
export const OPPORTUNITY_TEAM_MEMBER = 'OpportunityTeamMember';

/** A share of an opportunity's amount, credited to the team member `SplitOwnerId` names. */
export const OPPORTUNITY_SPLIT = 'OpportunitySplit';

/** The opportunity a team member or a split is of. */
const OPPORTUNITY = 'Opportunity';

/** A split's type, which no copy writes: the target has its own, matched by name. */
const SPLIT_TYPE = 'OpportunitySplitType';

/** A split's lookup at its type. */
const SPLIT_TYPE_FIELD = 'SplitTypeId';

/** Per object of an opportunity's team, the lookup at the user each row is of. */
export const TEAM_USER_FIELD: Readonly<Record<string, string>> = {
  [OPPORTUNITY_TEAM_MEMBER]: 'UserId',
  [OPPORTUNITY_SPLIT]: 'SplitOwnerId',
};

/** Whether rows of `objectApiName` are of an opportunity's team: its members, or its splits. */
export function isOpportunityTeamObject(objectApiName: string): boolean {
  return TEAM_USER_FIELD[objectApiName] !== undefined;
}

/**
 * What the platform writes a row of `objectApiName` with, in the words the
 * line of each object says it: an email's task and its relations, a person
 * account's contact, a contact's direct relation, the relation of a task's or
 * an event's who, the owner's member and split of an opportunity, the role of
 * the contact an opportunity goes in with, the post of a record created or of
 * an email under it.
 */
export function writtenWithWords(objectApiName: string): string {
  if (objectApiName === 'Task' || objectApiName === EMAIL_RELATION) return 'their email';
  if (objectApiName === 'Contact') return 'their person account';
  if (objectApiName === ACCOUNT_CONTACT_RELATION) return 'their contact';
  if (objectApiName === TASK_RELATION) return 'their task';
  if (objectApiName === EVENT_RELATION) return 'their event';
  if (objectApiName === FEED_ITEM) return 'the record or the email they tell of';
  if (objectApiName === OPPORTUNITY_CONTACT_ROLE) return 'their opportunity, for its contact';
  return 'their opportunity, for its owner';
}

/** A contact's role on an opportunity. */
export const OPPORTUNITY_CONTACT_ROLE = 'OpportunityContactRole';

/**
 * An opportunity's lookup at its primary contact, and a contact role's at its
 * contact: on the opportunity, the contact of its primary contact role, which
 * an insert sets and no update does (createable, not updateable, in a real
 * org's describe).
 */
export const CONTACT_FIELD = 'ContactId';

/** Whether `field` of `objectApiName` is an opportunity's contact: that of its primary contact role. */
export const isPrimaryContact = (objectApiName: string, field: string): boolean =>
  objectApiName === 'Opportunity' && field === CONTACT_FIELD;

/**
 * What fills in, once its record is in the target as `targetId`, a lookup no
 * update sets, as a sentence that follows what is said of it; empty when
 * nothing does.
 *
 * "Read-only field that is derived from the opportunity contact role … To
 * update the value in this field, change the IsPrimary flag on the
 * OpportunityContactRole associated with this opportunity" (Object Reference,
 * Opportunity, `ContactId`).
 */
export function whatFillsItIn(objectApiName: string, field: string, targetId: string): string {
  return isPrimaryContact(objectApiName, field)
    ? ". The platform fills it in from the opportunity's primary contact role: add contact " +
        `${targetId} to the Contact Roles of this opportunity, as the primary one.`
    : '';
}

/** Whether a role row is its opportunity's primary one: `IsPrimary`, as the API answers it. */
export const isPrimaryRole = (row: Record<string, unknown>): boolean =>
  row['IsPrimary'] === true || row['IsPrimary'] === 'true';

/**
 * Of the contact roles `rows` a copy read, the one the platform writes itself
 * with each opportunity the copy sends with a contact, by its index in
 * `rows`: of that opportunity and that contact, the primary one first, one an
 * opportunity at most.
 *
 * Learnt in a real org. An opportunity inserted with its `ContactId` is given
 * by the platform, as it is taken, a contact role of that contact, primary,
 * with no role. The clone of an opportunity with its contact and its one
 * contact role — primary, Decision Maker — left the target two: the
 * platform's, written the second the opportunity went in by the user the run
 * writes as, and the run's two seconds later. The source's `ContactId` is the
 * contact of its primary role, so that role is the one the platform's stands
 * for; a role of another contact is no copy of it, and goes in as read.
 *
 * @param rows - The contact roles, as the copy will send them or as read.
 * @param sentWith - The contact an opportunity, named as the rows name it,
 *   goes in with, in the ids the rows give their contacts; nothing for one
 *   sent without one, or that is not the copy's to send.
 */
export function rolesThePlatformWrites(
  rows: readonly Record<string, unknown>[],
  sentWith: (opportunity: string) => string | undefined,
): number[] {
  /** Per opportunity, the index of the row of its contact, the primary one first. */
  const chosen = new Map<string, number>();
  rows.forEach((row, index) => {
    const opportunity = textOf(row, 'OpportunityId');
    const contact = textOf(row, CONTACT_FIELD);
    if (opportunity === undefined || contact === undefined) return;
    const sent = sentWith(opportunity);
    if (sent === undefined || idKey(sent) !== idKey(contact)) return;
    const key = idKey(opportunity);
    const before = chosen.get(key);
    if (before === undefined || (!isPrimaryRole(rows[before]) && isPrimaryRole(row))) {
      chosen.set(key, index);
    }
  });
  return [...chosen.values()].sort((a, b) => a - b);
}

/**
 * What the read of the roles asks of each besides what pairs it with a row:
 * who made it and when, and who made its opportunity and when, which tell
 * the platform's role from one made after it ({@link madeWithItsOpportunity}).
 */
const MADE_WITH_COLUMNS = [
  'CreatedDate',
  'CreatedById',
  'Opportunity.CreatedDate',
  'Opportunity.CreatedById',
] as const;

/**
 * The query that reads the contact roles the target holds of the opportunities
 * `ids`, with `fields` besides the ones that pair them with a row and tell who
 * made them, the oldest first.
 */
export function contactRolesSoql(ids: readonly string[], fields: readonly string[] = []): string {
  const pairing = ['Id', 'OpportunityId', CONTACT_FIELD];
  const told: readonly string[] = [...pairing, ...MADE_WITH_COLUMNS];
  const columns = [
    ...pairing,
    ...MADE_WITH_COLUMNS,
    ...fields.filter((field) => !told.includes(field)).map(assertSoqlIdentifier),
  ].join(', ');
  return (
    `SELECT ${columns} FROM ${OPPORTUNITY_CONTACT_ROLE} WHERE OpportunityId IN ${inListOf(ids)} ` +
    'ORDER BY CreatedDate, Id'
  );
}

const CONTACT_ROLES_SOQL_RE =
  /^SELECT Id, OpportunityId, ContactId, CreatedDate, CreatedById, Opportunity\.CreatedDate, Opportunity\.CreatedById((?:, \w+)*) FROM OpportunityContactRole WHERE OpportunityId IN (\(.*\)) ORDER BY CreatedDate, Id$/;

/**
 * The fields besides those that pair a role and the opportunities a query of
 * {@link contactRolesSoql} asks about; undefined for any other query. What
 * answers it in place of the target — a rehearsal, which wrote no
 * opportunity — reads it so.
 */
export function contactRolesOfSoql(
  soql: string,
): { fields: string[]; opportunities: string[] } | undefined {
  const asked = CONTACT_ROLES_SOQL_RE.exec(soql);
  if (!asked) return undefined;
  const [, tail, list] = asked;
  return {
    fields: tail.split(', ').filter((field) => field !== ''),
    opportunities: idsOfInList(list),
  };
}

/**
 * The contact roles the target holds of the opportunities `ids`, read with
 * `fields` besides: a statement per two hundred opportunities.
 */
export async function contactRolesOf(
  query: SoqlQuery,
  ids: readonly string[],
  fields: readonly string[] = [],
): Promise<Array<Record<string, unknown>>> {
  const read: Array<Record<string, unknown>> = [];
  for (let i = 0; i < ids.length; i += WRITTEN_CHUNK) {
    read.push(...(await query(contactRolesSoql(ids.slice(i, i + WRITTEN_CHUNK), fields))));
  }
  return read;
}

/**
 * How many seconds after its opportunity the platform's contact role may be
 * dated: one save, seen to span the turn of a second. A role made by hand
 * under the copy, four seconds later in a real org, stays apart.
 */
const SAVE_SPAN_SECONDS = 1;

/** A date-time the org answers, to the second; NaN for anything else. */
const secondOf = (value: unknown): number =>
  typeof value === 'string' && value !== '' ? Math.floor(Date.parse(value) / 1000) : Number.NaN;

/**
 * Whether a contact role read with {@link contactRolesSoql} was made with its
 * opportunity: by the same user, dated the same second or the next. The
 * platform writes its role as it takes the opportunity, in the same save, as
 * the user the run writes as. In a real org both were mostly dated to the
 * second alike, but a save that spans the turn of a second dated the role
 * one second after its opportunity (10:51:04 and 10:51:05), and the run, not
 * finding the platform's role, wrote a second one of the same contact.
 *
 * Learnt in a real org. A clone stopped after its opportunity; a role of the
 * same contact, Influencer, was made by hand under the copy four seconds
 * later, as the run's user; the clone, taken up, read the roles of the copy
 * with no order asked, the org answered the hand-made one first, and the
 * resume linked it, gave it the source's role, Decision Maker, and left the
 * platform's with none. Of five such reads, the org answered so once.
 */
export function madeWithItsOpportunity(role: Readonly<Record<string, unknown>>): boolean {
  const opportunity = role['Opportunity'];
  if (typeof opportunity !== 'object' || opportunity === null) return false;
  const made = opportunity as Readonly<Record<string, unknown>>;
  const by = textOf(role, 'CreatedById');
  const itsBy = textOf(made, 'CreatedById');
  const at = secondOf(role['CreatedDate']);
  const itsAt = secondOf(made['CreatedDate']);
  return (
    by !== undefined &&
    itsBy !== undefined &&
    idKey(by) === idKey(itsBy) &&
    !Number.isNaN(at) &&
    !Number.isNaN(itsAt) &&
    at - itsAt >= 0 &&
    at - itsAt <= SAVE_SPAN_SECONDS
  );
}

/** What pairing the roles a copy sends with the target's found: see {@link platformRolesOf}. */
export interface PlatformRolesFound {
  /** The platform's record of each row it was found for, by the row's index. */
  readonly found: Map<number, Readonly<Record<string, unknown>>>;
  /**
   * The rows whose opportunity holds more than one role of their contact
   * made with it, by index: none is linked, the row goes in as written, and
   * what the run says says why.
   */
  readonly alike: number[];
}

/**
 * Of the contact roles `held` the target holds, the one the platform wrote
 * for each row of `paired` — under its opportunity, of its contact, both in
 * the target's ids, made with the opportunity ({@link madeWithItsOpportunity})
 * — by the row's index. A record is one row's only. A row no record is
 * found for is not listed: it goes in as written.
 *
 * Never a role made later: one a user or the target's automation made after
 * the opportunity, under it, for the same contact, is theirs, and given the
 * source's fields it would lose its own. Two or more made with it, which
 * nothing tells apart — the target's automation writing a role for the
 * opportunity's contact in the same save — link none: the row goes in as
 * written, as a role not looked up does, and is listed in `alike`.
 */
export function platformRolesOf(
  paired: ReadonlyMap<number, { readonly opportunity: string; readonly contact: string }>,
  held: ReadonlyArray<Readonly<Record<string, unknown>>>,
): PlatformRolesFound {
  const free = new Map<string, Array<Readonly<Record<string, unknown>>>>();
  for (const record of held) {
    const id = textOf(record, 'Id');
    const opportunity = textOf(record, 'OpportunityId');
    const contact = textOf(record, CONTACT_FIELD);
    if (!id || !opportunity || !contact || !madeWithItsOpportunity(record)) continue;
    const key = `${idKey(opportunity)}:${idKey(contact)}`;
    free.set(key, [...(free.get(key) ?? []), record]);
  }
  const found = new Map<number, Readonly<Record<string, unknown>>>();
  const alike: number[] = [];
  for (const [index, { opportunity, contact }] of paired) {
    const records = free.get(`${idKey(opportunity)}:${idKey(contact)}`) ?? [];
    if (records.length > 1) alike.push(index);
    else if (records.length === 1) found.set(index, records[0]);
  }
  return { found, alike };
}

/**
 * What a copy says of `count` contact roles {@link platformRolesOf} found
 * more than one record of the platform's for, in the words of the line that
 * says it: written as read, or as a seed generated them.
 */
export function rolesMadeAlikeWords(count: number, writtenAs = 'read'): string {
  return (
    `${count} contact role(s) not linked to the one the platform wrote with their ` +
    `opportunity, so written as ${writtenAs}: the target holds more than one role of their contact ` +
    'under it made with it, within a second, by the same user, and nothing tells which the ' +
    'platform wrote. The opportunity holds the role of its contact more than once.'
  );
}

/** The user a rehearsal or a dry run names as the one its planned records are made by. */
const PLANNED_BY = 'the user the run writes as';

/**
 * A contact role a rehearsal or a dry run answers the read of the roles with
 * in place of the target, for an opportunity it planned: dated as the
 * platform dates its own, made with that opportunity, at `at`, by the user
 * the run writes as, which none of them knows and both name alike.
 */
export function asMadeWithItsOpportunity(
  role: Readonly<Record<string, unknown>>,
  at: string,
): Record<string, unknown> {
  const made = { CreatedDate: at, CreatedById: PLANNED_BY };
  return { ...role, ...made, Opportunity: { ...made } };
}

/**
 * Of the contact roles a copy is about to send, the record the platform wrote
 * itself for each with an opportunity the copy created with a contact, read
 * from the target, by the role's index: of that opportunity and that contact,
 * the primary role first, one an opportunity (`rolesThePlatformWrites`), made
 * with it ({@link platformRolesOf}). A role no record is found for is not
 * listed: it goes in as sent; nor one whose opportunity holds several made
 * with it, which goes in as sent and is listed in `alike`. What a copy that
 * does not hold the opportunity's source row asks — a Seed clone, a Sync —
 * with the ids it sends.
 *
 * @param rows - The roles as they are to be sent: `OpportunityId` and
 *   `ContactId` in the target's ids, `IsPrimary` as read.
 * @param sentWith - The contact, in the target's ids, an opportunity the copy
 *   created went in with, by the opportunity's id in the target; nothing for
 *   one sent without one, or the copy did not create.
 * @param fields - Fields read besides those that pair a role with a row.
 */
export async function rolesThePlatformWrote(
  query: SoqlQuery,
  rows: readonly Record<string, unknown>[],
  sentWith: (opportunity: string) => string | undefined,
  fields: readonly string[] = [],
): Promise<PlatformRolesFound> {
  const chosen = rolesThePlatformWrites(rows, sentWith);
  if (chosen.length === 0) return { found: new Map(), alike: [] };
  const paired = new Map(
    chosen.map((index) => [
      index,
      {
        opportunity: String(rows[index]['OpportunityId']),
        contact: String(rows[index][CONTACT_FIELD]),
      },
    ]),
  );
  const held = await contactRolesOf(
    query,
    [...new Set([...paired.values()].map(({ opportunity }) => opportunity))],
    fields,
  );
  return platformRolesOf(paired, held);
}

/**
 * The order an opportunity's team members and its splits are written in, as
 * an edge between the objects a run writes: the members first.
 *
 * A split goes in only for a member of the team: in a real org with Team
 * Selling and Splits on, a split of a user not on it was refused —
 * `INVALID_CROSS_REFERENCE_KEY`, "You can't create an Opportunity Split for a
 * user unless they're part of the opportunity team" — and the same split went
 * in once the member was written. Nothing in a split names a member, so the
 * graph orders nothing between the two: a clone wrote the splits first.
 *
 * @param objects - The objects the run writes; the edge joins two of them only.
 */
export function opportunityTeamWriteEdges(objects: ReadonlySet<string>): ForgeGraphEdge[] {
  if (!objects.has(OPPORTUNITY_TEAM_MEMBER) || !objects.has(OPPORTUNITY_SPLIT)) return [];
  return [
    {
      sourceObject: OPPORTUNITY_TEAM_MEMBER,
      targetObject: OPPORTUNITY_SPLIT,
      relationshipName: `${OPPORTUNITY_TEAM_MEMBER}Before${OPPORTUNITY_SPLIT}`,
      type: 'lookup',
      required: true,
    },
  ];
}

/**
 * What the platform writes on the owner's member and splits besides their
 * lookups, as it takes an opportunity: read in a real org with Team Selling
 * and Splits on, the member's role "Opportunity Owner" and its access All; a
 * split, its percentage alone.
 */
export const WRITTEN_BY_THE_PLATFORM: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  [OPPORTUNITY_TEAM_MEMBER]: {
    TeamMemberRole: 'Opportunity Owner',
    OpportunityAccessLevel: 'All',
  },
  [OPPORTUNITY_SPLIT]: {},
};

/**
 * Whether what the platform's own member or split holds of `field` is known
 * without reading it: a standard field, which it writes as
 * {@link WRITTEN_BY_THE_PLATFORM} says or leaves empty. A custom field may hold
 * the default value the target gives it, which only the target's record says.
 */
const knownOfThePlatformsRecord = (field: string): boolean => !/__c$/i.test(field);

/**
 * Fields of a team's row a link to the target's record is never said to go
 * without: the platform sets them. A split's percentage and amount follow the
 * splits of the other members — the owner's Revenue split at 100 % went to
 * 60 % once a member's 40 % was written — and a row's currency its
 * opportunity's.
 */
const SET_BY_THE_PLATFORM: ReadonlySet<string> = new Set([
  'SplitPercentage',
  'SplitAmount',
  'CurrencyIsoCode',
]);

/** The query that reads the owner of opportunities, ending with `IN `. */
const OPPORTUNITY_OWNERS_SOQL = `SELECT Id, OwnerId FROM ${OPPORTUNITY} WHERE Id IN `;

/** The query that reads the target's active split types. */
export const ACTIVE_SPLIT_TYPES_SOQL = `SELECT Id, DeveloperName, IsTotalValidated FROM ${SPLIT_TYPE} WHERE IsActive = true`;

/** An `IN` list of `ids`, in parentheses. */
const inListOf = (ids: readonly string[]): string =>
  `(${ids.map((id) => `'${sanitizeSoqlValue(id)}'`).join(', ')})`;

/** The ids an `IN (…)` list names, in its order. */
export const idsOfInList = (list: string): string[] =>
  [...list.matchAll(/'([^']*)'/g)].map(([, id]) => id);

/** The query that reads the owner of each of the opportunities `ids`. */
export function opportunityOwnersSoql(ids: readonly string[]): string {
  return `${OPPORTUNITY_OWNERS_SOQL}${inListOf(ids)}`;
}

/**
 * The opportunities a query of {@link opportunityOwnersSoql} asks about, in
 * the order it names them; undefined for any other query. What answers that
 * query in place of the target — a rehearsal, which wrote no opportunity —
 * reads it so.
 */
export function opportunitiesOfOwnersSoql(soql: string): string[] | undefined {
  if (!soql.startsWith(OPPORTUNITY_OWNERS_SOQL)) return undefined;
  const list = soql.slice(OPPORTUNITY_OWNERS_SOQL.length);
  return /^\(.*\)$/.test(list) ? idsOfInList(list) : undefined;
}

/**
 * The query that reads what the target holds of the teams of opportunities —
 * their members, or their splits — with `fields` besides, ending with `IN `.
 */
function teamOfOpportunitiesSoql(objectApiName: string, fields: readonly string[]): string {
  const userField = TEAM_USER_FIELD[objectApiName];
  const lookups = objectApiName === OPPORTUNITY_SPLIT ? [userField, SPLIT_TYPE_FIELD] : [userField];
  return (
    `SELECT ${['Id', 'OpportunityId', ...lookups, ...fields].join(', ')} ` +
    `FROM ${objectApiName} WHERE OpportunityId IN `
  );
}

/** The same query, of the opportunities `ids`. */
export function opportunityTeamSoql(
  objectApiName: string,
  fields: readonly string[],
  ids: readonly string[],
): string {
  return `${teamOfOpportunitiesSoql(objectApiName, fields)}${inListOf(ids)}`;
}

const OPPORTUNITY_TEAM_SOQL_RE =
  /^SELECT Id, OpportunityId, (?:UserId|SplitOwnerId, SplitTypeId)((?:, \w+)*) FROM (OpportunityTeamMember|OpportunitySplit) WHERE OpportunityId IN (\(.*\))$/;

/**
 * The object, the fields besides its lookups and the opportunities a query
 * of {@link opportunityTeamSoql} asks about; undefined for any other query.
 * What answers it in place of the target — a rehearsal — reads it so.
 */
export function opportunityTeamOfSoql(
  soql: string,
): { objectApiName: string; fields: string[]; opportunities: string[] } | undefined {
  const asked = OPPORTUNITY_TEAM_SOQL_RE.exec(soql);
  if (!asked) return undefined;
  const [, tail, objectApiName, list] = asked;
  return {
    objectApiName,
    fields: tail.split(', ').filter((field) => field !== ''),
    opportunities: idsOfInList(list),
  };
}

/** What a copy reads of the two orgs to write an opportunity's team. */
export interface OpportunityTeamOrgs {
  readonly source: SoqlQuery;
  readonly target: SoqlQuery;
  /** The target's record the run wrote, or linked to, for a source id. */
  readonly targetIdOf: (sourceId: string) => string | undefined;
  /** The target's user the run maps a source user to, as it maps the owners of its records. */
  readonly mappedUser: (sourceUserId: string) => string | undefined;
  /**
   * The user a decision of the run gives the user lookup where a row leaves
   * it empty: that of a row of another user the target has no counterpart of,
   * which goes in as that user's, as a row of a mapped user does.
   */
  readonly defaultUser?: string;
  /**
   * The fields besides its lookups the run writes a row with: those a row
   * linked to the target's record is said to go without, when it gives one a
   * value the target's record does not hold.
   */
  readonly written?: readonly string[];
  /**
   * Set by a simulation, which wrote no opportunity: the owner each of them
   * would get in the target, in place of the one read there, and an id of the
   * simulation's own for each record the platform would write with one.
   */
  readonly simulated?: {
    readonly ownerOf: (sourceOwnerId: string) => string;
    readonly idFor: () => string;
  };
}

/** Why a row of an opportunity's team is not written, and the lookup that says it. */
export interface TeamRowNotWritten {
  readonly field: string;
  readonly parentObject: string;
  readonly why: string;
}

/** What a copy does with the rows of an opportunity's team it read. */
export interface OpportunityTeamRows {
  /**
   * The rows to write, each with its lookups as the target has them: its
   * user, and a split's type. Their lookups are none the run's ids map.
   */
  readonly lookups: Map<Record<string, unknown>, Readonly<Record<string, string>>>;
  /**
   * The rows the target holds already, each with the target's id: the
   * owner's member and split the platform wrote with the opportunity, or one
   * the team of an opportunity the target held has. `owners` is set for those
   * of the target opportunity's owner; `notKept` names the fields of
   * {@link OpportunityTeamOrgs.written} the row gives a value the target's
   * record does not hold, which keeps its own. A simulation, which reads no
   * record of the target, names in `unread` those it gives a value whose
   * record it cannot tell: a custom field of the platform's member or split,
   * which may hold the target's default.
   */
  readonly linked: Map<
    Record<string, unknown>,
    {
      readonly id: string;
      readonly owners: boolean;
      readonly notKept: readonly string[];
      readonly unread?: readonly string[];
    }
  >;
  /** The rows not written, each with why. */
  readonly held: Map<Record<string, unknown>, TeamRowNotWritten>;
  /** The rows of `lookups` that go in as the user a decision gives ({@link OpportunityTeamOrgs.defaultUser}). */
  readonly defaulted: Set<Record<string, unknown>>;
}

/** An id as a key that its 15- and its 18-character forms share. */
const idKey = (id: string): string => id.slice(0, 15);

/** The rows of `soql` asked of `ids`, `IN` list by `IN` list: `soql` ends with `IN `. */
async function rowsOfIds(
  query: SoqlQuery,
  soql: string,
  ids: readonly string[],
): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];
  for (let i = 0; i < ids.length; i += WRITTEN_CHUNK) {
    const inList = ids
      .slice(i, i + WRITTEN_CHUNK)
      .map((id) => `'${sanitizeSoqlValue(id)}'`)
      .join(', ');
    rows.push(...(await query(`${soql}(${inList})`)));
  }
  return rows;
}

/** Per id, the value of `field` a row read of it holds, by {@link idKey}. */
function byId(rows: readonly Record<string, unknown>[], field: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const row of rows) {
    const value = row[field];
    if (typeof row['Id'] === 'string' && typeof value === 'string' && value !== '') {
      found.set(idKey(row['Id']), value);
    }
  }
  return found;
}

/** The text of a row's field, or nothing. */
const textOf = (row: Record<string, unknown>, field: string): string | undefined => {
  const value = row[field];
  return typeof value === 'string' && value !== '' ? value : undefined;
};

/**
 * What a copy does with the team members or the splits of opportunities it
 * read (`objectApiName` says which), whose opportunity it wrote or linked to:
 * each linked to the record the target holds, written with its user and type
 * as the target has them, or held back with why. A row whose opportunity has
 * no record in the target is left to the write, as any row whose parent the
 * run did not write.
 *
 * Learnt in a real org with Team Selling and Splits on. The platform writes,
 * as it takes an opportunity, its owner's team member — role "Opportunity
 * Owner", access All — and its owner's Revenue split at 100 %, and nothing
 * more: no Overlay split. A clone sent both again as it read them, without
 * their user, which no copy writes, and the target refused them:
 * `REQUIRED_FIELD_MISSING [UserId]`, and `INVALID_CROSS_REFERENCE_KEY` "You
 * can't create an Opportunity Split for a user unless they're part of the
 * opportunity team" with `CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY` "You can't
 * adjust necessary split percentages from the opportunity owner's split". Sent
 * with the owner's user, the Revenue split is refused, `DUPLICATE_VALUE` "The
 * user has already been entered for that split type", and the member goes in
 * as the platform's own: the insert answers with its id and changes its role.
 *
 * So the row of the source opportunity's owner is that of the target
 * opportunity's owner, which the target is asked for — the user the run
 * writes as, or the one an owner mapping gives — and a row the target holds
 * for the same opportunity, user and type is linked to, never sent. A
 * simulation, which wrote no opportunity, links the owner's member and the
 * owner's split of each type the target holds to a total of 100 %, as the
 * platform writes them. Another user is the one an owner mapping gives, or one
 * of the same id that the target holds active — two sandboxes of one
 * production share their users' ids — or the one a decision of the run gives;
 * a user of none of them is the reason the row is held back. A split's type is
 * the target's active type of the same developer name: sent without it, a
 * split goes in as a Revenue one, and with the source's id it is refused
 * (`INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY`). Whatever gives a row its
 * user, its type is looked up so, and a row of the target opportunity's owner
 * is linked as the owner's is: a decision that gave a rep's Overlay split a
 * user, the split went past the type and in as a Revenue one, taken from the
 * owner's; one that gave a rep's member the owner, the insert answered with
 * the platform's member, counted created.
 *
 * A row linked to is never written: the values it gives the fields the run
 * writes, and the target's record holds others of, are named
 * (`OpportunityTeamRows.linked`), the record keeping its own.
 *
 * A split of another member goes in after the member (`opportunityTeamWriteEdges`),
 * and a Revenue split of one is taken by the platform from the owner's: 40 %
 * written for a member left the owner 60 %, as the source had it.
 */
export async function opportunityTeamOf(
  objectApiName: string,
  rows: readonly Record<string, unknown>[],
  orgs: OpportunityTeamOrgs,
): Promise<OpportunityTeamRows> {
  const team: OpportunityTeamRows = {
    lookups: new Map(),
    linked: new Map(),
    held: new Map(),
    defaulted: new Set(),
  };
  const userField = TEAM_USER_FIELD[objectApiName];
  if (userField === undefined) return team;
  const split = objectApiName === OPPORTUNITY_SPLIT;
  const ofWritten = rows.filter((row) => {
    const opportunity = textOf(row, 'OpportunityId');
    return opportunity !== undefined && orgs.targetIdOf(opportunity) !== undefined;
  });
  if (ofWritten.length === 0) return team;
  const sourceOpportunities = [...new Set(ofWritten.map((row) => String(row['OpportunityId'])))];
  const sourceOwners = byId(
    await rowsOfIds(orgs.source, OPPORTUNITY_OWNERS_SOQL, sourceOpportunities),
    'OwnerId',
  );
  const targetOf = (row: Record<string, unknown>): string =>
    orgs.targetIdOf(String(row['OpportunityId'])) as string;
  const targetOpportunities = [...new Set(ofWritten.map(targetOf))];
  const { simulated } = orgs;
  const targetOwners = simulated
    ? undefined
    : byId(await rowsOfIds(orgs.target, OPPORTUNITY_OWNERS_SOQL, targetOpportunities), 'OwnerId');
  /** The source opportunity's owner of a row, and that owner's counterpart in the target. */
  const ownersOf = (row: Record<string, unknown>): { source?: string; target?: string } => {
    const source = sourceOwners.get(idKey(String(row['OpportunityId'])));
    if (source === undefined) return {};
    return {
      source,
      target: simulated ? simulated.ownerOf(source) : targetOwners?.get(idKey(targetOf(row))),
    };
  };
  const isOwners = (row: Record<string, unknown>): boolean => {
    const user = textOf(row, userField);
    const owner = ownersOf(row).source;
    return user !== undefined && owner !== undefined && idKey(user) === idKey(owner);
  };
  // The other users, asked of the target by their id.
  const others = [
    ...new Set(
      ofWritten.flatMap((row) => {
        const user = textOf(row, userField);
        return user === undefined || isOwners(row) || orgs.mappedUser(user) !== undefined
          ? []
          : [user];
      }),
    ),
  ];
  const sameUsers =
    others.length > 0
      ? new Set(
          (
            await rowsOfIds(
              orgs.target,
              'SELECT Id FROM User WHERE IsActive = true AND Id IN ',
              others,
            )
          ).flatMap((row) => (typeof row['Id'] === 'string' ? [idKey(row['Id'])] : [])),
        )
      : new Set<string>();
  // A split's type, by its developer name in the target.
  const sourceTypes = split
    ? byId(
        await rowsOfIds(orgs.source, `SELECT Id, DeveloperName FROM ${SPLIT_TYPE} WHERE Id IN `, [
          ...new Set(ofWritten.flatMap((row) => textOf(row, SPLIT_TYPE_FIELD) ?? [])),
        ]),
        'DeveloperName',
      )
    : new Map<string, string>();
  const targetTypes = new Map<string, { id: string; total: boolean }>();
  if (split) {
    for (const row of await orgs.target(ACTIVE_SPLIT_TYPES_SOQL)) {
      if (typeof row['Id'] === 'string' && typeof row['DeveloperName'] === 'string') {
        targetTypes.set(row['DeveloperName'], {
          id: row['Id'],
          total: row['IsTotalValidated'] === true || row['IsTotalValidated'] === 'true',
        });
      }
    }
  }
  // The fields a row linked to is said to go without, compared with the
  // target's record: its lookups are the run's to give, and what the platform
  // sets is its own.
  const compared = (orgs.written ?? []).filter(
    (field) =>
      field !== 'Id' &&
      field !== 'OpportunityId' &&
      field !== userField &&
      field !== SPLIT_TYPE_FIELD &&
      !SET_BY_THE_PLATFORM.has(field),
  );
  /** Whether `row` gives `field` a value. */
  const gives = (row: Record<string, unknown>, field: string): boolean => {
    const value = row[field];
    return !(value === undefined || value === null || value === '' || value === false);
  };
  /** Of `fields`, those `row` gives a value the target's record `held` does not hold. */
  const notKeptBy = (
    row: Record<string, unknown>,
    held: Readonly<Record<string, unknown>>,
    fields: readonly string[] = compared,
  ): string[] =>
    fields.filter((field) => gives(row, field) && String(row[field]) !== String(held[field] ?? ''));
  // What the target holds of these opportunities' teams, by opportunity, user and type.
  const held = new Map<string, Record<string, unknown>>();
  const heldKey = (opportunity: string, user: string, type?: string): string =>
    [opportunity, user, type ?? ''].map(idKey).join('|');
  if (!simulated) {
    for (const row of await rowsOfIds(
      orgs.target,
      teamOfOpportunitiesSoql(objectApiName, compared),
      targetOpportunities,
    )) {
      const opportunity = textOf(row, 'OpportunityId');
      const user = textOf(row, userField);
      if (typeof row['Id'] !== 'string' || opportunity === undefined || user === undefined)
        continue;
      held.set(heldKey(opportunity, user, split ? textOf(row, SPLIT_TYPE_FIELD) : undefined), row);
    }
  }
  for (const row of ofWritten) {
    const user = textOf(row, userField);
    if (user === undefined) continue;
    const owners = isOwners(row);
    const targetOwner = ownersOf(row).target;
    let targetUser = owners
      ? targetOwner
      : (orgs.mappedUser(user) ?? (sameUsers.has(idKey(user)) ? user : undefined));
    // Of none of them, a row of another user goes in as the one a decision gives.
    const defaulted = !owners && targetUser === undefined && orgs.defaultUser !== undefined;
    if (defaulted) targetUser = orgs.defaultUser;
    if (targetUser === undefined) {
      team.held.set(row, {
        field: userField,
        parentObject: 'User',
        why: owners
          ? `${userField} names the owner of its opportunity, whose owner in the target could not be read.`
          : `${userField} names a user the target has no counterpart of: a team member and a split ` +
            "go in for the opportunity's owner, which is the owner of its copy in the target, for a " +
            'user an owner mapping gives, or for a user of the same id the target holds active.',
      });
      continue;
    }
    const lookups: Record<string, string> = { [userField]: targetUser };
    let total = false;
    if (split) {
      const sourceType = textOf(row, SPLIT_TYPE_FIELD);
      if (sourceType !== undefined) {
        const name = sourceTypes.get(idKey(sourceType));
        const type = name === undefined ? undefined : targetTypes.get(name);
        if (type === undefined) {
          team.held.set(row, {
            field: SPLIT_TYPE_FIELD,
            parentObject: SPLIT_TYPE,
            why:
              `${SPLIT_TYPE_FIELD} names ${name === undefined ? 'a split type' : `the split type ${name}`}, ` +
              'which the target holds no active one of by that name: sent without it, the split ' +
              'would go in as one of the Revenue type.',
          });
          continue;
        }
        lookups[SPLIT_TYPE_FIELD] = type.id;
        total = type.total;
      }
    }
    const opportunity = targetOf(row);
    // The row of the target opportunity's owner, whoever it was of in the source.
    const ofTheOwner = targetOwner !== undefined && idKey(targetUser) === idKey(targetOwner);
    if (simulated) {
      // The platform writes the owner's member, and the owner's split of each
      // type held to 100 %, with the opportunity. What it writes of a
      // standard field is known; a custom one may hold the target's default,
      // which a simulation does not read: said lost, a region the target
      // defaults to the source's value was one the run then kept.
      if (ofTheOwner && (!split || total)) {
        const unread = compared.filter(
          (field) => !knownOfThePlatformsRecord(field) && gives(row, field),
        );
        team.linked.set(row, {
          id: simulated.idFor(),
          owners: true,
          notKept: notKeptBy(
            row,
            WRITTEN_BY_THE_PLATFORM[objectApiName] ?? {},
            compared.filter(knownOfThePlatformsRecord),
          ),
          ...(unread.length > 0 ? { unread } : {}),
        });
        continue;
      }
    } else {
      const found = held.get(heldKey(opportunity, targetUser, lookups[SPLIT_TYPE_FIELD]));
      if (found !== undefined) {
        team.linked.set(row, {
          id: String(found['Id']),
          owners: ofTheOwner,
          notKept: notKeptBy(row, found),
        });
        continue;
      }
    }
    team.lookups.set(row, lookups);
    if (defaulted) team.defaulted.add(row);
  }
  return team;
}

/**
 * Per relation object, the lookup that names its activity: a task relation's
 * task, an event relation's event, an email relation's email.
 */
export const ACTIVITY_OF_RELATION: Readonly<Record<string, string>> = {
  [TASK_RELATION]: 'TaskId',
  [EVENT_RELATION]: 'EventId',
  [EMAIL_RELATION]: 'EmailMessageId',
};

/**
 * The task or event relations the target already holds for the activity and
 * the record each payload names, by the index of the payload: none for an
 * object that is neither.
 *
 * The platform writes a task's relations to its WhoId and its WhatId as it
 * writes the task — in a real source org, every relation was created the
 * second its task was, by the task's author, and named the task's who or
 * what — and the relations of an email's task as it writes that task with its
 * email. It writes an event's the same way: in a real sandbox each relation
 * an event held was its who's, written the second the event was last saved,
 * by the event's author. The what relation never goes
 * (`PLATFORM_WRITTEN_ROWS`); a relation to a contact or a lead read from the
 * source is the one the platform wrote when the target holds it, linked to
 * rather than sent twice, and sent when it does not: a task shared with
 * several contacts has a relation to each, and an event one to each it
 * invites. The payloads carry target ids already.
 *
 * An email's relations are found the same way, the address of each to be sent
 * settled with the target's, and those the target could not take told
 * (`untied`): see `settleEmailRelations`.
 */
export async function existingActivityRelations(
  query: SoqlQuery,
  objectApiName: string,
  records: readonly Record<string, unknown>[],
): Promise<SettledRelations> {
  const found = new Map<number, string>();
  const settled: SettledRelations = { held: found, untied: new Map() };
  const activity = ACTIVITY_OF_RELATION[objectApiName];
  if (activity === undefined) return settled;
  if (objectApiName === EMAIL_RELATION) return settleEmailRelations(query, records);
  const activities = [
    ...new Set(
      records
        .map((r) => r[activity])
        .filter((id): id is string => typeof id === 'string' && id !== ''),
    ),
  ];
  if (activities.length === 0) return settled;
  const byPair = new Map<string, string>();
  for (let i = 0; i < activities.length; i += WRITTEN_CHUNK) {
    const inList = activities
      .slice(i, i + WRITTEN_CHUNK)
      .map((id) => `'${sanitizeSoqlValue(id)}'`)
      .join(', ');
    const rows = await query(
      `SELECT Id, ${activity}, RelationId FROM ${objectApiName} WHERE ${activity} IN (${inList})`,
    );
    for (const row of rows) {
      if (typeof row['Id'] === 'string') {
        byPair.set(`${String(row[activity])}|${String(row['RelationId'])}`, row['Id']);
      }
    }
  }
  records.forEach((r, i) => {
    const id = byPair.get(`${String(r[activity])}|${String(r['RelationId'])}`);
    if (id) found.set(i, id);
  });
  return settled;
}

/**
 * Per relation object, the flags a row read from the source can carry and
 * the relation the platform writes for the activity's who does not.
 *
 * An event's who the event also invites holds one relation, a parent and an
 * invitee at once. The platform writes the relation to the who as it writes
 * the event, not an invitee: linked to in place of the row read
 * (`existingActivityRelations`), it left the who uninvited. A task relation
 * carries no such flag.
 */
export const FLAGS_THE_PLATFORM_LEAVES: Readonly<Record<string, readonly string[]>> = {
  [EVENT_RELATION]: ['IsInvitee'],
};

/**
 * Per flag of {@link FLAGS_THE_PLATFORM_LEAVES}, the fields that go back with
 * it: an invitee's answer — whether it accepted or declined, when, and in
 * what words. The relation the platform writes for the who holds none of it:
 * given the flag alone, the invited who had never answered. Described in a
 * real sandbox, the three can be updated, as the flag can.
 */
const FIELDS_THAT_GO_WITH_A_FLAG: Readonly<Record<string, readonly string[]>> = {
  IsInvitee: ['Status', 'Response', 'RespondedDate'],
};

/** The update of one of the target's records: its id, and the fields it sets. */
type RecordUpdate = Record<string, unknown> & { Id: string };

/**
 * Why a field did not go back to a relation. `stopped` is said when the run's
 * cancel kept its update from the target: not sent, or sent in a write the
 * cancel stopped before it reached the relation.
 */
type WhyWithout = Pick<LinkedWithoutField, 'why' | 'refusal'>;

/** What a line says of a field that did not go back: `IsInvitee: the target does not let it be updated`. */
function withoutWords({ field, why, refusal }: Omit<LinkedWithoutField, 'records'>): string {
  return `${field}: ${
    why === 'fixed'
      ? 'the target does not let it be updated'
      : why === 'stopped'
        ? 'the run was cancelled before it was updated'
        : `the target refused the update, ${refusal ?? 'without saying why'}`
  }`;
}

/** A write of the target's records of one object, one outcome per record. */
export type RelationUpdate = (
  records: RecordUpdate[],
) => Promise<ReadonlyArray<{ readonly success: boolean; readonly errors: readonly string[] }>>;

/**
 * Give each relation linked in place of a row read from the source the flags
 * of {@link FLAGS_THE_PLATFORM_LEAVES} the row carried, each with what goes
 * with it ({@link FIELDS_THAT_GO_WITH_A_FLAG}) where the row holds it: an
 * update of the relation, of the fields the target's describe lets be
 * updated. A flag the describe does not let be updated is left out, and what
 * goes with it too — a relation that is no invitee has no answer to give. A
 * field left out so, or by an update the target refuses, stays as the
 * platform wrote it and is said in the note returned for the object's line;
 * none when everything went back. The relation stays linked either way: its
 * children and the run's count have it. A flag is carried when the row says
 * `true`, as a boolean or as the text a file keeps it as; a field that goes
 * with it, when the row gives it a value. An update that throws reaches the
 * caller, as any other write of its run does.
 *
 * The target takes or refuses the update of a record whole: a Status value
 * the target does not hold, sent with the flag, used to take the flag with
 * it, and the note named both as refused. An update of a flag and its answer
 * that the target refuses goes again a field at a time — the flags first,
 * then each field of the answer to the relations the flags went back to — so
 * the note names the field the target refused, and the rest goes back.
 *
 * The run's cancel is asked before each update, and none is sent once it
 * says so. A field it kept from a relation — its update not sent, or sent in
 * a write the cancel stopped before the relation, which answers for the
 * records it sent only — is said as the cancel's. Told by a short answer
 * alone, such a relation was noted as one the target refused "without saying
 * why", and a cancel that came while a single update was sent went unseen: a
 * refused relation's update went again a field at a time after it. The
 * refusal the target gave is what the note says of it instead. A write that
 * answers for fewer records than it was sent, with no cancel, is followed by
 * none either.
 *
 * @param linked - Each row read, and the id of the relation linked in its place.
 * @param updatable - Whether the target's describe of the object lets a field be updated.
 * @param update - The update of the target's relations.
 * @param stopped - Whether the run was cancelled. Absent, nothing stops the updates.
 */
export async function giveLinkedRelationsTheirFlags(
  objectApiName: string,
  linked: ReadonlyArray<readonly [row: Record<string, unknown>, id: string]>,
  updatable: (field: string) => boolean,
  update: RelationUpdate,
  stopped: () => boolean = () => false,
): Promise<string | undefined> {
  return linkedWithoutNote(
    await relationsLeftWithoutFields(objectApiName, linked, updatable, update, stopped),
  );
}

/**
 * How many relations linked in place of a row went without a field, by the
 * field and why: `IsInvitee: the target does not let it be updated`.
 */
export type FlagsNotKept = Map<string, number>;

/**
 * What an object's line says of {@link FlagsNotKept}, a field at a time, or
 * nothing when every field went back.
 */
export function flagsNotKeptNote(
  without: ReadonlyMap<string, number> | undefined,
): string | undefined {
  if (without === undefined || without.size === 0) return undefined;
  return [...without].map(([why, count]) => `${count} linked without ${why}`).join(', ');
}

/**
 * `more` counted into `into`, for an object written in several writes — a
 * table read page by page, rounds of one page — whose line says each field
 * once: said write by write, the line repeated "1 linked without IsInvitee"
 * once per page.
 */
export function withFlagsNotKept(
  into: FlagsNotKept | undefined,
  more: ReadonlyMap<string, number>,
): FlagsNotKept | undefined {
  if (more.size === 0) return into;
  const sum = new Map(into ?? []);
  for (const [why, count] of more) sum.set(why, (sum.get(why) ?? 0) + count);
  return sum;
}

/** What an object's line says of the fields its linked records went without, or nothing when none did. */
export function linkedWithoutNote(
  without: readonly LinkedWithoutField[] | undefined,
): string | undefined {
  return flagsNotKeptNote(countedByWords(without ?? []));
}

/** {@link linkedWithoutNote}, a note a field: a refusal holds commas, as what parts two of them does. */
export function linkedWithoutNotes(without: readonly LinkedWithoutField[]): string[] {
  return without.flatMap((left) => linkedWithoutNote([left]) ?? []);
}

function countedByWords(without: readonly LinkedWithoutField[]): FlagsNotKept {
  return new Map(without.map((left) => [withoutWords(left), left.records]));
}

/** `more` added to `before`, for an object written a page at a time: each field and reason once. */
export function linkedWithoutSum(
  before: readonly LinkedWithoutField[] | undefined,
  more: readonly LinkedWithoutField[],
): LinkedWithoutField[] {
  const sum = new Map<string, LinkedWithoutField>();
  for (const left of [...(before ?? []), ...more]) {
    const key = withoutWords(left);
    sum.set(key, { ...left, records: left.records + (sum.get(key)?.records ?? 0) });
  }
  return [...sum.values()];
}

/**
 * {@link giveLinkedRelationsTheirFlags}, with what went without counted
 * rather than said: what a writer of an object in several writes adds up.
 */
export async function relationsLeftWithoutTheirFlags(
  ...asked: Parameters<typeof relationsLeftWithoutFields>
): Promise<FlagsNotKept> {
  return countedByWords(await relationsLeftWithoutFields(...asked));
}

/**
 * {@link giveLinkedRelationsTheirFlags}, with each field that did not go back
 * and why: what a result carries to a page, which says it in its own language.
 */
export async function relationsLeftWithoutFields(
  objectApiName: string,
  linked: ReadonlyArray<readonly [row: Record<string, unknown>, id: string]>,
  updatable: (field: string) => boolean,
  update: RelationUpdate,
  stopped: () => boolean = () => false,
): Promise<LinkedWithoutField[]> {
  const flags = FLAGS_THE_PLATFORM_LEAVES[objectApiName] ?? [];
  const fixed = new Set(
    flags
      .flatMap((flag) => [flag, ...(FIELDS_THAT_GO_WITH_A_FLAG[flag] ?? [])])
      .filter((field) => !updatable(field)),
  );
  /** How many relations were left without a field, by the field and why, in the order first met. */
  const without = new Map<string, LinkedWithoutField>();
  const leftWithout = (field: string, why: WhyWithout): void => {
    const left = { field, ...why };
    const key = withoutWords(left);
    without.set(key, { ...left, records: (without.get(key)?.records ?? 0) + 1 });
  };
  /** Each relation given anything back: the flags it gets, and the answer that goes with them. */
  const toGive: Array<{
    Id: string;
    flagsGiven: Record<string, unknown>;
    answer: Record<string, unknown>;
  }> = [];
  for (const [row, id] of linked) {
    const flagsGiven: Record<string, unknown> = {};
    const answer: Record<string, unknown> = {};
    for (const flag of flags.filter((f) => String(row[f]) === 'true')) {
      if (fixed.has(flag)) {
        leftWithout(flag, { why: 'fixed' });
        continue;
      }
      flagsGiven[flag] = true;
      for (const field of FIELDS_THAT_GO_WITH_A_FLAG[flag] ?? []) {
        const value = row[field];
        if (value === undefined || value === null || value === '') continue;
        if (fixed.has(field)) leftWithout(field, { why: 'fixed' });
        else answer[field] = value;
      }
    }
    if (Object.keys(flagsGiven).length > 0) toGive.push({ Id: id, flagsGiven, answer });
  }
  /** Whether a write answered for fewer records than it was sent: nothing is sent after it. */
  let answeredShort = false;
  /**
   * Send `records`: why each that did not go back did not — the target
   * refused it, or the run's cancel kept it from the target — by its id.
   */
  const send = async (records: RecordUpdate[]): Promise<Map<string, WhyWithout>> => {
    const refused = new Map<string, WhyWithout>();
    if (records.length === 0) return refused;
    if (stopped()) {
      for (const record of records) refused.set(record.Id, { why: 'stopped' });
      return refused;
    }
    if (answeredShort) return refused;
    const outcomes = await update(records);
    answeredShort = outcomes.length < records.length;
    // Asked once the write has answered: a cancel that came while it was
    // sent is what kept the records past its answer from the target.
    const cancelled = stopped();
    records.forEach((record, i) => {
      const outcome = outcomes[i];
      if (outcome?.success) return;
      const refusal = outcome?.errors[0];
      refused.set(
        record.Id,
        outcome === undefined && cancelled
          ? { why: 'stopped' }
          : { why: 'refused', ...(refusal !== undefined ? { refusal } : {}) },
      );
    });
    return refused;
  };
  /** Each field of each record `refused` names, left without, and why. */
  const noteRefused = (
    records: readonly RecordUpdate[],
    refused: ReadonlyMap<string, WhyWithout>,
  ): void => {
    for (const record of records) {
      const why = refused.get(record.Id);
      if (why === undefined) continue;
      for (const field of Object.keys(record).filter((key) => key !== 'Id')) {
        leftWithout(field, why);
      }
    }
  };
  const whole = toGive.map(({ Id, flagsGiven, answer }) => ({ Id, ...flagsGiven, ...answer }));
  const refused = await send(whole);
  // Refused, an update of the flags alone is not sent again: it has no answer
  // to part them from. Nor is any once the run is cancelled: the refusal the
  // target gave is what the note says.
  const again =
    answeredShort || stopped()
      ? []
      : toGive.filter(({ Id, answer }) => refused.has(Id) && Object.keys(answer).length > 0);
  noteRefused(
    whole.filter((record) => !again.some(({ Id }) => Id === record.Id)),
    refused,
  );
  const flagsAlone = again.map(({ Id, flagsGiven }) => ({ Id, ...flagsGiven }));
  const flagsRefused = await send(flagsAlone);
  noteRefused(flagsAlone, flagsRefused);
  const invited = again.filter(({ Id }) => !flagsRefused.has(Id));
  for (const field of new Set(invited.flatMap(({ answer }) => Object.keys(answer)))) {
    const alone = invited
      .filter(({ answer }) => field in answer)
      .map(({ Id, answer }) => ({ Id, [field]: answer[field] }));
    noteRefused(alone, await send(alone));
  }
  return [...without.values()];
}

/**
 * Objects whose status follows a lifecycle, and the object listing each
 * status with its category. A record is born in the Draft category and moves
 * on afterwards — run for real, an activated order was refused: "for a new
 * order, choose Draft" — and an order takes its products only as a draft.
 */
export const STATUS_LIFECYCLES: Readonly<Record<string, string>> = {
  Order: 'OrderStatus',
  Contract: 'ContractStatus',
};

/**
 * Objects of {@link STATUS_LIFECYCLES} whose records past Draft the platform
 * deletes as they stand, and will not set back to Draft: a removal of a run's
 * records and a reload's purge send their delete with no Draft update before
 * it, and have no status to give back after it. An order past Draft is not
 * one: the platform deletes neither it nor its products until it is a draft
 * again.
 *
 * On a real sandbox, an activated contract set back to Draft was refused —
 * `FAILED_ACTIVATION`, "choisissez un statut du contrat valide et enregistrez
 * vos modifications" — and, still activated, was deleted with the rows
 * hanging from it. The removal and the purge sent that update all the same,
 * the purge asking Production Guard about it first, for a refusal.
 */
export const DELETED_PAST_DRAFT: ReadonlySet<string> = new Set(['Contract']);

/**
 * Objects of {@link STATUS_LIFECYCLES} whose records, past Draft, lock rows of
 * other objects under them: the platform refuses to delete those rows for as
 * long as the record keeps its status. An activated contract the platform
 * deletes with its item prices ({@link DELETED_PAST_DRAFT}). Kept in the
 * shared package: the Forge page says before a run which objects may refuse
 * the removal of its records.
 */
export { LOCKED_PAST_DRAFT, type LockedPastDraft } from '@sandforge/shared';

/**
 * Objects of {@link STATUS_LIFECYCLES} whose records take their status past
 * Draft back only with rows of another object under them, and those rows.
 * Kept in the shared package: the Forge page says before a run what leaving
 * those rows out costs.
 */
export { STATUS_NEEDS_CHILDREN, type ChildrenAStatusNeeds } from '@sandforge/shared';

/** A value as a SOQL literal. */
function soqlLiteral(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'null';
  if (typeof value === 'boolean') return String(value);
  const number = typeof value === 'number' ? soqlNumber(value) : undefined;
  return number ?? `'${sanitizeSoqlValue(String(value))}'`;
}

/**
 * The direct relations the platform created for the contacts a run inserted,
 * by the index of the payload that describes each.
 *
 * A contact inserted with its account gets its direct relation from the
 * platform, and the relation read from the source is that one: inserted
 * again it is refused — "the contact already has a relationship with this
 * account" — and the refusal names no record to link to. The payloads carry
 * target ids already; a relation is direct when the target holds one for the
 * same account and contact. An id is matched by its first fifteen
 * characters, the same record whichever length it is written in.
 */
export async function directAccountContactRelations(
  query: SoqlQuery,
  records: readonly Record<string, unknown>[],
): Promise<Map<number, string>> {
  const found = new Map<number, string>();
  const contactIds = [
    ...new Set(
      records
        .map((r) => r['ContactId'])
        .filter((id): id is string => typeof id === 'string' && id !== ''),
    ),
  ];
  if (contactIds.length === 0) return found;
  const pairOf = (account: unknown, contact: unknown): string =>
    `${String(account).slice(0, 15)}|${String(contact).slice(0, 15)}`;
  const byPair = new Map<string, string>();
  for (let i = 0; i < contactIds.length; i += DIRECT_RELATION_CHUNK) {
    const inList = contactIds
      .slice(i, i + DIRECT_RELATION_CHUNK)
      .map((id) => `'${sanitizeSoqlValue(id)}'`)
      .join(', ');
    const rows = await query(
      `SELECT Id, AccountId, ContactId FROM ${ACCOUNT_CONTACT_RELATION} ` +
        `WHERE IsDirect = true AND ContactId IN (${inList})`,
    );
    for (const row of rows) {
      if (typeof row['Id'] === 'string') {
        byPair.set(pairOf(row['AccountId'], row['ContactId']), row['Id']);
      }
    }
  }
  records.forEach((r, i) => {
    const id = byPair.get(pairOf(r['AccountId'], r['ContactId']));
    if (id) found.set(i, id);
  });
  return found;
}

/**
 * Of the price book entries `ids`, the ones in the standard price book.
 *
 * A standard price goes only once the custom prices of its product have:
 * asked for both in one delete call, the target refuses the standard one with
 * an `UNKNOWN_EXCEPTION` — the insert's rule, run backwards. Learnt by the
 * Frozen purge first, and again by Forge's run removal, which left 33
 * standard prices behind, and the products and options they held, the first
 * time a clone's prices went in one call.
 */
export async function standardPriceIds(
  query: SoqlQuery,
  ids: readonly string[],
): Promise<Set<string>> {
  const standard = new Set<string>();
  for (let i = 0; i < ids.length; i += DIRECT_RELATION_CHUNK) {
    const inList = ids
      .slice(i, i + DIRECT_RELATION_CHUNK)
      .map((id) => `'${sanitizeSoqlValue(id)}'`)
      .join(', ');
    const rows = await query(
      `SELECT Id FROM PricebookEntry WHERE Id IN (${inList}) AND Pricebook2.IsStandard = true`,
    );
    for (const row of rows) {
      if (typeof row['Id'] === 'string') standard.add(row['Id']);
    }
  }
  return standard;
}

/** Products per `IN` list when the selling model options are looked up. */
const OPTION_CHUNK = 200;

/**
 * The selling model options the target already holds for the product and
 * selling model a payload names, by the index of the payload.
 *
 * A product sells under a model through one option, and a clone whose
 * product the target already held — linked, not created — finds that option
 * there. Looked up before the insert rather than read from a refusal: which
 * words the platform refuses a second option in is not something a copy
 * should have to learn. The payloads carry target ids already.
 */
export async function existingSellingModelOptions(
  query: SoqlQuery,
  records: readonly Record<string, unknown>[],
): Promise<Map<number, string>> {
  const found = new Map<number, string>();
  const products = [
    ...new Set(
      records
        .map((r) => r['Product2Id'])
        .filter((id): id is string => typeof id === 'string' && id !== ''),
    ),
  ];
  if (products.length === 0) return found;
  const byPair = new Map<string, string>();
  for (let i = 0; i < products.length; i += OPTION_CHUNK) {
    const inList = products
      .slice(i, i + OPTION_CHUNK)
      .map((id) => `'${sanitizeSoqlValue(id)}'`)
      .join(', ');
    const rows = await query(
      `SELECT Id, Product2Id, ProductSellingModelId FROM ${SELLING_MODEL_OPTION_OBJECT} ` +
        `WHERE Product2Id IN (${inList})`,
    );
    for (const row of rows) {
      if (typeof row['Id'] === 'string') {
        byPair.set(
          `${String(row['Product2Id'])}|${String(row['ProductSellingModelId'])}`,
          row['Id'],
        );
      }
    }
  }
  records.forEach((r, i) => {
    const id = byPair.get(`${String(r['Product2Id'])}|${String(r['ProductSellingModelId'])}`);
    if (id) found.set(i, id);
  });
  return found;
}

/**
 * The one target record holding each payload's natural key, by payload
 * index — or nothing where none, or more than one, does.
 */
export async function recordsByNaturalKey(
  query: SoqlQuery,
  objectApiName: string,
  keyFields: readonly string[],
  payloads: readonly Record<string, unknown>[],
): Promise<Array<string | undefined>> {
  const byKey = new Map<string, string | undefined>();
  for (const payload of payloads) {
    const key = JSON.stringify(keyFields.map((f) => payload[f] ?? null));
    if (byKey.has(key)) continue;
    const where = keyFields
      .map((f) => `${assertSoqlIdentifier(f)} = ${soqlLiteral(payload[f])}`)
      .join(' AND ');
    const rows = await query(
      `SELECT Id FROM ${assertSoqlIdentifier(objectApiName)} WHERE ${where} LIMIT 2`,
    );
    byKey.set(
      key,
      rows.length === 1 && typeof rows[0]['Id'] === 'string' ? rows[0]['Id'] : undefined,
    );
  }
  return payloads.map((p) => byKey.get(JSON.stringify(keyFields.map((f) => p[f] ?? null))));
}

/** A lifecycle's statuses in the target, each with its category. */
export interface StatusCategories {
  /** Status API name → its category (`Draft`, `Activated`, …). */
  categoryOf: Map<string, string>;
  /** One status of the Draft category, when the target has any. */
  draft: string | undefined;
}

/**
 * The target's statuses for a lifecycle object, each with its category, and
 * one status of the Draft category — or nothing, when the target cannot say
 * (the object is not enabled there).
 *
 * The categories are the target's own — `OrderStatus` and `ContractStatus`
 * list every value with its category — so nothing about a customised
 * picklist is guessed.
 */
export async function statusCategories(
  query: SoqlQuery,
  lifecycle: string,
): Promise<StatusCategories | undefined> {
  let rows: ReadonlyArray<Record<string, unknown>>;
  try {
    rows = await query(`SELECT ApiName, StatusCode FROM ${assertSoqlIdentifier(lifecycle)}`);
  } catch {
    return undefined;
  }
  return {
    categoryOf: new Map(rows.map((row) => [String(row['ApiName']), String(row['StatusCode'])])),
    draft: rows
      .filter((row) => row['StatusCode'] === 'Draft')
      .map((row) => String(row['ApiName']))
      .sort()[0],
  };
}

/**
 * The Draft status a record has to be inserted with, when its own status is
 * past Draft — or nothing, when it can go in as it is: no status, a status in
 * the Draft category, one the target does not know (the insert will say), or
 * a target with no Draft status to start from.
 */
export function draftStartOf(status: unknown, categories: StatusCategories): string | undefined {
  if (typeof status !== 'string' || status === '' || !categories.draft) return undefined;
  const category = categories.categoryOf.get(status);
  if (category === undefined || category === 'Draft') return undefined;
  return categories.draft;
}
