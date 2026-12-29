/**
 * What the send of a call did whose answer the network lost, read when the
 * call goes again (`sentAgain.ts`).
 *
 * A delete took its records: found deleted by the next send, they were said
 * gone before it, and what gives back the records a run deleted had none of
 * them. An undelete is read so too: what the next send no longer finds in the
 * recycle bin, the first one took out of it. A file linked to a record is
 * refused a second link to it, and an article published twice may be refused
 * too: both are looked at in the org first, and only what is not done goes
 * again.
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

/** The records of a call, by their ids: those of a collection, or the one its address names. */
export const BY_THEIR_IDS =
  /^(.*\/services\/data\/v[\d.]+\/)(tooling\/)?(?:composite\/sobjects|sobjects\/(\w+)\/([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?))(?:\?|$)/;

/** The article version a call publishes, one a call. */
const AN_ARTICLE =
  /^(.*\/services\/data\/v[\d.]+\/)knowledgeManagement\/articleVersions\/masterVersions\/([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)$/;

/** The calls that create the records of a collection. */
const CREATED_TOGETHER = /^(.*\/services\/data\/v[\d.]+\/)composite\/sobjects(?:\?|$)/;

/** The link of a file to a record: one at most for both, which the platform holds to. */
const FILE_LINK = 'ContentDocumentLink';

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

/** What the org answers of a row it took. */
export const taken = (id: string): unknown => ({ id, success: true, errors: [] });

/** An answer written here, in the shape the API gives its own. */
export function answerOf(statusCode: number, body?: unknown): Answer {
  return {
    statusCode,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? '' : JSON.stringify(body),
  };
}

/** The rows of a read, and how far the org's clock is ahead of this machine's; 0 when it does not say. */
export interface RowsRead {
  readonly rows: ReadonlyArray<Record<string, unknown>>;
  readonly ahead: number;
}

/**
 * The rows `soql` returns, asked under the name `request` goes by; nothing
 * when the org refuses the read.
 *
 * @throws What says the call was not sent again, when no answer comes.
 */
export async function readRows(
  carry: Carry,
  request: Request,
  api: string,
  soql: string,
): Promise<RowsRead | undefined> {
  const { Authorization } = (request.headers ?? {}) as Record<string, string>;
  let answer: Answer;
  try {
    answer = await carry(
      {
        method: 'GET',
        url: `${api}query?q=${encodeURIComponent(soql)}`,
        ...(Authorization === undefined ? {} : { headers: { Authorization } }),
      },
      { retry: { maxRetries: 0 } },
    );
    if (fromTheEdge(answer)) throw new AnsweredByTheEdge(answer);
  } catch (err: unknown) {
    throw Object.assign(new Error(extractErrorMessage(err), { cause: err }), {
      code: 'ECONNREFUSED',
    });
  }
  const { records } = named(jsonOf(answer.body));
  if (answer.statusCode !== 200 || !Array.isArray(records)) return undefined;
  const now = Date.parse(String(answer.headers?.['date'] ?? ''));
  return { rows: records.map(named), ahead: Number.isFinite(now) ? now - Date.now() : 0 };
}

/** `ids` as SOQL lists them, each once. */
export const inList = (ids: Iterable<string>): string =>
  [...new Set(ids)].map((id) => `'${id}'`).join(',');

/**
 * Send again `rows` but those `said` answers, and give the answer of the
 * whole call, each row at its place.
 *
 * @param said - What each row already done is answered with; nothing of one to send.
 */
export async function theOthersAgain(
  carry: Carry,
  request: Request,
  options: Options,
  { rows, allOrNone }: { readonly rows: readonly unknown[]; readonly allOrNone: boolean },
  said: readonly unknown[],
): Promise<Answer> {
  const left = [...rows.keys()].filter((at) => said[at] === undefined);
  if (left.length === 0) return answerOf(200, said);
  const body = JSON.stringify({ allOrNone, records: left.map((at) => rows[at]) });
  const headers = { ...request.headers };
  delete headers['content-length'];
  const answer = await carry(
    {
      ...request,
      headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) },
      body,
    },
    options,
  );
  const answers = jsonOf(answer.body);
  if (answer.statusCode !== 200 || !Array.isArray(answers)) return answer;
  const whole = [...said];
  left.forEach((at, k) => {
    whole[at] = (answers as unknown[])[k];
  });
  return { ...answer, body: JSON.stringify(whole) };
}

/** The code a record found deleted is refused with. */
const FOUND_DELETED = 'ENTITY_IS_DELETED';

