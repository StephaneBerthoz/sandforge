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
 * holds once. An insert of anything else does not, nor an upsert, whose
 * second answer says "updated" of a record the first one created: they go
 * again only when nothing of them was sent, their connection having failed
 * first.
 *
 * Between two sends seconds go by, and someone may change a record the update
 * writes over. It is looked at before it goes again: one the org holds as it
 * was sent took the first send, whose answer was lost, and is answered so; one
 * someone changed is left as it is, and its row says it; the others go. What
 * the send whose answer was lost did of the other calls: `doneBefore.ts`.
 */
import type { Connection } from 'jsforce';

import { OrgNotReachedError, ProxyRefusedError } from '../common/orgNotReached.js';
import { whatTheWriteLeft } from '../common/thrownWrite.js';
import { CHANGED_SINCE_SENT } from '../common/updateUnlessChanged.js';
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
  answerOf,
  BY_THEIR_IDS,
  deletedBefore,
  isLinking,
  isPublication,
  isUndelete,
  linkedAgain,
  publishedAgain,
  taken,
  theOthersAgain,
  undeletedBefore,
} from './doneBefore.js';
import {
  AnsweredByTheEdge,
  datedFrom,
  fromTheEdge,
  inList,
  jsonOf,
  keyOf,
  named,
  readRows,
  userOf,
  type Ahead,
  type Answer,
  type Carry,
  type Options,
  type Request,
} from './seenInTheOrg.js';

/** What is said of a row refused as {@link CHANGED_SINCE_SENT}. */
const CHANGED_WORDS =
  'This record was changed in the org while the connection was down: it was left as it is. ' +
  'Set there what the run was to give it, if it still lacks it.';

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

/** What the org answers of a row it refuses. */
const refused = (id: string, statusCode: string, message: string): unknown => ({
  id,
  success: false,
  errors: [{ statusCode, message, fields: [] }],
});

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

/** The records of a read by their ids, and the org's clock as it answered. */
interface RecordsRead {
  readonly byId: ReadonlyMap<string, Record<string, unknown>>;
  readonly ahead: Ahead;
}

/**
 * Read `fields` of the records `ids`; nothing of an object that lacks one of
 * them, as some date no change.
 */
async function readRecords(
  carry: Carry,
  request: Request,
  { api, type }: Update,
  ids: readonly string[],
  fields: readonly string[],
): Promise<RecordsRead | undefined> {
  const soql = `SELECT Id, ${fields.join(', ')} FROM ${type} WHERE Id IN (${inList(ids)})`;
  const read = await readRows(carry, request, api, soql);
  return (
    read && { byId: new Map(read.rows.map((row) => [keyOf(row['Id']), row])), ahead: read.ahead }
  );
}

/**
 * The rows of `update` whose record the org dates a change of since
 * `firstSentAt`, by their places, with who made it. It dates to the second:
 * one of the very second the update went is told `justBefore` when it may
 * have come before. Nothing when the object dates no change.
 */
async function touchedSince(
  carry: Carry,
  request: Request,
  update: Update,
  firstSentAt: number,
): Promise<ReadonlyMap<number, { readonly by: unknown; readonly justBefore: boolean }>> {
  const ids = update.rows.map(({ id }) => id);
  const datedBy = (...fields: string[]): Promise<RecordsRead | undefined> =>
    readRecords(carry, request, update, ids, fields);
  // Some objects date their changes and name nobody.
  const dated =
    (await datedBy('LastModifiedDate', 'LastModifiedById')) ?? (await datedBy('LastModifiedDate'));
  const touched = new Map<number, { by: unknown; justBefore: boolean }>();
  if (dated === undefined) return touched;
  const from = datedFrom(firstSentAt, dated.ahead);
  for (const [at, { id }] of update.rows.entries()) {
    const { LastModifiedDate, LastModifiedById: by } = dated.byId.get(keyOf(id)) ?? {};
    const on = Date.parse(String(LastModifiedDate));
    if (on >= from) touched.set(at, { by, justBefore: on < firstSentAt + dated.ahead.most });
  }
  return touched;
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
  carry: Carry,
  request: Request,
  update: Update,
  firstSentAt: number,
): Promise<ReadonlyMap<number, 'taken' | 'changed'>> {
  const settled = new Map<number, 'taken' | 'changed'>();
  const touched = await touchedSince(carry, request, update, firstSentAt);
  if (touched.size === 0) return settled;
  const rows = [...touched.keys()].map((at) => update.rows[at]);
  const fields = new Set(
    rows.flatMap(({ values }) =>
      Object.keys(values).filter((field) => typeof values[field] !== 'object' || !values[field]),
    ),
  );
  const held = new Map<string, Record<string, unknown>>();
  for (const columns of columnsPerRead(fields)) {
    const read = await readRecords(
      carry,
      request,
      update,
      rows.map(({ id }) => id),
      columns,
    );
    for (const [id, record] of read?.byId ?? []) held.set(id, { ...held.get(id), ...record });
  }
  let cameThrough = false;
  const lacking = new Map<number, { readonly emptyOnly: boolean }>();
  for (const at of touched.keys()) {
    const { id, values } = update.rows[at];
    const now = held.get(keyOf(id)) ?? {};
    const given = [...fields].filter((field) => field in values);
    const differs = given.filter(
      (field) => !(field in now && heldAsSent(values[field], now[field])),
    );
    cameThrough ||= given.some((field) => !isEmpty(values[field]) && !differs.includes(field));
    if (differs.length === 0) settled.set(at, 'taken');
    else {
      lacking.set(at, {
        emptyOnly: differs.every((field) => field in now && isEmpty(now[field])),
      });
    }
  }
  let user: Promise<string | undefined> | undefined;
  for (const [at, { emptyOnly }] of lacking) {
    if (emptyOnly && !cameThrough && fillsIn(update.rows[at].id)) continue;
    const { by, justBefore } = touched.get(at) ?? {};
    if (justBefore && keyOf(by) === (await (user ??= userOf(carry, request, update.api)))) continue;
    settled.set(at, 'changed');
  }
  return settled;
}

