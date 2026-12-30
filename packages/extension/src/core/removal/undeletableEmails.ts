/**
 * The emails nobody can delete, and how the records of a delete one of them
 * had refused go without it.
 *
 * An email that names a task its org does not hold, as one copied from another
 * org with the id of that org's task (`lookupsTaken.ts`), can no longer be
 * deleted, nor changed, whoever asks; nor can the case, the contact or the
 * account it is on. The org says `UNKNOWN_EXCEPTION: An unknown exception has
 * occurred.` of it, and of every other record of the same call: two emails
 * deleted in one call were both refused, and the good one went on its own.
 *
 * So what a call refused so goes again: without the records such an email is
 * known to hold, those one by one, and the others in halves, down to one,
 * while a refusal names none. What stays is said with the email that holds it.
 */

import { EMAIL_RELATION, TIED_TO } from '../common/emailRelations.js';
import { EMAIL_TASK_FIELD } from '../common/emailTasks.js';
import { EMAIL_MESSAGE, TASK } from '../common/platformRecords.js';
import { sanitizeSoqlValue } from '../common/soqlValidator.js';

/** Under what an org refuses it, and with it every record of the call. */
export const UNKNOWN_EXCEPTION = 'UNKNOWN_EXCEPTION';

/** Whether an org's words for a refused delete may be for another record of its call. */
export function refusedForAnUnknown(reason: string): boolean {
  return reason.includes(UNKNOWN_EXCEPTION) && !EMAIL_SAID.test(reason);
}

/** Emails named at most in one reason. */
const EMAILS_NAMED = 5;
const WHY =
  'a task that is not in this org, most often one of the org it was copied from, and Salesforce ' +
  'lets no one change that. Only Salesforce Support can delete';
const EMAIL_SAID =
  /^Nobody can delete the email (?<email>\w+), nor the case, the contact or the account it is on: /;

/** Why a record stays: the email that holds it, or that it is. */
export function emailNobodyDeletes(email: string): string {
  return (
    `Nobody can delete the email ${email}, nor the case, the contact or the account it is on: ` +
    `it names ${WHY} it (${UNKNOWN_EXCEPTION}).`
  );
}

/** `reasons`, those of several emails nobody can delete said in one, at the place of the first. */
export function emailsSaidOnce(reasons: readonly string[]): string[] {
  const emails = [
    ...new Set(reasons.flatMap((reason) => EMAIL_SAID.exec(reason)?.groups?.['email'] ?? [])),
  ];
  if (emails.length < 2) return [...reasons];
  const more = emails.length - EMAILS_NAMED;
  const named = emails.slice(0, EMAILS_NAMED).join(', ') + (more > 0 ? ` and ${more} more` : '');
  const said =
    `Nobody can delete ${emails.length} emails, nor the cases, the contacts or the accounts they ` +
    `are on: ${named}. Each names ${WHY} them (${UNKNOWN_EXCEPTION}).`;
  const first = reasons.findIndex((reason) => EMAIL_SAID.test(reason));
  return reasons.flatMap((reason, at) =>
    at === first ? [said] : EMAIL_SAID.test(reason) ? [] : [reason],
  );
}

/** A query of the org: `scanAll` reads its archived tasks and its recycle bin too. */
export type EmailReads = (
  soql: string,
  options?: { scanAll?: boolean },
) => Promise<{ records: readonly unknown[] }>;

type Row = Record<string, unknown>;

/** The columns of an email that name the record it is on, by the object asked about. */
const ON: Readonly<Partial<Record<string, readonly string[]>>> = {
  [EMAIL_MESSAGE]: ['Id'],
  Case: ['ParentId'],
  Account: ['Parent.AccountId', 'RelatedToId'],
  Contact: ['Parent.ContactId'],
  Lead: [],
};
/** The objects an email is tied to by its relations. */
const TIED: ReadonlySet<string> = new Set(['Contact', 'Lead']);

/** Records asked about in one query. */
const IDS_PER_QUERY = 200;
const keyOf = (id: unknown): string => String(id ?? '').slice(0, 15);

/** The value of a column, `Parent.AccountId` through the record it goes by. */
function valueOf(row: Row, column: string): unknown {
  return column
    .split('.')
    .reduce<unknown>((held, name) => (held as Row | null | undefined)?.[name], row);
}

/**
 * Of `ids`, records of `objectApiName`, those that are an email nobody can
 * delete, or that hold one, each with that email. One the org would not tell
 * of is left out: what it said of the delete is then all that is known.
 */
