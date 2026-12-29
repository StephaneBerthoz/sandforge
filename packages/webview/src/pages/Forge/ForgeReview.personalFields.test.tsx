import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ForgeConfig, ForgeExecutionResult, ForgeGraph } from '@sandforge/shared';
import '../../i18n';
import { useForgeStore } from '../../stores/useForgeStore';
import { ForgeReview } from './ForgeReview';
import { requestForgePlan } from './forgePlanRequest';

/**
 * Review with the real store, on a graph no discovery of this run named the
 * personal fields of: what it says until the plan's answer brings them, and
 * once the answer says they could not be read.
 */

const sent = vi.hoisted(() => ({ requests: [] as Array<{ id: string; type: string }> }));
vi.mock('../../bridge/sendBridgeMessage', () => ({
  sendBridgeMessage: (type: string) => {
    const id = `wv-${String(sent.requests.length + 1)}`;
    sent.requests.push({ id, type });
    return id;
  },
}));

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '003000000000001AAA',
  depth: 'direct',
  sourceOrgId: 'org-src',
  targetOrgId: 'org-tgt',
  anonymizePII: true,
  skipEmpty: false,
  batchSize: 'auto',
};

/** The graph of the last run: three personal fields on a contact, its phone unticked. */
const LAST_GRAPH: ForgeGraph = {
  nodes: [
    {
      objectApiName: 'Contact',
      recordCount: 3,
      fieldCount: 40,
      status: 'idle',
      progress: 0,
      included: true,
      piiFields: ['LastName', 'Email', 'Phone'],
      anonymizeFields: ['LastName', 'Email'],
      level: 0,
      successCount: 0,
      failureCount: 0,
      errors: [],
      createableFieldCount: 30,
      estimatedSizeMB: 0,
      estimatedApiCalls: 1,
      batchStrategy: 'auto',
    },
  ],
  edges: [],
  totalRecords: 3,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 1,
};

const PLAN = {
  waves: [],
  totalRecords: 3,
  totalApiCalls: 1,
  estimatedDurationSeconds: 1,
  cycleResolutions: [],
};

/** Answer the last request of `type`, as the extension does. */
function answer(type: string, answered: string, payload: Record<string, unknown>): void {
  const request = sent.requests.filter((r) => r.type === type).at(-1);
  expect(request).toBeDefined();
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { id: 'ext-1', type: answered, correlationId: request?.id, payload },
      }),
    );
  });
}

const answerPlan = (payload: Record<string, unknown> = {}): void =>
  answer('forge:plan:request', 'forge:plan:response', { plan: PLAN, ...payload });

/** The org classifies none of the fields: that read holds the run no more. */
const answerClassification = (): void =>
  answer('forge:classification:request', 'forge:classification:response', {
    objects: [],
    requests: 1,
    refused: [],
  });

const row = (): string => screen.getByTestId('tab-anonymization').textContent ?? '';
const held = (testId: string): boolean =>
  (screen.getByTestId(testId) as HTMLButtonElement).disabled;

/** Take the last run's graph again, as Reuse last graph does, and open Review on it. */
function reuseLastGraph(config: ForgeConfig = CONFIG): void {
  const store = useForgeStore.getState();
  store.setConfig(config);
  store.takeGraphAgain({
    config,
    graph: LAST_GRAPH,
    sourceOrgId: 'org-src',
  } as unknown as ForgeExecutionResult);
  requestForgePlan();
  store.setPhase('review');
  render(<ForgeReview />);
}

