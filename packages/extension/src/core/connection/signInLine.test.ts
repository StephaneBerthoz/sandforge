import { describe, expect, it } from 'vitest';
import { kindShown, SANDBOX_HOST_WORDS, signInLine } from './signInLine.js';

describe('the line that signs in to an org', () => {
  it('names test.salesforce.com for a sandbox and a scratch org, which login.salesforce.com refuses', () => {
    const there = 'sf org login web --alias UAT --instance-url https://test.salesforce.com';

    expect(signInLine('UAT', 'sandbox')).toBe(there);
    expect(signInLine('UAT', 'scratch')).toBe(there);
    // The registry's own words for them.
    expect(signInLine('UAT', 'Sandbox')).toBe(there);
    expect(signInLine('UAT', 'Scratch')).toBe(there);
    expect(there).toContain(SANDBOX_HOST_WORDS.split('"')[1]);
    for (const kind of [undefined, 'developer', 'Developer', 'production', 'unknown']) {
      expect(signInLine('UAT', kind), kind).toBe('sf org login web --alias UAT');
    }
  });

  it.each([
    [{ instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com' }, 'sandbox'],
    [{ instanceUrl: 'https://acme.scratch.my.salesforce.com' }, 'scratch'],
    [{ instanceUrl: 'https://acme.my.salesforce.com', devHubId: 'hub@example.com' }, 'scratch'],
    [{ instanceUrl: 'https://acme-dev-ed.develop.my.salesforce.com' }, 'developer'],
    [{ instanceUrl: 'https://acme.my.salesforce.com' }, 'production'],
    [{ instanceUrl: null }, 'production'],
    [{}, 'production'],
  ])('reads what sf shows of an org, %o, as %s', (shown, kind) => {
    expect(kindShown(shown)).toBe(kind);
  });
});
