import { describe, expect, it } from 'vitest';

import type { MaskingTally } from './maskingTally.js';
import {
  emailsWay,
  neverChangedLine,
  neverChangedRefusal,
  neverChangedSentence,
  neverChangedWays,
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

  it('names them as a run ends, the emails apart from those the org refused', () => {
    const said = neverChangedSentence(
      [
        tally('Contact', { total: 1, masked: 1 }),
        tally('EmailMessage', { neverChanged: 2 }),
        tally('FeedItem', { total: 4, refused: 4, refusedForGood: 3 }),
      ],
      LINE,
    );

    expect(said).toMatch(/^ Not masked: 2 EmailMessage, 3 FeedItem, which no one may change/);
    expect(said).toContain('an email sent or received');
    expect(said).toContain('Of FeedItem, the org answered that this is not allowed');
    expect(said).toContain('--objects FeedItem --dry-run');
    expect(said).not.toMatch(/resume/i);
    expect(neverChangedSentence([tally('Contact', { total: 1, masked: 1 })], LINE)).toBe('');
  });

  it('says them under their object before a run, and once what can be done', () => {
    expect(neverChangedLine('EmailMessage', 2)).toBe(
      'not masked: 2 email record(s) sent or received, which Salesforce lets no one change',
    );
    expect(neverChangedLine('EmailMessageRelation', 3)).toContain('3 email record(s)');
    expect(neverChangedLine('FeedItem', 1)).toBe(
      'not masked: 1 record(s) which Salesforce lets no one change',
    );
    expect(neverChangedWays([{ objectApiName: 'EmailMessage', records: 2 }], LINE)).toEqual([
      emailsWay(LINE),
    ]);
    expect(neverChangedWays([{ objectApiName: 'EmailMessage', records: 0 }], LINE)).toEqual([]);
  });
});
