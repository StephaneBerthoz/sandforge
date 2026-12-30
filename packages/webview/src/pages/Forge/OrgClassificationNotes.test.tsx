import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ForgeClassificationRead, ForgeConfig, ForgeGraph } from '@sandforge/shared';
import '../../i18n';
import { useForgeStore } from '../../stores/useForgeStore';
import { OptOutsLeft, OrgClassificationNotes } from './OrgClassificationNotes';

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

const GDPR = { complianceGroups: ['GDPR'], classification: 'PII' as const };

/** The graph of a run of contacts, whose `Badge__c` the org classifies, with what the read said. */
function graphOf(classification?: ForgeClassificationRead): ForgeGraph {
  return {
    nodes: [
      {
        objectApiName: 'Contact',
        recordCount: 1,
        fieldCount: 40,
        status: 'idle',
        progress: 0,
        included: true,
        piiFields: ['Email', 'Badge__c'],
        anonymizeFields: ['Email', 'Badge__c'],
        orgClassified: { Badge__c: GDPR },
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
    totalRecords: 1,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 1,
    ...(classification ? { classification } : {}),
  };
}

const ROUNDS = {
  objectApiName: 'Contact',
  fieldApiName: 'Rounds_At__c',
  classification: GDPR,
  kind: 'time' as const,
};
const OPT_OUT = {
  objectApiName: 'Contact',
  fieldApiName: 'Refus_Contact__c',
  classification: GDPR,
  kind: 'optOut' as const,
};

/** What is said, and nothing when nothing is. */
const said = (): string | undefined =>
  screen.queryByTestId('anonymization-classification')?.textContent ?? undefined;

describe('OrgClassificationNotes', () => {
  beforeEach(() => {
    useForgeStore.getState().reset();
    useForgeStore.getState().setConfig(CONFIG);
  });

  it('names the fields the org classifies, and those the run copies as they are', () => {
    render(
      <OrgClassificationNotes graph={graphOf({ requests: 1, refused: [], copied: [ROUNDS] })} />,
    );

    expect(said()).toContain('1 field classified by the org in Setup');
    expect(screen.getByTestId('anonymization-classified-Contact.Badge__c')).toBeDefined();
    expect(screen.getByTestId('anonymization-classification-copied').textContent).toContain(
      'Contact.Rounds_At__c (GDPR)',
    );
  });

  it('says the org refused every object, and not that it classifies nothing', () => {
    const graph = graphOf({
      requests: 1,
      refused: [{ objectApiName: 'Contact', message: 'INSUFFICIENT_ACCESS' }],
    });
    const nothingFound = { ...graph.nodes[0], orgClassified: undefined };
    render(<OrgClassificationNotes graph={{ ...graph, nodes: [nothingFound] }} />);

    expect(said()).toBe(
      'Not read for Contact: INSUFFICIENT_ACCESS. Their fields stand as discovery found them: one the source org alone classifies as personal is written as the source holds it. Give the user the source is read as the View Setup and Configuration permission to have it anonymized.',
    );
  });

  it('says on the results what was copied as it is alone, but for a field the run left out', () => {
    const graph = graphOf({ requests: 1, refused: [], copied: [ROUNDS] });
    const { unmount } = render(<OrgClassificationNotes graph={graph} leftAlone />);
    expect(said()).toMatch(/^Classified by the org, copied as the source holds them/);
    expect(screen.queryByTestId('anonymization-classified')).toBeNull();
    unmount();

    useForgeStore
      .getState()
      .setConfig({ ...CONFIG, fieldExclusions: { Contact: ['Rounds_At__c'] } });
    render(<OrgClassificationNotes graph={graph} leftAlone />);
    expect(said()).toBeUndefined();
  });

  it('says nothing of a graph the classification was not read for', () => {
    render(<OrgClassificationNotes graph={graphOf()} />);
    render(<OrgClassificationNotes graph={null} />);
    expect(said()).toBeUndefined();
  });
});

describe('OptOutsLeft', () => {
  const left = (): string | undefined =>
    screen.queryByTestId('anonymization-classification-copied-opt-out')?.textContent ?? undefined;
  const withOptOuts = (graph: ForgeGraph, optOuts: string[]): ForgeGraph => ({
    ...graph,
    nodes: graph.nodes.map((node) => ({ ...node, optOuts })),
  });

  beforeEach(() => {
    useForgeStore.getState().reset();
    useForgeStore.getState().setConfig(CONFIG);
  });

  it('names those discovery recognized and those the org classifies, once each', () => {
    const graph = withOptOuts(graphOf({ requests: 1, refused: [], copied: [ROUNDS, OPT_OUT] }), [
      'Religion_Opt_Out__c',
      'Refus_Contact__c',
    ]);
    render(<OptOutsLeft graph={graph} />);

    expect(left()).toBe(
      'Checkboxes that say what a person chose (an opt-out, a refusal or a consent), copied as ' +
        'the source holds them: Contact.Religion_Opt_Out__c, Contact.Refus_Contact__c (GDPR). ' +
        'Unticked, the copy would say they chose otherwise; to keep one out of the copy, leave ' +
        "the field out of its object's rows.",
    );
  });

  it('names them though the classification was not read, but for one the run leaves out and an object it does not copy', () => {
    const graph = withOptOuts(graphOf(), ['Religion_Opt_Out__c']);
    const { unmount } = render(<OptOutsLeft graph={graph} />);
    expect(left()).toContain('Contact.Religion_Opt_Out__c');
    unmount();

    const notCopied = { ...graph, nodes: graph.nodes.map((n) => ({ ...n, included: false })) };
    const second = render(<OptOutsLeft graph={notCopied} />);
    expect(left()).toBeUndefined();
    second.unmount();

    useForgeStore
      .getState()
      .setConfig({ ...CONFIG, fieldExclusions: { Contact: ['Religion_Opt_Out__c'] } });
    render(<OptOutsLeft graph={graph} />);
    render(<OptOutsLeft graph={null} />);
    expect(left()).toBeUndefined();
  });
});
