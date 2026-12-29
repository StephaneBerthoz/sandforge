import { describe, expect, it } from 'vitest';
import type { SalesforceOrg } from '@sandforge/shared';
import { canFill, orgsToFill, orgToFill } from './orgToFill';

const org = (
  id: string,
  orgType: SalesforceOrg['orgType'],
  status: SalesforceOrg['status'] = 'connected',
  edition?: string,
) => ({ id, orgType, status, metadata: edition ? { edition } : undefined });

describe('orgToFill', () => {
  it('fills the selected org when it is a sandbox, a scratch org or a Developer Edition', () => {
    const orgs = [org('a', 'Sandbox'), org('b', 'Scratch')];
    expect(orgToFill(orgs, 'b')?.id).toBe('b');
  });

  it('fills the first org to fill when the selected one is a production org', () => {
    const orgs = [org('prod', 'Production'), org('dev', 'Developer')];
    expect(orgToFill(orgs, 'prod')?.id).toBe('dev');
  });

  it('reads a Developer Edition stored as a production org as the development org it is', () => {
    const orgs = [org('de', 'Production', 'connected', 'Developer Edition')];
    expect(orgToFill(orgs, null)?.id).toBe('de');
  });

  it('offers no org when every connected org is a production org, or none is connected', () => {
    expect(orgToFill([org('prod', 'Production')], 'prod')).toBeUndefined();
    expect(orgToFill([org('sbx', 'Sandbox', 'expired')], 'sbx')).toBeUndefined();
    expect(orgToFill([], null)).toBeUndefined();
  });

  it('falls back on a Dev Hub, which holds your own work, only when no other org is one to fill', () => {
    const hub = { ...org('hub', 'Developer'), devHub: true as const };
    expect(orgToFill([hub, org('scratch', 'Scratch')], null)?.id).toBe('scratch');
    expect(orgToFill([hub], null)?.id).toBe('hub');
  });

  it('passes over a sandbox whose kind is not known yet, and a copy of production, for one it knows', () => {
    const unread = org('unread', 'Sandbox');
    const full = { ...org('full', 'Sandbox'), sandboxType: 'Full' as const };
    const dev = { ...org('dev', 'Sandbox'), sandboxType: 'Developer' as const };
    const prod = org('prod', 'Production');
    expect(orgToFill([unread, full, dev], null)?.id).toBe('dev');
    expect(orgToFill([full, prod, unread], 'prod')).toBeUndefined();
    // Selected or not: an import may have selected it, and it may be a copy of production.
    expect(orgToFill([unread, dev], 'unread')?.id).toBe('dev');
    expect(orgToFill([unread, prod], 'unread')).toBeUndefined();
    expect(orgToFill([full, dev], 'full')?.id).toBe('dev');
  });

  it('still fills the one org connected before its kind is read, never when it is a copy of production', () => {
    const expired = org('old', 'Scratch', 'expired');
    expect(orgToFill([org('unread', 'Sandbox'), expired], null)?.id).toBe('unread');
    expect(orgToFill([org('unread', 'Sandbox')], 'unread')?.id).toBe('unread');
    const uat = { ...org('uat', 'Sandbox'), staging: true };
    expect(orgToFill([uat], 'uat')).toBeUndefined();
  });

  it('lists the orgs to choose from: no production org, no copy of one, no sandbox of a kind unknown, no Dev Hub', () => {
    const orgs = [
      org('prod', 'Production'),
      org('odd', 'Trial' as SalesforceOrg['orgType']),
      org('unread', 'Sandbox'),
      { ...org('partial', 'Sandbox'), sandboxType: 'Partial' as const },
      { ...org('pro', 'Sandbox'), sandboxType: 'DeveloperPro' as const },
      { ...org('staging', 'Sandbox'), sandboxType: 'Developer' as const, staging: true },
      { ...org('hub', 'Developer'), devHub: true as const },
      org('gone', 'Scratch', 'expired'),
      org('scratch', 'Scratch'),
      org('de', 'Production', 'connected', 'Developer Edition'),
    ];
    expect(orgsToFill(orgs).map(({ id }) => id)).toEqual(['pro', 'scratch', 'de']);
  });

  it('never fills an org that is not connected', () => {
    expect(canFill(org('sbx', 'Sandbox', 'error'))).toBe(false);
    expect(canFill(org('sbx', 'Sandbox'))).toBe(true);
  });
});
