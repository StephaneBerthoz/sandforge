import { describe, expect, it } from 'vitest';

import type { MaskingTiedObject, MaskingTiedVerified } from '@sandforge/shared';

import {
  listed,
  tiedCounts,
  tiedLines,
  tiedSentence,
  tiedVerdictWords,
  tiedVerifiedLines,
} from './tiedWords.js';

const TIED: MaskingTiedObject[] = [
  { objectApiName: 'Task', records: 12 },
  { objectApiName: 'Case', records: null, unread: 'INVALID_TYPE' },
  { objectApiName: 'EmailMessage', records: 40, atLeast: true, neverChanged: true },
];

const READ: MaskingTiedVerified[] = [
  {
    objectApiName: 'Task',
    read: 3,
    holding: 2,
    fields: [{ fieldApiName: 'Description', as: 'name', records: 2, ids: ['00T1', '00T2'] }],
  },
  {
    objectApiName: 'EmailMessage',
    read: 5,
    holding: 5,
    fields: [{ fieldApiName: 'ToAddress', as: 'email', records: 5 }],
    unread: 'MAX_REQUESTS',
    neverChanged: true,
  },
];

const noIds = (): string => '';

describe('the words of tied records', () => {
  it('list names as a sentence does', () => {
    expect([[], ['Task'], ['Task', 'Event'], ['Task', 'Event', 'Case']].map(listed)).toEqual([
      '',
      'Task',
      'Task and Event',
      'Task, Event and Case',
    ]);
  });

  it('say how many of each object, at least where two ties may reach one, and what was not counted', () => {
    expect(tiedCounts(TIED)).toBe(
      '12 Task, Case not counted (INVALID_TYPE), at least 40 EmailMessage',
    );
    expect(tiedCounts([{ objectApiName: 'Task', records: null, unread: 'MAX_REQUESTS' }])).toBe(
      'Task not counted (the bound of requests came first)',
    );
  });

  it('say a count made in part with its code, and never at least none', () => {
    const emails = { objectApiName: 'EmailMessage', atLeast: true, neverChanged: true } as const;
    expect(tiedCounts([{ ...emails, records: 5, unread: 'QUERY_TIMEOUT' }])).toBe(
      'at least 5 EmailMessage (not counted whole: QUERY_TIMEOUT)',
    );
    expect(tiedCounts([{ ...emails, records: 0, unread: 'MAX_REQUESTS' }])).toBe(
      'EmailMessage not counted whole (the bound of requests came first)',
    );
  });

  it('give a way out for the records known to be there alone', () => {
    const unread = { records: null, unread: 'MAX_REQUESTS' } as const;
    const notCounted: MaskingTiedObject[] = [
      { objectApiName: 'Task', ...unread },
      { objectApiName: 'EmailMessage', ...unread, neverChanged: true },
    ];
    for (const said of [
      tiedSentence(notCounted, { onPage: false }),
      tiedLines(notCounted).join('\n'),
    ]) {
      expect(said).toContain('may hold a name or an address of the people masked');
      expect(said).toContain('Task not counted (the bound of requests came first)');
      expect(said).not.toMatch(/sandforge |anonymize|delete/);
    }
    const some = tiedSentence([...notCounted, { objectApiName: 'Case', records: 2 }], {
      onPage: false,
    });
    expect(some).toContain('which keep what they hold');
    expect(some).toContain('Case is masked in one run');
    expect(some).not.toContain('sandforge empty');
  });

  it('say before a run what stays, the line that masks it, and the emails apart', () => {
    const lines = tiedLines(TIED);
    expect(lines[0]).toContain('which keep what they hold');
    expect(lines[0]).toContain('12 Task');
    expect(lines[1]).toContain('--anonymize-everything, with no --object');
    expect(lines[1]).toContain('Task is masked in one run with the people they name');
    expect(lines[2]).toContain('sandforge empty --target <alias> --objects EmailMessage --dry-run');
    expect(tiedLines([])).toEqual([]);
    expect(tiedLines(undefined)).toEqual([]);
  });

  it('say after a run that the people it masked are named otherwise by now, and name no flag on the page', () => {
    const flags = tiedSentence(TIED, { onPage: false, kept: true });
    expect(flags).toContain('restore the values it kept first');
    const page = tiedSentence(TIED, { onPage: true, kept: true });
    expect(page).toContain('Recognized personal fields');
    expect(page).not.toMatch(/--\w|sandforge /);
    expect(tiedSentence([], { onPage: true, kept: true })).toBe('');
    // Nothing is masked yet: there is nothing to restore first.
    expect(tiedSentence(TIED, { onPage: false })).not.toContain('named otherwise');
  });

  it('say after a run that kept no value that the names stay in those texts, never to restore any', () => {
    for (const onPage of [true, false]) {
      const said = tiedSentence(TIED, { onPage, kept: false });
      expect(said).toContain(
        ' Task keep the names of the people this run masked: it kept no copy of their values, so ' +
          'no masking finds those names in these texts any more. Correct them by hand, or make ' +
          'the copy again, anonymized.',
      );
      expect(said).not.toMatch(/restore|--anonymize-everything|Recognized personal fields/);
      expect(said).toContain('Salesforce lets no one change an email');
    }
  });

  it('offer no masking where the emails alone are tied', () => {
    expect(tiedSentence([TIED[2]!], { onPage: false })).not.toContain('--anonymize-everything');
  });

  it('say after a verdict what the tied records hold, and what was not read of them', () => {
    expect(tiedVerdictWords(READ)).toBe(
      ' Records of other objects tied to them, which the masking was not asked for, still hold a ' +
        'name, an address or a number it took away: 2 Task, 5 EmailMessage. Not read to the end, ' +
        'so more may hold one: EmailMessage (the bound of requests came first).',
    );
    expect(tiedVerdictWords([{ objectApiName: 'Task', read: 3, holding: 0, fields: [] }])).toBe(
      ' None of the 3 record(s) of other objects read that are tied to them holds one.',
    );
    expect(tiedVerdictWords([])).toBe('');
    expect(tiedVerdictWords(undefined)).toBe('');
  });

  it('say on a terminal each field that holds one, and never that all was read past the bound', () => {
    const lines = tiedVerifiedLines(READ, noIds).join('\n');
    expect(lines).toContain('Task: 3 read, 2 still hold');
    expect(lines).toContain("Description (person's name) on 2 record(s)");
    expect(lines).toContain('ToAddress (email address) on 5 record(s)');
    expect(lines).toContain('not read to the end (the bound of requests came first)');
    expect(lines).toContain('--max-requests reads the others');
    expect(lines).not.toContain('did not answer');
    const cut = { ...READ[0]!, unread: 'ECONNRESET', mayPass: true as const };
    expect(tiedVerifiedLines([cut], noIds).join('\n')).toContain(
      'the org did not answer for some of them: verify it again once it does',
    );
    expect(tiedVerifiedLines([], noIds)).toEqual(['  tied to them: no record of another object']);
    expect(tiedVerifiedLines(undefined, noIds)).toEqual([]);
  });

  it('say apart the texts to read again', () => {
    const again = [
      {
        objectApiName: 'Task',
        read: 1,
        holding: 0,
        fields: [],
        toReadAgain: [{ fieldApiName: 'Subject', as: 'words' as const, records: 1 }],
      },
    ];
    expect(tiedVerifiedLines(again, noIds).join('\n')).toContain('to read again: Subject holds');
  });
});
