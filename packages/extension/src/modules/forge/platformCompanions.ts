/**
 * What the platform writes by itself with the records of a run, as the
 * verification of that run tells it from a record more than the run wrote.
 *
 * Asked only where something is left to explain: more records of an object
 * made during the run, by the user it wrote as, than the run's. Each record
 * explained has its cause among the run's own, one for one, so a call written
 * twice still shows. Learnt of a clone of four cases and their seven emails,
 * every record right, whose verification ended partial: Salesforce had posted
 * each email to the feed of its case.
 */

import { EVENT, EVENT_RELATION } from '../../core/common/calendarRows.js';
import { directRelationsOfContacts } from '../../core/common/directRelations.js';
import { EMAIL_RELATION, TIED_TO } from '../../core/common/emailRelations.js';
import { writtenForTheEmails } from '../../core/common/emailTaskLinks.js';
import {
  TASK_SUBTYPE,
  emailTasksOfTheTarget,
  instantOf,
  isAWho,
  type TieOfTheTarget,
} from '../../core/common/emailTasks.js';
import {
  ACCOUNT,
  ACCOUNT_CONTACT_RELATION,
  ACTIVITY_OF_RELATION,
  CONTACT,
  EMAIL_MESSAGE,
  OPPORTUNITY_CONTACT_ROLE,
  OPPORTUNITY_SPLIT,
  OPPORTUNITY_TEAM_MEMBER,
  RECORD_CREATED_POST,
  TASK,
  TASK_RELATION,
  TEAM_USER_FIELD,
  contactRolesOf,
  madeWithItsOpportunity,
  personContactsOfAccounts,
  tasksWrittenWithEmails,
  type SoqlQuery,
} from '../../core/common/platformRecords.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { mayPassByTheNextRun } from '../../core/common/passingFailure.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { byIdReadsOf } from '../dataops/archivedActivities.js';
import { idLists, readRecordsById } from '../dataops/RecordRemoval.js';
import { OPPORTUNITY_OBJECT } from './stages/SyncedQuoteLines.js';

type Row = Readonly<Record<string, unknown>>;

/** Who created a record: on the run's own records, the user the run wrote as. */
export const CREATED_BY = 'CreatedById';

/** When a record was created, by the org's clock. */
export const CREATED_DATE = 'CreatedDate';

/** A stretch of the org's time, in epoch milliseconds. */
export interface OrgWindow {
  readonly from: number;
  readonly to: number;
}

/** What is read of the org a run wrote to. */
export interface CompanionReads {
  query(soql: string): Promise<{ totalSize: number; records: unknown[] }>;
  queryAll(soql: string): Promise<{ totalSize: number; records: unknown[] }>;
}

/** A record by its first fifteen characters: the same record, whichever length its id is written in. */
export function recordKey(id: string): string {
  return id.slice(0, 15);
}

