import { describe, expect, it } from 'vitest';
import { sfDocumentOf } from './sfDocument.js';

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
