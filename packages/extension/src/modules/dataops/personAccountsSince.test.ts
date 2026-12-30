import { describe, expect, it } from 'vitest';
import type { AnonymizationTemplateRule } from '@sandforge/shared';

import {
  begunOtherwise,
  joinRecognizedSince,
  leavingPersonAccounts,
} from './personAccountsSince.js';

const RULES: AnonymizationTemplateRule[] = [
  { fieldPattern: 'Contact.Email', ruleType: 'fake' },
  { fieldPattern: 'Contact.Birthdate', ruleType: 'nullify' },
  { fieldPattern: 'Contact.Badge__c', ruleType: 'redact' },
  { fieldPattern: 'Lead.Email', ruleType: 'fake' },
] as AnonymizationTemplateRule[];

const org = {
  describe: async () => ({
    fields: [{ name: 'Name' }, { name: 'PersonEmail' }, { name: 'PersonBirthdate' }],
  }),
};

const RUN = { orgId: 'org-1', templateId: 'tpl-1', apply: 'Apply' };

describe('what a resume leaves of the person accounts turned on since its run began', () => {
  it('names the fields of Account the Contact rules mask, those the org has alone', async () => {
    expect(await leavingPersonAccounts(undefined, RULES, org)).toEqual({
      recognizedSince: ['Account.PersonEmail', 'Account.PersonBirthdate'],
    });
  });

  it('adds them to what the resume leaves besides, each field once', async () => {
    const since = { recognizedSince: ['Contact.Title', 'account.personemail'] };

    const left = await leavingPersonAccounts(since, RULES, org);

    expect(left.recognizedSince).toHaveLength(3);
    expect(left.recognizedSince).toContain('Contact.Title');
    expect(left.recognizedSince).toContain('Account.PersonBirthdate');
  });

  it('keeps that the rest is not known', () => {
    expect(joinRecognizedSince({ recognizedSinceUnread: 'no answer' }, {})).toEqual({
      recognizedSinceUnread: 'no answer',
    });
    expect(joinRecognizedSince(undefined, undefined)).toEqual({});
  });
});

describe('the other plan a run may have begun with', () => {
  it('leaves the person accounts the org shows now', async () => {
    const plan = begunOtherwise(true, ['Contact', 'Lead'], RULES, org, RUN);

    expect(plan.objects).toEqual(['Contact', 'Lead']);
    expect(await plan.says()).toEqual({
      leaves: { recognizedSince: ['Account.PersonEmail', 'Account.PersonBirthdate'] },
    });
  });

  it('is refused while the org shows none, with what gives the resume back', async () => {
    const plan = begunOtherwise(false, ['Contact', 'Lead', 'Account'], RULES, org, RUN);

    expect(await plan.says()).toMatchObject({
      refused: {
        code: 'NOTHING_TO_RESUME',
        message: expect.stringContaining('Give the user access to Account back, then resume again'),
      },
    });
  });
});