/** An instant as a SOQL date-time literal, to the second, as the org compares its dates. */
export function soqlSecond(epoch: number): string {
  return new Date(epoch).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** What holds a statement to the records `user` created within `window`. */
export function createdInTheWindowSoql(user: string, window: OrgWindow): string {
  return (
    `${CREATED_BY} = '${user}' AND ${CREATED_DATE} >= ${soqlSecond(window.from)} ` +
    `AND ${CREATED_DATE} <= ${soqlSecond(window.to)}`
  );
}

/**
 * Whether the target dated `row` as created by `user` within `window`, as a
 * count of it compares the dates: to the second. Undefined when the row says
 * neither who created it nor when.
 */
export function createdInTheWindow(row: Row, user: string, window: OrgWindow): boolean | undefined {
  const by = row[CREATED_BY];
  const at = instantOf(row, CREATED_DATE);
  if (typeof by !== 'string' || !Number.isFinite(at)) return undefined;
  const second = (epoch: number): number => Math.floor(epoch / 1_000) * 1_000;
  return (
    recordKey(by) === recordKey(user) &&
    second(at) >= second(window.from) &&
    second(at) <= second(window.to)
  );
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const keyOf = (id: unknown): string => recordKey(text(id));

/** `org`, answering the rows of a statement of `objectApiName`, the archived ones among them. */
function rowsOf(org: CompanionReads, objectApiName: string): SoqlQuery {
  const reads = byIdReadsOf(org, objectApiName);
  return async (soql) =>
    (await reads.query(soql)).records.filter(
      (row): row is Record<string, unknown> => typeof row === 'object' && row !== null,
    );
}

/** The rows of `columns` of `objectApiName` whose `field` names one of `ids`. */
async function rowsNaming(
  org: CompanionReads,
  objectApiName: string,
  columns: readonly string[],
  field: string,
  ids: readonly string[],
): Promise<Row[]> {
  const query = rowsOf(org, objectApiName);
  const rows: Row[] = [];
  for (const list of idLists(ids)) {
    const read = await query(
      `SELECT ${columns.join(', ')} FROM ${assertSoqlIdentifier(objectApiName)} ` +
        `WHERE ${assertSoqlIdentifier(field)} IN (${list})`,
    );
    for (const row of read) rows.push(row);
  }
  return rows;
}

/** What is left to explain of an object, and what the run wrote. */
export interface CompanionsAsked {
  readonly objectApiName: string;
  /** How many records its user made during the run past those known to be the run's. */
  readonly more: number;
  readonly user: string;
  readonly window: OrgWindow;
  /** The run's records of an object, by their ids in the target, and those it linked to of the platform's. */
  readonly ofTheRun: (objectApiName: string) => readonly string[];
  /** Every record of the run, whatever its object. */
  readonly everyRecord: () => readonly string[];
  /** The records counted as the run's already, by the first characters of their ids. */
  readonly known: ReadonlySet<string>;
  /** Of feed items, how many of the run's own the window holds, by type. */
  readonly ownPosts?: ReadonlyMap<string, number>;
}

/** What the platform wrote of an object with the run's records. */
export interface CompanionsFound {
  /** How many of those left to explain. */
  readonly records: number;
  /** Of feed items, what is still left, by type, when the target says. */
  readonly moreByType?: Readonly<Record<string, number>>;
  /** Why some could not be told, the org not having answered: what is left is not known then. */
  readonly unread?: string;
}

/** What a read that failed leaves unknown: nothing of one the target refuses, which answers none. */
function unreadFor(err: unknown): Pick<CompanionsFound, 'unread'> {
  return mayPassByTheNextRun(err) ? { unread: extractErrorMessage(err) } : {};
}

/**
 * How many of the records left to explain the platform wrote with the run's.
 * None where the target refuses the read that would tell: they stay counted as
 * more than the run wrote. Where it does not answer, `unread` says why.
 */
export async function companionsAmong(
  org: CompanionReads,
  asked: CompanionsAsked,
): Promise<CompanionsFound> {
  if (asked.more <= 0) return { records: 0 };
  if (asked.objectApiName === RECORD_CREATED_POST.objectApiName) return postsAmong(org, asked);
  const written = WRITTEN_WITH[asked.objectApiName];
  if (!written) return { records: 0 };
  try {
    const found = new Set<string>();
    for (const row of await written(org, asked)) {
      const key = keyOf(row['Id']);
      if (key === '' || asked.known.has(key)) continue;
      if (createdInTheWindow(row, asked.user, asked.window) === true) found.add(key);
    }
    return { records: Math.min(asked.more, found.size) };
  } catch (err: unknown) {
    return { records: 0, ...unreadFor(err) };
  }
}

/** Per object, the rows of it the platform writes with a record of the run, as the target holds them. */
const WRITTEN_WITH: Readonly<
  Record<string, (org: CompanionReads, asked: CompanionsAsked) => Promise<readonly Row[]>>
> = {
  // A contact created on an account is given its direct relation to it.
  [ACCOUNT_CONTACT_RELATION]: (org, { ofTheRun }) =>
    directRelationsOfContacts(rowsOf(org, ACCOUNT_CONTACT_RELATION), ofTheRun(CONTACT), [
      CREATED_BY,
      CREATED_DATE,
    ]),
  // An opportunity sent with its contact is given a role of it, and one alone.
  [OPPORTUNITY_CONTACT_ROLE]: async (org, { ofTheRun }) =>
    onePer(
      'OpportunityId',
      (
        await contactRolesOf(rowsOf(org, OPPORTUNITY_CONTACT_ROLE), ofTheRun(OPPORTUNITY_OBJECT))
      ).filter(madeWithItsOpportunity),
    ),
  // One sold by a team is given its owner's member, and the owner's splits.
  [OPPORTUNITY_TEAM_MEMBER]: ownersRows,
  [OPPORTUNITY_SPLIT]: ownersRows,
  // A person account is given its contact.
  [CONTACT]: async (org, { ofTheRun }) => {
    const contacts = await personContactsOfAccounts(rowsOf(org, ACCOUNT), ofTheRun(ACCOUNT));
    return readRecordsById(
      byIdReadsOf(org, CONTACT),
      CONTACT,
      [CREATED_BY, CREATED_DATE],
      [...contacts.values()],
    );
  },
  [TASK]: tasksOfItsEmails,
  // A task or an event is given its relation to its who.
  [TASK_RELATION]: relationsToTheWho(TASK),
  [EVENT_RELATION]: relationsToTheWho(EVENT),
};

/** The first of `rows` under each record `field` names. */
function onePer(field: string, rows: readonly Row[]): Row[] {
  const first = new Map<string, Row>();
  for (const row of rows) {
    const key = keyOf(row[field]);
    if (!first.has(key)) first.set(key, row);
  }
  return [...first.values()];
}

/** The rows of an opportunity's team made with it for its owner. */
async function ownersRows(
  org: CompanionReads,
  { objectApiName, ofTheRun }: CompanionsAsked,
): Promise<Row[]> {
  const user = TEAM_USER_FIELD[objectApiName];
  const rows = await rowsNaming(
    org,
    objectApiName,
    [
      ...['Id', user, CREATED_BY, CREATED_DATE],
      ...['OwnerId', CREATED_BY, CREATED_DATE].map((field) => `Opportunity.${field}`),
    ],
    'OpportunityId',
    ofTheRun(OPPORTUNITY_OBJECT),
  );
  return rows.filter((row) => {
    const opportunity = row['Opportunity'] as Row | null | undefined;
    return (
      keyOf(row[user]) !== '' &&
      keyOf(row[user]) === keyOf(opportunity?.['OwnerId']) &&
      madeWithItsOpportunity(row)
    );
  });
}

/** What reads the relations of the run's activities to the who of each, one an activity. */
function relationsToTheWho(activityObject: string) {
  return async (org: CompanionReads, asked: CompanionsAsked): Promise<Row[]> => {
    const activity = ACTIVITY_OF_RELATION[asked.objectApiName];
    const activities = await readRecordsById(
      byIdReadsOf(org, activityObject),
      activityObject,
      ['WhoId'],
      asked.ofTheRun(activityObject),
    );
    const whoOf = new Map(activities.map((row) => [keyOf(row['Id']), keyOf(row['WhoId'])]));
    const relations = await rowsNaming(
      org,
      asked.objectApiName,
      ['Id', activity, 'RelationId', CREATED_BY, CREATED_DATE],
      activity,
      activities.flatMap((row) => (keyOf(row['WhoId']) === '' ? [] : [text(row['Id'])])),
    );
    return onePer(
      activity,
      relations.filter((row) => whoOf.get(keyOf(row[activity])) === keyOf(row['RelationId'])),
    );
  };
}

/**
 * The tasks Salesforce wrote for the run's emails and the run took none of:
 * the one each names, and those made beside it for the others it is tied to,
 * no more a person than there are ties to them. A source whose second person's
 * task somebody deleted holds one task of the two the target is given.
 */
async function tasksOfItsEmails(
  org: CompanionReads,
  { ofTheRun, known, window }: CompanionsAsked,
): Promise<Row[]> {
  const emails = ofTheRun(EMAIL_MESSAGE);
  if (emails.length === 0) return [];
  const query = rowsOf(org, TASK);
  const taskOf = await tasksWrittenWithEmails(rowsOf(org, EMAIL_MESSAGE), emails);
  const ties: TieOfTheTarget[] = (
    await rowsNaming(
      org,
      EMAIL_RELATION,
      ['Id', 'EmailMessageId', TIED_TO, 'SystemModstamp'],
      'EmailMessageId',
      emails,
    )
  )
    .filter((row) => isAWho(row[TIED_TO]))
    .map((row) => ({
      email: text(row['EmailMessageId']),
      who: text(row[TIED_TO]),
      at: instantOf(row, 'SystemModstamp'),
    }));
  const held = await emailTasksOfTheTarget(query, {
    whos: new Set(ties.map(({ who }) => who)),
    named: taskOf.values(),
    fields: [TASK_SUBTYPE],
    since: soqlSecond(window.from),
  });
  const theirs = await writtenForTheEmails(held, ties, taskOf, {
    query: rowsOf(org, EMAIL_MESSAGE),
    taken: () => false,
    firsts: new Map(),
  });
  /** The ties to each person no task known to be the run's stands for. */
  const room = new Map<string, number>();
  const add = (who: unknown, by: number): void => {
    room.set(keyOf(who), (room.get(keyOf(who)) ?? 0) + by);
  };
  for (const { who } of ties) add(who, 1);
  const named = new Set([...taskOf.values()].map(keyOf));
  const free = held.filter((task) => {
    if (!theirs.has(keyOf(task['Id']))) return false;
    if (!known.has(keyOf(task['Id']))) return true;
    add(task['WhoId'], -1);
    return false;
  });
  // Those the emails name first: they are theirs whoever they are of.
  free.sort((a, b) => Number(named.has(keyOf(b['Id']))) - Number(named.has(keyOf(a['Id']))));
  return free.filter((task) => {
    add(task['WhoId'], -1);
    return named.has(keyOf(task['Id'])) || (room.get(keyOf(task['WhoId'])) ?? 0) >= 0;
  });
}

/** How many of `ids` there are. */
const each =
  (...objects: string[]) =>
  (_org: CompanionReads, { ofTheRun }: CompanionsAsked): Promise<number> =>
    Promise.resolve(objects.reduce((sum, object) => sum + ofTheRun(object).length, 0));

/**
 * The posts the platform adds to a feed for a record created, by type, and how
 * many the run's records make it add: one each. A person posts none of them
 * but a file's (`ContentPost`), which the cap holds to the files of the run.
 * A call logged (`CallLogPost`) comes of a screen, never of a record written
 * through the API, and is left among those more.
 */
const POSTED_WITH: Readonly<
  Record<string, (org: CompanionReads, asked: CompanionsAsked) => Promise<number>>
> = {
  EmailMessageEvent: async (org, { ofTheRun }) =>
    (
      await readRecordsById(
        byIdReadsOf(org, EMAIL_MESSAGE),
        EMAIL_MESSAGE,
        ['ParentId'],
        ofTheRun(EMAIL_MESSAGE),
      )
    ).filter((email) => keyOf(email['ParentId']) !== '').length,
  ActivityEvent: each(TASK, EVENT),
  CaseCommentPost: each('CaseComment'),
  AttachArticleEvent: each('CaseArticle'),
  ContentPost: each('ContentDocument'),
};

/** The posts the platform adds to the feed of a record a write changed: each on that record. */
const POSTED_OF_A_CHANGE = ['TrackedChange', 'ChangeStatusPost'] as const;

/**
 * Of the feed items left to explain, the posts the platform added for the
 * run's records, a type at a time; then those still left by type, when the
 * target says: a feed holds what people write too.
 */
async function postsAmong(org: CompanionReads, asked: CompanionsAsked): Promise<CompanionsFound> {
  const { objectApiName, field, parent } = RECORD_CREATED_POST;
  const query = rowsOf(org, objectApiName);
  const window = createdInTheWindowSoql(asked.user, asked.window);
  const own = (type: string): number => asked.ownPosts?.get(type) ?? 0;
  const explained = new Map<string, number>();
  let left = asked.more;
  let unread: Pick<CompanionsFound, 'unread'> = {};
  const explain = async (type: string, count: () => Promise<number>): Promise<void> => {
    if (left <= 0) return;
    try {
      const posts = Math.min(left, Math.max(0, await count()));
      explained.set(type, posts);
      left -= posts;
    } catch (err: unknown) {
      // Refused, they stay among those more.
      unread = { ...unreadFor(err), ...unread };
    }
  };
  const countOf = async (condition: string): Promise<number> =>
    (await org.query(`SELECT COUNT() FROM ${objectApiName} WHERE ${window} AND ${condition}`))
      .totalSize;
  for (const [type, caused] of Object.entries(POSTED_WITH)) {
    await explain(type, async () => {
      const most = await caused(org, asked);
      return most === 0 ? 0 : Math.min(most, (await countOf(`${field} = '${type}'`)) - own(type));
    });
  }
  for (const type of POSTED_OF_A_CHANGE) {
    await explain(type, async () => {
      if ((await countOf(`${field} = '${type}'`)) <= own(type)) return 0;
      let onTheRuns = 0;
      for (const list of idLists(asked.everyRecord())) {
        onTheRuns += await countOf(`${field} = '${type}' AND ${parent} IN (${list})`);
      }
      return onTheRuns - own(type);
    });
  }
  const records = asked.more - left;
  if (left <= 0) return { records };
  if (unread.unread !== undefined) return { records, ...unread };
  try {
    const more = Object.fromEntries(
      (
        await query(
          `SELECT ${field}, COUNT(Id) posts FROM ${objectApiName} WHERE ${window} GROUP BY ${field}`,
        )
      ).flatMap((row) => {
        const type = text(row[field]);
        const posts = Number(row['posts']) - own(type) - (explained.get(type) ?? 0);
        return type === '' || type === RECORD_CREATED_POST.value || !(posts > 0)
          ? []
          : [[type, posts]];
      }),
    ) as Record<string, number>;
    return Object.keys(more).length > 0 ? { records, moreByType: more } : { records };
  } catch {
    return { records };
  }
}
