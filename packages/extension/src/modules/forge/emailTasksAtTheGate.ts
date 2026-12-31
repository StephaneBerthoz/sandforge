/**
 * What linking the tasks of a clone's emails to those Salesforce writes for
 * them sends (`stages/EmailTasks.ts`), for its gate to count before the first
 * write: at most, as far as the rows in hand or their count can tell.
 */

import { EMAIL_RELATION, TIED_TO } from '../../core/common/emailRelations.js';
import {
  emailTaskUpdates,
  emailsByTask,
  isAWho,
  isEmailTask,
  isTiedTo,
} from '../../core/common/emailTasks.js';
import { EMAIL_MESSAGE, TASK, emailOnACase } from '../../core/common/platformRecords.js';
import { RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import type { ForgeWriteBoundary } from './ForgeExecutor.js';
import { rowsAskedAbout } from './stages/platformRowsAtTheGate.js';

type ObjectsAtTheGate = ForgeWriteBoundary['objects'];
type Row = Readonly<Record<string, unknown>>;

/** An object of a plan, and how many rows of it the run writes. */
interface ObjectCounted {
  readonly objectApiName: string;
  readonly rows: number;
  /** Those the run it retries wrote, not counted in `rows`. */
  readonly leftOut?: { readonly writtenBefore?: number };
}

/** The statements that ask for so many ids. */
const listsOf = (ids: number): number => Math.ceil(ids / RECORDS_PER_CALL);

/** The relations of emails of rows in hand, those the run leaves out among them: it asks of whom each names. */
const relationsAskedAbout = (objects: ObjectsAtTheGate): readonly Row[] =>
  objects.filter(({ objectApiName }) => objectApiName === EMAIL_RELATION).flatMap(rowsAskedAbout);

/** The people each email is told of by the relations read, by the email's id. */
function peopleOf(relations: readonly Row[]): Map<unknown, Set<unknown>> {
  const people = new Map<unknown, Set<unknown>>();
  for (const relation of relations) {
    const [email, who] = [relation['EmailMessageId'], relation[TIED_TO]];
    if (isTiedTo(who)) people.set(email, (people.get(email) ?? new Set()).add(who));
  }
  return people;
}

/**
 * What it sends the target of rows in hand: whether the target holds the
 * people an email on a case is told of, when the run copies none of them; then,
 * of the tasks, the emails tied to their people, the task each email went in
 * with, the tasks of those people, which of them an email names, and what
 * gives them the source's fields (`emailTaskUpdates`).
 */
export function emailTaskRequestsOf(objects: ObjectsAtTheGate): number {
  const rowsOf = (name: string): readonly Row[] =>
    objects.find(({ objectApiName }) => objectApiName === name)?.rows ?? [];
  const emails = rowsOf(EMAIL_MESSAGE);
  if (emails.length === 0) return 0;
  const people = peopleOf(relationsAskedAbout(objects));
  const copied = new Set(objects.flatMap(({ rows }) => rows.map((row) => row['Id'])));
  const outside: Record<string, Set<unknown>> = {};
  for (const email of emails) {
    const named = [...(people.get(email['Id']) ?? [])];
    if (typeof email['ActivityId'] !== 'string' || !emailOnACase(email)) continue;
    if (named.some((who) => copied.has(who))) continue;
    for (const who of named) (outside[String(who).slice(0, 3)] ??= new Set()).add(who);
  }
  const naming = emailsByTask(emails);
  const everybody = new Set([...people.values()].flatMap((of) => [...of]));
  const whos = new Set<unknown>();
  const asked = new Set<unknown>();
  let namedOfOthers = 0;
  let linked = 0;
  for (const task of rowsOf(TASK)) {
    const email = naming.get(String(task['Id']));
    const theirs = email && people.get(email['Id']);
    // An email on a case told of nobody goes in after its task, which it names.
    const itsOwn = email !== undefined && (theirs !== undefined || !emailOnACase(email));
    const ofAPerson = isEmailTask(task) && people.size > 0 && isAWho(task['WhoId']);
    if (itsOwn) asked.add(email['Id']);
    if (itsOwn && theirs?.has(task['WhoId']) !== true) namedOfOthers++;
    if (ofAPerson) whos.add(task['WhoId']);
    if (itsOwn || (ofAPerson && everybody.has(task['WhoId']))) linked++;
  }
  /** The tasks Salesforce writes for these people, one an email each is told of. */
  let theirs = 0;
  for (const [email, of] of people) {
    const sought = [...of].filter((who) => whos.has(who)).length;
    if (sought > 0) asked.add(email);
    theirs += sought;
  }
  return (
    Object.values(outside).reduce((sum, { size }) => sum + listsOf(size), 0) +
    listsOf(asked.size) +
    2 * listsOf(whos.size) +
    listsOf(namedOfOthers) +
    listsOf(theirs) +
    emailTaskUpdates(linked)
  );
}

/**
 * What tying emails an earlier run wrote sends the target at most
 * (`core/common/lateEmailTies.ts`). Of the emails: the task each names before
 * and what it holds, the one each names after, which of the first still stand,
 * whom each is tied to, the tasks Salesforce wrote and what those given hold,
 * the same right before the update, that update and the insert that put them
 * right. Of their people: the tasks
 * written since, which email names each, those that stood already, which of
 * these another email names, who changed the second ones, their delete, and
 * which tasks the run is to write again; and who the run writes as and the
 * target's clock, once each.
 *
 * @param emails - The emails tied late.
 * @param ties - Their relations that name somebody.
 */
export const lateTieRequests = (emails: number, ties: number): number =>
  emails === 0 ? 0 : 10 * listsOf(emails) + 7 * listsOf(ties) + 2;

/** The same, of rows in hand: the emails its relations tie that the run does not write itself. */
export function lateTieRequestsOf(objects: ObjectsAtTheGate): number {
  const named = (name: string): ObjectsAtTheGate =>
    objects.filter(({ objectApiName }) => objectApiName === name);
  if (!named(EMAIL_MESSAGE).some(({ leftOut }) => (leftOut?.writtenBefore ?? 0) > 0)) return 0;
  const written = new Set(named(EMAIL_MESSAGE).flatMap(({ rows }) => rows.map((row) => row['Id'])));
  const late = [...peopleOf(relationsAskedAbout(objects))].filter(([email]) => !written.has(email));
  return lateTieRequests(
    late.length,
    late.reduce((sum, [, people]) => sum + people.size, 0),
  );
}

/** The rows a plan writes of an object. */
const countOf = (objects: readonly ObjectCounted[], name: string): number =>
  objects
    .filter(({ objectApiName }) => objectApiName === name)
    .reduce((sum, { rows }) => sum + rows, 0);

/**
 * What it sends the target of rows counted, of a clone of the whole org: any
 * of its tasks may be an email's, and Salesforce writes one an email at most,
 * and one a relation.
 */
export function emailTaskRequestsOfThePlan(objects: readonly ObjectCounted[]): number {
  const emails = countOf(objects, EMAIL_MESSAGE);
  const relations = countOf(objects, EMAIL_RELATION);
  const before = objects.find(({ objectApiName }) => objectApiName === EMAIL_MESSAGE)?.leftOut;
  const ties = lateTieRequests(Math.min(before?.writtenBefore ?? 0, relations), relations);
  if (emails === 0) return ties;
  const tasks = countOf(objects, TASK);
  return (
    ties +
    // The task each email went in with, and what it holds.
    2 * listsOf(Math.min(tasks, emails)) +
    // Of the people of the tasks, the emails tied to them and their tasks; of
    // those emails, the task each names and which emails name the others.
    (relations > 0 ? 2 * listsOf(tasks) + 2 * listsOf(relations) : 0) +
    emailTaskUpdates(Math.min(tasks, emails + relations))
  );
}

/**
 * What it asks the source, of a clone of the whole org, whose pages hold the
 * emails no more as the tasks go: which email names each task, and, of the
 * emails on a case, whom each is told of, as each of their two passes goes.
 *
 * @param naming - The emails that name a task.
 * @param related - Whether the run writes the relations of its emails.
 */
export function emailTaskSourceReads(tasks: number, naming: number, related: boolean): number {
  return naming === 0 ? 0 : listsOf(tasks) + (related ? 2 * listsOf(naming) : 0);
}
