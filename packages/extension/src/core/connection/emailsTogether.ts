/**
 * Emails that go in with the task each names, all of a call or none.
 *
 * An org asked to take the rows it can of a call, and refuse the others,
 * writes them twice: every row first, then, that undone, those it did not
 * refuse. Of emails, the second time deletes the task each names and writes
 * one of its own in its place. Seen on a real org, a validation rule refused
 * one of six emails: the tasks a clone had written for the five others were in
 * the recycle bin, with the priority and the notes typed on them.
 *
 * Asked to take all or none (`allOrNone`), it writes the rows once, and undoes
 * the whole call when it refuses one of them. It says which: that one is
 * answered as refused, and the others go again without it, until a call is
 * taken whole. Each send but the last left nothing in the org, so what became
 * of the call is what became of its last send. On every connection, whoever
 * writes the emails: no writer has to know of it.
 *
 * A Bulk API job is always taken row by row: such emails go in none
 * ({@link nameTheirTasks}).
 */
import { answerOf } from './doneBefore.js';
import {
  jsonOf,
  named,
  type Answer,
  type Carry,
  type Options,
  type Request,
} from './seenInTheOrg.js';

const EMAIL_MESSAGE = 'EmailMessage';

/** The field an email names its task by. */
const ITS_TASK = 'ActivityId';

/** The calls that create records together, and those that upsert emails by a key. */
const CREATED =
  /\/services\/data\/v[\d.]+\/composite\/sobjects(?:\/(?!Id(?:\?|$))\w+\/\w+)?(?:\?|$)/;

/** What the org says of a row it would have taken, undone with one it refused. */
const UNDONE_WITH_ANOTHER = 'ALL_OR_NONE_OPERATION_ROLLED_BACK';

/** Whether rows of `objectApiName` are emails of which one names its task: see the module's comment. */
export function nameTheirTasks(
  objectApiName: string,
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
): boolean {
  return (
    objectApiName.toLowerCase() === EMAIL_MESSAGE.toLowerCase() &&
    rows.some((row) => typeof row[ITS_TASK] === 'string' && row[ITS_TASK] !== '')
  );
}

/** The rows `request` creates or upserts together, when they are emails and one names its task; none otherwise. */
function emailsOf({ method, url, body }: Request): readonly unknown[] {
  if ((method !== 'POST' && method !== 'PATCH') || !CREATED.test(url)) return [];
  if (typeof body !== 'string' || !body.includes(`"${ITS_TASK}"`)) return [];
  const { records, allOrNone } = named(jsonOf(body));
  if (!Array.isArray(records) || allOrNone === true) return [];
  const rows = records.map(named);
  // An update names each record by its id, and no update sets the task of an email.
  if (method === 'PATCH' && rows.some((row) => 'id' in row)) return [];
  const types = new Set(rows.map(({ attributes }) => String(named(attributes)['type'])));
  const [type] = types;
  return types.size === 1 && nameTheirTasks(type, rows) ? (records as unknown[]) : [];
}

/** Whether `request` is one {@link takenTogether} sends: a call of one email alone has no other to undo. */
export function goesTogether(request: Request): boolean {
  return emailsOf(request).length > 1;
}

/** The answer of each row of `answer`, when that is what it holds: an error of the API is a list too. */
function answersIn(answer: Answer, rows: number): Record<string, unknown>[] | undefined {
  const said = jsonOf(answer.body);
  if (!Array.isArray(said) || said.length !== rows) return undefined;
  const answers = said.map(named);
  return answers.every(({ success }) => typeof success === 'boolean') ? answers : undefined;
}

/** Whether `answer` is of a row undone with another, and refused for nothing of its own. */
function isUndone({ success, errors }: Record<string, unknown>): boolean {
  const codes = (Array.isArray(errors) ? errors : []).map((error) => named(error)['statusCode']);
  return (
    success === false && codes.length > 0 && codes.every((code) => code === UNDONE_WITH_ANOTHER)
  );
}

/** `request` with `records` in place of its own, taken all or none. */
function withRows(request: Request, records: readonly unknown[]): Request {
  const body = JSON.stringify({ allOrNone: true, records });
  const headers = { ...request.headers };
  delete headers['content-length'];
  return {
    ...request,
    headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) },
    body,
  };
}

/**
 * Send the emails of `request` until the org takes a call of them whole, each
 * time without those it refused, and give the answer of the call as it was
 * asked: each row at its place, taken, or refused in the words of the org.
 *
 * An answer that names no row to leave out is given as it is: nothing of its
 * call is in the org.
 */
export async function takenTogether(
  carry: Carry,
  request: Request,
  options: Options,
): Promise<Answer> {
  const rows = emailsOf(request);
  const refused = new Map<number, unknown>();
  for (;;) {
    const places = [...rows.keys()].filter((at) => !refused.has(at));
    if (places.length === 0)
      return answerOf(
        200,
        [...rows.keys()].map((at) => refused.get(at)),
      );
    const answer = await carry(
      withRows(
        request,
        places.map((at) => rows[at]),
      ),
      options,
    );
    const answers = answersIn(answer, places.length);
    if (answers === undefined) return answer;
    const undone = answers.filter(isUndone).length;
    if (undone === 0 || undone === answers.length) {
      const whole = [...rows.keys()].map((at) => refused.get(at) ?? answers[places.indexOf(at)]);
      return { ...answer, statusCode: 200, body: JSON.stringify(whole) };
    }
    answers.forEach((said, k) => {
      if (!isUndone(said)) refused.set(places[k], said);
    });
  }
}
