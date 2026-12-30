/**
 * A delete or an undelete sent again (`sentAgain.ts`): what someone did to its
 * records since it was first sent, looked at before it goes, and what the send
 * whose answer was lost did, read after.
 *
 * Between two sends seconds go by, and someone may work on a record the first
 * one never reached: deleted by the next, it went with their change, and
 * nothing said so. One the org dates a change of since the first send stays,
 * and its row says it; the others go. One brought back since stays too, and
 * one deleted again is left in the recycle bin by the undelete. The run is told
 * of each (`changedAsItWrote.ts`): its next pass would take the change its own
 * user made for one of its own, and carry on. An object that
 * dates no change goes as it is. What someone adds under a record meanwhile
 * is not seen here: the org dates nothing of it on the record.
 *
 * A delete took its records: found deleted by the next send, they were said
 * gone before it, and what gives back the records a run deleted had none of
 * them. Those the org dates deleted since the first send are its own. An
 * undelete is read so too: of what the next send no longer finds in the
 * recycle bin, the first one took out what the org dates back since.
 */
import { CHANGED_SINCE_SENT } from '../common/changedSinceSent.js';
import { changedAsItWrote } from '../engine/changedAsItWrote.js';
import { takesChanged, type SentBefore } from '../engine/sameSentTwice.js';
import {
  NOT_BROUGHT_BACK,
  NOT_DELETED,
  notSentWithIt,
  ownTo,
  refused,
  touchedSince,
  type Touched,
} from './changedSince.js';
import { answerOf, BY_THEIR_IDS, taken } from './doneBefore.js';
import {
  byObject,
  jsonOf,
  keyOf,
  named,
  since,
  type Answer,
  type Carry,
  type Options,
  type Org,
  type Request,
} from './seenInTheOrg.js';

/** The code a record found deleted is refused with. */
const FOUND_DELETED = 'ENTITY_IS_DELETED';

/** What the id of a link of a file to a record begins with: the org dates neither its change nor its removal. */
const FILE_LINK_IDS = '06A';

/** The list of records a delete of a collection names in its address. */
const THE_IDS = /([?&]ids=)([^&]*)/;

/** A delete, read from its call. */
interface Delete {
  readonly org: Org;
  readonly ids: readonly string[];
  /** The object of the record when the address names one alone, answered by its status. */
  readonly single?: string;
  /** Whether the org dates nothing of a record: none of the Tooling API's, nor a file link. */
  readonly undated: (id: string) => boolean;
}

/** The delete `request` carries. */
function deleteOf(carry: Carry, request: Request): Delete {
  const [, api, tooling, type, one] = BY_THEIR_IDS.exec(request.url) ?? [];
  return {
    org: { carry, request, api },
    ids: one === undefined ? (THE_IDS.exec(request.url)?.[2] ?? '').split(/,|%2C/i) : [one],
    ...(one === undefined ? {} : { single: type }),
    undated: (id) => tooling !== undefined || id.startsWith(FILE_LINK_IDS),
  };
}

/** Of the records of a delete, by their keys, those someone changed since the send of `before`. */
async function changedOf(
  { org, ids, single, undated }: Delete,
  before: SentBefore,
): Promise<ReadonlyMap<string, Touched>> {
  const changed = new Map<string, Touched>();
  const dated = ids.filter((id) => !undated(id));
  if (dated.length === 0 || takesChanged()) return changed;
  const own = ownTo(org);
  const sorted = single === undefined ? await byObject(org, dated) : new Map([[single, dated]]);
  for (const [type, of] of sorted) {
    // Brought back since a send the org may have carried out, a record is
    // stamped, and dated no change.
    const touched = await touchedSince(org, type, of, before, before.answerLost);
    for (const [key, change] of touched) if (!(await own(change))) changed.set(key, change);
    changedAsItWrote(
      type,
      of.filter((id) => changed.has(keyOf(id))),
    );
  }
  return changed;
}

/**
 * `answer`, of a delete whose first answer was lost: of the records it finds
 * deleted, those the org dates deleted since that first send are those it
 * took. The others were gone before the call, and stay said so: counted
 * deleted, an undo would bring back what someone else deleted.
 *
 * The org shows no link of a file once removed, and dates it in no read. The
 * first send took those of the call when this one finds none left to remove.
 */
async function deletedBefore(
  { org, ids, single, undated }: Delete,
  answer: Answer,
  firstSentAt: number,
): Promise<Answer> {
  const body = jsonOf(answer.body);
  if (!Array.isArray(body)) return answer;
  const gone = ids.filter((_, at) => {
    const errors = single === undefined ? named(body[at])['errors'] : body;
    return (
      Array.isArray(errors) &&
      errors.some((error) => {
        const { statusCode, errorCode } = named(error);
        return (statusCode ?? errorCode) === FOUND_DELETED;
      })
    );
  });
  const noneNow = gone.length === ids.length;
  const dated = gone.filter((id) => !undated(id));
  const itsOwn =
    dated.length === 0 ? new Set<string>() : await since('deleted', org, dated, firstSentAt);
  const took = new Set(gone.filter((id) => (undated(id) ? noneNow : itsOwn.has(keyOf(id)))));
  if (took.size === 0) return answer;
  if (single !== undefined) return answerOf(204);
  const rows = ids.map((id, at) => (took.has(id) ? taken(id) : (body[at] as unknown)));
  return { ...answer, body: JSON.stringify(rows) };
}

