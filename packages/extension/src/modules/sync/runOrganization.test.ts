import { describe, expect, it } from 'vitest';
import {
  betweenSameOrgs,
  idsBesideNames,
  isPageRun,
  mayBeOfRemoval,
  organizationIdOfRun,
  sameNames,
  sameOrg,
  sameSourceOrg,
  withSourcesBefore,
  wroteBeforeRefresh,
} from './runOrganization.js';

const ORG = '00D000000000001AAA';

describe('the org a run’s file says the run wrote to', () => {
  it('is the Organization Id a run of the command line keeps beside its alias', () => {
    expect(organizationIdOfRun({ targetOrgId: 'TGT', targetOrganizationId: ORG })).toBe(ORG);
  });

  it('is the registry’s id of a run of the page, in either length', () => {
    expect(organizationIdOfRun({ targetOrgId: ORG })).toBe(ORG);
    expect(organizationIdOfRun({ targetOrgId: ORG.slice(0, 15) })).toBe(ORG.slice(0, 15));
  });

  it('is unknown of a file that names its org by an alias alone', () => {
    expect(organizationIdOfRun({ targetOrgId: 'TGT' })).toBeUndefined();
    expect(organizationIdOfRun({ targetOrgId: '00D-sandbox' })).toBeUndefined();
  });
});

describe('whether a run is one of a page', () => {
  it('goes by the org its file names: by its Organization Id alone, never by an alias', () => {
    expect(isPageRun({ targetOrgId: ORG })).toBe(true);
    // Of the command line: before it kept the Id, and since.
    expect(isPageRun({ targetOrgId: 'TGT' })).toBe(false);
    expect(isPageRun({ targetOrgId: ORG, targetAlias: 'TGT' })).toBe(false);
    expect(isPageRun({ targetOrgId: ORG, configStore: 'store' })).toBe(false);
  });
});

describe('whether two names are of one org', () => {
  const other = '00D000000000002AAA';

  it('goes by the id each has beside its name, or that its name is', () => {
    expect(sameOrg({ name: 'uat', id: ORG }, { name: 'ci-uat', id: ORG.slice(0, 15) })).toBe(true);
    expect(sameOrg({ name: 'uat', id: ORG }, { name: ORG, id: undefined })).toBe(true);
    expect(sameOrg({ name: 'uat', id: ORG }, { name: 'uat', id: other })).toBe(false);
    expect(sameOrg({ name: 'uat', id: ORG }, { name: other, id: undefined })).toBe(false);
  });

  it('goes by a name both give it where one has no id beside it, an id of the registry too', () => {
    expect(sameOrg({ name: 'uat', id: ORG }, { name: 'uat', id: undefined })).toBe(true);
    // The registry goes on naming a sandbox by the id it had before its refresh.
    expect(sameOrg({ name: ORG, id: other }, { name: ORG, id: undefined })).toBe(true);
    expect(sameOrg({ name: 'uat', id: undefined }, { name: 'ci-uat', id: ORG })).toBe(false);
  });
});

