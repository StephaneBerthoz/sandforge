import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import type { BaseMessage } from '@sandforge/shared';
import '../../i18n';
import { ReviewWholeOrgNotes, personalFieldsAsIs } from './ReviewWholeOrgNotes';
import { useAppStore } from '../../stores/useAppStore';
import { useForgeStore } from '../../stores/useForgeStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { wholeOrgGraph } from './testing/wholeOrg';
import type { ForgeRunAnonymizationChoice as Notes } from './forgeRunMode';

/* ---- Bridge double: what the notes post, and a way to answer it ---- */
const mockPostMessage = vi.fn();
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

/** The messages posted of `type`. */
function sent(type: string): Array<BaseMessage & { payload: Record<string, unknown> }> {
  return mockPostMessage.mock.calls
    .map((call) => (call[0] as { payload: BaseMessage }).payload)
    .filter((message) => message.type === type) as Array<
    BaseMessage & { payload: Record<string, unknown> }
  >;
}

/** The extension answering the last `forge:target-records:request`. */
function answer(type: string, payload: Record<string, unknown>): void {
  const [request] = sent('forge:target-records:request').slice(-1);
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { id: 'host-1', type, timestamp: Date.now(), correlationId: request.id, payload },
      }),
    );
  });
}

describe('personalFieldsAsIs', () => {
  it('lists every personal field of the objects written while nothing is anonymized', () => {
    expect(personalFieldsAsIs(wholeOrgGraph(), false)).toEqual([
      { objectApiName: 'Account', fields: ['Phone'] },
      { objectApiName: 'Contact', fields: ['Email', 'Phone', 'Birthdate'] },
      { objectApiName: 'Lead', fields: ['Email'] },
    ]);
  });

  it('leaves out the fields anonymized, and the objects the run does not write', () => {
    const graph = wholeOrgGraph();
    graph.nodes[1] = { ...graph.nodes[1], anonymizeFields: ['Email', 'Phone'] };
    graph.nodes[2] = { ...graph.nodes[2], included: false };

    expect(personalFieldsAsIs(graph, true)).toEqual([
      { objectApiName: 'Account', fields: ['Phone'] },
      { objectApiName: 'Contact', fields: ['Birthdate'] },
    ]);
    // Anonymize off: what a node selects anonymizes nothing.
    expect(personalFieldsAsIs(graph, false).map((o) => o.objectApiName)).toEqual([
      'Account',
      'Contact',
    ]);
  });
});