/** `request`, a delete, sent again after the send of `before`: see the module's comment. */
export async function deletedAgain(
  carry: Carry,
  request: Request,
  options: Options,
  before: SentBefore,
): Promise<Answer> {
  const asked = deleteOf(carry, request);
  const changed = await changedOf(asked, before);
  const send = async (sent: Delete): Promise<Answer> => {
    const answer = await carry(sent.org.request, options);
    return before.answerLost ? deletedBefore(sent, answer, before.firstSentAt) : answer;
  };
  if (changed.size === 0) return send(asked);
  if (asked.single !== undefined) {
    return answerOf(400, [{ errorCode: CHANGED_SINCE_SENT, message: NOT_DELETED }]);
  }
  const { ids } = asked;
  // Taken together or not at all, none goes with one that stays.
  const together = /[?&]allOrNone=true/i.test(request.url);
  const left = together ? [] : ids.filter((id) => !changed.has(keyOf(id)));
  const said = ids.map((id) => {
    const change = changed.get(keyOf(id));
    if (!change) return notSentWithIt(id);
    const { at, by } = change;
    const who = typeof by === 'string' ? { changedBy: by } : {};
    return refused(id, CHANGED_SINCE_SENT, NOT_DELETED, { changedAt: at, ...who });
  });
  if (left.length === 0) return answerOf(200, said);
  const url = request.url.replace(THE_IDS, (_, named: string) => named + left.join(','));
  const answer = await send({
    ...asked,
    org: { ...asked.org, request: { ...request, url } },
    ids: left,
  });
  const answers = jsonOf(answer.body);
  if (answer.statusCode !== 200 || !Array.isArray(answers)) return answer;
  const gave = new Map(left.map((id, at) => [id, answers[at] as unknown]));
  return { ...answer, body: JSON.stringify(ids.map((id, at) => gave.get(id) ?? said[at])) };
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

/** One record an undelete names, and one it is answered of. */
const A_NAMED_ID = /<((?:\w+:)?ids)>(\w+)<\/\1>/g;
const A_RESULT = /<result>[\s\S]*?<\/result>/g;

/** The results an undelete is answered with, in the envelope of its API. */
const undeleteAnswered = (results: readonly string[]): Answer => ({
  statusCode: 200,
  headers: { 'content-type': 'text/xml;charset=utf-8' },
  body:
    '<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.' +
    'xmlsoap.org/soap/envelope/" xmlns="urn:partner.soap.sforce.com" xmlns:xsi="http://www.w3.' +
    `org/2001/XMLSchema-instance"><soapenv:Body><undeleteResponse>${results.join('')}` +
    '</undeleteResponse></soapenv:Body></soapenv:Envelope>',
});

/** The result of a record an undelete left in the bin. */
const LEFT_IN_BIN =
  `<result><errors><message>${NOT_BROUGHT_BACK}</message><statusCode>${CHANGED_SINCE_SENT}` +
  '</statusCode></errors><id xsi:nil="true"/><success>false</success></result>';

/**
 * `request`, an undelete, sent again after the send of `before`. A record the
 * org dates deleted since then was brought back meanwhile and deleted again:
 * it stays in the bin. Of those the next send no longer finds in it, when the
 * first answer was lost, those the org dates back since came back with that
 * one; the others keep the org's refusal: never in the bin, or out of it
 * before, they came back with no send of the call.
 */
export async function undeletedAgain(
  carry: Carry,
  request: Request,
  options: Options,
  { answerLost, firstSentAt }: SentBefore,
): Promise<Answer> {
  const [, host, version] = SOAP.exec(request.url) ?? [];
  const org: Org = { carry, request, api: `${host}/services/data/v${version}/` };
  const text = String(request.body);
  const ids = [...text.matchAll(A_NAMED_ID)].map(([, , id]) => id);
  const again = await since('deleted', org, ids, firstSentAt, true);
  const [left, theirs] = [false, true].map((held) =>
    ids.filter((id) => again.has(keyOf(id)) === held),
  );
  for (const [type, of] of await byObject(org, theirs)) changedAsItWrote(type, of);
  if (left.length === 0) return undeleteAnswered(ids.map(() => LEFT_IN_BIN));
  const answer = await carry(again.size === 0 ? request : without(request, again), options);
  const results = [...answer.body.matchAll(A_RESULT)].map(([row]) => row);
  if (results.length !== left.length) return answer;
  const notThere = answerLost ? left.filter((_, at) => NOT_IN_BIN.test(results[at])) : [];
  if (notThere.length === 0 && again.size === 0) return answer;
  const back =
    notThere.length === 0 ? new Set<string>() : await since('back', org, notThere, firstSentAt);
  const of = new Map(
    left.map((id, at) => [
      id,
      NOT_IN_BIN.test(results[at]) && back.has(keyOf(id))
        ? `<result><id>${id}</id><success>true</success></result>`
        : results[at],
    ]),
  );
  return {
    ...undeleteAnswered(ids.map((id) => of.get(id) ?? LEFT_IN_BIN)),
    headers: answer.headers,
  };
}

/** `request`, an undelete, but for the records `keys`. */
function without(request: Request, keys: ReadonlySet<string>): Request {
  const body = String(request.body).replace(A_NAMED_ID, (named: string, _, id: string) =>
    keys.has(keyOf(id)) ? '' : named,
  );
  const headers = { ...request.headers };
  delete headers['content-length'];
  return {
    ...request,
    headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) },
    body,
  };
}
