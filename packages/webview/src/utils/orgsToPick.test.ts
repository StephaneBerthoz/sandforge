import { describe, expect, it } from 'vitest';
import type { SalesforceOrg } from '@sandforge/shared';
import { orgsToPick } from './orgsToPick';

const org = (id: string, status: SalesforceOrg['status']): SalesforceOrg =>
  ({ id, alias: id, status, orgType: 'Sandbox', tags: [] }) as unknown as SalesforceOrg;

describe('orgsToPick', () => {
  const orgs = [org('dev', 'connected'), org('qa', 'expired'), org('uat', 'error')];

  it('lists the connected orgs alone while none is picked', () => {
    for (const none of ['', null, undefined]) {
      expect(orgsToPick(orgs, none).map(({ id }) => id)).toEqual(['dev']);
    }
  });

  it('keeps the org picked, with its status, once its session has ended', () => {
    expect(orgsToPick(orgs, 'qa')).toEqual([orgs[0], orgs[1]]);
  });
});