describe('whether two runs read the same source', () => {
  const other = '00D000000000002AAA';

  it('goes by its Organization Id, whatever alias each run was given and in either length', () => {
    const run = { sourceOrgId: 'SRC', sourceOrganizationId: ORG };
    expect(sameSourceOrg(run, { sourceOrgId: 'uat', sourceOrganizationId: ORG })).toBe(true);
    expect(sameSourceOrg(run, { sourceOrgId: ORG.slice(0, 15) })).toBe(true);
    expect(sameSourceOrg(run, { sourceOrgId: 'uat', sourceOrganizationId: other })).toBe(false);
    expect(sameSourceOrg({ sourceOrgId: ORG }, { sourceOrgId: other })).toBe(false);
  });

  it('goes by the alias too, a source refreshed since holding its records under their ids', () => {
    const run = { sourceOrgId: 'SRC', sourceOrganizationId: ORG };
    const refreshed = { sourceOrgId: 'SRC', sourceOrganizationId: other };
    expect(sameSourceOrg(run, refreshed)).toBe(true);
    // Under another alias of it, what its first one named before.
    const renamed = { sourceOrgId: 'uat', sourceOrganizationId: other };
    expect(sameSourceOrg(run, renamed)).toBe(false);
    expect(sameSourceOrg(run, { ...renamed, sourcesBefore: [refreshed] })).toBe(true);
    expect(sameSourceOrg({ ...renamed, sourcesBefore: [refreshed] }, run)).toBe(true);
  });

  it('goes by the name each run gives it, of a file that says no Id', () => {
    const run = { sourceOrgId: 'SRC', sourceOrganizationId: ORG };
    expect(sameSourceOrg(run, { sourceOrgId: 'SRC' })).toBe(true);
    expect(sameSourceOrg(run, { sourceOrgId: 'uat' })).toBe(false);
  });
});

describe('whether two runs went between the same two orgs', () => {
  const [source, target, other, fourth] = [1, 2, 3, 4].map((n) => `00D00000000000${n}AAA`);
  const run = {
    sourceOrgId: 'prod',
    sourceOrganizationId: source,
    targetOrgId: 'uat',
    targetOrganizationId: target,
  };
  const renamed = { ...run, sourceOrgId: 'ci-prod', targetOrgId: 'ci-uat' };

  it('goes by the Organization Id of each, whatever aliases each was given', () => {
    expect(betweenSameOrgs(run, renamed)).toBe(true);
    expect(betweenSameOrgs(run, { sourceOrgId: source, targetOrgId: target })).toBe(true);
    expect(betweenSameOrgs(run, { ...run, targetOrganizationId: other })).toBe(false);
    expect(betweenSameOrgs(run, { ...renamed, sourceOrganizationId: other })).toBe(false);
  });

  it('goes by the alias of a source refreshed since, into the same target alone', () => {
    const refreshed = { ...run, sourceOrganizationId: other };
    expect(betweenSameOrgs(run, refreshed)).toBe(true);
    expect(betweenSameOrgs(run, { ...refreshed, targetOrganizationId: other })).toBe(false);
  });

  it('goes by the names where either says no Id', () => {
    const named = { sourceOrgId: 'prod', targetOrgId: 'uat' };
    expect(betweenSameOrgs(run, named)).toBe(true);
    expect(betweenSameOrgs(renamed, named)).toBe(false);
    expect(betweenSameOrgs(run, { ...renamed, targetOrganizationId: undefined })).toBe(false);
  });

  it('is told of a removal by its target, and by its source where both say its Id', () => {
    const summary = { sourceOrgId: 'prod', targetOrgId: 'uat', targetOrganizationId: target };
    expect(mayBeOfRemoval(renamed, summary)).toBe(true);
    expect(mayBeOfRemoval(renamed, run)).toBe(true);
    expect(mayBeOfRemoval({ ...renamed, sourceOrganizationId: other }, run)).toBe(false);
    // The source refreshed since under its alias: the run's copies are gone for it too.
    expect(mayBeOfRemoval({ ...run, sourceOrganizationId: other }, run)).toBe(true);
    expect(mayBeOfRemoval({ ...run, targetOrganizationId: other }, summary)).toBe(false);
  });

  it('goes by the registry’s name of an org, whichever ids it answered with', () => {
    const panel = { sourceOrgId: source, targetOrgId: target };
    const refreshed = { ...panel, sourceOrganizationId: other, targetOrganizationId: other };
    for (const kept of [refreshed, { ...refreshed, targetOrganizationId: target }]) {
      expect(betweenSameOrgs(kept, panel)).toBe(true);
      expect(betweenSameOrgs(kept, { ...panel, sourceOrganizationId: source })).toBe(true);
      expect(mayBeOfRemoval(kept, { ...panel, sourceOrganizationId: source })).toBe(true);
    }
    expect(betweenSameOrgs(refreshed, { ...panel, targetOrgId: '00D000000000009AAA' })).toBe(false);
  });

  it('finds what a source was before through each name and each org it had, into the same target', () => {
    const refreshed = { ...run, sourceOrganizationId: other };
    const first = { ...run, sourceOrgId: 'old-prod' };
    const elsewhere = { ...first, sourceOrgId: 'hr', targetOrganizationId: other };
    const kept = [
      elsewhere,
      first,
      run,
      refreshed,
      { ...run, sourceOrgId: 'eu', sourceOrganizationId: fourth },
    ];

    const known = withSourcesBefore({ ...refreshed, sourceOrgId: 'ci-prod' }, kept);

    expect(known).toMatchObject({ sourceOrgId: 'ci-prod', sourceOrganizationId: other });
    expect(known.sourcesBefore).toEqual([
      { sourceOrgId: 'prod', sourceOrganizationId: other },
      { sourceOrgId: 'prod', sourceOrganizationId: source },
      { sourceOrgId: 'old-prod', sourceOrganizationId: source },
    ]);
    // Nothing to add of a source known by its one name alone.
    expect(withSourcesBefore(run, [run])).toBe(run);
    expect(withSourcesBefore(run, [])).toBe(run);
  });

  it('is not whether they named them alike', () => {
    expect(sameNames(run, { ...run, targetOrganizationId: other })).toBe(true);
    expect(sameNames(run, renamed)).toBe(false);
  });

  it('keeps no id beside a name where none is known', () => {
    expect(idsBesideNames({ source, target })).toEqual({
      sourceOrganizationId: source,
      targetOrganizationId: target,
    });
    expect(idsBesideNames({ target: undefined })).toEqual({});
  });
});

