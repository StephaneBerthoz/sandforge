import { describe, expect, it } from 'vitest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  approveLine,
  rulesApproveLines,
  rulesDraftLines,
  rulesReviewLines,
} from './frozenRules.js';
import { commandOf, typedWord } from './invocation.js';

describe('rulesDraftLines', () => {
  it('says what the draft added by why, the keeps it proposed, and what it could not read', () => {
    const lines = rulesDraftLines({
      rulesPath: '/sas/rules.json',
      rulesVersion: '1.0.0',
      created: true,
      objects: 3,
      addedByBasis: { classification: 1, detector: 2, text: 4, value: 2, company: 1, other: 1 },
      proposedKeep: ['Opportunity.Amount', 'Opportunity.CloseDate'],
      alreadyRuled: 0,
      keptButPersonal: ['Contact.Email'],
      personObjects: ['Patient__c'],
      unread: [{ objectApiName: 'Lead', message: 'INSUFFICIENT_ACCESS' }],
      toolingRequests: 1,
    });

    expect(lines[0]).toBe(
      'rules drafted from the org into /sas/rules.json (rules 1.0.0, a new file): 11 rule(s) ' +
        'added for 3 object(s), 0 field(s) already ruled left as declared, 1 Tooling ' +
        'request(s), no record read',
    );
    expect(lines).toContain(
      '  3 personal — masked by what each holds, or cleared: 1 as the org classifies it, 2 as ' +
        'the personal data detector names it',
    );
    expect(lines).toContain(
      '  2 value(s) — keep proposed, cleared until approved: Opportunity.Amount, ' +
        'Opportunity.CloseDate',
    );
    expect(lines).toContain(
      "  replaced as a person's name: Patient__c.Name, since the object has a first or last name, " +
        'a birthdate or a personal email or phone, so its records are treated as people; a number ' +
        'typed there is replaced too',
    );
    expect(
      lines.some((l) => l.startsWith('! kept in clear text') && l.includes('Contact.Email')),
    ).toBe(true);
    expect(lines.at(-1)).toContain('! Lead not read in full (INSUFFICIENT_ACCESS)');
  });

  it('names the command that approves, with the paths typed as a shell reads them', () => {
    expect(approveLine('my config.json', 'SRC')).toBe(
      'review the proposals in the rules file, or with rules alone, then approve them with ' +
        `${commandOf('frozen')} rules --approve --config ${typedWord('my config.json')} --source SRC`,
    );
  });

  it('names the sas the draft was given, which the approval reads its store and its selection from', () => {
    // Followed as printed, the approval of a draft given --sas-dir read the
    // default sas in the home folder.
    const sas = join(tmpdir(), 'gate sas');

    expect(approveLine('frozen.json', 'SRC', sas)).toBe(
      'review the proposals in the rules file, or with rules alone, then approve them with ' +
        `${commandOf('frozen')} rules --approve --config ${typedWord('frozen.json')} --source SRC ` +
        `--sas-dir ${typedWord(sas)}`,
    );
  });
});

describe('rulesApproveLines', () => {
  it('says who approved what, and each field it left proposed and why', () => {
    const lines = rulesApproveLines({
      rulesPath: '/sas/rules.json',
      rulesVersion: '1.1.0',
      approvedBy: 'reviewer',
      approvedAt: '2026-12-03T10:00:00.000Z',
      approved: ['Opportunity.CloseDate'],
      personal: ['Opportunity.Amount'],
      unread: ['Lead.Rating'],
      notProposed: ['Opportunity.Probability'],
      notPending: [],
    });

    expect(lines).toEqual([
      '1 keep(s) approved by reviewer at 2026-12-03T10:00:00.000Z in /sas/rules.json (rules ' +
        '1.1.0), kept in clear text from the next extraction: Opportunity.CloseDate',
      '! left proposed, personal as the org reads them now: Opportunity.Amount',
      '! left proposed, the org would not say how it classifies their object: Lead.Rating — ' +
        'approve each in the rules file by hand once reviewed',
      '! left proposed, the org no longer proposes keeping them: Opportunity.Probability — ' +
        'draft the rules again',
    ]);
  });

  it('says the file was left as it was when nothing was approved', () => {
    expect(
      rulesApproveLines({
        rulesPath: '/sas/rules.json',
        rulesVersion: '1.0.0',
        approvedBy: 'reviewer',
        approvedAt: '2026-12-03T10:00:00.000Z',
        approved: [],
        personal: [],
        unread: [],
        notProposed: [],
        notPending: ['Case.Status'],
      }),
    ).toEqual([
      'no keep approved: /sas/rules.json left as it was (rules 1.0.0)',
      '  no keep proposed for: Case.Status',
    ]);
  });
});

describe('rulesReviewLines', () => {
  it('lists each object and its rules, and how many keeps wait for approval', () => {
    expect(
      rulesReviewLines({
        path: '/sas/rules.json',
        found: true,
        rulesVersion: '1.1.0',
        ruleCount: 3,
        pendingKeep: 1,
        review: [
          {
            objectApiName: 'Opportunity',
            rules: [
              { field: 'Amount', generator: 'clear', status: 'proposed', basis: 'value' },
              {
                field: 'CloseDate',
                generator: 'keep',
                status: 'approved',
                basis: 'value',
                approvedBy: 'reviewer',
                approvedAt: '2026-12-03T10:00:00.000Z',
              },
              { field: 'Description', generator: 'redact', status: 'ruled' },
            ],
          },
        ],
      }),
    ).toEqual([
      'rules file: /sas/rules.json (rules 1.1.0, 3 rule(s), 1 keep(s) proposed, cleared until approved)',
      'Opportunity',
      '  Amount       keep proposed, cleared until approved (a value of its type)',
      '  CloseDate    keep, approved by reviewer at 2026-12-03T10:00:00.000Z (a value of its type)',
      '  Description  redact',
    ]);
  });

  it('says where a missing file goes and how to make one, and why a file is no rules file', () => {
    expect(rulesReviewLines({ path: '/sas/rules.json', found: false })[0]).toContain(
      'no rules file at /sas/rules.json: draft one from the org with rules --draft',
    );
    expect(rulesReviewLines({ path: '/sas/rules.json', found: true, invalid: 'not JSON' })).toEqual(
      ['! /sas/rules.json is no rules file: not JSON'],
    );
  });
});
