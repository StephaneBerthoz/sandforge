import { describe, expect, it } from 'vitest';
import {
  organizationIdNowOf,
  organizationIdsNowOf,
  orgReplacedSince,
  orgsNowOf,
  refreshSeenAt,
  wroteToAnotherOrg,
  type OrgsAnswering,
} from './organizationIdNow.js';

const SOURCE = '00D000000000001AAA';
const REGISTERED = '00D000000000002AAA';
const NOW = '00D000000000003AAA';
const DETECTED = '2026-11-10T09:00:00.000Z';

/** Two registered orgs, the target seen since to answer with `now`. */
function deps(now?: string, registered: string | undefined = REGISTERED): OrgsAnswering {
  const orgs = new Map([
    ['src', SOURCE],
    ['tgt', registered],
  ]);
  return {
    orgManager: {
      getOrg: (id) => (orgs.has(id) ? { orgId: orgs.get(id) } : undefined),
      getAllOrgs: () => [...orgs.keys()].map((id) => ({ id })),
    },
    sandboxRefreshes: {
      organizationIdOf: (id) => (id === 'tgt' ? now : undefined),
      refreshesOf: (id) =>
        id === 'tgt' && now !== undefined ? [{ detectedAt: DETECTED, organizationId: now }] : [],
    },
  };
}

describe('organizationIdNowOf', () => {
  it('is what the sandbox answered last, and the registered Id of one never seen to be another', () => {
    expect(organizationIdNowOf(deps(NOW), 'tgt')).toBe(NOW);
    expect(organizationIdNowOf(deps(), 'tgt')).toBe(REGISTERED);
    expect(organizationIdNowOf({ orgManager: deps().orgManager }, 'tgt')).toBe(REGISTERED);
  });

  it('is of 18 characters, whichever length it was answered in', () => {
    expect(organizationIdNowOf(deps('00D000000000003'), 'tgt')).toBe('00D000000000003EAA');
  });

  it('is nothing for an org not registered, or registered under no such Id', () => {
    expect(organizationIdNowOf(deps(), 'gone')).toBeUndefined();
    expect(organizationIdNowOf(deps(undefined, 'org-1'), 'tgt')).toBeUndefined();
  });
});

describe('organizationIdsNowOf', () => {
  it('names both orgs of a run, and leaves out one that does not say its Id', () => {
    const run = { sourceOrgId: 'src', targetOrgId: 'tgt' };
    expect(organizationIdsNowOf(deps(NOW), run)).toEqual({
      sourceOrganizationId: SOURCE,
      targetOrganizationId: NOW,
    });
    expect(organizationIdsNowOf(deps(NOW), { targetOrgId: 'tgt' })).toEqual({
      targetOrganizationId: NOW,
    });
    expect(organizationIdsNowOf(deps(), { sourceOrgId: 'gone', targetOrgId: 'gone' })).toEqual({});
  });
});

describe('orgsNowOf', () => {
  it('gives every registered org with that Id, its own id standing for one that has none', () => {
    expect(orgsNowOf(deps(NOW))).toEqual([
      { id: 'src', organizationId: SOURCE },
      { id: 'tgt', organizationId: NOW },
    ]);
    expect(orgsNowOf(deps(undefined, 'org-1'))[1]).toEqual({ id: 'tgt', organizationId: 'tgt' });
    expect(orgsNowOf({ orgManager: { getOrg: () => undefined } })).toEqual([]);
  });
});

describe('refreshSeenAt', () => {
  it('is when the sandbox was first seen as the org it answers as now, and nothing of one never refreshed', () => {
    expect(refreshSeenAt(deps(NOW), 'tgt')).toBe(DETECTED);
    expect(refreshSeenAt(deps(), 'tgt')).toBeUndefined();
    expect(refreshSeenAt({ orgManager: deps().orgManager }, 'tgt')).toBeUndefined();
    const twice = deps(NOW);
    twice.sandboxRefreshes!.refreshesOf = () => [
      { detectedAt: DETECTED, organizationId: NOW.slice(0, 15) },
      { detectedAt: '2026-10-01T09:00:00.000Z', organizationId: SOURCE },
    ];
    expect(refreshSeenAt(twice, 'tgt')).toBe(DETECTED);
  });
});

