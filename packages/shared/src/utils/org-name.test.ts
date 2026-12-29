import { describe, expect, it } from 'vitest';
import { ALIAS_PLACEHOLDER, aliasWordOf, isOwnAlias, orgDisplayName } from './org-name.js';

/** Node's own, which this package has no types of. */
declare const process: { cpuUsage: (from?: unknown) => { user: number } };

const ORG_ID = '00D000000000001AAA';

describe('orgDisplayName', () => {
  it('names an org by its own alias', () => {
    expect(
      orgDisplayName({ alias: 'qa-sandbox', username: 'someone@example.com', orgId: ORG_ID }),
    ).toBe('qa-sandbox');
  });

  it('never names an org by the username the registry keeps as its alias when it had none', () => {
    const name = orgDisplayName({
      alias: 'someone@example.com',
      username: 'someone@example.com',
      organizationName: 'Example Workspace',
      orgId: ORG_ID,
    });
    expect(name).toBe('Example Workspace');
    expect(name).not.toContain('@');
  });

  it('takes an alias that differs from the username by case or spaces alone for the username', () => {
    expect(
      orgDisplayName({
        alias: ' Someone@Example.com ',
        username: 'someone@example.com',
        orgId: ORG_ID,
      }),
    ).toBe(ORG_ID);
  });

  it('takes an alias shaped as a username for one, whoever it names', () => {
    expect(
      orgDisplayName({
        alias: 'other@example.org',
        username: 'someone@example.com',
        orgId: ORG_ID,
      }),
    ).toBe(ORG_ID);
  });

  it('names an org known by no alias and no name by its Organization Id', () => {
    expect(orgDisplayName({ alias: '', username: 'someone@example.com', orgId: ORG_ID })).toBe(
      ORG_ID,
    );
  });

  it("never takes a name that is the username, or shaped as one, for the org's name", () => {
    expect(
      orgDisplayName({
        username: 'someone@example.com',
        organizationName: 'someone@example.com',
        orgId: ORG_ID,
      }),
    ).toBe(ORG_ID);
  });

  it('names a checkpoint kept of an org with no alias by the Organization Id it kept', () => {
    expect(orgDisplayName({ username: 'someone@example.com', organizationId: ORG_ID })).toBe(
      ORG_ID,
    );
  });

  it('gives the fallback for no org, or one known by its username alone, and never the username', () => {
    expect(orgDisplayName(undefined, 'the target')).toBe('the target');
    expect(orgDisplayName({ username: 'someone@example.com' }, 'the target')).toBe('the target');
    expect(orgDisplayName({ username: 'someone@example.com' })).toBe('');
  });
});

describe('isOwnAlias', () => {
  it('holds an alias of its own, and neither an empty one, the username nor one shaped as it', () => {
    expect(isOwnAlias('dev-1', 'someone@example.com')).toBe(true);
    expect(isOwnAlias('dev-1', undefined)).toBe(true);
    expect(isOwnAlias('   ', 'someone@example.com')).toBe(false);
    expect(isOwnAlias(undefined, 'someone@example.com')).toBe(false);
    expect(isOwnAlias('someone@example.com', 'someone@example.com')).toBe(false);
    expect(isOwnAlias('other@example.org', 'someone@example.com')).toBe(false);
  });

  it('takes as a username a domain with a dot past its first character and before its last', () => {
    expect(isOwnAlias('admin@acme.sandbox.dev', undefined)).toBe(false);
    expect(isOwnAlias('admin@.acme.com', undefined)).toBe(false);
    expect(isOwnAlias('admin@acme', undefined)).toBe(true);
    expect(isOwnAlias('admin@.acme', undefined)).toBe(true);
    expect(isOwnAlias('admin@acme.', undefined)).toBe(true);
  });

  it('reads a long alias shaped almost as a username at once', () => {
    const alias = `!@!.${'!.'.repeat(50_000)}@`;

    // The processor's time: a busy machine's clock counts what it gave to others.
    const started = process.cpuUsage();
    const own = isOwnAlias(alias, undefined);
    expect(process.cpuUsage(started).user).toBeLessThan(250_000);
    expect(own).toBe(true);
  });
});

describe('aliasWordOf', () => {
  it('gives a command line the org’s alias of its own, which the Salesforce CLI resolves', () => {
    expect(aliasWordOf({ alias: ' qa-sandbox ', username: 'someone@example.com' })).toBe(
      'qa-sandbox',
    );
  });

  it('gives <alias> for an org with none, never the username the registry keeps in its place', () => {
    // The username resolves too, but a line is copied to a team, a CI job or
    // a ticket, and it is the person's login.
    for (const alias of ['someone@example.com', 'other@example.org', '', undefined]) {
      expect(aliasWordOf({ alias, username: 'someone@example.com', orgId: ORG_ID })).toBe(
        ALIAS_PLACEHOLDER,
      );
    }
    expect(ALIAS_PLACEHOLDER).toBe('<alias>');
  });
});
