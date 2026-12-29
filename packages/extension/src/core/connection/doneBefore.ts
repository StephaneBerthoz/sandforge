/**
 * What the send of a call did whose answer the network lost, read when the
 * call goes again (`sentAgain.ts`).
 *
 * A delete took its records: found deleted by the next send, they were said
 * gone before it, and what gives back the records a run deleted had none of
 * them. Those the org dates deleted since the first send are its own. An
 * undelete is read so too: of what the next send no longer finds in the
 * recycle bin, the first one took out what the org dates back since. A file linked to a record is
 * refused a second link to it, and an article published twice may be refused
 * too: both are looked at in the org first, and only what is not done goes
 * again.
 */
import {
  datedFrom,
  inList,
  jsonOf,
  keyOf,
  named,
  readRows,
  since,
  type Answer,
  type Carry,
  type Options,
  type Request,
} from './seenInTheOrg.js';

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
/** What the id of one begins with. */
const FILE_LINK_IDS = '06A';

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

/**
 * `answer`, of a delete whose first answer was lost: of the records it finds
 * deleted, those the org dates deleted since that first send are those it
 * took. The others were gone before the call, and stay said so: counted
 * deleted, an undo would bring back what someone else deleted.
 *
 * The org shows no link of a file once removed, and dates it in no read. The
 * first send took those of the call when this one finds none left to remove.
 */
export async function deletedBefore(
  carry: Carry,
  request: Request,
  answer: Answer,
  firstSentAt: number,
): Promise<Answer> {
  const [, api, tooling, , one] = BY_THEIR_IDS.exec(request.url) ?? [];
  const body = jsonOf(answer.body);
  if (!Array.isArray(body)) return answer;
  const ids =
    one === undefined ? (/[?&]ids=([^&]*)/.exec(request.url)?.[1] ?? '').split(/,|%2C/i) : [one];
  const gone = ids.filter((_, at) => {
    const errors = one === undefined ? named(body[at])['errors'] : body;
    return (
      Array.isArray(errors) &&
      errors.some((error) => {
        const { statusCode, errorCode } = named(error);
        return (statusCode ?? errorCode) === FOUND_DELETED;
      })
    );
  });
  const undated = (id: string): boolean => tooling !== undefined || id.startsWith(FILE_LINK_IDS);
  const noneNow = gone.length === ids.length;
  const dated = gone.filter((id) => !undated(id));
  const itsOwn =
    dated.length === 0
      ? new Set<string>()
      : await since('deleted', { carry, request, api }, dated, firstSentAt);
  const took = new Set(gone.filter((id) => (undated(id) ? noneNow : itsOwn.has(keyOf(id)))));
  if (took.size === 0) return answer;
  if (one !== undefined) return answerOf(204);
  const rows = ids.map((id, at) => (took.has(id) ? taken(id) : (body[at] as unknown)));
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

/** The address of the SOAP API, the version of which its REST calls go by too. */
const SOAP = /^(.*)\/services\/Soap\/u\/([\d.]+)/i;

/**
 * `answer`, of an undelete whose first answer was lost: of the records it does
 * not find in the bin, those the org dates back since that first send came
 * back with it. The others keep the org's refusal: never in the bin, or out of
 * it before, they came back with no send of the call.
 */
export async function undeletedBefore(
  carry: Carry,
  request: Request,
  answer: Answer,
  firstSentAt: number,
): Promise<Answer> {
  const [, host, version] = SOAP.exec(request.url) ?? [];
  const ids = [...String(request.body).matchAll(/<(?:\w+:)?ids>(\w+)</g)].map(([, id]) => id);
  const results = [...answer.body.matchAll(/<result>[\s\S]*?<\/result>/g)].map(([row]) => row);
  const notThere = ids.filter((_, at) => NOT_IN_BIN.test(results[at] ?? ''));
  if (notThere.length === 0) return answer;
  const org = { carry, request, api: `${host}/services/data/v${version}/` };
  const back = await since('back', org, notThere, firstSentAt);
  let at = 0;
  const body = answer.body.replace(/<result>[\s\S]*?<\/result>/g, (result) => {
    const id = ids[at++];
    return id !== undefined && NOT_IN_BIN.test(result) && back.has(keyOf(id))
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

/**
 * Link again the files of `request` to their records, but where the send whose
 * answer was lost did: those of its links the org dates since `firstSentAt`.
 * One there before is sent, and refused as on the first send: said made, it
 * would be the run's to remove.
 */
export async function linkedAgain(
  carry: Carry,
  request: Request,
  options: Options,
  firstSentAt: number,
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
    `SELECT Id, ContentDocumentId, LinkedEntityId, SystemModstamp FROM ${FILE_LINK} ` +
      `WHERE ContentDocumentId IN (${files})`,
  );
  const from = read ? datedFrom(firstSentAt, read.ahead) : Infinity;
  const made = new Map(
    read?.rows
      .filter((link) => Date.parse(String(link['SystemModstamp'])) >= from)
      .map((link) => [keyOfLink(link), String(link['Id'])]),
  );
  if (made.size === 0) return carry(request, options);
  const allOrNone = named(jsonOf(request.body))['allOrNone'] === true;
  const said = rows.map((link) => {
    const id = made.get(keyOfLink(link));
    return id === undefined ? undefined : taken(id);
  });
  return theOthersAgain(carry, request, options, { rows, allOrNone }, said);
}
