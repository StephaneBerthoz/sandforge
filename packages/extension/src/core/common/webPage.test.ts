import { describe, expect, it } from 'vitest';
import { extractErrorMessage } from './extractErrorMessage.js';
import { holdsWebPage, refusedWithoutAnAnswer, statusWords, withoutWebPage } from './webPage.js';

const PAGE =
  '<!DOCTYPE html>\n<html lang="en"><head><title>Down</title></head>\n<body><p>Back soon</p></body></html>';

/** What jsforce says of a page whose type is `text/html`, as it says it. */
const JSFORCE_WORDS =
  'HTTP response contains html content.\nCheck that the org exists and can be reached.\n\n' +
  'HTTP status code: 503.\nREST API Status Codes and Error Responses:\n' +
  'https://developer.salesforce.com/docs/errorcodes.htm\n\n' +
  'See `error.data` for the full html response.';

describe('a web page in the place of an answer', () => {
  it('is told by the markup of a whole page, not by a formatted text', () => {
    expect(holdsWebPage(PAGE)).toBe(true);
    expect(holdsWebPage('<HTML><BODY bgcolor="white">no</BODY></HTML>')).toBe(true);
    expect(holdsWebPage('<title>407</title>')).toBe(true);
    for (const text of [
      '',
      '<p>Dear <b>customer</b></p>',
      'Give --target <alias>, then --since <date>',
      '<?xml version="1.0"?><soapenv:Body><faultcode>sf:INVALID</faultcode></soapenv:Body>',
    ]) {
      expect(holdsWebPage(text)).toBe(false);
    }
  });

  it('is said in a few words, what is said around it kept', () => {
    expect(withoutWebPage(`sf said: ${PAGE}. Run it again with --target <alias>.`)).toBe(
      'sf said: [a web page]. Run it again with --target <alias>.',
    );
    expect(withoutWebPage(`<html><body><h1>Denied by the pro`)).toBe(
      '[a web page]Denied by the pro',
    );
    expect(withoutWebPage('a sentence, <b>formatted</b>')).toBe('a sentence, <b>formatted</b>');
  });

  it('ends at its last tag when it was cut, never at a word of a sentence in brackets', () => {
    expect(
      withoutWebPage(
        'sf said: <html><head><title>Denied</title></head><body class="x"><h1>Denied by\n' +
          'Nothing was written.\nRun it again with --target <alias>, its --object <object>.',
      ),
    ).toBe(
      'sf said: [a web page]Denied by\nNothing was written.\n' +
        'Run it again with --target <alias>, its --object <object>.',
    );
    expect(withoutWebPage('<!DOCTYPE html>\n<link rel="x" href="y">\n<p>Give <alias>')).toBe(
      '[a web page]Give <alias>',
    );
  });

  it('leaves what is said between two pages', () => {
    expect(withoutWebPage(`SRC: ${PAGE}\n200 records were read.\nDEV: ${PAGE}\nStopped.`)).toBe(
      'SRC: [a web page]\n200 records were read.\nDEV: [a web page]\nStopped.',
    );
  });

  it('is said in one line where jsforce says it in eight, its status kept', () => {
    expect(withoutWebPage(`Failed: ${JSFORCE_WORDS} Nothing was read.`)).toBe(
      'Failed: HTTP 503 Service Unavailable, with a web page in place of an answer Nothing was read.',
    );
    expect(withoutWebPage('HTTP response contains html content.')).toBe(
      'a web page came in place of an answer',
    );
  });

  it('never reaches the message of an error', () => {
    const page = Object.assign(new Error(PAGE), {
      name: 'ERROR_HTTP_407',
      errorCode: 'ERROR_HTTP_407',
    });
    expect(extractErrorMessage(page)).toBe('ERROR_HTTP_407: [a web page]');
    expect(extractErrorMessage(new Error(JSFORCE_WORDS))).toBe(
      'HTTP 503 Service Unavailable, with a web page in place of an answer',
    );
  });
});

describe('an answer that refuses a call and says nothing', () => {
  it('is one sentence and what to do, and names no proxy', () => {
    expect(refusedWithoutAnAnswer(503, PAGE)).toBe(
      'HTTP 503 Service Unavailable, with a web page where the API of Salesforce answers data. ' +
        'Salesforce may be down: status.salesforce.com says so. If it announces nothing, open the ' +
        'org in a browser on this machine to see whose page it is.',
    );
    expect(refusedWithoutAnAnswer(503, '')).toBe(
      'HTTP 503 Service Unavailable, with nothing in the answer. Salesforce may be down: ' +
        'status.salesforce.com says so. If it announces nothing, try again in a moment.',
    );
    expect(refusedWithoutAnAnswer(404, ' \n')).toBe(
      'HTTP 404 Not Found, with nothing in the answer. Check that the org still exists, at this address.',
    );
    // What an org that was deleted answers.
    expect(refusedWithoutAnAnswer(420, PAGE)).toBe(
      'HTTP 420, with a web page where the API of Salesforce answers data. Check that the org ' +
        'still exists, at this address.',
    );
    expect(refusedWithoutAnAnswer(403, PAGE)).toBe(
      'HTTP 403 Forbidden, with a web page where the API of Salesforce answers data. Open the ' +
        'org in a browser on this machine to read that page.',
    );
    expect(refusedWithoutAnAnswer(403, '')).toBe('HTTP 403 Forbidden, with nothing in the answer.');
  });

  it('gives a status its standard words where it has some', () => {
    expect(statusWords(407)).toBe('HTTP 407 Proxy Authentication Required');
    expect(statusWords(420)).toBe('HTTP 420');
  });
});