describe('wroteToAnotherOrg', () => {
  const BEFORE = '2026-11-01T09:00:00.000Z';
  const SINCE = '2026-11-12T09:00:00.000Z';

  it('is told of a run whose kept Id the org no longer answers with', () => {
    expect(wroteToAnotherOrg(deps(NOW), 'tgt', { keptId: SOURCE, startedAt: SINCE })).toBe(true);
    expect(wroteToAnotherOrg(deps(NOW), 'tgt', { keptId: REGISTERED, startedAt: BEFORE })).toBe(
      true,
    );
  });

  it('is not of a run that kept the Id it answers with, in either length', () => {
    for (const keptId of [NOW, NOW.slice(0, 15)]) {
      expect(wroteToAnotherOrg(deps(NOW), 'tgt', { keptId, startedAt: BEFORE })).toBe(false);
    }
    expect(wroteToAnotherOrg(deps(), 'tgt', { keptId: REGISTERED, startedAt: BEFORE })).toBe(false);
  });

  it('is not of a run that kept the registered Id once the refresh had been seen', () => {
    expect(wroteToAnotherOrg(deps(NOW), 'tgt', { keptId: REGISTERED, startedAt: SINCE })).toBe(
      false,
    );
  });

  it('goes by the id the panel knows it by too, once a new import gave its entry the Id it has now', () => {
    const orgs = deps(NOW, NOW);
    const of = (startedAt: string) =>
      wroteToAnotherOrg(
        {
          orgManager: { getOrg: () => ({ orgId: NOW }) },
          sandboxRefreshes: {
            organizationIdOf: () => NOW,
            refreshesOf: () => orgs.sandboxRefreshes!.refreshesOf!('tgt'),
          },
        },
        REGISTERED,
        { keptId: REGISTERED, startedAt },
      );
    expect(of(BEFORE)).toBe(true);
    expect(of(SINCE)).toBe(false);
  });

  it('is not told when the run kept no Id, or the org says none', () => {
    expect(wroteToAnotherOrg(deps(NOW), 'tgt', { keptId: undefined, startedAt: BEFORE })).toBe(
      false,
    );
    expect(wroteToAnotherOrg(deps(), 'gone', { keptId: NOW, startedAt: BEFORE })).toBe(false);
  });
});

describe('orgReplacedSince', () => {
  /** A run of the history, ended an hour after it began. */
  const run = (startedAt: string, kept: Partial<Parameters<typeof orgReplacedSince>[1]> = {}) => ({
    sourceOrgId: 'src',
    targetOrgId: 'tgt',
    duration: 3_600_000,
    timestamp: new Date(Date.parse(startedAt) + 3_600_000).toISOString(),
    ...kept,
  });

  it('names the target refreshed since, by the Id the run kept or by when it was seen', () => {
    expect(
      orgReplacedSince(
        deps(NOW),
        run('2026-11-12T09:00:00.000Z', { targetOrganizationId: SOURCE }),
      ),
    ).toBe('target');
    // A run recorded before runs kept those Ids.
    expect(orgReplacedSince(deps(NOW), run('2026-11-01T09:00:00.000Z'))).toBe('target');
  });

  it('goes by when the run began, not by when it ended', () => {
    // The refresh was seen at 9:00, between the two.
    expect(orgReplacedSince(deps(NOW), run('2026-11-10T08:30:00.000Z'))).toBe('target');
    expect(orgReplacedSince(deps(NOW), run('2026-11-10T09:30:00.000Z'))).toBeUndefined();
  });

  it('names the source when it alone is another', () => {
    const swapped = run('2026-11-01T09:00:00.000Z', { sourceOrgId: 'tgt', targetOrgId: 'src' });
    expect(orgReplacedSince(deps(NOW), swapped)).toBe('source');
  });

  it('names neither of a run whose orgs are those it ran between, or are not said', () => {
    expect(orgReplacedSince(deps(), run('2026-11-01T09:00:00.000Z'))).toBeUndefined();
    expect(
      orgReplacedSince(deps(NOW), {
        ...run('2026-11-01T09:00:00.000Z'),
        targetOrgId: undefined,
      }),
    ).toBeUndefined();
  });
});
