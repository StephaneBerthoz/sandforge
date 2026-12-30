import { describe, expect, it } from 'vitest';

import { dataOpsRefusalWords } from './dataops-refusals.js';
import { neverMasked, neverMaskedRefusal, objectsOfRules } from './never-masked.js';

/** What sets up an org, and holds a name, an address or a way to sign in. */
const SETS_UP_THE_ORG = [
  'Organization',
  'Profile',
  'PermissionSet',
  'Group',
  'OrgWideEmailAddress',
  'ConnectedApplication',
  'UserLicense',
  'EmailTemplate',
  'NetworkMember',
  'ThirdPartyAccountLink',
  'AuthSession',
];

/** The keys the panel says a refusal by; undefined for a sentence it does not know. */
const keysOf = (refusal: string | undefined): string[] | undefined =>
  dataOpsRefusalWords(refusal ?? '')?.map(({ key }) => key.replace(/^dataops\.refused\./, ''));

describe('neverMasked', () => {
  it('names the users, whatever the case, and what sets up the org', () => {
    expect(neverMasked('User')).toBe('users');
    expect(neverMasked(' user ')).toBe('users');
    for (const name of SETS_UP_THE_ORG) expect([name, neverMasked(name)]).toEqual([name, 'setup']);
  });

  it('leaves the records a business holds of people', () => {
    for (const name of ['Contact', 'Lead', 'Account', 'Individual', 'EmailMessage', 'User__c']) {
      expect([name, neverMasked(name)]).toEqual([name, undefined]);
    }
  });
});

describe('neverMaskedRefusal', () => {
  it('lets a masking of other objects go', () => {
    expect(neverMaskedRefusal(['Contact', 'Lead'])).toBeUndefined();
    expect(neverMaskedRefusal([])).toBeUndefined();
  });

  it('says of the users why, what asks their addresses back, and that nothing was written', () => {
    const said = neverMaskedRefusal(['Contact', 'User', 'user']);
    expect(said).toContain('No masking writes User: its records are the people who sign in');
    expect(said).toContain('sandforge users asks back those of the people you name');
    expect(said).toContain('take any rule on User out of the template. Nothing was written.');
    expect(said).not.toContain('sets up the org');
  });

  it('says what sets up the org by its name, one or several', () => {
    expect(neverMaskedRefusal(['Organization'])).toContain(
      'No masking writes Organization: what it holds sets up the org',
    );
    expect(neverMaskedRefusal(['Group', 'Profile'])).toContain(
      'No masking writes Group, Profile: what they hold sets up the org',
    );
  });

  it('is said sentence by sentence by the panel, whatever it names', () => {
    expect(keysOf(neverMaskedRefusal(['User']))).toEqual([
      'neverMaskedUsers',
      'neverMaskedWay',
      'nothingDone',
    ]);
    expect(keysOf(neverMaskedRefusal(['Organization']))).toEqual([
      'neverMaskedSetup',
      'neverMaskedWay',
      'nothingDone',
    ]);
    expect(keysOf(neverMaskedRefusal(['Profile', 'User', 'Group']))).toEqual([
      'neverMaskedUsers',
      'neverMaskedSetup',
      'neverMaskedWay',
      'nothingDone',
    ]);
  });
});

describe('objectsOfRules', () => {
  it('gives each object the rules name, once', () => {
    expect(
      objectsOfRules([
        { fieldPattern: 'Contact.Email' },
        { fieldPattern: 'Contact.Phone' },
        { fieldPattern: 'User.Email' },
      ]),
    ).toEqual(['Contact', 'User']);
  });
});
