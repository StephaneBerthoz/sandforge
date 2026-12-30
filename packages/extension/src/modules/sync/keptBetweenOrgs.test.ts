import { describe, expect, it } from 'vitest';
import { asNamedBy, saidBy, withIdsOf } from './keptBetweenOrgs.js';
import type { RunOrgs } from './runOrganization.js';

const [SOURCE, TARGET, REFRESHED] = [1, 2, 3].map((n) => `00D00000000000${n}AAA`);
const IDS = { sourceOrganizationId: SOURCE, targetOrganizationId: TARGET };

interface Entry extends RunOrgs {
  of: string;
  at: number;
}
const entry = (names: string, of: string, at: number, ids: Partial<RunOrgs> = IDS): Entry => {
  const [sourceOrgId, targetOrgId] = names.split('>');
  return { sourceOrgId, targetOrgId, of, at, ...ids };
};
/** The run under its second aliases of the two orgs. */
const RUN: RunOrgs = { sourceOrgId: 'ci-prod', targetOrgId: 'ci-uat', ...IDS };
const keyOf = ({ of }: Entry): string => of;
const ofRun = (entries: readonly Entry[]) =>
  entries
    .filter((one) => one.sourceOrgId === RUN.sourceOrgId && one.targetOrgId === RUN.targetOrgId)
    .map(({ of, at }) => [of, at]);

describe('asNamedBy', () => {
  it('hands a run what is kept of its two orgs under the names it gives them', () => {
    const kept = [entry('prod>uat', 'Account', 1), entry('prod>other', 'Contact', 2, {})];

    const read = asNamedBy(kept, RUN, { keyOf });

    expect(ofRun(read)).toEqual([['Account', 1]]);
    // What is of other orgs stays, named as it was.
    expect(read).toContainEqual(kept[1]);
    // What is kept does not change.
    expect(kept[0].sourceOrgId).toBe('prod');
  });

  it('hands it, of two of the same, the one its orgs are known of', () => {
    const byName = entry('ci-prod>ci-uat', 'Account', 1, {});
    const byId = entry('prod>uat', 'Account', 2);

    expect(ofRun(asNamedBy([byName, byId], RUN, { keyOf }))).toEqual([['Account', 2]]);
    expect(ofRun(asNamedBy([byId, byName], RUN, { keyOf }))).toEqual([['Account', 2]]);
    // Every one, where each is kept for itself.
    expect(ofRun(asNamedBy([byId, byName], RUN))).toEqual([
      ['Account', 2],
      ['Account', 1],
    ]);
  });

  it('hands it what is of its source before a refresh, unless the one that answers has its own', () => {
    const before = { ...IDS, sourceOrganizationId: REFRESHED };
    const kept = [
      entry('ci-prod>ci-uat', 'Account', 1, before),
      entry('prod>uat', 'Contact', 2),
      entry('ci-prod>ci-uat', 'Contact', 3, before),
    ];

    expect(ofRun(asNamedBy(kept, RUN, { keyOf }))).toEqual([
      ['Account', 1],
      ['Contact', 2],
    ]);
    // Under another alias of the source, by what that one named before.
    const renamed = { ...RUN, sourceOrgId: 'eu', sourcesBefore: [{ sourceOrgId: 'ci-prod' }] };
    expect(asNamedBy(kept, renamed, { keyOf }).map(({ sourceOrgId }) => sourceOrgId)).toEqual([
      'eu',
      'eu',
    ]);
  });

  it('leaves out what is of an org that had one of its names, unless asked where nothing stands for it', () => {
    const gone = { ...IDS, targetOrganizationId: REFRESHED };
    const kept = [
      entry('ci-prod>ci-uat', 'Account', 1, gone),
      entry('ci-prod>ci-uat', 'Contact', 2, gone),
      entry('prod>uat', 'Contact', 3),
    ];

    expect(ofRun(asNamedBy(kept, RUN, { keyOf }))).toEqual([['Contact', 3]]);
    expect(ofRun(asNamedBy(kept, RUN, { keyOf, replaced: true }))).toEqual([
      ['Contact', 3],
      ['Account', 1],
    ]);
  });
});

describe('withIdsOf', () => {
  it('adds the ids a run knows, and keeps those the entry says', () => {
    expect(withIdsOf(entry('a>b', 'Account', 1, {}), { source: SOURCE, target: TARGET })).toEqual(
      entry('a>b', 'Account', 1),
    );
    const said = entry('a>b', 'Account', 1, { targetOrganizationId: REFRESHED });
    expect(withIdsOf(said, { target: TARGET })).toEqual(said);
    expect(withIdsOf(entry('a>b', 'Account', 1, {}), {})).toEqual(entry('a>b', 'Account', 1, {}));
  });
});

describe('saidBy', () => {
  it('says the ids of what is kept under the two names of a run without them', () => {
    const kept = [
      entry('ci-prod>ci-uat', 'Account', 1, {}),
      entry('ci-prod>ci-uat', 'Contact', 2, { targetOrganizationId: TARGET }),
      entry('ci-prod>ci-uat', 'Case', 3, { targetOrganizationId: REFRESHED }),
      entry('prod>uat', 'Lead', 4, {}),
    ];

    expect(saidBy(kept, RUN)).toEqual([
      entry('ci-prod>ci-uat', 'Account', 1),
      entry('ci-prod>ci-uat', 'Contact', 2),
      kept[2],
      kept[3],
    ]);
  });

  it('gives back the very entries when there is nothing to say', () => {
    const kept = [entry('ci-prod>ci-uat', 'Account', 1), entry('prod>uat', 'Lead', 4, {})];

    expect(saidBy(kept, RUN)).toBe(kept);
    expect(saidBy(kept, { sourceOrgId: 'prod', targetOrgId: 'uat' })).toBe(kept);
  });
});
