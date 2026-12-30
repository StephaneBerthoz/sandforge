import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type {
  BaseMessage,
  ForgeConfig,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeGraphNode,
  ForgeTemplate,
  SalesforceOrg,
} from '@sandforge/shared';

/*
 * A choice made on the graph of one record used to go with the next one: the
 * contacts unticked for one case were missing from the clone of another, and
 * nothing said so. Played as a person plays it: discover, choose on the graph,
 * come back to the form, and start again with one thing changed.
 */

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

import { useForgeForm } from './useForgeForm';
import { useForgeStore } from '../../stores/useForgeStore';
import { useOrgStore } from '../../stores/useOrgStore';

const CASE_A = '500AB00000AAAAAAAA';
const CASE_B = '500AB00000BBBBBBBB';

function node(objectApiName: string, level: number): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 3,
    fieldCount: 12,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 10,
    estimatedSizeMB: 0.1,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  };
}

const GRAPH: ForgeGraph = {
  nodes: [node('Case', 0), node('Contact', 1), node('Task', 1)],
  edges: [
    {
      sourceObject: 'Contact',
      targetObject: 'Case',
      relationshipName: 'Cases',
      type: 'lookup',
    },
  ],
  totalRecords: 9,
  estimatedSizeMB: 0.3,
  estimatedDurationSeconds: 3,
  truncated: false,
};

/** What Review's tabs set for the graph of a record, beside the objects unticked. */
const CHOSEN: Partial<ForgeConfig> = {
  objectSoqlFilters: { Task: "Status = 'Open'" },
  fieldExclusions: { Contact: ['Fax'] },
  skippedRows: [{ object: 'Task', gapId: 'g1' }],
  ignoredGaps: ['validation_rule|Task|||Needs_Subject'],
  applyAssignmentRules: true,
  picklistValueMappings: [{ object: 'Case', field: 'Origin', from: 'Fax', to: 'Web' }],
  defaultValues: [{ object: 'Case', field: 'Region__c', value: 'EMEA' }],
  fieldMappings: { Case: { Region__c: 'Zone__c' } },
};

const ORGS = ['org-src', 'org-src2', 'org-tgt', 'org-tgt2'].map(
  (id) => ({ id, alias: id, username: `${id}@example.com` }) as SalesforceOrg,
);

type Form = ReturnType<typeof useForgeForm>;

/** The form opened on what the store holds, for `play` to use. */
function onTheForm(play: (current: () => Form) => void): Form {
  const { result, unmount } = renderHook(() => useForgeForm());
  play(() => result.current);
  const left = result.current;
  unmount();
  return left;
}

/** The config the last Discover, or Clone directly, sent. */
function sentConfig(type = 'forge:discover'): ForgeConfig {
  const sent = mockPostMessage.mock.calls
    .map(([envelope]) => (envelope as { payload: BaseMessage & { payload: unknown } }).payload)
    .filter((message) => message.type === type)
    .at(-1);
  if (!sent) throw new Error(`no '${type}' message was sent`);
  return (sent.payload as { config: ForgeConfig }).config;
}

/** Discover case A, then untick Contact and set the rest of `CHOSEN` on its graph. */
function chooseOnTheGraphOfCaseA(): void {
  onTheForm((form) => {
    act(() => form().setSourceOrgId('org-src'));
    act(() => form().setTargetOrgId('org-tgt'));
    act(() => form().handleRecordIdChange(CASE_A));
    act(() => form().handleDiscover());
  });
  const store = useForgeStore.getState();
  store.setGraph(GRAPH);
  store.toggleNodeIncluded('Contact');
  store.updateConfig((config) => ({ ...config, ...CHOSEN }));
  expect(useForgeStore.getState().config?.excludedObjects).toEqual(['Contact']);
}

const TEMPLATE: ForgeTemplate = {
  id: 'tpl-cases',
  name: 'Open cases',
  description: '',
  config: {
    inputMode: 'record',
    recordId: CASE_A,
    depth: 'direct',
    anonymizePII: false,
    skipEmpty: false,
    batchSize: 'auto',
    excludedObjects: ['Task'],
  },
  objectCount: 3,
  recordCount: 9,
  createdAt: '2026-03-01T09:24:00.000Z',
  lastUsedAt: '2026-03-01T09:24:00.000Z',
};

beforeEach(() => {
  mockPostMessage.mockClear();
  useForgeStore.getState().reset();
  useForgeStore.getState().setTemplates([TEMPLATE]);
  useOrgStore.setState({ selectedOrgId: null, orgs: ORGS });
});

