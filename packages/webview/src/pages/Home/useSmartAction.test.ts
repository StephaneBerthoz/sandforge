import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import { useSmartAction } from './useSmartAction';
import { OrgSafetyTier } from '@sandforge/shared';
import type { SalesforceOrg, SmartActionRecommendation } from '@sandforge/shared';

const mockRefetch = vi.fn();

let mockQueryState = {
  data: null as { recommendation: SmartActionRecommendation } | null,
  loading: false,
  error: null as string | null,
  refetch: mockRefetch,
};

/** What each render asked the bridge: the payload and the skip option. */
const queryCalls: Array<{ payload: unknown; skip: boolean | undefined }> = [];

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (_type: string, payload: unknown, options?: { skip?: boolean }) => {
    queryCalls.push({ payload, skip: options?.skip });
    return mockQueryState;
  },
}));

function createMockOrg(overrides: Partial<SalesforceOrg> = {}): SalesforceOrg {
  return {
    id: 'org-1',
    alias: 'DevSandbox',
    username: 'admin@dev.sandbox',
    instanceUrl: 'https://dev-sandbox.salesforce.com',
    orgId: '00D000000000001',
    orgType: 'Sandbox',
    authMethod: 'oauth_web',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#3B82F6', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '59.0', edition: 'Developer Edition' },
    status: 'connected',
    lastConnected: '2024-01-01T00:00:00Z',
    tags: [],
    ...overrides,
  };
}

describe('useSmartAction', () => {
  beforeEach(() => {
    queryCalls.length = 0;
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
    useAppStore.setState({ currentRoute: 'home', navigationIntent: null });
    mockQueryState = {
      data: null,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
  });

  it('analyses the selected org when it is one to fill, not the first connected', () => {
    useOrgStore.setState({
      orgs: [createMockOrg({ id: 'uat' }), createMockOrg({ id: 'dev', orgType: 'Developer' })],
      selectedOrgId: 'dev',
    });
    renderHook(() => useSmartAction(true));

    expect(queryCalls.at(-1)).toEqual({
      payload: { targetOrgId: 'dev', sourceOrgId: 'uat' },
      skip: false,
    });
  });

  it('analyses the sandbox selected before its kind is read: Forge copies into it, though no fill is offered to it', () => {
    useOrgStore.setState({
      orgs: [createMockOrg({ id: 'dev', orgType: 'Developer' }), createMockOrg({ id: 'uat' })],
      selectedOrgId: 'uat',
    });
    renderHook(() => useSmartAction(true));

    expect(queryCalls.at(-1)?.payload).toEqual({ targetOrgId: 'uat', sourceOrgId: 'dev' });
  });

  it('passes over the sandbox selected once it is marked Staging, a copy of production', () => {
    useOrgStore.setState({
      orgs: [
        createMockOrg({ id: 'dev', orgType: 'Developer' }),
        createMockOrg({ id: 'uat', staging: true }),
      ],
      selectedOrgId: 'uat',
    });
    renderHook(() => useSmartAction(true));

    expect(queryCalls.at(-1)?.payload).toMatchObject({ targetOrgId: 'dev' });
  });

  it('never analyses a production org as the org to fill: it is the source', () => {
    const production = {
      orgType: 'Production' as const,
      metadata: { apiVersion: '59.0', edition: 'Enterprise Edition' },
    };
    useOrgStore.setState({
      orgs: [createMockOrg({ id: 'prod', ...production }), createMockOrg({ id: 'sbx' })],
      selectedOrgId: 'prod',
    });
    renderHook(() => useSmartAction(true));

    expect(queryCalls.at(-1)?.payload).toEqual({ targetOrgId: 'sbx', sourceOrgId: 'prod' });
  });

  it('counts the org a fill is offered to alone, whatever other org is connected', () => {
    // Read beside an org that holds data, an empty one was told to clone from
    // it, and the fill said nothing of what the org holds.
    useOrgStore.setState({
      orgs: [
        createMockOrg({ id: 'full-of-data', orgType: 'Scratch' }),
        createMockOrg({ id: 'empty', orgType: 'Scratch' }),
      ],
      selectedOrgId: 'full-of-data',
    });
    renderHook(() => useSmartAction(true, 'empty'));
    expect(queryCalls.at(-1)).toEqual({ payload: { targetOrgId: 'empty' }, skip: false });
  });

  it('asks nothing when every connected org is a production org', () => {
    useOrgStore.setState({
      orgs: [
        createMockOrg({
          id: 'prod',
          orgType: 'Production',
          metadata: { apiVersion: '59.0', edition: 'Enterprise Edition' },
        }),
      ],
    });
    renderHook(() => useSmartAction(true));

    expect(queryCalls.at(-1)?.skip).toBe(true);
  });

  it('should return null recommendation when no orgs connected', () => {
    const { result } = renderHook(() => useSmartAction(true));
    expect(result.current.recommendation).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('should return recommendation from bridge query', () => {
    useOrgStore.setState({ orgs: [createMockOrg()] });
    mockQueryState.data = {
      recommendation: {
        action: 'quick-seed',
        reasonKey: 'home.smartAction.reasonEmpty',
        details: {
          targetOrgId: 'org-1',
          recordCounts: { Account: 0, Contact: 0, Opportunity: 0, Case: 0, Lead: 0 },
        },
      },
    };

    const { result } = renderHook(() => useSmartAction(true));
    expect(result.current.recommendation?.action).toBe('quick-seed');
    expect(result.current.recommendation?.reasonKey).toBe('home.smartAction.reasonEmpty');
  });

  it('asks nothing while the hero has no use for the counts', () => {
    useOrgStore.setState({ orgs: [createMockOrg()], selectedOrgId: 'org-1' });
    renderHook(() => useSmartAction(false));
    expect(queryCalls.at(-1)).toEqual({ payload: { targetOrgId: 'org-1' }, skip: true });

    renderHook(() => useSmartAction(true));
    expect(queryCalls.at(-1)).toEqual({ payload: { targetOrgId: 'org-1' }, skip: false });
  });

  it('opens nothing: the hero’s button is the one next step', () => {
    // It opened Seed's copy, which masks nothing, on a clone, where the
    // hero opened Forge.
    useOrgStore.setState({
      orgs: [createMockOrg({ id: 'target-1' }), createMockOrg({ id: 'source-1' })],
    });
    mockQueryState.data = {
      recommendation: {
        action: 'clone',
        reasonKey: 'home.smartAction.reasonClone',
        details: { targetOrgId: 'target-1', sourceOrgId: 'source-1', recordCounts: {} },
      },
    };
    const { result } = renderHook(() => useSmartAction(true));

    expect(Object.keys(result.current).sort()).toEqual(['error', 'loading', 'recommendation']);
    expect(useAppStore.getState().navigationIntent).toBeNull();
    expect(useAppStore.getState().currentRoute).toBe('home');
  });
});
