/**
 * An update, a delete or an undelete of records by their ids goes again when
 * the network breaks it, on every connection, whoever sends it.
 *
 * jsforce sends a read again of itself, and a delete; the others once. A
 * connection cut for a second left the lookup, the status or the value it
 * carried unset: in a copy, a role, a relation, a masking, a rewind, each in
 * the words of its module, and none went back to it. Sent twice, they come to
 * what they come to sent once (`sameSentTwice.ts`), so they go again here;
 * so do an article published and a file linked to a record, which the org
 * holds once, and a read that goes by POST, as a composite of queries does:
 * jsforce sends it once, and a sweep left five objects unread for one. An insert of anything else does not, nor an upsert, whose
 * second answer says "updated" of a record the first one created: they go
 * again only when nothing of them was sent, their connection having failed
 * first.
 *
 * Between two sends seconds go by, and someone may change a record the update
 * writes over. It is looked at before it goes again: one the org holds as it
 * was sent took the first send, whose answer was lost, and is answered so; one
 * someone changed is left as it is, and its row says it, and whether it may
 * hold what was sent under that change (`changedSince.ts`); the others go. What
 * keeps the run is told of each record someone changed (`changedAsItWrote.ts`),
 * one that holds what it was sent included: they changed another field of it,
 * which the next act on the run would write over, or delete with it. A
 * delete and an undelete are looked at so too: `deletedAgain.ts`. What the send
 * whose answer was lost did of the other calls: `doneBefore.ts`.
 */
import type { Connection } from 'jsforce';

import {
  OrgNotReachedError,
  mayLetItThroughLater,
  ProxyRefusedError,
} from '../common/orgNotReached.js';
import { CHANGED_SINCE_SENT, MAY_BE_WRITTEN_THEN_CHANGED } from '../common/changedSinceSent.js';
import { whatTheWriteLeft } from '../common/thrownWrite.js';
import { changedAsItWrote } from '../engine/changedAsItWrote.js';
import { stoppedFromNow } from '../engine/runStop.js';
import {
  fillsIn,
  goesAgainByItsSender,
  RESENDS_OF_A_BROKEN_CALL,
  sendUnderWay,
  sendUntilAnswered,
  type SentBefore,
} from '../engine/sameSentTwice.js';
import {
  MAY_HOLD_THE_VALUES,
  NOT_WRITTEN_OVER,
  changedBeside,
  notSentWithIt,
  ownTo,
  refused,
  touchedSince,
  type Touched,
} from './changedSince.js';
import { deletedAgain, isUndelete, undeletedAgain } from './deletedAgain.js';
import { readsByPost } from './writeTaken.js';
import {
  answerOf,
  BY_THEIR_IDS,
  isLinking,
  isPublication,
  linkedAgain,
  publishedAgain,
  taken,
  theOthersAgain,
} from './doneBefore.js';
import {
  AnsweredByTheEdge,
  fromTheEdge,
  inList,
  jsonOf,
  keyOf,
  named,
  readRows,
  type Answer,
  type Carry,
  type Options,
  type Org,
  type Request,
} from './seenInTheOrg.js';

/** The methods jsforce sends again of itself, a delete aside: {@link sendingAgain} does it, and knows why. */
const LEFT_TO_JSFORCE: Array<Request['method']> = ['GET', 'PUT', 'HEAD', 'OPTIONS'];

/** What the names of a read take of its address, at most: an org takes 16 384 characters in all. */
const COLUMNS_PER_READ = 5_000;

/** A row of an update: the record, and the values it is given. */
interface Row {
  readonly id: string;
  readonly values: Readonly<Record<string, unknown>>;
  /** The row as the call carries it. */
  readonly sent: unknown;
}

/** An update, read from its call. */
interface Update {
  /** The address the API of the org begins at. */
  readonly api: string;
  readonly type: string;
  readonly rows: readonly Row[];
  /** Whether it is a call of one record, answered by its status alone. */
  readonly single: boolean;
  readonly allOrNone: boolean;
}

