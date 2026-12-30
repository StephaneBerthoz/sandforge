import { describe, expect, it } from 'vitest';
import { organizationIdOfRun, sameSourceOrg } from './runOrganization.js';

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
