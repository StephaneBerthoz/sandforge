import { describe, expect, it } from 'vitest';

import type { MaskingTally } from './maskingTally.js';
import {
  emailsWay,
  neverChangedLine,
  neverChangedRefusal,
  neverChangedSentence,
  neverChangedShort,
  neverChangedWays,
  notAllowedSentence,
  notAllowedShort,
} from './neverChangedWords.js';

const LINE = { onPage: false, alias: 'DEV' };
const PAGE = { onPage: true };

const tally = (objectApiName: string, counts: Partial<MaskingTally>): MaskingTally => ({
  objectApiName,
  total: 0,
  masked: 0,
  nothingToMask: 0,
  refused: 0,
  unanswered: 0,
  done: true,
  ...counts,
});

/** Records the org refused any change of, under the code of an operation it does not allow. */
const ofTheTasks = (records: number) => ({
  records,
  codes: ['INVALID_OPERATION'],
  ids: Array.from({ length: records }, (_, n) => `00T${n}`),
});

describe('what is said of the records no one may change', () => {
  it('gives the emails their way out where it is read: a tab, or a line with the alias of the org', () => {
    expect(emailsWay(PAGE)).toBe(
      'Salesforce lets no one change an email sent or received: delete the emails of the org, ' +
        'all of them (EmailMessage, on the Emptying tab), or make the copy again, anonymized',
    );
    expect(emailsWay(LINE)).toContain(
      '(sandforge empty --target DEV --objects EmailMessage --dry-run says what goes with them)',
    );
    expect(emailsWay({ onPage: false })).toContain('--target <alias>');
  });

  it('refuses a run that has nothing else to mask, with their count and never a resume', () => {
    const said = neverChangedRefusal(
      [
        { objectApiName: 'EmailMessage', records: 2 },
        { objectApiName: 'Contact', records: 0 },
      ],
      LINE,
    );

    expect(said).toMatch(/^Nothing was masked: there is nothing to mask but 2 EmailMessage, /);
    expect(said).toContain('--objects EmailMessage --dry-run');
    expect(said).not.toMatch(/Contact|resume/i);
  });

  it('names them as a run ends, and leaves out those of another object the org refused', () => {
    const said = neverChangedSentence(
      [
        tally('Contact', { total: 1, masked: 1 }),
        tally('EmailMessage', { neverChanged: 2 }),
        tally('Task', { total: 4, masked: 3, refused: 1, refusedForGood: ofTheTasks(1) }),
      ],
      LINE,
    );

    expect(said).toBe(
      ' Not masked: 2 EmailMessage, which no one may change, and which keep what they hold. ' +
        `${emailsWay(LINE)}.`,
    );
    expect(neverChangedSentence([tally('Contact', { total: 1, masked: 1 })], LINE)).toBe('');
    expect(neverChangedShort([{ objectApiName: 'EmailMessage', records: 2 }], LINE)).toBe(
      `2 EmailMessage keep what they hold, and no apply masks them. ${emailsWay(LINE)}`,
    );
  });

  it('says of the records of another object the code the org gave and their Ids, never of its others', () => {
    const tasks = tally('Task', { total: 9, masked: 8, refused: 1, refusedForGood: ofTheTasks(1) });
    expect(notAllowedSentence([tally('EmailMessage', { neverChanged: 2 }), tasks])).toBe(
      ' The org refused 1 Task under INVALID_OPERATION (00T0): they keep what they hold, and a ' +
        'resume would be refused the same way. To mask them, edit or delete those records, or ' +
        'make the copy again, anonymized.',
    );
    // The first five of them, and the code it came under where its words alone told it.
    const many = { ...ofTheTasks(7), codes: ['INSUFFICIENT_ACCESS_OR_READONLY'] };
    const said = notAllowedSentence([tally('Task', { refused: 7, refusedForGood: many })]);
    expect(said).toContain(
      '7 Task under INSUFFICIENT_ACCESS_OR_READONLY (00T0, 00T1, 00T2, 00T3, 00T4, …)',
    );
    expect(said).not.toMatch(/INVALID_OPERATION|--objects|whoever|no one/);
    // An email refused so is one of the emails, whose reason is known.
    const email = tally('EmailMessage', { refused: 1, refusedForGood: ofTheTasks(1) });
    expect(notAllowedSentence([email])).toBe('');
    expect(neverChangedSentence([email], LINE)).toContain('1 EmailMessage, which no one may');
  });

  it('counts them for an apply from a file, whose answer names no record', () => {
    const { records, codes } = ofTheTasks(2);
    expect(notAllowedShort([{ objectApiName: 'Task', records, codes }])).toBe(
      'the org refused any change of 2 Task (INVALID_OPERATION), which keep what they hold: edit ' +
        'or delete those records, or make the copy again, anonymized',
    );
  });

  it('says them under their object before a run, and once what can be done', () => {
    expect(neverChangedLine(2)).toBe(
      'not masked: 2 email record(s) sent or received, which Salesforce lets no one change',
    );
    expect(neverChangedWays([{ objectApiName: 'EmailMessage', records: 2 }], LINE)).toEqual([
      emailsWay(LINE),
    ]);
    expect(neverChangedWays([{ objectApiName: 'EmailMessage', records: 0 }], LINE)).toEqual([]);
  });
});
