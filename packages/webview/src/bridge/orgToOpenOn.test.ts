import { describe, expect, it } from 'vitest';
import type { SalesforceOrg } from '@sandforge/shared';
import { firstConnected, orgToOpenOn } from './orgToOpenOn';

const org = (id: string, more: Partial<SalesforceOrg> = {}): SalesforceOrg =>
  ({
    id,
    alias: id,
    status: 'connected',
    orgType: 'Sandbox',
    tags: [],
    ...more,
  }) as unknown as SalesforceOrg;

describe('orgToOpenOn', () => {
  const orgs = [org('dev'), org('uat', { status: 'expired' })];

  it('is the org picked on the page, else the one chosen in SandForge, connected or not', () => {
    expect(orgToOpenOn({ orgs, held: 'dev', chosen: 'uat' })).toBe('dev');
    expect(orgToOpenOn({ orgs, held: null, chosen: 'uat' })).toBe('uat');
    expect(orgToOpenOn({ orgs, held: 'removed', chosen: 'uat' })).toBe('uat');
  });

  it('is none, to be asked for, when the org chosen was removed', () => {
    expect(orgToOpenOn({ orgs, held: null, chosen: 'removed' })).toBeNull();
    expect(orgToOpenOn({ orgs, held: 'removed', chosen: null })).toBeNull();
  });

  it('is left open when none was ever chosen', () => {
    for (const held of [null, '']) {
      for (const chosen of [null, undefined]) {
        expect(orgToOpenOn({ orgs, held, chosen })).toBeUndefined();
      }
    }
  });
});

describe('firstConnected', () => {
  it('is the first org connected, and never a scratch org past its date', () => {
    const past = { orgType: 'Scratch', metadata: { expirationDate: '2020-01-31' } } as never;
    expect(firstConnected([org('uat', { status: 'expired' }), org('dev'), org('qa')])).toBe('dev');
    expect(firstConnected([org('gone', past), org('dev')])).toBe('dev');
    expect(firstConnected([org('uat', { status: 'error' })])).toBeNull();
    expect(firstConnected([])).toBeNull();
  });
});
