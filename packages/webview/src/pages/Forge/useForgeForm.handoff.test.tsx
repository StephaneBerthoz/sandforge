import { StrictMode } from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { SalesforceOrg } from '@sandforge/shared';

import { useForgeForm } from './useForgeForm';
import { useForgeStore } from '../../stores/useForgeStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAnonymizationModeStore } from '../../stores/useAnonymizationModeStore';

/**
 * The Home hero hands a record id to the Forge form through the store, where
 * ForgePage puts it as it opens (ForgePage.handoff.test.tsx).
 *
 * That write existed and nothing read it. `useForgeForm` keeps every field in
 * local state and its only mount effect hydrated `sourceOrgId`, so a user who
 * typed an 18-character id into the Home hero and pressed Start Forge landed
 * on a blank Record ID field and had to type it again — the exact journey the
 * hero exists to shorten.
 */

const CONFIG = {
  inputMode: 'record' as const,
  recordId: '001000000000001AAA',
  depth: 'direct' as const,
  sourceOrgId: '',
  targetOrgId: '',
  anonymizePII: false,
  skipEmpty: false,
  batchSize: 'auto' as const,
};

describe('useForgeForm handoff', () => {
  beforeEach(() => {
    useForgeStore.setState({ config: null });
  });

  it('adopts the record id the Home hero handed over', () => {
    useForgeStore.getState().setConfig(CONFIG);

    const { result } = renderHook(() => useForgeForm());

    expect(result.current.recordId).toBe('001000000000001AAA');
    expect(result.current.inputMode).toBe('record');
  });

  it('leaves the field empty when nothing was handed over', () => {
    const { result } = renderHook(() => useForgeForm());

    expect(result.current.recordId).toBe('');
  });
});

/**
 * The results of a clone of the whole org taken up from the history hand the
 * form ALL and the orgs it ran between: its graph has no relations to run by,
 * and Retry offered there was refused every time.
 */
describe('useForgeForm, a clone of the whole org asked for again', () => {
  const PRODUCTION = {
    id: 'org-prod',
    alias: 'prod',
    username: 'admin@prod.example.invalid',
    orgType: 'Production',
  } as SalesforceOrg;
  const SANDBOX = {
    id: 'org-sbx',
    alias: 'sbx',
    username: 'admin@sbx.example.invalid',
    orgType: 'Sandbox',
  } as SalesforceOrg;
  const PANEL_ORG = { ...SANDBOX, id: 'org-panel', alias: 'panel' } as SalesforceOrg;

  beforeEach(() => {
    useForgeStore.getState().reset();
    useOrgStore.setState({ orgs: [PRODUCTION, SANDBOX, PANEL_ORG], selectedOrgId: PANEL_ORG.id });
  });

  it('opens on ALL between the orgs it ran between, Anonymize PII on for a production source', () => {
    useForgeStore
      .getState()
      .cloneWholeOrgAgain({ sourceOrgId: PRODUCTION.id, targetOrgId: SANDBOX.id });

    const { result } = renderHook(() => useForgeForm(), { wrapper: StrictMode });

    expect(result.current.depth).toBe('all');
    expect(result.current.wholeOrg).toBe(true);
    // The org the panel selected was taken first, and again on the second
    // pass of the effects development makes.
    expect(result.current.sourceOrgId).toBe(PRODUCTION.id);
    expect(result.current.targetOrgId).toBe(SANDBOX.id);
    expect(result.current.anonymize).toBe(true);
    expect(useForgeStore.getState().wholeOrgAgain).toBeNull();
  });

  it('keeps the org the panel selected when the run’s source is no longer held', () => {
    useForgeStore
      .getState()
      .cloneWholeOrgAgain({ sourceOrgId: 'org-gone', targetOrgId: undefined });

    const { result } = renderHook(() => useForgeForm());

    expect(result.current.depth).toBe('all');
    expect(result.current.sourceOrgId).toBe(PANEL_ORG.id);
    expect(result.current.targetOrgId).toBe('');
    expect(result.current.anonymize).toBe(false);
  });

  it('opens on ALL as it comes back to the clone of the whole org the store holds, its choices kept', () => {
    // Back from the discovery of the whole org, the form opened under Direct:
    // the chip was its own state, gone with the input screen.
    useForgeStore.getState().setConfig({
      inputMode: 'org',
      depth: 'all',
      sourceOrgId: SANDBOX.id,
      targetOrgId: PANEL_ORG.id,
      anonymizePII: true,
      skipEmpty: false,
      batchSize: 'auto',
    });

    const { result } = renderHook(() => useForgeForm(), { wrapper: StrictMode });

    expect(result.current.depth).toBe('all');
    expect(result.current.wholeOrg).toBe(true);
    expect(result.current.sourceOrgId).toBe(SANDBOX.id);
    expect(result.current.targetOrgId).toBe(PANEL_ORG.id);
    // Ticked for a source that holds no real people's data: kept so.
    expect(result.current.anonymize).toBe(true);
  });

  it('keeps Anonymize PII as it was left for a production source, unticked once ALL came', () => {
    // Ticked as ALL was picked with that source, then unticked: the box stays
    // as it is left, and the store's run is the form as it was left.
    useForgeStore.getState().setConfig({
      inputMode: 'org',
      depth: 'all',
      sourceOrgId: PRODUCTION.id,
      targetOrgId: SANDBOX.id,
      anonymizePII: false,
      skipEmpty: false,
      batchSize: 'auto',
    });

    const { result } = renderHook(() => useForgeForm());

    expect(result.current.depth).toBe('all');
    expect(result.current.sourceOrgId).toBe(PRODUCTION.id);
    expect(result.current.anonymize).toBe(false);
  });

  it('opens on a new run’s depth when the run the store holds clones no whole org', () => {
    useForgeStore.getState().setConfig({
      inputMode: 'record',
      recordId: '001000000000001AAA',
      depth: 'direct',
      sourceOrgId: SANDBOX.id,
      targetOrgId: PANEL_ORG.id,
      anonymizePII: false,
      skipEmpty: false,
      batchSize: 'auto',
    });

    const { result } = renderHook(() => useForgeForm());

    expect(result.current.depth).toBe('direct');
    expect(result.current.wholeOrg).toBe(false);
  });

  it('opens on a new run’s depth once the form has taken it', () => {
    useForgeStore
      .getState()
      .cloneWholeOrgAgain({ sourceOrgId: PRODUCTION.id, targetOrgId: SANDBOX.id });
    renderHook(() => useForgeForm()).unmount();

    const { result } = renderHook(() => useForgeForm());

    expect(result.current.depth).toBe('direct');
  });
});