/** The update `request` carries, when its records can be read again: none of the Tooling API's, nor of several objects. */
function updateOf(request: Request): Update | undefined {
  const [, api, tooling, type, id] = BY_THEIR_IDS.exec(request.url) ?? [];
  if (api === undefined || tooling !== undefined || typeof request.body !== 'string') {
    return undefined;
  }
  const body = named(jsonOf(request.body));
  if (type !== undefined && id !== undefined) {
    return { api, type, rows: [{ id, values: body, sent: body }], single: true, allOrNone: true };
  }
  const records = Array.isArray(body['records']) ? (body['records'] as unknown[]) : [];
  const types = new Set(records.map((row) => named(named(row)['attributes'])['type']));
  const [one] = types;
  if (types.size !== 1 || typeof one !== 'string') return undefined;
  const rows = records.map((sent): Row => {
    const { id: of, ...values } = named(sent);
    delete values['attributes'];
    return { id: String(of), values, sent };
  });
  return { api, type: one, rows, single: false, allOrNone: body['allOrNone'] === true };
}

const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const AN_ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;

const isEmpty = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

/** Whether the org holds in `held` what was `sent`, however it writes it. */
function heldAsSent(sent: unknown, held: unknown): boolean {
  if (isEmpty(sent) || isEmpty(held)) return isEmpty(sent) && isEmpty(held);
  if (typeof sent === 'number' || typeof held === 'number') return Number(sent) === Number(held);
  const [a, b] = [sent, held].map((value) => String(value).replace(/\r\n?/g, '\n').trim());
  if (a === b) return true;
  if (DATE_TIME.test(a) && DATE_TIME.test(b)) return Date.parse(a) === Date.parse(b);
  return AN_ID.test(a) && AN_ID.test(b) && keyOf(a) === keyOf(b);
}

/** `fields` in groups whose names a read has room for. */
function columnsPerRead(fields: Iterable<string>): string[][] {
  const groups: string[][] = [[]];
  let length = 0;
  for (const field of fields) {
    if (length + field.length > COLUMNS_PER_READ) {
      groups.push([]);
      length = 0;
    }
    groups[groups.length - 1].push(field);
    length += field.length + 3;
  }
  return groups.filter((group) => group.length > 0);
}

/** What {@link settledSince} finds, by the places of the rows. */
interface Settled {
  readonly settled: ReadonlyMap<number, 'taken' | 'changed'>;
  /** The rows whose record the org dates no change of since. */
  readonly untouched: readonly number[];
  /** Whether a record changed since holds a value it was sent, an empty one included, or one was not read: the org may have taken a send. */
  readonly mayHaveCome: boolean;
}

/**
 * What became of each row of `update` since it was first sent, by its place:
 * the org took it, or someone changed its record. One not named here goes
 * again: its record is as it was, or was last written by the run itself, as it
 * created it the moment before, or lacks no more than what the run still owes
 * it (`fillingIn`).
 *
 * A field empty in a changed record is one somebody emptied, but for that last
 * case, where it was so from the start. There too when the org shows that it
 * took the first send, by holding a value of it anywhere in the call: the
 * empty one was set, and emptied since, or refused.
 */