export async function undeletableEmailsOf(
  query: EmailReads,
  objectApiName: string,
  ids: readonly string[],
): Promise<Map<string, string>> {
  /** The rows of `soql` for each list of `of`; none of a query the org refuses. */
  const rowsFor = async (
    of: Iterable<string>,
    soql: (list: string) => string,
    options?: { scanAll?: boolean },
  ): Promise<{ rows: Row[]; whole: boolean }> => {
    const all = [...of];
    const rows: Row[] = [];
    let whole = true;
    for (let at = 0; at < all.length; at += IDS_PER_QUERY) {
      const list = all
        .slice(at, at + IDS_PER_QUERY)
        .map((id) => `'${sanitizeSoqlValue(id)}'`)
        .join(', ');
      try {
        const { records } = await query(soql(list), ...(options ? [options] : []));
        rows.push(...records.filter((row): row is Row => typeof row === 'object' && row !== null));
      } catch {
        whole = false;
      }
    }
    return { rows, whole };
  };

  /** The task each email names, by email, and the records asked about it is on. */
  const named = new Map<string, { task: string; on: Set<string> }>();
  const note = (row: Row, on: unknown): void => {
    const task = row[EMAIL_TASK_FIELD];
    if (typeof row['Id'] !== 'string' || typeof task !== 'string' || task === '') return;
    const held = named.get(row['Id']) ?? { task, on: new Set<string>() };
    held.on.add(keyOf(on));
    named.set(row['Id'], held);
  };
  for (const column of ON[objectApiName] ?? ['RelatedToId']) {
    const columns = [...new Set(['Id', EMAIL_TASK_FIELD, column])].join(', ');
    const { rows } = await rowsFor(
      ids,
      (list) => `SELECT ${columns} FROM ${EMAIL_MESSAGE} WHERE ${column} IN (${list})`,
    );
    for (const row of rows) note(row, valueOf(row, column));
  }
  if (TIED.has(objectApiName)) {
    const { rows: ties } = await rowsFor(
      ids,
      (list) =>
        `SELECT Id, EmailMessageId, ${TIED_TO} FROM ${EMAIL_RELATION} WHERE ${TIED_TO} IN (${list})`,
    );
    const tied = new Map<string, unknown[]>();
    for (const row of ties) {
      const email = keyOf(row['EmailMessageId']);
      tied.set(email, [...(tied.get(email) ?? []), row[TIED_TO]]);
    }
    const { rows } = await rowsFor(
      new Set(ties.map((row) => String(row['EmailMessageId']))),
      (list) => `SELECT Id, ${EMAIL_TASK_FIELD} FROM ${EMAIL_MESSAGE} WHERE Id IN (${list})`,
    );
    for (const row of rows) for (const on of tied.get(keyOf(row['Id'])) ?? []) note(row, on);
  }
  if (named.size === 0) return new Map();

  // The archived ones are there, and those of the recycle bin were: an email
  // whose task was deleted before it, as a removal does, can be deleted.
  const { rows: held, whole } = await rowsFor(
    new Set([...named.values()].map(({ task }) => task)),
    (list) => `SELECT Id FROM ${TASK} WHERE Id IN (${list})`,
    { scanAll: true },
  );
  // Told in part, a task it did not give may be there.
  if (!whole) return new Map();
  const tasks = new Set(held.map((row) => keyOf(row['Id'])));
  const byRecord = new Map<string, string>();
  for (const [email, { task, on }] of named) {
    if (tasks.has(keyOf(task))) continue;
    for (const key of on) byRecord.set(key, byRecord.get(key) ?? email);
  }
  return new Map(
    ids.flatMap((id) => {
      const email = byRecord.get(keyOf(id));
      return email === undefined ? [] : [[id, email] as const];
    }),
  );
}

/** How {@link sentApart} sends again, and reads what the org answers. */
export interface ApartHooks<A> {
  /** Whether the org refused a record with an unknown exception. */
  unknown: (answer: A) => boolean;
  /** One call of the delete, answered record by record. */
  send: (ids: string[]) => Promise<readonly A[]>;
  /** The records asked about that are an email nobody can delete, or hold one: {@link undeletableEmailsOf}. */
  emailsOf: (ids: string[]) => Promise<ReadonlyMap<string, string>>;
  /** Asked before each call: whether one more may go. */
  mayCall: () => boolean;
  /**
   * Set when the records go once more later, once others have gone: a refusal
   * no email is known for may end there, as that of a product's option once
   * its prices went, and is not cut in halves before.
   */
  triedLater?: boolean;
}

/** In two calls, those of `places`; in one, a place alone. */
function halves(places: readonly number[]): number[][] {
  const half = Math.ceil(places.length / 2);
  return [places.slice(0, half), places.slice(half)].filter((part) => part.length > 0);
}

/**
 * Send again the records of a call an unknown exception refused, apart from
 * the one it may be for. A delete never writes twice: sent again, a record
 * deleted since answers that it is gone.
 *
 * @param ids - The records of the call, in the order of `answers`.
 * @returns What the org answered of each in the end, and the email nobody can
 *   delete behind each record it still refuses so, where one is known.
 */
export async function sentApart<A>(
  ids: readonly string[],
  answers: readonly A[],
  hooks: ApartHooks<A>,
): Promise<{ answers: A[]; emails: ReadonlyMap<string, string> }> {
  const last = [...answers];
  const stillUnknown = (places: readonly number[]): number[] =>
    places.filter((at) => at in last && hooks.unknown(last[at]));
  const refused = stillUnknown(ids.map((_, at) => at));
  if (refused.length === 0) return { answers: last, emails: new Map() };
  const emails = await hooks.emailsOf(refused.map((at) => ids[at]));
  const others = refused.filter((at) => !emails.has(ids[at]));
  const apart = (places: readonly number[]): number[][] => (hooks.triedLater ? [] : halves(places));
  const calls: number[][] = [];
  if (ids.length > 1) {
    calls.push(...(emails.size > 0 && others.length > 0 ? [others] : apart(others)));
    calls.push(...refused.filter((at) => emails.has(ids[at])).map((at) => [at]));
  }
  for (let call = calls.shift(); call !== undefined && hooks.mayCall(); call = calls.shift()) {
    const again = await hooks.send(call.map((at) => ids[at]));
    call.forEach((at, index) => {
      if (index in again) last[at] = again[index];
    });
    if (call.length > 1) calls.unshift(...apart(stillUnknown(call)));
  }
  const held = new Set(stillUnknown(refused).map((at) => ids[at]));
  return { answers: last, emails: new Map([...emails].filter(([id]) => held.has(id))) };
}