describe('ForgeReview, the personal fields of a graph taken again', () => {
  beforeEach(() => {
    sent.requests.length = 0;
    useForgeStore.getState().reset();
  });

  it('says they are being read, and holds Execute and Simulate, until the plan brings them', () => {
    reuseLastGraph();
    answerClassification();

    expect(row()).toContain('The personal fields of these objects are being read');
    expect(row()).not.toContain('found no personal field');
    expect(screen.getByTestId('review-row-anonymization-state').textContent).toBe('Working…');
    expect([held('execute-button'), held('simulate-button')]).toEqual([true, true]);
    const hint = screen.getByTestId('forge-personal-fields-execute-hint');
    expect(hint.textContent).toBe(
      'The run waits for the personal fields of these objects, which it anonymizes.',
    );
    expect(screen.getByTestId('execute-button').getAttribute('aria-describedby')).toContain(
      hint.id,
    );

    answerPlan({
      graph: {
        ...LAST_GRAPH,
        nodes: [{ ...LAST_GRAPH.nodes[0]!, anonymizeFields: ['LastName', 'Email', 'Phone'] }],
      },
    });

    expect(row()).toContain(
      '2 of the 3 personal fields found anonymized, 1 written as the source holds it.',
    );
    expect(screen.queryByTestId('forge-personal-fields-execute-hint')).toBeNull();
    expect([held('execute-button'), held('simulate-button')]).toEqual([false, false]);
  });

  it('says they could not be read, what the run does then, and that Phone does not stay unticked', () => {
    reuseLastGraph();
    answerClassification();
    answerPlan({ personalFieldsNotRead: ['Contact'] });

    expect(row()).toContain(
      'The personal fields of 1 object could not be read. The run anonymizes those it recognizes ' +
        'there as it writes. 1 field you had unticked there is anonymized with them.',
    );
    expect(row()).not.toContain('found no personal field');
    expect(screen.getByTestId('review-row-anonymization-state').textContent).toBe('To read');
    expect([held('execute-button'), held('simulate-button')]).toEqual([false, false]);

    fireEvent.click(screen.getByTestId('tab-anonymization'));
    const note = screen.getByTestId('anonymization-fields-not-read').textContent ?? '';
    expect(note).toContain('Contact');
    expect(note).toContain('Contact.Phone');
    // No count of fields nobody read.
    expect(screen.getByTestId('review-anonymization-tab').textContent).not.toMatch(/\b0 /);
  });

  it('reads them again when asked, and keeps Phone as it is once they come', () => {
    reuseLastGraph();
    answerClassification();
    answerPlan({ personalFieldsNotRead: ['Contact'] });
    fireEvent.click(screen.getByTestId('tab-anonymization'));
    fireEvent.click(screen.getByTestId('anonymization-fields-read-again'));

    expect(sent.requests.filter((r) => r.type === 'forge:plan:request')).toHaveLength(2);
    expect(row()).toContain('are being read');
    expect(held('execute-button')).toBe(true);

    answerPlan({ graph: LAST_GRAPH });
    expect(useForgeStore.getState().graph?.nodes[0]?.anonymizeFields).toEqual([
      'LastName',
      'Email',
    ]);
    expect(row()).toContain('2 of the 3 personal fields found anonymized');
  });

  it('takes a plan that failed for a read that did not answer, never for no personal field', () => {
    reuseLastGraph();
    answerClassification();
    answer('forge:plan:request', 'forge:plan:error', { message: 'Out of memory' });

    expect(row()).toContain('The personal fields of 1 object could not be read.');
    expect(held('execute-button')).toBe(false);
  });

  it('holds nothing of a run that does not anonymize, and says what it does with them', () => {
    reuseLastGraph({ ...CONFIG, anonymizePII: false });

    expect(row()).toContain('are being read');
    expect(held('execute-button')).toBe(false);

    answerPlan({ personalFieldsNotRead: ['Contact'] });
    expect(row()).toContain(
      'The personal fields of 1 object could not be read. The run writes them as the source ' +
        'holds them.',
    );
  });

  it('says the same of a starter template, and that none was found once all were read', () => {
    const store = useForgeStore.getState();
    store.setConfig(CONFIG);
    store.setGraph({
      ...LAST_GRAPH,
      nodes: [
        {
          ...LAST_GRAPH.nodes[0]!,
          fieldCount: 0,
          createableFieldCount: 0,
          piiFields: [],
          anonymizeFields: [],
        },
      ],
    });
    store.awaitPersonalFields();
    requestForgePlan();
    store.setPhase('review');
    render(<ForgeReview />);
    answerClassification();

    expect(row()).toContain('are being read');
    expect(held('execute-button')).toBe(true);
    answerPlan();
    expect(row()).toContain('Discovery found no personal field.');
    expect(held('execute-button')).toBe(false);
  });
});