async function settledSince(
  org: Org,
  { type, rows }: Update,
  before: SentBefore,
): Promise<Settled> {
  const settled = new Map<number, 'taken' | 'changed'>();
  const touched = await touchedSince(
    org,
    type,
    rows.map(({ id }) => id),
    before,
  );
  const [places, untouched] = [true, false].map((was) =>
    [...rows.keys()].filter((at) => touched.has(keyOf(rows[at].id)) === was),
  );
  if (places.length === 0) return { settled, untouched, mayHaveCome: false };
  const changed = places.map((at) => rows[at]);
  const fields = new Set(
    changed.flatMap(({ values }) =>
      Object.keys(values).filter((field) => typeof values[field] !== 'object' || !values[field]),
    ),
  );
  const held = new Map<string, Record<string, unknown>>();
  const these = inList(changed.map(({ id }) => id));
  for (const columns of columnsPerRead(fields)) {
    const soql = `SELECT Id, ${columns.join(', ')} FROM ${type} WHERE Id IN (${these})`;
    for (const record of (await readRows(org, soql))?.rows ?? []) {
      const id = keyOf(record['Id']);
      held.set(id, { ...held.get(id), ...record });
    }
  }
  let cameThrough = false;
  let mayHaveCome = false;
  const asSent = new Map<number, Touched>();
  const lacking = new Map<number, { readonly emptyOnly: boolean }>();
  for (const at of places) {
    const { id, values } = rows[at];
    const now = held.get(keyOf(id)) ?? {};
    const given = [...fields].filter((field) => field in values);
    const differs = given.filter(
      (field) => !(field in now && heldAsSent(values[field], now[field])),
    );
    mayHaveCome ||= given.some((field) => !(field in now) || !differs.includes(field));
    cameThrough ||= given.some((field) => !isEmpty(values[field]) && !differs.includes(field));
    const change = touched.get(keyOf(id));
    if (differs.length === 0) {
      settled.set(at, 'taken');
      if (change) asSent.set(at, change);
    } else {
      lacking.set(at, {
        emptyOnly: differs.every((field) => field in now && isEmpty(now[field])),
      });
    }
  }
  const own = ownTo(org);
  const theirs = await changedBeside(asSent, own, before);
  for (const [at, { emptyOnly }] of lacking) {
    const { id } = rows[at];
    const change = touched.get(keyOf(id));
    if (await own(change)) continue;
    if (emptyOnly && !cameThrough && fillsIn(id)) {
      // It goes again, on a record someone works on: only its date tells it where nobody is named.
      if (typeof change?.by === 'string' || !change?.own) theirs.push(at);
      continue;
    }
    settled.set(at, 'changed');
    theirs.push(at);
  }
  changedAsItWrote(
    type,
    theirs.map((at) => rows[at].id),
  );
  return { settled, untouched, mayHaveCome };
}

/** The refusal of a row whose record someone changed: whether the org may have taken the first send. */
const changedRow = (id: string, mayBeWritten: boolean): unknown =>
  mayBeWritten
    ? refused(id, MAY_BE_WRITTEN_THEN_CHANGED, MAY_HOLD_THE_VALUES)
    : refused(id, CHANGED_SINCE_SENT, NOT_WRITTEN_OVER);

/** What is answered of each row {@link settledSince} settled; nothing of one that goes again. */
function saidOf(rows: Update['rows'], { settled }: Settled, before: SentBefore): unknown[] {
  return rows.map(({ id }, at) => {
    const became = settled.get(at);
    if (became === 'taken') return taken(id);
    return became && changedRow(id, before.answerLost);
  });
}

/**
 * `answers`, a row each, once those left went again. A record someone changed
 * may hold what was sent, when the answer of a send was lost. It does not when
 * the org shows it never had that send: it holds no value of it in a record
 * changed since, and takes now a row it holds no change of, which it would have
 * taken then. That row alone does not show it: the org may have refused it the
 * first time, for a lock.
 */
function knownSince(
  rows: Update['rows'],
  { settled, untouched, mayHaveCome }: Settled,
  before: SentBefore,
  answers: readonly unknown[],
): readonly unknown[] {
  const neverHad =
    before.answerLost &&
    !mayHaveCome &&
    ![...settled.values()].includes('taken') &&
    untouched.some((at) => named(answers[at])['success'] === true);
  if (!neverHad) return answers;
  return rows.map(({ id }, at) =>
    settled.get(at) === 'changed' ? changedRow(id, false) : answers[at],
  );
}

/**
 * Send again `rows`, updates of an object that went before as `before` says in
 * calls of another API than the one this module reads: what changed since is
 * looked at first, as {@link updatedAgain} does, and `send` is given those
 * left. The answer of each row, in their order.
 */
