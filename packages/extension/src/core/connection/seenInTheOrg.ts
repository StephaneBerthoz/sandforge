/**
 * What the org holds, read as a call goes again (`sentAgain.ts`,
 * `doneBefore.ts`): what became of its records since it was first sent.
 *
 * A record found deleted, back or changed says nothing of who did it: the
 * send whose answer was lost, or someone before it. The org's dates do. It
 * dates to the second, on a clock that is not this machine's: the `date` of
 * the read's own answer tells how far apart the two are, to the second too,
 * so that what is told is a span ({@link Ahead}).
 */
import type { Connection } from 'jsforce';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { statusWords } from '../common/webPage.js';

type Transport = Connection['_transport'];
export type Request = Parameters<Transport['httpRequest']>[0];
export type Options = Parameters<Transport['httpRequest']>[1];
/** What the org answered, its body read. */
export type Answer = Awaited<ReturnType<Transport['httpRequest']>>;
/** Sends one call, once. */
export type Carry = (request: Request, options: Options) => Promise<Answer>;

/** What the org dates to. */
const SECOND_MS = 1_000;

/** The edge of the org answered in its place: a call that never had its answer, as `whatTheWriteLeft` reads it. */
export class AnsweredByTheEdge extends Error {
  readonly errorCode: string;
  constructor(readonly answer: Answer) {
    super(statusWords(answer.statusCode));
    this.errorCode = `ERROR_HTTP_${answer.statusCode}`;
  }
}

/** The JSON a body holds; nothing of any other. */
export function jsonOf(body: unknown): unknown {
  try {
    return JSON.parse(String(body));
  } catch {
    return undefined;
  }
}