/**
 * A clone of a record or a query from an org that holds real people's data
 * anonymizes it unless the user unticks it, as a clone of the whole org does:
 * a record of a production org was copied with its people's names, addresses
 * and numbers as read unless the box was ticked.
 */
describe('useForgeForm, Anonymize PII for a source that holds real people’s data', () => {
  const PRODUCTION = {
    id: 'org-prod',
    alias: 'prod',
    username: 'admin@prod.example.invalid',
    orgType: 'Production',
  } as SalesforceOrg;
  const STAGING = {
    id: 'org-uat',
    alias: 'uat',
    username: 'admin@uat.example.invalid',
    orgType: 'Sandbox',
    staging: true,
  } as SalesforceOrg;
  const SANDBOX = {
    id: 'org-sbx',
    alias: 'sbx',
    username: 'admin@sbx.example.invalid',
    orgType: 'Sandbox',
  } as SalesforceOrg;

  beforeEach(() => {
    useForgeStore.getState().reset();
    useOrgStore.setState({ orgs: [PRODUCTION, STAGING, SANDBOX], selectedOrgId: SANDBOX.id });
  });

  it('ticks it as such a source is picked for a record, follows the source until the user chooses, and keeps the choice after', () => {
    const { result } = renderHook(() => useForgeForm());
    expect(result.current.depth).toBe('direct');
    expect(result.current.anonymize).toBe(false);

    act(() => result.current.setSourceOrgId(PRODUCTION.id));
    expect(result.current.anonymize).toBe(true);
    act(() => result.current.setSourceOrgId(SANDBOX.id));
    expect(result.current.anonymize).toBe(false);
    act(() => result.current.setSourceOrgId(STAGING.id));
    expect(result.current.anonymize).toBe(true);

    // Unticked by the user: so it stays, whatever source is picked after.
    act(() => result.current.setAnonymize(false));
    act(() => result.current.setSourceOrgId(SANDBOX.id));
    act(() => result.current.setSourceOrgId(PRODUCTION.id));
    expect(result.current.anonymize).toBe(false);
    expect(result.current.sourceHoldsRealData).toBe(true);
  });

  it('ticks it as the form opens on the production org the panel selected', () => {
    useOrgStore.setState({ selectedOrgId: PRODUCTION.id });

    const { result } = renderHook(() => useForgeForm(), { wrapper: StrictMode });

    expect(result.current.sourceOrgId).toBe(PRODUCTION.id);
    expect(result.current.anonymize).toBe(true);
  });

  it('ticks it again as ALL is picked with such a source, whatever was chosen for a record, as before', () => {
    const { result } = renderHook(() => useForgeForm());
    act(() => result.current.setSourceOrgId(PRODUCTION.id));
    act(() => result.current.setAnonymize(false));

    act(() => result.current.setDepth('all'));

    expect(result.current.anonymize).toBe(true);
  });

  it('leaves no tick of the production org the panel selected on a source a run asked for again, or a table handed over, puts in its place', () => {
    useOrgStore.setState({ selectedOrgId: PRODUCTION.id });
    useForgeStore
      .getState()
      .cloneWholeOrgAgain({ sourceOrgId: SANDBOX.id, targetOrgId: STAGING.id });
    const again = renderHook(() => useForgeForm(), { wrapper: StrictMode });
    expect(again.result.current.sourceOrgId).toBe(SANDBOX.id);
    expect(again.result.current.anonymize).toBe(false);
    again.unmount();

    useForgeStore.getState().handOverTable({
      objectApiName: 'Invoice__c',
      sourceOrgId: SANDBOX.id,
      targetOrgId: STAGING.id,
    });
    const table = renderHook(() => useForgeForm(), { wrapper: StrictMode });
    expect(table.result.current.sourceOrgId).toBe(SANDBOX.id);
    expect(table.result.current.anonymize).toBe(false);
  });

  /** A run or a template of a record, left with Anonymize PII as `anonymizePII` says. */
  const runOf = (anonymizePII: boolean) => ({
    inputMode: 'record' as const,
    recordId: '001000000000001AAA',
    depth: 'direct' as const,
    sourceOrgId: '',
    targetOrgId: '',
    anonymizePII,
    skipEmpty: false,
    batchSize: 'auto' as const,
  });
  /** A saved template of a record, anonymizing or not. */
  const templateOf = (anonymizePII: boolean) => ({
    id: 'tpl-1',
    name: 'Accounts',
    description: '',
    config: runOf(anonymizePII),
    objectCount: 1,
    recordCount: 1,
    createdAt: '2026-10-01T08:00:00.000Z',
    lastUsedAt: '2026-10-01T08:00:00.000Z',
  });

  it('ticks it for a production source picked after a template or a past run that anonymizes nothing, which is no choice of the user’s', () => {
    for (const apply of [
      (form: ReturnType<typeof useForgeForm>) => form.applyTemplate(templateOf(false)),
      (form: ReturnType<typeof useForgeForm>) => form.applyHistoryConfig(runOf(false)),
    ]) {
      const { result, unmount } = renderHook(() => useForgeForm());
      act(() => {
        apply(result.current);
      });
      expect(result.current.anonymize).toBe(false);

      act(() => result.current.setSourceOrgId(PRODUCTION.id));
      expect(result.current.anonymize).toBe(true);
      act(() => result.current.setSourceOrgId(SANDBOX.id));
      expect(result.current.anonymize).toBe(false);
      unmount();
    }
  });

  it('ticks it at once for a template that anonymizes nothing put in the form with a production source, and keeps the tick of one that anonymizes', () => {
    const { result } = renderHook(() => useForgeForm());
    act(() => result.current.setSourceOrgId(PRODUCTION.id));
    act(() => result.current.setAnonymize(false));

    act(() => {
      result.current.applyTemplate(templateOf(false));
    });
    expect(result.current.anonymize).toBe(true);

    // A template that anonymizes is a choice: a source of no real data keeps it.
    act(() => {
      result.current.applyTemplate(templateOf(true));
    });
    act(() => result.current.setSourceOrgId(SANDBOX.id));
    expect(result.current.anonymize).toBe(true);
  });

  it('keeps off, in the mode everything, what a template left off for a source of no real data, and ticks it for a production', () => {
    useAnonymizationModeStore.setState({ setting: 'everything' });
    try {
      const { result } = renderHook(() => useForgeForm());
      expect(result.current.anonymize).toBe(true);
      act(() => {
        result.current.applyTemplate(templateOf(false));
      });
      expect(result.current.anonymize).toBe(false);
      act(() => result.current.setSourceOrgId(STAGING.id));
      expect(result.current.anonymize).toBe(true);
      act(() => result.current.setSourceOrgId(SANDBOX.id));
      expect(result.current.anonymize).toBe(false);
    } finally {
      useAnonymizationModeStore.setState({ setting: undefined });
    }
  });

  it('ticks it for a table handed over from a production org', () => {
    useForgeStore.getState().handOverTable({
      objectApiName: 'Invoice__c',
      sourceOrgId: PRODUCTION.id,
      targetOrgId: SANDBOX.id,
    });

    const { result } = renderHook(() => useForgeForm(), { wrapper: StrictMode });

    expect(result.current.inputMode).toBe('soql');
    expect(result.current.sourceOrgId).toBe(PRODUCTION.id);
    expect(result.current.anonymize).toBe(true);
  });
});
