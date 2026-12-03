import { StrictMode } from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { render, renderHook, screen } from '@testing-library/react';
import type { SalesforceOrg } from '@sandforge/shared';
import '../../i18n';

import { ForgePage } from './ForgePage';
import { useForgeForm } from './useForgeForm';
import { useAppStore } from '../../stores/useAppStore';
import { useForgeStore } from '../../stores/useForgeStore';
import { useOrgStore } from '../../stores/useOrgStore';

/**
 * Compare's Data section hands Forge a table the source holds records of and
 * the target none: the form opens on the query of all its records, between
 * the two orgs Compare read, as `sandforge clone --object` runs it.
 */

const SOURCE = { id: 'org-uat', alias: 'uat', username: 'a@uat.example.invalid' } as SalesforceOrg;
const TARGET = { id: 'org-dev', alias: 'dev', username: 'a@dev.example.invalid' } as SalesforceOrg;
const PANEL_ORG = {
  id: 'org-panel',
  alias: 'panel',
  username: 'a@p.example.invalid',
} as SalesforceOrg;

describe('useForgeForm, a table handed over', () => {
  beforeEach(() => {
    useForgeStore.getState().reset();
    useOrgStore.setState({ orgs: [SOURCE, TARGET, PANEL_ORG], selectedOrgId: PANEL_ORG.id });
  });

  it('opens on the query of all its records, between the two orgs, once', () => {
    useForgeStore.getState().handOverTable({
      objectApiName: 'Invoice__c',
      sourceOrgId: SOURCE.id,
      targetOrgId: TARGET.id,
    });

    const { result } = renderHook(() => useForgeForm(), { wrapper: StrictMode });

    expect(result.current.inputMode).toBe('soql');
    expect(result.current.soqlQuery).toBe('SELECT Id FROM Invoice__c');
    // The org the panel selected is taken first, and again on the second
    // pass of the effects development makes.
    expect(result.current.sourceOrgId).toBe(SOURCE.id);
    expect(result.current.targetOrgId).toBe(TARGET.id);
    expect(result.current.wholeOrg).toBe(false);
    expect(useForgeStore.getState().handedOverTable).toBeNull();
  });

  it('opens on the table and not on ALL when the store held a clone of the whole org', () => {
    useForgeStore.getState().setConfig({
      inputMode: 'org',
      depth: 'all',
      sourceOrgId: SOURCE.id,
      targetOrgId: TARGET.id,
      anonymizePII: true,
      skipEmpty: false,
      batchSize: 'auto',
    });
    useForgeStore.getState().handOverTable({
      objectApiName: 'Invoice__c',
      sourceOrgId: SOURCE.id,
      targetOrgId: TARGET.id,
    });

    const { result } = renderHook(() => useForgeForm());

    expect(result.current.depth).toBe('direct');
    expect(result.current.soqlQuery).toBe('SELECT Id FROM Invoice__c');
  });

  it('keeps the org the panel selected when the source handed over is no longer held', () => {
    useForgeStore.getState().handOverTable({
      objectApiName: 'Invoice__c',
      sourceOrgId: 'org-gone',
      targetOrgId: TARGET.id,
    });

    const { result } = renderHook(() => useForgeForm());

    expect(result.current.sourceOrgId).toBe(PANEL_ORG.id);
    expect(result.current.targetOrgId).toBe(TARGET.id);
  });
});

describe('ForgePage, opened from Compare with a table', () => {
  beforeEach(() => {
    useForgeStore.getState().reset();
    useOrgStore.setState({ orgs: [SOURCE, TARGET], selectedOrgId: SOURCE.id });
    useAppStore.setState({ currentRoute: 'compare', navigationIntent: null });
  });

  it('hands the form the table and its orgs, and reads the navigation once', () => {
    useAppStore.getState().navigate('forge', {
      forgeTable: 'Invoice__c',
      sourceOrgId: SOURCE.id,
      targetOrgId: TARGET.id,
    });

    render(<ForgePage />);

    expect(screen.getByDisplayValue('SELECT Id FROM Invoice__c')).toBeDefined();
    expect(useAppStore.getState().navigationIntent).toBeNull();
  });

  it('leaves a run under way on screen, and hands nothing over', () => {
    useForgeStore.setState({ phase: 'execution' });
    useAppStore.getState().navigate('forge', {
      forgeTable: 'Invoice__c',
      sourceOrgId: SOURCE.id,
      targetOrgId: TARGET.id,
    });

    render(<ForgePage />);

    expect(useForgeStore.getState().phase).toBe('execution');
    expect(useForgeStore.getState().handedOverTable).toBeNull();
  });
});
