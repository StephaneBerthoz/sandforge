import { describe, it, expect } from 'vitest';

import {
  auditOrgKeysOf,
  isOfOrg,
  isOrganizationId,
  orgFacetsOf,
  runOrgIdOf,
  sameAuditOrg,
} from './auditOrgKeys.js';

/** The org a sandbox was when it was registered: its registry id ever since. */
const REGISTERED = '00D000000000001AAA';
/** The org the sandbox became at its first refresh, then at its second. */
const FIRST_REFRESH = '00D000000000002BBB';
const SECOND_REFRESH = '00D000000000003CCC';

const sources = (
  orgs: Record<string, string>,
  seenAs: Record<string, string[]> = {},
): Parameters<typeof auditOrgKeysOf>[1] => ({
  orgManager: {
    getOrg: (id) => (orgs[id] !== undefined ? { orgId: orgs[id] } : undefined),
  },
  sandboxRefreshes: { organizationIdsOf: (id) => seenAs[id] ?? [] },
});

describe('sameAuditOrg', () => {
  it('takes an Organization Id in fifteen characters and in eighteen for the same org', () => {
    expect(sameAuditOrg(REGISTERED, REGISTERED.slice(0, 15))).toBe(true);
    expect(sameAuditOrg(REGISTERED, FIRST_REFRESH)).toBe(false);
  });

  it('matches any other id whole', () => {
    expect(sameAuditOrg('org-1', 'org-1')).toBe(true);
    expect(sameAuditOrg('org-123456789012', 'org-123456789012x')).toBe(false);
  });
});

describe('runOrgIdOf', () => {
  it('files a run asked for by the org’s alias under the Organization Id it answered with', () => {
    const { orgManager } = sources({ UAT: REGISTERED });
    expect(runOrgIdOf('UAT', orgManager)).toBe(REGISTERED);
  });

  it('keeps a registry id, whatever org the sandbox became, and a name whose id was not read', () => {
    const { orgManager } = sources({ [REGISTERED]: FIRST_REFRESH, DEV: 'DEV' });
    expect(runOrgIdOf(REGISTERED, orgManager)).toBe(REGISTERED);
    expect(runOrgIdOf('DEV', orgManager)).toBe('DEV');
    expect(runOrgIdOf('UNKNOWN', orgManager)).toBe('UNKNOWN');
  });

  it('takes an alias of fifteen letters for no Organization Id', () => {
    expect(isOrganizationId('IntegrationTest')).toBe(false);
    expect(isOrganizationId(REGISTERED.slice(0, 15))).toBe(true);
  });
});

describe('auditOrgKeysOf', () => {
  it('keys a refreshed sandbox by its registry id and every org it was seen as, each once', () => {
    const keys = auditOrgKeysOf(
      REGISTERED,
      sources(
        { [REGISTERED]: REGISTERED },
        {
          [REGISTERED]: [
            SECOND_REFRESH.slice(0, 15),
            FIRST_REFRESH.slice(0, 15),
            REGISTERED.slice(0, 15),
          ],
        },
      ),
    );

    expect(keys).toEqual([REGISTERED, SECOND_REFRESH.slice(0, 15), FIRST_REFRESH.slice(0, 15)]);
  });

  it('keys an org the registry re-imported after its refresh by the Organization Id it holds now', () => {
    expect(auditOrgKeysOf(REGISTERED, sources({ [REGISTERED]: FIRST_REFRESH }))).toEqual([
      REGISTERED,
      FIRST_REFRESH,
    ]);
  });

  it('keys an id the registry does not hold by itself alone', () => {
    expect(auditOrgKeysOf(FIRST_REFRESH, sources({}))).toEqual([FIRST_REFRESH]);
    expect(auditOrgKeysOf(FIRST_REFRESH, { orgManager: { getOrg: () => undefined } })).toEqual([
      FIRST_REFRESH,
    ]);
  });
});

describe('isOfOrg', () => {
  it('finds an entry of any of the keys, an Organization Id in either form', () => {
    const keys = [REGISTERED, FIRST_REFRESH.slice(0, 15)];

    expect(isOfOrg(FIRST_REFRESH, keys)).toBe(true);
    expect(isOfOrg(REGISTERED.slice(0, 15), keys)).toBe(true);
    expect(isOfOrg(SECOND_REFRESH, keys)).toBe(false);
    expect(isOfOrg(undefined, keys)).toBe(false);
  });
});

describe('orgFacetsOf', () => {
  it('offers a refreshed sandbox once, under its registry id, with the alias its newest entry named', () => {
    const offered = orgFacetsOf(
      [
        { orgId: FIRST_REFRESH, orgAlias: 'DEV' },
        { orgId: '00D000000000009ZZZ', orgAlias: 'OTHER' },
        { orgId: REGISTERED, orgAlias: 'DEV (before)' },
      ],
      [REGISTERED],
      sources({ [REGISTERED]: REGISTERED }, { [REGISTERED]: [FIRST_REFRESH.slice(0, 15)] }),
    );

    expect(offered).toEqual([
      { orgId: REGISTERED, orgAlias: 'DEV' },
      { orgId: '00D000000000009ZZZ', orgAlias: 'OTHER' },
    ]);
  });

  it('keeps an org with no alias as it is', () => {
    expect(orgFacetsOf([{ orgId: FIRST_REFRESH }], [], sources({}))).toEqual([
      { orgId: FIRST_REFRESH },
    ]);
  });
});