export async function updatedSince<Row extends Readonly<Record<string, unknown>>>(
  conn: Connection,
  objectApiName: string,
  rows: readonly Row[],
  before: SentBefore,
  send: (left: readonly Row[]) => Promise<readonly unknown[]>,
): Promise<readonly unknown[]> {
  const { accessToken, instanceUrl, version, _transport: transport } = conn;
  const api = `${instanceUrl}/services/data/v${version}/`;
  const update: Update = {
    api,
    type: objectApiName,
    rows: rows.map(({ Id: id, ...values }) => ({ id: String(id), values, sent: undefined })),
    single: false,
    allOrNone: false,
  };
  const org: Org = {
    carry: async (request, options) => transport.httpRequest(request, options),
    request: { method: 'GET', url: api, headers: { Authorization: `Bearer ${accessToken}` } },
    api,
  };
  const found = await settledSince(org, update, before);
  const answers = saidOf(update.rows, found, before);
  const left = [...rows.keys()].filter((at) => answers[at] === undefined);
  const again = left.length === 0 ? [] : await send(left.map((at) => rows[at]));
  left.forEach((at, k) => (answers[at] = again[k]));
  return knownSince(update.rows, found, before, answers);
}

/** `request`, an update, sent again after the send of `before`: what changed since looked at first. */
async function updatedAgain(
  carry: Carry,
  request: Request,
  options: Options,
  before: SentBefore,
): Promise<Answer> {
  const update = updateOf(request);
  if (!update) return carry(request, options);
  const found = await settledSince({ carry, request, api: update.api }, update, before);
  const { settled } = found;
  if (settled.size === 0) return carry(request, options);
  const { rows, single, allOrNone } = update;
  if (single) {
    if (settled.get(0) === 'taken') return answerOf(204);
    const [errorCode, message] = before.answerLost
      ? [MAY_BE_WRITTEN_THEN_CHANGED, MAY_HOLD_THE_VALUES]
      : [CHANGED_SINCE_SENT, NOT_WRITTEN_OVER];
    return answerOf(400, [{ errorCode, message }]);
  }
  // Taken together or not at all, those left go with none that cannot.
  const together = allOrNone && [...settled.values()].includes('changed');
  const said = saidOf(rows, found, before).map(
    (answer, at) => answer ?? (together ? notSentWithIt(rows[at].id) : undefined),
  );
  const answer = await theOthersAgain(
    carry,
    request,
    options,
    { rows: rows.map((row) => row.sent), allOrNone },
    said,
  );
  const answers = jsonOf(answer.body);
  if (!Array.isArray(answers)) return answer;
  return { ...answer, body: JSON.stringify(knownSince(rows, found, before, answers)) };
}

/**
 * Whether `request` does no more sent twice than once: see the module's
 * comment. A read whose sender asks for one send goes once, as jsforce has it.
 */
export function goesTwice(request: Request, options?: Options): boolean {
  const { method, url } = request;
  if (method === 'PATCH' || method === 'DELETE') {
    return BY_THEIR_IDS.test(url) || isPublication(request);
  }
  if (isUndelete(request) || isLinking(request)) return true;
  return options?.retry?.maxRetries !== 0 && readsByPost(request);
}

/**
 * Whether `request` goes again from here when nothing of it was sent: one
 * jsforce sends once, whose body is there to send twice, and whose sender
 * neither asks for one send nor sends it again itself.
 */
export function goesAgainUnsent({ method, body }: Request, options: Options): boolean {
  return (
    (method === 'POST' || method === 'PATCH') &&
    body !== undefined &&
    options?.retry?.maxRetries !== 0 &&
    !goesAgainByItsSender()
  );
}

/** Whether `err` is of a call whose connection failed before anything of it was sent; not of one refused on the way for good. */
function failedUnsent(err: unknown): boolean {
  if (err instanceof ProxyRefusedError) return mayLetItThroughLater(err.status);
  return err instanceof OrgNotReachedError && err.refusedAs === undefined;
}

/** `request` sent again after the send of `before`, what that one did kept. */
async function sentAgain(
  carry: Carry,
  request: Request,
  options: Options,
  before: SentBefore,
): Promise<Answer> {
  if (request.method === 'PATCH' && !isPublication(request)) {
    return updatedAgain(carry, request, options, before);
  }
  if (request.method === 'DELETE') return deletedAgain(carry, request, options, before);
  if (isUndelete(request)) return undeletedAgain(carry, request, options, before);
  if (readsByPost(request)) return carry(request, options);
  if (!before.answerLost) return carry(request, options);
  return request.method === 'PATCH'
    ? publishedAgain(carry, request, options)
    : linkedAgain(carry, request, options, before.firstSentAt);
}