/** `answer`, of a delete whose first answer was lost: the records it finds deleted are those the first one took. */
export function deletedBefore(request: Request, answer: Answer): Answer {
  const body = jsonOf(answer.body);
  if (!Array.isArray(body)) return answer;
  const [, , , , one] = BY_THEIR_IDS.exec(request.url) ?? [];
  if (one !== undefined) {
    return body.some((error) => named(error)['errorCode'] === FOUND_DELETED)
      ? answerOf(204)
      : answer;
  }
  const ids = (/[?&]ids=([^&]*)/.exec(request.url)?.[1] ?? '').split(/,|%2C/i);
  const rows = body.map((row, at) => {
    const { errors } = named(row);
    const gone =
      Array.isArray(errors) && errors.some((error) => named(error)['statusCode'] === FOUND_DELETED);
    return gone ? taken(ids[at] ?? String(named(row)['id'])) : (row as unknown);
  });
  return { ...answer, body: JSON.stringify(rows) };
}

/** Whether `request` takes records out of the recycle bin, which the SOAP API alone does. */
export function isUndelete({ method, url, body }: Request): boolean {
  return (
    method === 'POST' &&
    /\/services\/Soap\/u\//i.test(url) &&
    typeof body === 'string' &&
    /<undelete[\s>]/.test(body)
  );
}

/** What the org says of a record its recycle bin does not hold. */
const NOT_IN_BIN = /Entity is not in the recycle bin/i;

/** `answer`, of an undelete whose first answer was lost: what is no longer in the bin, the first one took out. */
export function undeletedBefore(request: Request, answer: Answer): Answer {
  const ids = [...String(request.body).matchAll(/<(?:\w+:)?ids>(\w+)</g)].map(([, id]) => id);
  let at = 0;
  const body = answer.body.replace(/<result>[\s\S]*?<\/result>/g, (result) => {
    const id = ids[at++];
    return id !== undefined && NOT_IN_BIN.test(result)
      ? `<result><id>${id}</id><success>true</success></result>`
      : result;
  });
  return { ...answer, body };
}

/** Whether `request` publishes an article. */
export function isPublication({ method, url, body }: Request): boolean {
  return (
    method === 'PATCH' && AN_ARTICLE.test(url) && named(jsonOf(body))['publishStatus'] === 'Online'
  );
}

/** Publish again the article of `request`, unless the send whose answer was lost published it. */
export async function publishedAgain(
  carry: Carry,
  request: Request,
  options: Options,
): Promise<Answer> {
  const [, api, id] = AN_ARTICLE.exec(request.url) ?? [];
  const soql = `SELECT Id, PublishStatus FROM KnowledgeArticleVersion WHERE Id = '${id}'`;
  const read = await readRows(carry, request, api, soql);
  return read?.rows[0]?.['PublishStatus'] === 'Online' ? answerOf(204) : carry(request, options);
}

/** The links of files to records `request` creates, when it creates nothing else. */
function linksOf({ method, url, body }: Request): readonly Record<string, unknown>[] {
  if (method !== 'POST' || !CREATED_TOGETHER.test(url)) return [];
  if (typeof body !== 'string' || !body.includes(`"${FILE_LINK}"`)) return [];
  const { records } = named(jsonOf(body));
  const links = Array.isArray(records) ? records.map(named) : [];
  const all = links.every(({ attributes }) => named(attributes)['type'] === FILE_LINK);
  return all ? links : [];
}

/** Whether `request` links files to records, and creates nothing else. */
export function isLinking(request: Request): boolean {
  return linksOf(request).length > 0;
}

/** Link again the files of `request` to their records, but where the send whose answer was lost did. */
export async function linkedAgain(
  carry: Carry,
  request: Request,
  options: Options,
): Promise<Answer> {
  const [, api] = CREATED_TOGETHER.exec(request.url) ?? [];
  const rows = linksOf(request);
  const keyOfLink = (link: Record<string, unknown>): string =>
    `${keyOf(link['ContentDocumentId'])} ${keyOf(link['LinkedEntityId'])}`;
  const files = inList(rows.map((link) => String(link['ContentDocumentId'])));
  // The platform answers of links only by their files or their records.
  const read = await readRows(
    carry,
    request,
    api,
    `SELECT Id, ContentDocumentId, LinkedEntityId FROM ${FILE_LINK} ` +
      `WHERE ContentDocumentId IN (${files})`,
  );
  const made = new Map(read?.rows.map((link) => [keyOfLink(link), String(link['Id'])]));
  if (made.size === 0) return carry(request, options);
  const allOrNone = named(jsonOf(request.body))['allOrNone'] === true;
  const said = rows.map((link) => {
    const id = made.get(keyOfLink(link));
    return id === undefined ? undefined : taken(id);
  });
  return theOthersAgain(carry, request, options, { rows, allOrNone }, said);
}
