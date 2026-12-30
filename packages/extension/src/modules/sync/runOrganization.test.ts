import { describe, expect, it } from 'vitest';
import {
  betweenSameOrgs,
  idsBesideNames,
  mayBeOfRemoval,
  organizationIdOfRun,
  sameNames,
  sameOrg,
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
