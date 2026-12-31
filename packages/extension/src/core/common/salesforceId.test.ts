import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { canonicalRecordId } from './existingRecordMatch.js';
import {
  asId18,
  computeChecksumSuffix,
  holdsRecordId,
  isSalesforceId,
  isValidSalesforceId18,
  to18,
  withRecordIdsReplaced,
} from './salesforceId.js';

describe('salesforceId checksum', () => {
  it('computes the documented checksum of a known 15-char body', () => {
    // Body '001g00000J95p3A': blocks '001g0' (no uppercase → 0 → 'A'),
    // '0000J' (bit 4 → 16 → 'Q'), '95p3A' (bit 4 → 16 → 'Q').
    expect(computeChecksumSuffix('001g00000J95p3A')).toBe('AQQ');
    expect(to18('001g00000J95p3A')).toBe('001g00000J95p3AAQQ');
  });

  it('round-trips: every encoded ID validates', () => {
    const bodies = [
      '001g00000J95p3A',
      '500XX0000000000',
      '003XXXXXXXXXXXX',
      '012A000000BcdEF', // RecordType keyprefix (012) — different pod marker
      'a0B1n00000ZZZZZ',
      '001zzzzzzzzzzzz', // all-lowercase body → checksum 'AAA'
    ];
    for (const body of bodies) {
      const id18 = to18(body);
      expect(id18).toHaveLength(18);
      expect(isValidSalesforceId18(id18)).toBe(true);
    }
  });

  it('lengthens an id of 15 characters, and leaves anything else as it is', () => {
    expect(asId18('001g00000J95p3A')).toBe('001g00000J95p3AAQQ');
    expect(asId18('001g00000J95p3AAQQ')).toBe('001g00000J95p3AAQQ');
    expect(asId18('not an id')).toBe('not an id');
  });

  it('rejects known-invalid cases', () => {
    // The mission-provided example with a WRONG checksum suffix.
    expect(isValidSalesforceId18('001g00000J95p3AAJ')).toBe(false);
    // Right body, one checksum char flipped.
    expect(isValidSalesforceId18('001g00000J95p3AQR')).toBe(false);
    // Wrong lengths.
    expect(isValidSalesforceId18('001g00000J95p3AQ')).toBe(false);
    expect(isValidSalesforceId18('001g00000J95p3AQQA')).toBe(false);
    // Illegal characters.
    expect(isValidSalesforceId18('001g00000J95p3A!!')).toBe(false);
    expect(isValidSalesforceId18('')).toBe(false);
  });

  it('15-char form has no checksum — charset only', () => {
    expect(isSalesforceId('001g00000J95p3A')).toBe(true);
    expect(isSalesforceId('001g00000J95p3AAQQ')).toBe(true);
    expect(isSalesforceId('not-an-id')).toBe(false);
    expect(isSalesforceId('001g00000J95p3AAQQ ')).toBe(false);
  });

  it('throws on malformed body for suffix computation', () => {
    expect(() => computeChecksumSuffix('short')).toThrow(/15-character/);
  });

  it('is where every source file of the extension gets the checksum from: no other holds its alphabet', () => {
    // The duplicate-value matcher kept a copy of its own beside this one: two
    // copies of one rule, two places to mend it. It asks this module now, as
    // the frozen dataset does.
    const SRC = join(__dirname, '..', '..');
    const holders = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .filter((file) =>
        readFileSync(join(SRC, file), 'utf8').includes("'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345'"),
      )
      .map((file) => file.replaceAll('\\', '/'));
    expect(holders).toEqual(['core/common/salesforceId.ts']);

    // And the matcher agrees with it, both forms of the same ids.
    for (const body of ['001g00000J95p3A', '012A000000BcdEF', 'a0B1n00000ZZZZZ']) {
      expect(canonicalRecordId(body)).toBe(to18(body));
      expect(canonicalRecordId(to18(body))).toBe(to18(body));
    }
  });
});

describe('record ids within a text', () => {
  const id18 = to18('500A000000rrrrR');
  const id15 = '001A000000aaaaA';
  // Eighteen characters whose last three are not the checksum of the first fifteen.
  const notAnId = `${id15}ZZZ`;
  const text =
    `Duplicate of ${id18}, see https://example.invalid/lightning/r/Account/${id15}/view; ` +
    `code ${notAnId}, field Q_Region2024Budge__c, word ABCDEFGHIJKLMNO.`;

  it('replaces each record id a text holds, in either form, links included, and leaves what only looks like one', () => {
    const replaced = withRecordIdsReplaced(text, '[RECORD ID]');

    expect(replaced).toBe(
      'Duplicate of [RECORD ID], see https://example.invalid/lightning/r/Account/[RECORD ID]/view; ' +
        `code ${notAnId}, field Q_Region2024Budge__c, word ABCDEFGHIJKLMNO.`,
    );
    expect(withRecordIdsReplaced('Nothing to see.', '[RECORD ID]')).toBe('Nothing to see.');
  });

  it('takes fifteen digits for an id where they count records as one does, and else for a number', () => {
    for (const number of ['3.141592653589793', '{"id":353456789012345}', 'IMEI 353456789012345']) {
      expect(withRecordIdsReplaced(number, '[RECORD ID]')).toBe(number);
      expect(holdsRecordId(number)).toBe(false);
    }
    expect(withRecordIdsReplaced('case 500050000012345', '[RECORD ID]')).toBe('case [RECORD ID]');
    expect(holdsRecordId('case 500050000012345')).toBe(true);
  });

  it('says whether a text still holds a record id, as the replacement finds one', () => {
    expect(holdsRecordId(text)).toBe(true);
    expect(holdsRecordId(`ref ${id15}`)).toBe(true);
    expect(holdsRecordId(withRecordIdsReplaced(text, '[RECORD ID]'))).toBe(false);
    expect(holdsRecordId(`code ${notAnId}, Q_Region2024Budge__c`)).toBe(false);
  });
});