describe('ReviewWholeOrgNotes', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
  });

  function renderNotes(anonymization: Notes = { anonymizePII: false }, graph = wholeOrgGraph()) {
    render(
      <ReviewWholeOrgNotes
        graph={graph}
        anonymization={anonymization}
        targetOrgId="org-tgt"
        target="uat"
      />,
    );
  }

  /** The graph, every personal field discovery named selected but the birthdate when `but` says so. */
  function allSelected(but?: 'Birthdate'): ReturnType<typeof wholeOrgGraph> {
    const graph = wholeOrgGraph();
    graph.nodes = graph.nodes.map((node) => ({
      ...node,
      anonymizeFields: node.piiFields.filter((field) => field !== but),
    }));
    return graph;
  }

  const said = () => screen.getByTestId('review-personal-as-is').textContent;

  it('says before Execute how many personal fields go in as they are, and lists them by object', () => {
    renderNotes();

    expect(screen.getByTestId('review-personal-as-is').textContent).toBe(
      '5 personal fields (objects: 3) go into uat as the source holds them, not anonymized. Turn them into fiction on the Anonymization row. Email addresses and phone numbers among them are neutralized all the same.',
    );
    expect(screen.getByTestId('review-personal-as-is').id).toBe('review-personal-as-is');
    expect(screen.getByTestId('review-personal-as-is-list').textContent).toContain(
      'Contact: Email, Phone, Birthdate',
    );
  });

  it('says what a run in the mode standard copies all the same, once each field discovery named is anonymized', () => {
    renderNotes({ anonymizePII: true }, allSelected());

    expect(said()).toBe(
      'The fields discovery named personal are anonymized. Copied as they are: account names, ' +
        'most of each address, every text and any field SandForge does not recognize.',
    );
    expect(screen.queryByTestId('review-personal-as-is-list')).toBeNull();
  });

  it('says what stays in the mode everything too, which promises no more than SandForge recognizes', () => {
    renderNotes({ anonymizePII: true, anonymizationMode: 'everything' }, allSelected());

    expect(said()).toBe(
      'The fields discovery named personal are anonymized. Copied as they are: in a text, the ' +
        'first or last name alone of someone the record is not about (but for a last name after a ' +
        'title such as Mrs), the name of ' +
        'someone whose record the clone does not read and a postal ' +
        'address, and any field SandForge does not recognize.',
    );
  });

  it('says both the fields taken out of the selection and what the mode copies all the same', () => {
    renderNotes({ anonymizePII: true }, allSelected('Birthdate'));

    expect(said()).toBe(
      '1 personal field (objects: 1) goes into uat as the source holds it, not anonymized. ' +
        'Turn it into fiction on the Anonymization row. Copied as they are too: account names, ' +
        'most of each address, every text and any field SandForge does not recognize. ' +
        'Email addresses and phone numbers among them are neutralized all the same.',
    );
  });

  it('says every field goes as it is when nothing is anonymized and discovery named none', () => {
    const graph = wholeOrgGraph();
    graph.nodes = graph.nodes.map((node) => ({ ...node, piiFields: [], anonymizeFields: [] }));
    // The mode counts for nothing with the switch off.
    renderNotes({ anonymizePII: false, anonymizationMode: 'everything' }, graph);

    expect(said()).toBe(
      'Anonymize PII is off: every field goes into uat as the source holds it. Discovery named ' +
        'none personal. Email addresses and phone numbers among them are neutralized all the same.',
    );
  });

  it('asks once what the target holds of every object of the graph', () => {
    renderNotes();

    expect(sent('forge:target-records:request').map((m) => m.payload)).toEqual([
      { targetOrgId: 'org-tgt', objectApiNames: ['Account', 'Contact', 'Lead', 'Opportunity'] },
    ]);
  });

  it('says what the target holds already of the objects copied, and where to empty them first', () => {
    renderNotes();
    answer('forge:target-records:response', {
      targetOrgId: 'org-tgt',
      objects: [
        { objectApiName: 'Contact', records: 1_500 },
        { objectApiName: 'Account', records: 20 },
        // Not copied by this run: said nowhere.
        { objectApiName: 'Case', records: 900 },
      ],
    });

    expect(screen.getByTestId('review-target-holds-some').textContent).toBe(
      'uat already holds about 1,520 records of 2 of these objects. The run adds its own beside them, it does not replace them, and a unique field or a duplicate rule may refuse some.',
    );
    expect(screen.getByTestId('review-target-holds-empty-first').textContent).toBe(
      'To start from an empty target, empty these objects first in DataOps → Emptying → Empty objects, then discover the org again here.',
    );
    expect(screen.getByTestId('review-target-holds').textContent).not.toContain('Case');
  });

  it('opens DataOps on Cleanup for the target, the objects it holds already picked', () => {
    renderNotes();
    answer('forge:target-records:response', {
      targetOrgId: 'org-tgt',
      objects: [
        { objectApiName: 'Contact', records: 1_500 },
        { objectApiName: 'Account', records: 20 },
      ],
    });

    fireEvent.click(screen.getByTestId('review-target-holds-empty-first-btn'));

    expect(useAppStore.getState().currentRoute).toBe('dataops');
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'dataops',
      targetOrgId: 'org-tgt',
      emptyObjects: ['Contact', 'Account'],
    });
    // The org picked on one page is the org picked on all of them.
    expect(useOrgStore.getState().selectedOrgId).toBe('org-tgt');
  });

  it('says the target holds none of them when its counts say so', () => {
    renderNotes();
    answer('forge:target-records:response', { targetOrgId: 'org-tgt', objects: [] });

    expect(screen.getByTestId('review-target-holds-none').textContent).toBe(
      'uat holds no record of the objects the run copies, as its record counts say.',
    );
    expect(screen.queryByTestId('review-target-holds-empty-first')).toBeNull();
  });

  // A read that failed is not a target that holds nothing.
  it('says the read failed rather than an empty target', () => {
    renderNotes();
    answer('forge:target-records:error', {
      message: 'INVALID_SESSION_ID',
      code: 'TARGET_RECORDS_ERROR',
      retryable: true,
    });

    expect(screen.getByTestId('review-target-holds-failed').textContent).toBe(
      'What uat already holds of these objects could not be read: INVALID_SESSION_ID',
    );
    expect(screen.queryByTestId('review-target-holds-none')).toBeNull();
  });

  // A whole org rarely fits a Developer sandbox: said first, with the choice
  // of a sample that fits, before what the run copies as it is.
  it('says first what the records per object are, every record or a sample, read against the target', () => {
    useForgeStore.getState().setConfig({
      inputMode: 'org',
      depth: 'all',
      sourceOrgId: 'org-src',
      targetOrgId: 'org-tgt',
      anonymizePII: false,
      skipEmpty: false,
      batchSize: 'auto',
    });
    renderNotes();

    const notes = screen.getByTestId('review-whole-org');
    expect(notes.firstElementChild?.getAttribute('data-testid')).toBe('review-sample');
    expect(sent('forge:sample-budget:request')).toHaveLength(1);
    useForgeStore.getState().reset();
  });
});
