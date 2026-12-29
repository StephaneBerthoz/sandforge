import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ForgeConfig, ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import '../../i18n';
import { useForgeStore } from '../../stores/useForgeStore';
import { personalFieldsPicked } from '../../utils/forgePersonalFields';
import { ReviewFieldsAsRead } from './ReviewFieldsAsRead';

/*
 * The personal fields a run that anonymizes leaves as the source holds them:
 * said before the run, by object, with who chose the others.
 */

function node(objectApiName: string, piiFields: string[], picked: string[]): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 1,
    fieldCount: 60,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields,
    anonymizeFields: picked,
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 40,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  };
}

const GRAPH: ForgeGraph = {
  nodes: [
    node('Account', ['Phone', 'Website'], ['Phone']),
    node('Contact', ['FirstName', 'LastName', 'Email'], ['LastName']),
  ],
  edges: [],
  totalRecords: 2,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 1,
};

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '001000000000001AAA',
  depth: 'direct',
  sourceOrgId: 'org-src',
  targetOrgId: 'org-tgt',
  anonymizePII: true,
  skipEmpty: false,
  batchSize: 'auto',
};

const shown = (): string => screen.getByTestId('anonymization-as-read').textContent ?? '';

describe('ReviewFieldsAsRead', () => {
  beforeEach(() => {
    const store = useForgeStore.getState();
    store.reset();
    store.setConfig(CONFIG);
    store.setGraph(GRAPH);
    store.setAnonymizeFieldChoices(
      [
        { objectApiName: 'Account', fieldNames: ['Phone'] },
        { objectApiName: 'Contact', fieldNames: ['LastName'] },
      ],
      'standard',
      'Open cases',
    );
  });

  it('counts them, names them by object, and says which template chose the others', () => {
    render(<ReviewFieldsAsRead picked={personalFieldsPicked(GRAPH)} />);

    expect(shown()).toContain('3 personal fields go into the target as the source holds them.');
    expect(shown()).toContain(
      'Email addresses and phone numbers among them are neutralized all the same.',
    );
    expect(shown()).toContain('The template “Open cases” chose the fields this run anonymizes.');
    const list = screen.getByTestId('anonymization-as-read-list').textContent;
    expect(list).toContain('Account: Website');
    expect(list).toContain('Contact: FirstName, Email');
  });

  it('says nothing of neutralized contact points when the run keeps them, nor of a template that chose none', () => {
    const store = useForgeStore.getState();
    store.setConfig({ ...CONFIG, keepContactPoints: true });
    store.setAnonymizeFieldChoices(null);
    render(<ReviewFieldsAsRead picked={personalFieldsPicked(GRAPH)} />);

    expect(shown()).not.toContain('neutralized');
    expect(shown()).not.toContain('chose');
  });

  it('takes them all, and lets the choice of the template go', () => {
    render(<ReviewFieldsAsRead picked={personalFieldsPicked(GRAPH)} />);

    fireEvent.click(screen.getByTestId('anonymization-take-all'));

    const state = useForgeStore.getState();
    expect(personalFieldsPicked(state.graph)).toEqual({ found: 5, anonymized: 5, left: [] });
    expect(state.anonymizeFieldChoices).toBeNull();
    expect(state.anonymizeChoicesFrom).toBeNull();
    expect(state.anonymizationPresetId).toBe('');
  });
});