/** `value` as an object of named values. */
export function named(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/** Whether the edge answered: too soon, or unavailable, and no error of the API with it. */
export function fromTheEdge({ statusCode, body }: Answer): boolean {
  if (statusCode !== 429 && statusCode < 500) return false;
  return !Array.isArray(jsonOf(body)) && !body.includes('<faultcode>');
}

/** An id by the characters both its lengths share. */
export const keyOf = (id: unknown): string => String(id).slice(0, 15);

/** `ids` as SOQL lists them, each once. */
export const inList = (ids: Iterable<string>): string =>
  [...new Set(ids)].map((id) => `'${id}'`).join(',');

/** How far the org's clock is ahead of this machine's, in milliseconds: at least, and at most. */
export interface Ahead {
  readonly least: number;
  readonly most: number;
}

/** The earliest the org dates what it did of a call that went at `sentAt`, by this machine's clock. */
export function datedFrom(sentAt: number, { least }: Ahead): number {
  return Math.floor((sentAt + least) / SECOND_MS) * SECOND_MS;
}

/** The org a call goes again to. */
export interface Org {
  readonly carry: Carry;
  /** The call: a read goes under the name it goes by. */
  readonly request: Request;
  /** The address the API of the org begins at. */
  readonly api: string;
}

/** The rows of a read, and the org's clock as it answered. */
export interface RowsRead {
  readonly rows: ReadonlyArray<Record<string, unknown>>;
  readonly ahead: Ahead;
}

/** What `request` signs in with: its header, or the session its message names, over SOAP. */
function signedAs({ headers, body }: Request): Record<string, string> {
  const { Authorization } = (headers ?? {}) as Record<string, string>;
  if (Authorization !== undefined) return { Authorization };
  const session = /<sessionId>([^<]+)</.exec(String(body))?.[1];
  return session === undefined ? {} : { Authorization: `Bearer ${session}` };
}

/** What a read is refused with when the org has no such column or object to read: asked again, it is refused again. */
export const NOTHING_TO_READ: ReadonlySet<unknown> = new Set([
  'INVALID_FIELD',
  'INVALID_TYPE',
  'INVALID_TYPE_FOR_OPERATION',
]);

/** The JSON the org answers, or that it has nothing there to read. */
type Told = { readonly answer: Answer; readonly json: unknown } | undefined;

/** What `answer`, to a read, tells; an answer that tells nothing of the records is thrown. */
function toldBy(answer: Answer): Told {
  if (fromTheEdge(answer)) throw new AnsweredByTheEdge(answer);
  const { statusCode, body } = answer;
  const json = jsonOf(body);
  if (statusCode === 200 && json !== undefined) return { answer, json };
  const { errorCode, message } = named(Array.isArray(json) ? json[0] : undefined);
  if (NOTHING_TO_READ.has(errorCode)) return undefined;
  throw new Error(
    errorCode === undefined ? statusWords(statusCode) : `${String(errorCode)}: ${String(message)}`,
  );
}

/**
 * Ask the org for `url` under the name `request` goes by; nothing when it has
 * no such column or object. Refused for anything else, a session that ended or
 * an org unavailable, the read says nothing of the records: the call it was
 * for does not go unseen.
 *
 * @throws What says the call was not sent again, when the org does not tell.
 */
async function ask({ carry, request }: Org, url: string): Promise<Told> {
  try {
    return toldBy(
      await carry({ method: 'GET', url, headers: signedAs(request) }, { retry: { maxRetries: 0 } }),
    );
  } catch (err: unknown) {
    throw Object.assign(new Error(extractErrorMessage(err), { cause: err }), {
      code: 'ECONNREFUSED',
    });
  }
}

/**
 * The rows `soql` returns; nothing when the org has no such column or object.
 *
 * @param all - Whether to read the records of the recycle bin too.
 * @throws What says the call was not sent again, when the org does not tell.
 */
export async function readRows(org: Org, soql: string, all = false): Promise<RowsRead | undefined> {
  const askedAt = Date.now();
  const told = await ask(
    org,
    `${org.api}${all ? 'queryAll' : 'query'}?q=${encodeURIComponent(soql)}`,
  );
  const answeredAt = Date.now();
  if (told === undefined) return undefined;
  const { records } = named(told.json);
  const now = Date.parse(String(told.answer.headers?.['date'] ?? ''));
  const ahead = Number.isFinite(now)
    ? { least: now - answeredAt, most: now + SECOND_MS - askedAt }
    : { least: 0, most: 0 };
  return { rows: (Array.isArray(records) ? records : []).map(named), ahead };
}

/** The user the call is made as: the org names them at the root of its API; nothing when it does not. */
export async function userOf(org: Org): Promise<string | undefined> {
  const { identity } = named((await ask(org, org.api))?.json);
  const id = /\/(005\w{12,15})$/.exec(String(identity))?.[1];
  return id === undefined ? undefined : keyOf(id);
}

/** The objects of the org of each connection, by the first characters of their records' ids. */
const objects = new WeakMap<Carry, ReadonlyMap<string, string>>();

/** The object of each first characters an id has, read once a connection: a call by ids alone names none. */
async function objectsByPrefix(org: Org): Promise<ReadonlyMap<string, string>> {
  const known = objects.get(org.carry);
  if (known) return known;
  const { sobjects } = named((await ask(org, `${org.api}sobjects`))?.json);
  const byPrefix = new Map<string, string>();
  for (const { name, keyPrefix, queryable } of (Array.isArray(sobjects) ? sobjects : []).map(
    named,
  )) {
    if (typeof keyPrefix !== 'string' || queryable !== true || byPrefix.has(keyPrefix)) continue;
    byPrefix.set(keyPrefix, String(name));
  }
  if (byPrefix.size > 0) objects.set(org.carry, byPrefix);
  return byPrefix;
}

/** The records `ids` by their object; none of an object a read does not take. */
export async function byObject(
  org: Org,
  ids: readonly string[],
): Promise<ReadonlyMap<string, string[]>> {
  const sorted = new Map<string, string[]>();
  const names = await objectsByPrefix(org);
  for (const id of ids) {
    const name = names.get(id.slice(0, 3));
    if (name !== undefined) sorted.set(name, [...(sorted.get(name) ?? []), id]);
  }
  return sorted;
}

/**
 * Of the records `ids`, those the org has deleted, or brought back, since
 * `sentAt`: it dates both. One it does not show, or of an object it dates
 * nothing of, is not among them.
 *
 * @param after - Whether to leave out those of the very second of `sentAt`,
 *   which may have come before it.
 */
export async function since(
  became: 'deleted' | 'back',
  org: Org,
  ids: readonly string[],
  sentAt: number,
  after = false,
): Promise<ReadonlySet<string>> {
  const found = new Set<string>();
  for (const [name, of] of await byObject(org, ids)) {
    const soql = `SELECT Id, IsDeleted, SystemModstamp FROM ${name} WHERE Id IN (${inList(of)})`;
    const read = await readRows(org, soql, true);
    if (!read) continue;
    const from = after ? sentAt + read.ahead.most : datedFrom(sentAt, read.ahead);
    for (const { Id, IsDeleted, SystemModstamp } of read.rows) {
      if (IsDeleted !== (became === 'deleted')) continue;
      if (Date.parse(String(SystemModstamp)) >= from) found.add(keyOf(Id));
    }
  }
  return found;
}
