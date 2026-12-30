import { beforeEach, describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import type {
  AutopilotAnonymizationRule,
  AutopilotGraph,
  AutopilotNode,
  AutopilotNodeProgress,
  ExecutionPlan,
} from '@sandforge/shared';
import i18n from '../../../i18n';
import fr from '../../../i18n/locales/fr.json';
import { useAutopilotStore } from '../../../stores/useAutopilotStore';
import { applyNodeProgress } from '../autopilotRun';
import { ComplianceStatus } from './ComplianceStatus';

/** A rule of the plan, as the extension sends it on the node of its object. */
function ruleOf(objectApiName: string, fieldApiName: string): AutopilotAnonymizationRule {
  return {
    objectApiName,
    fieldApiName,
    method: 'fake',
    piiCategory: 'PII',
    aiConfidence: 1,
    userOverridden: false,
  };
}

/** A node of the plan's graph, with the fields its run anonymizes. */
function nodeOf(objectApiName: string, fields: string[]): AutopilotNode {
  return {
    objectApiName,
    recordCount: 10,
    estimatedApiCalls: 1,
    piiFields: [],
    anonymizationRules: fields.map((field) => ruleOf(objectApiName, field)),
    status: 'pending',
    progress: 0,
    insertOrder: 0,
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    elapsedMs: 0,
    apiCallsUsed: 0,
  };
}

/** Accounts and contacts with five fields to anonymize between them, and products with none. */
const GRAPH = {
  nodes: [
    nodeOf('Account', ['Name', 'Phone']),
    nodeOf('Contact', ['LastName', 'Email', 'Phone']),
    nodeOf('Product2', []),
  ],
  edges: [],
  cycles: [],
} as unknown as AutopilotGraph;

const PLAN = {
  waves: [{ order: 0, objects: ['Account', 'Contact', 'Product2'], dependsOn: [] }],
  complianceFramework: 'every_personal_field',
  anonymizationSummary: {
    totalPiiFields: 5,
    totalFieldsToAnonymize: 5,
    methodBreakdown: {},
    objectsWithPii: ['Account', 'Contact'],
  },
} as unknown as ExecutionPlan;

/** The figure of a tile of the panel. */
const figure = (tile: string): string | null =>
  screen.getByTestId(`compliance-${tile}`).firstElementChild?.textContent ?? null;

describe('ComplianceStatus', () => {
  beforeEach(() => {
    const store = useAutopilotStore.getState();
    store.reset();
    store.setComplianceFramework('every_personal_field');
    store.setGraph(GRAPH);
    store.setPlan(PLAN);
    store.setExecutionStatus('executing');
  });

  it('counts what the plan anonymizes while the run goes on', () => {
    render(<ComplianceStatus />);

    expect(figure('anonymized')).toBe('5');
    expect(figure('detected')).toBe('5');
    expect(figure('objects')).toBe('2 / 3');
    expect(screen.queryByTestId('compliance-not-written')).toBeNull();
  });

  it('counts once the run ended the fields of the objects it wrote, and says where the others are', () => {
    render(<ComplianceStatus />);
    act(() => {
      const store = useAutopilotStore.getState();
      store.updateNodeProgress('Account', 100, 8);
      store.updateNodeProgress('Contact', 100, 0);
      store.updateNodeProgress('Product2', 100, 4);
      store.setExecutionStatus('completed');
    });

    expect(figure('anonymized')).toBe('2');
    expect(figure('detected')).toBe('5');
    expect(figure('objects')).toBe('1 / 3');
    expect(screen.getByTestId('compliance-not-written').textContent).toBe(
      '3 of these fields are on objects the run counted no record written of.',
    );
    expect(screen.queryByTestId('compliance-may-hold')).toBeNull();
  });

  it('says the org may hold records of an object whose call lost its answer, and never that nothing was copied', () => {
    render(<ComplianceStatus />);
    act(() => {
      const store = useAutopilotStore.getState();
      store.setRun({ requestId: 'run-1', sentAt: Date.now() });
      const settle = (
        objectName: string,
        status: AutopilotNodeProgress['payload']['status'],
        rest: Partial<AutopilotNodeProgress['payload']>,
      ): void =>
        applyNodeProgress({
          id: 'ext-1',
          type: 'autopilot:node-progress',
          timestamp: Date.now(),
          correlationId: 'run-1',
          payload: { nodeId: objectName, objectName, status, wave: 0, ...rest },
        });
      settle('Account', 'completed', { recordCount: 8 });
      settle('Contact', 'failed', {
        recordCount: 0,
        error: 'read ECONNRESET',
        mayHaveWritten: true,
      });
      store.setExecutionStatus('completed');
    });

    expect(figure('anonymized')).toBe('2');
    expect(screen.getByTestId('compliance-may-hold').textContent).toBe(
      'A call that sent records of Contact broke once sent: the org may hold records the run did ' +
        'not count. The In this org tab of Reports gives, for this run, the command that finds them ' +
        'and deletes them.',
    );
    expect(screen.getByTestId('compliance-status').textContent).not.toContain('copied nothing');
  });

  it('says nothing is known where no plan came, and counts no zero', () => {
    useAutopilotStore.getState().setPlan(null);
    render(<ComplianceStatus />);

    expect(screen.getByTestId('compliance-status').textContent).toContain('No data available');
    expect(screen.getByTestId('compliance-status').textContent).not.toMatch(/\d/);
  });

  it('names the framework in the language of the panel, and never by its key', async () => {
    const { rerender } = render(<ComplianceStatus />);
    expect(screen.getByTestId('framework-badge').textContent).toBe('Recognized personal fields');
    act(() => useAutopilotStore.getState().setComplianceFramework('pci_dss'));
    expect(screen.getByTestId('framework-badge').textContent).toBe('PCI-DSS');

    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    try {
      act(() => useAutopilotStore.getState().setComplianceFramework('every_personal_field'));
      rerender(<ComplianceStatus />);
      expect(screen.getByTestId('framework-badge').textContent).toBe('Champs personnels reconnus');
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });
});
