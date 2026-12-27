/**
 * A web page where Salesforce's API answers JSON: the maintenance page of an
 * org, the one of an address that holds no org any more, the one a company
 * proxy writes. Its markup says nothing to the reader of a line, a log or a
 * `--json` answer, and jsforce gives it whole, or as eight lines that never
 * say what to do. What is said of it here is one sentence.
 *
 * It imports nothing but Node's own: every script loads it as it starts
 * (`cli/jsonFailure.ts`).
 */

/** What only the markup of a whole page holds: a formatted text has none of these tags. */
const PAGE_MARKUP = /<!doctype\s+html|<\/?(?:html|head|body|title)(?:\s[^<>]*)?>/i;

/** What jsforce, SandForge's and sf's, says of a page whose type is `text/html` and nothing else. */
const JSFORCE_OF_A_PAGE =
  /HTTP response contains html content\.(?:[\s\S]*?HTTP status code: (\d{3})\.)?(?:[\s\S]*?See `error\.data` for the full html response\.)?/g;

/** The end of a page. */
const PAGE_END = /<\/html\s*>/i;

/**
 * A tag of a page that was cut before its end: one that closes, one with an
 * attribute, or one of a name no sentence of a command puts between brackets,
 * as `<alias>` or `<object>` are.
 */
const TAG =
  /<\/[a-z][^<>]*>|<[a-z][\w-]*\s[^<>=]*=[^<>]*>|<(?:html|head|body|title|meta|style|script|div|span|p|h[1-6]|br|hr|table|thead|tbody|tr|td|th|ul|ol|li|pre|form|img|a|b|i|strong|em|font|center)\s*\/?>/gi;

/** The standard words of the statuses a proxy or Salesforce refuses a call with. */
const STATUS_WORDS: Readonly<Record<number, string>> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  407: 'Proxy Authentication Required',
  408: 'Request Timeout',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

/** `HTTP 503 Service Unavailable`, the standard words of a status after it where it is a known one. */
export function statusWords(status: number): string {
  const words = STATUS_WORDS[status];
  return `HTTP ${status}${words === undefined ? '' : ` ${words}`}`;
}

/** Whether `text` holds the markup of a web page. */
export function holdsWebPage(text: string): boolean {
  return PAGE_MARKUP.test(text);
}

/**
 * `text` with each web page it holds, or jsforce's eight lines about one, said
 * in a few words, on their line. Any other text is given back as it is.
 */
export function withoutWebPage(text: string): string {
  let said = '';
  let rest = text.replace(JSFORCE_OF_A_PAGE, (_lines, status?: string) =>
    status === undefined
      ? 'a web page came in place of an answer'
      : `${statusWords(Number(status))}, with a web page in place of an answer`,
  );
  for (let page = PAGE_MARKUP.exec(rest); page !== null; page = PAGE_MARKUP.exec(rest)) {
    said += `${rest.slice(0, page.index)}[a web page]`;
    rest = rest.slice(page.index);
    // To its end, or its last tag: what is said after the page is not the page's.
    const last = PAGE_END.exec(rest) ?? [...rest.matchAll(TAG)].at(-1);
    rest = rest.slice(last === undefined ? page[0].length : last.index + last[0].length);
  }
  return said + rest;
}

/** What a status says to do, when the page of Salesforce that came with it says nothing else. */
function adviceOf(status: number, page: boolean): string {
  // 420 is what an org that was deleted answers, a scratch org past its end among them.
  if (status === 404 || status === 420) {
    return ' Check that the org still exists, at this address.';
  }
  if (status >= 500) {
    // A proxy that opens TLS calls to inspect them answers over TLS too: only the page tells.
    return (
      ' Salesforce may be down: status.salesforce.com says so. If it announces nothing, ' +
      (page
        ? 'open the org in a browser on this machine to see whose page it is.'
        : 'try again in a moment.')
    );
  }
  return page ? ' Open the org in a browser on this machine to read that page.' : '';
}

/**
 * The one sentence of an answer that refuses a call with a web page, or with
 * nothing at all, and what to do about it. It comes from the address asked:
 * what a proxy answers in its place is said by `orgNotReached.ts`.
 *
 * @param body - What came with the status.
 */
export function refusedWithoutAnAnswer(status: number, body: string): string {
  const page = body.trim() !== '';
  const came = page
    ? 'with a web page where the API of Salesforce answers data'
    : 'with nothing in the answer';
  return `${statusWords(status)}, ${came}.${adviceOf(status, page)}`;
}