/** What is answered of a row {@link settledSince} settles; nothing of one that goes again. */
function saidOf(id: string, became: 'taken' | 'changed' | undefined): unknown {
  if (became === 'taken') return taken(id);
  return became && refused(id, CHANGED_SINCE_SENT, CHANGED_WORDS);
}

/**
 * What to answer of each of `rows`, updates of an object first sent at
 * `firstSentAt` in calls of another API than the one this module reads; nothing
 * of a row that goes again.
 */
export async function answeredSince(
  conn: Connection,
  objectApiName: string,
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
  firstSentAt: number,
): Promise<unknown[]> {
  const { accessToken, instanceUrl, version, _transport: transport } = conn;
  const api = `${instanceUrl}/services/data/v${version}/`;
  const update: Update = {
    api,
    type: objectApiName,
    rows: rows.map(({ Id: id, ...values }) => ({ id: String(id), values, sent: undefined })),
    single: false,
    allOrNone: false,
  };
  const settled = await settledSince(
    async (request, options) => transport.httpRequest(request, options),
    { method: 'GET', url: api, headers: { Authorization: `Bearer ${accessToken}` } },
    update,
    firstSentAt,
  );
  return update.rows.map(({ id }, at) => saidOf(id, settled.get(at)));
}

/** `request`, an update, sent again after the send of `before`: what changed since looked at first. */
async function updatedAgain(
  carry: Carry,
  request: Request,
  options: Options,
  { firstSentAt }: SentBefore,
): Promise<Answer> {
  const update = updateOf(request);
  if (!update) return carry(request, options);
  const settled = await settledSince(carry, request, update, firstSentAt);
  if (settled.size === 0) return carry(request, options);
  const { rows, single, allOrNone } = update;
  if (single) {
    return settled.get(0) === 'taken'
      ? answerOf(204)
      : answerOf(400, [{ errorCode: CHANGED_SINCE_SENT, message: CHANGED_WORDS }]);
  }
  // Taken together or not at all, those left go with none that cannot.
  const together = allOrNone && [...settled.values()].includes('changed');
  const said = rows.map(({ id }, at) => {
    const became = saidOf(id, settled.get(at));
    if (became !== undefined || !together) return became;
    return refused(
      id,
      'ALL_OR_NONE_OPERATION_ROLLED_BACK',
      'Not sent: another row of its call was not.',
    );
  });
  const sent = rows.map((row) => row.sent);
  return theOthersAgain(carry, request, options, { rows: sent, allOrNone }, said);
}

/** Whether `request` does no more sent twice than once: see the module's comment. */
export function goesTwice(request: Request): boolean {
  const { method, url } = request;
  if (method === 'PATCH' || method === 'DELETE') {
    return BY_THEIR_IDS.test(url) || isPublication(request);
  }
  return isUndelete(request) || isLinking(request);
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

/** Whether `err` is of a call whose connection failed before anything of it was sent; not of one a proxy refused. */
function failedUnsent(err: unknown): boolean {
  return err instanceof OrgNotReachedError && !(err instanceof ProxyRefusedError);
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
  if (!before.answerLost) return carry(request, options);
  if (request.method === 'PATCH') return publishedAgain(carry, request, options);
  if (isLinking(request)) return linkedAgain(carry, request, options, before.firstSentAt);
  const answer = await carry(request, options);
  return request.method === 'DELETE'
    ? deletedBefore(carry, request, answer, before.firstSentAt)
    : undeletedBefore(carry, request, answer, before.firstSentAt);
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