/** What sends calls again: see {@link resending}. */
export interface Resending {
  /** Told of every answer of the org. */
  readonly answered: () => void;
  /** Sends a call that does no more sent twice than once. */
  readonly through: <T>(send: (before: SentBefore) => Promise<T>) => Promise<T>;
  /** Sends any other: it goes again only while its connection fails before it is sent. */
  readonly untilItLeaves: <T>(send: () => Promise<T>) => Promise<T>;
}

/**
 * Sends calls again while the network breaks them, each time after a wait. A
 * call sent from within a send that goes again itself is left to it. Once a
 * call went as often as it may in vain, the next ones go once, until any is
 * answered: a network gone for good costs one wait. Nor does one go again once
 * the run it is of was stopped (`runStop.ts`).
 */
export function resending(): Resending {
  let goneForGood = false;
  const through: Resending['through'] = async (send) => {
    const around = sendUnderWay();
    if (around) return send(around);
    const stopped = stoppedFromNow();
    try {
      return await sendUntilAnswered(send, {
        sameTwice: true,
        most: goneForGood ? 0 : RESENDS_OF_A_BROKEN_CALL,
        stopped,
      });
    } catch (err: unknown) {
      // A stop ends the waits early: they say nothing of the network.
      if (!stopped()) goneForGood = whatTheWriteLeft(err) !== 'not-written';
      throw err;
    }
  };
  const untilItLeaves: Resending['untilItLeaves'] = async <T>(send: () => Promise<T>) => {
    /** The call sent once: its answer, or what it threw once it may have been sent. */
    const once = async (): Promise<{ answer: T } | { thrown: unknown }> => {
      try {
        return { answer: await send() };
      } catch (thrown: unknown) {
        if (failedUnsent(thrown)) throw thrown;
        return { thrown };
      }
    };
    const stopped = stoppedFromNow();
    const most = goneForGood || sendUnderWay() ? 0 : RESENDS_OF_A_BROKEN_CALL;
    const given = await sendUntilAnswered(once, { sameTwice: false, most, stopped }).catch(
      (err: unknown) => {
        if (!stopped()) goneForGood = true;
        throw err;
      },
    );
    if ('thrown' in given) throw given.thrown;
    return given.answer;
  };
  return { answered: () => void (goneForGood = false), through, untilItLeaves };
}

/** The calls of a connection that go again: see {@link sendingAgain}. */
export interface SendingAgain {
  /** Sends a call {@link goesTwice} tells, again while the network breaks it. */
  readonly again: Carry;
  /** Sends a call {@link goesAgainUnsent} tells, again while its connection fails before it is sent. */
  readonly untilItLeaves: Carry;
  /** Told of the answer of every other call of the connection. */
  readonly heard: (answer: Answer) => void;
}

/**
 * `carry`, for the calls {@link goesTwice} tells, sent again as
 * {@link resending} does until any call of the connection is answered, a read
 * or an insert as well. One sent from within a send that goes again itself
 * looks at what it writes over all the same.
 */
export function sendingAgain(carry: Carry): SendingAgain {
  const { answered, through, untilItLeaves: unsentAgain } = resending();
  const heard = (answer: Answer): void => {
    if (!fromTheEdge(answer)) answered();
  };
  const again: Carry = async (request, options) => {
    const once: Options =
      request.method === 'DELETE'
        ? { ...options, retry: { ...options?.retry, methods: LEFT_TO_JSFORCE } }
        : options;
    try {
      return await through(async (before) => {
        const given = await (before.went
          ? sentAgain(carry, request, once, before)
          : carry(request, once));
        heard(given);
        if (fromTheEdge(given)) throw new AnsweredByTheEdge(given);
        return given;
      });
    } catch (err: unknown) {
      // Its status says it to every reader, as when it came on the first send.
      if (err instanceof AnsweredByTheEdge) return err.answer;
      throw err;
    }
  };
  const untilItLeaves: Carry = (request, options) =>
    unsentAgain(async () => {
      const answer = await carry(request, options);
      heard(answer);
      return answer;
    });
  return { again, untilItLeaves, heard };
}