describe('a choice made on the graph of one record', () => {
  it('holds as the same record is discovered again, whatever the depth or the mode', () => {
    chooseOnTheGraphOfCaseA();
    onTheForm((form) => {
      act(() => form().setDepth('full'));
      act(() => form().setAnonymize(true));
      act(() => form().handleDiscover());
    });

    expect(sentConfig()).toMatchObject({ excludedObjects: ['Contact'], ...CHOSEN });
  });

  it('leaves no object, filter, field or row out of another record’s graph, which starts whole', () => {
    chooseOnTheGraphOfCaseA();
    onTheForm((form) => {
      act(() => form().handleRecordIdChange(CASE_B));
      act(() => form().handleDiscover());
    });

    const config = sentConfig();
    expect(config.recordId).toBe(CASE_B);
    for (const key of [
      'excludedObjects',
      'objectSoqlFilters',
      'fieldExclusions',
      'skippedRows',
      'ignoredGaps',
      'applyAssignmentRules',
    ]) {
      expect(config).not.toHaveProperty(key);
    }
    // The graph its discovery answers with lands with every object ticked.
    useForgeStore.getState().setGraph(GRAPH);
    expect(useForgeStore.getState().graph?.nodes.map((n) => n.included)).toEqual([
      true,
      true,
      true,
    ]);
  });

  it('goes with no Clone directly of another record either, which never shows Review', () => {
    chooseOnTheGraphOfCaseA();
    onTheForm((form) => {
      act(() => form().handleRecordIdChange(CASE_B));
      act(() => form().handleCloneDirectly());
    });

    expect(sentConfig()).not.toHaveProperty('excludedObjects');
  });

  it('keeps, for another record between the same two orgs, how their values and fields are mapped', () => {
    chooseOnTheGraphOfCaseA();
    onTheForm((form) => {
      act(() => form().handleRecordIdChange(CASE_B));
      act(() => form().handleDiscover());
    });

    expect(sentConfig()).toMatchObject({
      picklistValueMappings: CHOSEN.picklistValueMappings,
      defaultValues: CHOSEN.defaultValues,
      fieldMappings: CHOSEN.fieldMappings,
    });
  });

  it('goes with no other source org, where the id names no record of the graph', () => {
    chooseOnTheGraphOfCaseA();
    onTheForm((form) => {
      act(() => form().setSourceOrgId('org-src2'));
      act(() => form().handleDiscover());
    });

    const config = sentConfig();
    for (const key of ['excludedObjects', ...Object.keys(CHOSEN)]) {
      expect(config).not.toHaveProperty(key);
    }
  });

  it('holds of what is read for another target org, not of what was decided on the first one', () => {
    chooseOnTheGraphOfCaseA();
    onTheForm((form) => {
      act(() => form().setTargetOrgId('org-tgt2'));
      act(() => form().handleDiscover());
    });

    const config = sentConfig();
    expect(config).toMatchObject({
      excludedObjects: ['Contact'],
      objectSoqlFilters: CHOSEN.objectSoqlFilters,
      fieldExclusions: CHOSEN.fieldExclusions,
    });
    for (const key of [
      'skippedRows',
      'ignoredGaps',
      'applyAssignmentRules',
      'picklistValueMappings',
      'defaultValues',
      'fieldMappings',
    ]) {
      expect(config).not.toHaveProperty(key);
    }
  });

  it('narrows no clone of the whole org asked for after it', () => {
    chooseOnTheGraphOfCaseA();
    onTheForm((form) => {
      act(() => form().setDepth('all'));
      act(() => form().handleDiscover());
    });

    expect(sentConfig()).not.toHaveProperty('excludedObjects');
  });

  it('holds with Reuse last graph, whatever record the form names', () => {
    chooseOnTheGraphOfCaseA();
    const { graph, config } = useForgeStore.getState();
    useForgeStore.setState({
      history: [
        {
          forgeId: 'forge-1',
          status: 'success',
          graph: graph!,
          sourceOrgId: 'org-src',
          targetOrgId: 'org-tgt',
          config: config!,
        } as unknown as ForgeExecutionResult,
      ],
    });
    const left = onTheForm((form) => {
      act(() => form().handleRecordIdChange(CASE_B));
      act(() => form().handleReuseLastGraph());
    });

    expect(left.leftOutOfLastGraph).toEqual(['Contact']);
    expect(sentConfig('forge:plan:request').excludedObjects).toEqual(['Contact']);
    expect(
      useForgeStore.getState().graph?.nodes.find((n) => n.objectApiName === 'Contact'),
    ).toMatchObject({ included: false, leftOutByUser: true });
  });
});

