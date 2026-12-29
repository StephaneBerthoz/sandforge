import { Profiler } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ForgeConfig, ForgeExecutionResult, ForgeGraph } from '@sandforge/shared';
import '../../i18n';
import { useForgeStore } from '../../stores/useForgeStore';
import { ForgeReview } from './ForgeReview';
import { requestForgePlan } from './forgePlanRequest';
import { startForgeRun } from './startForgeRun';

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

/**
 * Take the graph of the last run, set up as `last`, again, as Reuse last graph
 * does, and open Review on it. Gives what each paint said, from the first, and
 * whether it held Execute.
 */
function reuseLastGraph(
  config: ForgeConfig = CONFIG,
  last: ForgeConfig = config,
): Array<{ said: string; heldExecute: boolean }> {
  const store = useForgeStore.getState();
  store.setConfig(config);
  store.takeGraphAgain({
    config: last,
    graph: LAST_GRAPH,
    sourceOrgId: 'org-src',
  } as unknown as ForgeExecutionResult);
  requestForgePlan();
  store.setPhase('review');
  const paints: Array<{ said: string; heldExecute: boolean }> = [];
  render(
    <Profiler
      id="review"
      onRender={() => paints.push({ said: row(), heldExecute: held('execute-button') })}
    >
      <ForgeReview />
    </Profiler>,
  );
  return paints;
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

  const EVERYTHING: ForgeConfig = { ...CONFIG, anonymizationMode: 'everything' };
  const NOT_ANONYMIZED: ForgeConfig = { ...CONFIG, anonymizePII: false };

  it.each([
    ['standard after standard', CONFIG, CONFIG],
    ['everything after standard', EVERYTHING, CONFIG],
    ['standard after everything', CONFIG, EVERYTHING],
    ['everything after everything', EVERYTHING, EVERYTHING],
    ['standard after a run that did not anonymize', CONFIG, NOT_ANONYMIZED],
    ['everything after a run that did not anonymize', EVERYTHING, NOT_ANONYMIZED],
  ])('says so from its first paint, and holds Execute, %s', (_case, config, last) => {
    const paints = reuseLastGraph(config, last);
    answerClassification();

    expect(paints.length).toBeGreaterThan(0);
    for (const { said, heldExecute } of paints) {
      expect(said).toContain('The personal fields of these objects are being read');
      expect(heldExecute).toBe(true);
    }
  });

  it('keeps them, and the plan, when they come while the run goes, for Review gone back to', () => {
    reuseLastGraph(NOT_ANONYMIZED);
    act(() => void startForgeRun({ dryRun: true }));
    expect(useForgeStore.getState().phase).toBe('execution');

    answerPlan({ graph: LAST_GRAPH });
    answer('forge:execute', 'forge:execute:response', {
      result: { graph: LAST_GRAPH, config: NOT_ANONYMIZED, dryRun: true },
    });
    act(() => useForgeStore.getState().reviewSimulation());

    expect(useForgeStore.getState()).toMatchObject({ phase: 'review', plan: PLAN });
    expect(row()).not.toContain('are being read');
    expect(row()).toContain('3 personal fields');
    expect(sent.requests.filter((r) => r.type === 'forge:plan:request')).toHaveLength(1);
  });

  it('says they are still being read on Review gone back to before they come, and takes them there', () => {
    reuseLastGraph(NOT_ANONYMIZED);
    act(() => void startForgeRun());
    answer('forge:execute', 'forge:execute:error', { message: 'The org did not answer' });
    act(() => useForgeStore.getState().reviewAgain());

    expect(useForgeStore.getState().phase).toBe('review');
    expect(row()).toContain('are being read');

    answerPlan({ graph: LAST_GRAPH });
    expect(row()).toContain('3 personal fields');
    expect(useForgeStore.getState().plan).toEqual(PLAN);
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
