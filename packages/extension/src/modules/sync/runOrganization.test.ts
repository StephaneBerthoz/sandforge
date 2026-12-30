import { describe, expect, it } from 'vitest';
import {
  betweenSameOrgs,
  idsBesideNames,
  mayBeOfRemoval,
  organizationIdOfRun,
  sameNames,
  sameSourceOrg,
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

describe('whether two runs read the same org', () => {
  const other = '00D000000000002AAA';

  it('goes by its Organization Id, whatever alias each run was given and in either length', () => {
    const run = { sourceOrgId: 'SRC', sourceOrganizationId: ORG };
    expect(sameSourceOrg(run, { sourceOrgId: 'uat', sourceOrganizationId: ORG })).toBe(true);
    expect(sameSourceOrg(run, { sourceOrgId: ORG.slice(0, 15) })).toBe(true);
    // The alias of an org refreshed since names another org.
    expect(sameSourceOrg(run, { sourceOrgId: 'SRC', sourceOrganizationId: other })).toBe(false);
    expect(sameSourceOrg({ sourceOrgId: ORG }, { sourceOrgId: other })).toBe(false);
  });

  it('goes by the name each run gives it, of a file that says no Id', () => {
    const run = { sourceOrgId: 'SRC', sourceOrganizationId: ORG };
    expect(sameSourceOrg(run, { sourceOrgId: 'SRC' })).toBe(true);
    expect(sameSourceOrg(run, { sourceOrgId: 'uat' })).toBe(false);
  });
});

describe('whether two runs went between the same two orgs', () => {
  const [source, target, other] = [1, 2, 3].map((n) => `00D00000000000${n}AAA`);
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
    expect(betweenSameOrgs(run, { ...run, sourceOrganizationId: other })).toBe(false);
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
    expect(mayBeOfRemoval({ ...run, sourceOrganizationId: other }, run)).toBe(false);
    expect(mayBeOfRemoval({ ...run, targetOrganizationId: other }, summary)).toBe(false);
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
