/**
 * Whether a call an org answered wrote to it, told from the call and its
 * answer as jsforce's transport carries them, whichever API it went through.
 *
 * A command whose session ends as it runs is said to be refused when it had
 * written nothing (`cli/lostSession.ts`): what it wrote is told here, for
 * every script alike, rather than by what each happens to say of its own.
 */

/** A call as jsforce's transport is handed it. */
export interface SentCall {
  method?: unknown;
  url?: unknown;
  body?: unknown;
}

/** The call that reads many records by their ids, sent by POST. */
const READS_BY_POST = /\/composite\/sobjects\/\w+$/;

/** The SOAP calls that read, by the first word of their name, in the Partner API as in the Metadata API. */
const SOAP_READ = /Body[^>]*>\s*<(?:\w+:)?(?:get|describe|query|retrieve|read|list|check|login)/i;

/** A deployment that only checks what it is sent. */
const CHECKS_ONLY = /\bcheckOnly>\s*true\s*</;

/** One part of a composite call, or of its answer. */
interface Part {
  method?: unknown;
  httpStatusCode?: unknown;
}

/** The parts under `key` of `text`; none when it is no composite call's. */
function partsOf(text: unknown, key: 'compositeRequest' | 'compositeResponse'): Part[] {
  try {
    const parts: unknown = (JSON.parse(String(text)) as Record<string, unknown>)[key];
    return Array.isArray(parts) ? (parts as Part[]) : [];
  } catch {
    return [];
  }
}

/** Whether `status` is of a call the org took. */
const took = (status: unknown): boolean =>
  typeof status === 'number' && status >= 200 && status < 300;

/** Whether an answer that says what came of each record it was sent says that none was taken. */
function tookNone(body: unknown): boolean {
  if (typeof body !== 'string') return false;
  return /\bsuccess"?\s*[:>]\s*false/.test(body) && !/\bsuccess"?\s*[:>]\s*true/.test(body);
}

/** Whether a call goes to the composite resource of the REST or the Tooling API. */
const isComposite = (url: unknown): boolean => String(url).endsWith('/composite');

/** Whether `call` asks the org to write, by itself or by one of its parts. */
function asksToWrite({ method, url, body }: SentCall): boolean {
  const path = String(url).split('?')[0] ?? '';
  const verb = String(method ?? 'GET').toUpperCase();
  // By GET too goes the anonymous Apex this product runs, which writes nothing.
  if (verb === 'GET' || verb === 'HEAD') return false;
  // A Bulk API 2.0 job reads, or writes nothing before it is closed.
  if (path.includes('/jobs/')) return verb === 'PATCH' && path.includes('/jobs/ingest/');
  if (verb !== 'POST') return true;
  if (isComposite(path)) {
    return partsOf(body, 'compositeRequest').some(({ method: each }) => (each ?? 'GET') !== 'GET');
  }
  if (path.includes('/services/Soap/')) {
    return !SOAP_READ.test(String(body)) && !CHECKS_ONLY.test(String(body));
  }
  return !READS_BY_POST.test(path);
}

/** The SOAP calls that read and leave nothing under way: a `retrieve` of the Metadata API opens a job. */
const SOAP_READ_ALONE = /Body[^>]*>\s*<(?:\w+:)?(?:get|describe|query|read|list|check)/i;

/**
 * Whether `call` goes by POST and only reads: a composite of reads, the
 * records of a list of ids, a question to the SOAP API. Sent twice, it comes to
 * what it comes to sent once.
 */
export function readsByPost(call: SentCall): boolean {
  const path = String(call.url).split('?')[0] ?? '';
  if (String(call.method ?? 'GET').toUpperCase() !== 'POST') return false;
  if (path.includes('/services/Soap/')) return SOAP_READ_ALONE.test(String(call.body));
  if (isComposite(path)) {
    const parts = partsOf(call.body, 'compositeRequest');
    return parts.length > 0 && parts.every(({ method }) => (method ?? 'GET') === 'GET');
  }
  return READS_BY_POST.test(path);
}

/**
 * Whether the org wrote what `call` asks. A call whose records it refused
 * one by one wrote nothing, nor did a composite call rolled back, each part
 * of which is answered refused. One that got no answer may have written.
 *
 * @param answer - What the org answered, or undefined when no answer came.
 */
export function wroteToTheOrg(
  call: SentCall,
  answer: { statusCode?: unknown; body?: unknown } | undefined,
): boolean {
  if (!asksToWrite(call)) return false;
  if (answer === undefined) return true;
  if (!took(answer.statusCode)) return false;
  if (!isComposite(call.url)) return !tookNone(answer.body);
  const answers = partsOf(answer.body, 'compositeResponse');
  return partsOf(call.body, 'compositeRequest').some(
    ({ method }, at) => (method ?? 'GET') !== 'GET' && took(answers[at]?.httpStatusCode),
  );
}