describe('a choice set on purpose', () => {
  /** Apply the template, then clone the record `id` from the Record tab. */
  function templateThenRecord(id: string, start: (form: Form) => void): Form {
    return onTheForm((form) => {
      act(() => form().setSourceOrgId('org-src'));
      act(() => form().setTargetOrgId('org-tgt'));
      act(() => void form().applyTemplate(TEMPLATE));
      act(() => form().setInputMode('record'));
      act(() => form().handleRecordIdChange(id));
      act(() => start(form()));
    });
  }

  it('of a template stays for another record, and the form says which template set it', () => {
    const left = templateThenRecord(CASE_B, (form) => form.handleDiscover());

    expect(sentConfig().excludedObjects).toEqual(['Task']);
    expect(left.carriedLines).toEqual([
      { kind: 'excluded', objects: ['Task'], by: 'template', name: 'Open cases' },
    ]);
  });

  it('of a template stays once the form is come back to, where one made on the graph beside it goes', () => {
    templateThenRecord(CASE_A, (form) => form.handleDiscover());
    useForgeStore.getState().setGraph(GRAPH);
    useForgeStore.getState().toggleNodeIncluded('Contact');

    const back = onTheForm(() => undefined);
    expect(back.carriedLines).toEqual([
      { kind: 'excluded', objects: ['Task'], by: 'template', name: 'Open cases' },
      { kind: 'excluded', objects: ['Contact'], by: 'review', name: '' },
    ]);
    onTheForm((form) => {
      act(() => form().handleRecordIdChange(CASE_B));
      act(() => form().handleDiscover());
    });
    expect(sentConfig().excludedObjects).toEqual(['Task']);
  });

  it('on how rows are written has a line of its own beside those made on Review, and each goes without the other', () => {
    const mapped: ForgeTemplate = {
      ...TEMPLATE,
      config: { ...TEMPLATE.config, defaultValues: CHOSEN.defaultValues },
    };
    useForgeStore.getState().setTemplates([mapped]);
    onTheForm((form) => {
      act(() => form().setSourceOrgId('org-src'));
      act(() => form().setTargetOrgId('org-tgt'));
      act(() => void form().applyTemplate(mapped));
      act(() => form().handleDiscover());
    });
    const { picklistValueMappings, ignoredGaps } = CHOSEN;
    useForgeStore.getState().setGraph(GRAPH);
    useForgeStore
      .getState()
      .updateConfig((config) => ({ ...config, picklistValueMappings, ignoredGaps }));

    const ofTemplate = {
      kind: 'writing',
      objects: [],
      keys: ['defaultValues'],
      by: 'template',
      name: 'Open cases',
    };
    const ofReview = {
      kind: 'writing',
      objects: [],
      keys: ['ignoredGaps', 'picklistValueMappings'],
      by: 'review',
      name: '',
    };
    const written = (form: Form) => form.carriedLines.filter(({ kind }) => kind === 'writing');
    onTheForm((form) => {
      expect(written(form())).toEqual([ofTemplate, ofReview]);
      act(() => form().takeBack(written(form())[1]!));
      expect(written(form())).toEqual([ofTemplate]);
    });
    onTheForm((form) => {
      act(() => form().takeBack(written(form())[0]!));
      expect(written(form())).toEqual([ofReview]);
      act(() => form().handleDiscover());
    });
    expect(sentConfig()).toMatchObject({ picklistValueMappings, ignoredGaps });
    expect(sentConfig()).not.toHaveProperty('defaultValues');
  });

  it('of a past run put back in the form stays for another record, and is said', () => {
    const left = onTheForm((form) => {
      act(() => form().setSourceOrgId('org-src'));
      act(() => form().setTargetOrgId('org-tgt'));
      act(() => form().applyHistoryConfig({ ...TEMPLATE.config, excludedObjects: ['Contact'] }));
      act(() => form().handleRecordIdChange(CASE_B));
      act(() => form().handleDiscover());
    });

    expect(sentConfig().excludedObjects).toEqual(['Contact']);
    expect(left.carriedLines).toEqual([
      { kind: 'excluded', objects: ['Contact'], by: 'run', name: '' },
    ]);
  });

  it('is taken back from the form, for this run and the next', () => {
    onTheForm((form) => {
      act(() => form().setSourceOrgId('org-src'));
      act(() => form().setTargetOrgId('org-tgt'));
      act(() => void form().applyTemplate(TEMPLATE));
      act(() => form().takeBack(form().carriedLines[0]!));
      expect(form().carriedLines).toEqual([]);
      act(() => form().handleDiscover());
    });

    expect(sentConfig()).not.toHaveProperty('excludedObjects');
    expect(onTheForm(() => undefined).carriedLines).toEqual([]);
  });

  it('goes with the template once a starter template takes its place', () => {
    onTheForm((form) => {
      act(() => form().setSourceOrgId('org-src'));
      act(() => form().setTargetOrgId('org-tgt'));
      act(() => void form().applyTemplate(TEMPLATE));
      act(() => form().selectStarterTemplate('builtin:account-360'));
      act(() => form().handleRecordIdChange(CASE_B));
      act(() => form().handleDiscover());
    });

    expect(sentConfig()).not.toHaveProperty('excludedObjects');
  });

  it('taken back from the last graph puts the object in the graph reused', () => {
    chooseOnTheGraphOfCaseA();
    const { graph, config } = useForgeStore.getState();
    useForgeStore.setState({
      history: [
        {
          graph: graph!,
          sourceOrgId: 'org-src',
          config: config!,
        } as unknown as ForgeExecutionResult,
      ],
    });
    onTheForm((form) => {
      const line = form().carriedLines.find(({ kind }) => kind === 'excluded')!;
      act(() => form().takeBack(line));
      expect(form().leftOutOfLastGraph).toEqual([]);
      act(() => form().handleReuseLastGraph());
    });

    expect(sentConfig('forge:plan:request')).not.toHaveProperty('excludedObjects');
    expect(
      useForgeStore.getState().graph?.nodes.find((n) => n.objectApiName === 'Contact')?.included,
    ).toBe(true);
  });
});
