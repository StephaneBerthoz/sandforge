import { describe, expect, it } from 'vitest';
import { sessionNotRenewed, sfDocumentOf } from './sfDocument.js';

const DOCUMENT = '{\n  "status": 0,\n  "result": {\n    "username": "user@example.com"\n  }\n}\n';
const READ = { status: 0, result: { username: 'user@example.com' } };

describe('sfDocumentOf', () => {
  it.each([
    ['on its own', DOCUMENT],
    ['after a warning', ` ›   Warning: @salesforce/cli update available.\n${DOCUMENT}`],
    ['after a warning with brackets and braces', `[WARN] plugin {old} is not used\n${DOCUMENT}`],
    ['in colours', `\u001b[97m${DOCUMENT}\u001b[39m`],
    ['after a word on the same line', `Warning: ${DOCUMENT}`],
  ])('reads the document %s', (_where, printed) => {
    expect(sfDocumentOf(printed)).toEqual(READ);
  });

  it.each([
    ['nothing', ''],
    ['no document', 'Warning: nothing here'],
    ['half a document', DOCUMENT.slice(0, 30)],
    ['a document sf does not write', '{"status":"ok"}'],
    ['no text at all', undefined],
  ])('reads none in %s', (_what, printed) => {
    expect(sfDocumentOf(printed)).toBeUndefined();
  });
});

describe('the reason of a failure', () => {
  it('holds no web page sf was answered in the place of Salesforce', () => {
    const page = '<html><head><title>Denied</title></head><body>No</body></html>';
    const printed = JSON.stringify({ status: 1, name: 'ERROR_HTTP_403', message: `No: ${page}` });
    expect(sfDocumentOf(printed)?.message).toBe('No: [a web page]');
  });
});

describe('sessionNotRenewed', () => {
  it.each([
    ['sf org display', 'unable to refresh auth for org'],
    ['show-access-token', 'Unable to refresh auth for org. Access token may be stale.'],
  ])('reads the warning of %s, which ends on exit 0 all the same', (_command, warning) => {
    expect(sessionNotRenewed({ status: 0, warnings: ['a plugin is old', warning] })).toBe(true);
  });

  it.each([
    ['no warning', { status: 0 }],
    ['another warning', { status: 0, warnings: ['This token is a secret'] }],
    ['warnings of another shape', { status: 0, warnings: 'unable to refresh auth for org' }],
  ])('reads none in %s', (_what, document) => {
    expect(sessionNotRenewed(document)).toBe(false);
  });
});