describe('whether a run of the page wrote to the org its sandbox was before a refresh', () => {
  const REGISTERED = '00D000000000002AAA';
  const BETWEEN = '00D000000000003AAA';
  const [BEFORE, SEEN, SINCE] = [
    '2026-11-01T09:00:00.000Z',
    '2026-11-10T09:00:00.000Z',
    '2026-11-12T09:00:00.000Z',
  ];
  const now = { registeredIds: [REGISTERED], organizationId: ORG, refreshedAt: SEEN };
  const undated = { registeredIds: [REGISTERED], organizationId: ORG };

  it('goes by the Id its file keeps, when that is not the registered one', () => {
    expect(wroteBeforeRefresh({ keptId: BETWEEN, writtenAt: SINCE }, now)).toBe(true);
    expect(wroteBeforeRefresh({ keptId: ORG.slice(0, 15), writtenAt: BEFORE }, now)).toBe(false);
  });

  it('goes by when it wrote, of a file that keeps the registered Id or none', () => {
    for (const keptId of [REGISTERED, REGISTERED.slice(0, 15), undefined]) {
      expect(wroteBeforeRefresh({ keptId, writtenAt: BEFORE }, now)).toBe(true);
      expect(wroteBeforeRefresh({ keptId, writtenAt: SINCE }, now)).toBe(false);
    }
  });

  it('goes by the registered Id alone of a refresh no one dated, and says no of a file that keeps none', () => {
    expect(wroteBeforeRefresh({ keptId: REGISTERED, writtenAt: SINCE }, undated)).toBe(true);
    expect(wroteBeforeRefresh({ keptId: undefined, writtenAt: BEFORE }, undated)).toBe(false);
  });

  it('is no of an org never seen to be another, or that does not say its Id', () => {
    const same = { registeredIds: [ORG], organizationId: ORG };
    expect(wroteBeforeRefresh({ keptId: ORG, writtenAt: BEFORE }, same)).toBe(false);
    expect(
      wroteBeforeRefresh({ keptId: REGISTERED, writtenAt: BEFORE }, { registeredIds: [] }),
    ).toBe(false);
  });
});
