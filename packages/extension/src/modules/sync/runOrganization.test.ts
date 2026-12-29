import { describe, expect, it } from 'vitest';
import { organizationIdOfRun } from './runOrganization.js';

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
