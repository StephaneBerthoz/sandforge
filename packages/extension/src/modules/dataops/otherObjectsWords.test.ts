import { describe, expect, it } from 'vitest';
import type { AutomaticMaskingPlan } from '@sandforge/shared';

import { otherObjectsSentence, otherObjectsWords } from './otherObjectsWords.js';

const PLAN: AutomaticMaskingPlan = {
  objects: ['Contact', 'Task'],
  defaultObjects: true,
  rules: [],
  hidden: [],
  unwritable: [],
  unread: [],
  classificationRefused: [],
  toolingRequests: 0,
};
const EMAILS = { objectApiName: 'EmailMessage', records: 2140, neverChanged: true as const };
const INVOICES = { objectApiName: 'Invoice__c', records: 1204 };

describe('otherObjectsWords', () => {
  it('names them with their records, the line that masks one, and what is left to do of the emails', () => {
    const [named, line, emails, ...rest] = otherObjectsWords(
      { ...PLAN, otherObjects: [EMAILS, INVOICES], otherObjectsNotRead: 12 },
      { onPage: false },
    );
    expect(named).toBe(
      'Not masked: other objects of this org hold records and personal fields, by its own ' +
        'figures: EmailMessage (2140), Invoice__c (1204), and 12 other(s) whose fields were not ' +
        'looked at',
    );
    expect(line).toContain(
      'sandforge dataops anonymize --org <alias> --object <ApiName> --anonymize-everything',
    );
    expect(emails).toContain('sandforge empty --target <alias> --objects EmailMessage --dry-run');
    expect(rest).toEqual([]);
  });

  it('gives no masking line where Salesforce lets no one change any of them', () => {
    const words = otherObjectsWords({ ...PLAN, otherObjects: [EMAILS] }, { onPage: true });
    expect(words).toHaveLength(2);
    expect(words.join(' ')).not.toContain('dataops anonymize');
    expect(words[1]).toContain('Emptying tab');
  });

  it('says the users whom no masking writes, and gives no line that would', () => {
    const words = otherObjectsWords({ ...PLAN, users: 37 }, { onPage: false });
    expect(words).toHaveLength(1);
    expect(words[0]).toContain('Not masked either: the 37 user(s) of this org, whom no masking');
    expect(words[0]).toContain('under .invalid in a copy of production');
    expect(words[0]).not.toContain('--anonymize-everything');
  });

  it('leaves out what is said beside it of the records tied to those masked', () => {
    const plan = { ...PLAN, otherObjects: [EMAILS, INVOICES] };
    const tied = [{ objectApiName: 'EmailMessage', records: 2000, neverChanged: true as const }];
    const said = otherObjectsWords(plan, { onPage: false, tied }).join(' ');
    expect(said).toContain('Invoice__c (1204)');
    expect(said).not.toContain('EmailMessage');
    expect(otherObjectsWords({ ...PLAN, otherObjects: [EMAILS] }, { onPage: false, tied })).toEqual(
      [],
    );
  });

  it('says still the emails that beside it were not counted', () => {
    const notCounted = { objectApiName: 'EmailMessage', records: null, unread: 'QUERY_TIMEOUT' };
    const words = otherObjectsWords(
      { ...PLAN, otherObjects: [EMAILS] },
      { onPage: false, tied: [notCounted] },
    ).join(' ');
    expect(words).toContain('EmailMessage (2140)');
    expect(words).toContain('--objects EmailMessage --dry-run');
  });

  it('says those it did not look for, and why', () => {
    expect(
      otherObjectsWords({ ...PLAN, otherObjectsUnread: 'MAX_REQUESTS' }, { onPage: false }),
    ).toEqual([
      'The other objects of this org that hold personal fields were not looked for (the requests ' +
        'this run was given are kept for the masking): none of them is masked',
    ]);
    expect(
      otherObjectsWords({ ...PLAN, otherObjectsUnread: 'NO_FIGURES' }, { onPage: false })[0],
    ).toContain('(the org gave no figure of its records)');
    expect(otherObjectsWords({ ...PLAN, otherObjectsNotRead: 3 }, { onPage: false })[0]).toContain(
      '3 other object(s)',
    );
  });

  it('says nothing where there is none', () => {
    expect(otherObjectsWords(PLAN, { onPage: false })).toEqual([]);
    expect(otherObjectsSentence(undefined, { onPage: false })).toBe('');
  });

  it('ends a run with them, a sentence each', () => {
    const said = otherObjectsSentence({ ...PLAN, otherObjects: [INVOICES] }, { onPage: true });
    expect(said).toMatch(/^ Not masked: .*Invoice__c \(1204\)\. From the command line, one of/);
    expect(said.endsWith('.')).toBe(true);
  });
});
