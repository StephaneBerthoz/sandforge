import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import type { AutopilotGraph, AutopilotObjectListing, ExecutionPlan } from '@sandforge/shared';
import { AUTOPILOT_COUNTS_PER_REQUEST } from '@sandforge/shared';
import '../../../i18n';
import en from '../../../i18n/locales/en.json';
import { AutopilotWizard } from './AutopilotWizard';
import { useAutopilotStore } from '../../../stores/useAutopilotStore';
import { useAnonymizationModeStore } from '../../../stores/useAnonymizationModeStore';

/** Fixture graph returned by scan-schema responses. */
const GRAPH: AutopilotGraph = {
  nodes: [
    {
      objectApiName: 'Account',
      recordCount: 100,
      estimatedApiCalls: 1,
      piiFields: [],
      anonymizationRules: [],
      status: 'pending',
      progress: 0,
      insertOrder: 0,
      level: 0,
      successCount: 0,
      failureCount: 0,
      errors: [],
      elapsedMs: 0,
      apiCallsUsed: 0,
    },
    {
      objectApiName: 'Contact',
      recordCount: 80,
      estimatedApiCalls: 1,
      piiFields: [],
      anonymizationRules: [],
      status: 'pending',
      progress: 0,
      insertOrder: 1,
      level: 1,
      successCount: 0,
      failureCount: 0,
      errors: [],
      elapsedMs: 0,
      apiCallsUsed: 0,
    },
  ],
  edges: [],
  cycles: [],
  stats: {
    totalObjects: 2,
    totalRelationships: 0,
    cycleCount: 0,
    maxDepth: 1,
    totalRecords: 180,
    totalEstimatedApiCalls: 2,
  },
};

/** Fixture listing returned by list-objects responses. */
const LISTING: AutopilotObjectListing[] = [
  { apiName: 'Account', label: 'Account', custom: false },
  { apiName: 'Contact', label: 'Contact', custom: false },
  { apiName: 'Invoice__c', label: 'Invoice', custom: true },
];

/** Fixture plan returned by generate-plan responses. */
const PLAN: ExecutionPlan = {
  waves: [
    { order: 0, objects: ['Account'], dependsOn: [] },
    { order: 1, objects: ['Contact'], dependsOn: [0] },
  ],
  totalRecords: 180,
  estimatedDurationSec: 120,
  estimatedApiCalls: 4,
  complianceFramework: 'none',
  anonymizationSummary: {
    totalPiiFields: 0,
    totalFieldsToAnonymize: 0,
    methodBreakdown: {} as ExecutionPlan['anonymizationSummary']['methodBreakdown'],
    objectsWithPii: [],
  },
  cycleResolutions: [],
};

/** Mock bridge mutations (list + count + scan + plan) — state driven per test. */
const mockListMutate = vi.fn();
const mockCountMutate = vi.fn();
const mockScanMutate = vi.fn();
const mockPlanMutate = vi.fn();

interface MutationState {
  mutate: ReturnType<typeof vi.fn>;
  data: unknown;
  loading: boolean;
  error: string | null;
  reset: ReturnType<typeof vi.fn>;
}

let listState: MutationState;
let countState: MutationState;
let scanState: MutationState;
let planState: MutationState;

const idleMutation = (mutate: ReturnType<typeof vi.fn>): MutationState => ({
  mutate,
  data: null,
  loading: false,
  error: null,
  reset: vi.fn(),
});

vi.mock('../../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string) =>
    type === 'autopilot:list-objects'
      ? listState
      : type === 'autopilot:count-objects'
        ? countState
        : type === 'autopilot:scan-schema'
          ? scanState
          : planState,
}));

/** Mock useOrgStore to return test orgs. */
vi.mock('../../../stores/useOrgStore', () => ({
  useOrgStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      orgs: [
        {
          id: 'org-1',
          alias: 'DevSandbox',
          username: 'dev@test.com',
          instanceUrl: 'https://dev.salesforce.com',
          status: 'connected',
          orgType: 'sandbox',
          safetyTier: 'safe',
          tags: [],
        },
        {
          id: 'org-2',
          alias: 'QASandbox',
          username: 'qa@test.com',
          instanceUrl: 'https://qa.salesforce.com',
          status: 'connected',
          orgType: 'sandbox',
          safetyTier: 'caution',
          tags: [],
        },
      ],
    }),
}));

describe('AutopilotWizard', () => {
  const onExecute = vi.fn();
  // A new element each time: rendered again with the same one, React skips it.
  const wizard = (): React.ReactElement => (
    <AutopilotWizard onExecute={onExecute} isExecuting={false} />
  );

  beforeEach(() => {
    vi.clearAllMocks();
    listState = idleMutation(mockListMutate);
    countState = idleMutation(mockCountMutate);
    scanState = idleMutation(mockScanMutate);
    planState = idleMutation(mockPlanMutate);
    useAutopilotStore.getState().reset();
  });

  /** Select both orgs and click Next — posts the listing request. */
  const connectOrgs = (): void => {
    fireEvent.click(screen.getByTestId('source-org-org-1'));
    fireEvent.click(screen.getByTestId('target-org-org-2'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));
  };

  /** Connect, answer the listing, and land on the object step. */
  const toObjects = (rerender: (ui: React.ReactElement) => void): void => {
    connectOrgs();
    listState = { ...listState, data: { objects: LISTING } };
    rerender(wizard());
  };

  /**
   * From the object step: pick Account and Contact, Next, answer the scan —
   * which asks for the plan of the selection.
   */
  const toScanned = (rerender: (ui: React.ReactElement) => void): void => {
    toObjects(rerender);
    fireEvent.click(screen.getByTestId('object-Account'));
    fireEvent.click(screen.getByTestId('object-Contact'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));
    scanState = { ...scanState, data: { graph: GRAPH } };
    rerender(wizard());
  };

  /** Scanned, and the plan answered: the review step. */
  const toReview = (rerender: (ui: React.ReactElement) => void): void => {
    toScanned(rerender);
    planState = { ...planState, data: { plan: PLAN, graph: GRAPH } };
    rerender(wizard());
  };

  it('should render step 1 (Connect) by default', () => {
    render(wizard());
    expect(screen.getByTestId('autopilot-wizard')).toBeDefined();
    expect(screen.getByTestId('step1-connect')).toBeDefined();
  });

  it('should disable next when no orgs are selected', () => {
    render(wizard());
    expect(screen.getByTestId('seed-wizard-next').getAttribute('aria-disabled')).toBe('true');
  });

  it('asks for the listing of the objects, not a scan, when both orgs are chosen', () => {
    // A scan with nothing selected described every object of the org and
    // counted every table before the user had picked one.
    render(wizard());
    connectOrgs();
    expect(mockListMutate).toHaveBeenCalledWith({
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      includeStandardObjects: true,
    });
    expect(mockScanMutate).not.toHaveBeenCalled();
    expect(mockCountMutate).not.toHaveBeenCalled();
  });

  it('lists the objects by label on the object step, none picked and none counted', () => {
    const { rerender } = render(wizard());
    toObjects(rerender);

    expect(useAutopilotStore.getState().step).toBe('objects');
    expect(screen.getByTestId('object-Invoice__c').textContent).toBe('Invoice(Invoice__c)');
    expect(useAutopilotStore.getState().selectedObjects).toEqual([]);
    expect(mockCountMutate).not.toHaveBeenCalled();
    expect(screen.getByTestId('seed-wizard-next').getAttribute('aria-disabled')).toBe('true');
  });

  it('counts an object once it is picked, and shows the count when it comes', () => {
    const { rerender } = render(wizard());
    toObjects(rerender);

    fireEvent.click(screen.getByTestId('object-Invoice__c'));
    expect(mockCountMutate).toHaveBeenCalledWith({
      sourceOrgId: 'org-1',
      objectApiNames: ['Invoice__c'],
    });

    countState = { ...countState, data: { counts: { Invoice__c: 61635 } } };
    rerender(wizard());
    expect(screen.getByTestId('object-Invoice__c').textContent).toContain('61');
    expect(screen.getByTestId('object-Account').textContent).toBe('Account(Account)');

    // Unpicked and picked again: counted once.
    fireEvent.click(screen.getByTestId('object-Invoice__c'));
    fireEvent.click(screen.getByTestId('object-Invoice__c'));
    expect(mockCountMutate).toHaveBeenCalledTimes(1);
  });

  it('says why an object was not counted, and counts it again when it is picked again', () => {
    const { rerender } = render(wizard());
    toObjects(rerender);
    fireEvent.click(screen.getByTestId('object-Invoice__c'));
    expect(mockCountMutate).toHaveBeenCalledTimes(1);

    countState = { ...countState, error: 'The org did not answer.' };
    rerender(wizard());
    expect(screen.getByTestId('autopilot-count-error').textContent).toContain(
      'The org did not answer.',
    );
    // Asking again is the user's: a failure starts no loop of its own.
    expect(mockCountMutate).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('object-Invoice__c'));
    fireEvent.click(screen.getByTestId('object-Invoice__c'));
    expect(mockCountMutate).toHaveBeenCalledTimes(2);
  });

  it('counts nothing "select all" picks on an org of six hundred and seventy objects, and a page of those shown when asked', () => {
    // The box set every object counting, fifty at a time, until the whole org
    // had been counted: fourteen requests and 670 counts for one click.
    const many: AutopilotObjectListing[] = Array.from({ length: 670 }, (_, n) => ({
      apiName: `Obj${String(n).padStart(3, '0')}__c`,
      label: `Obj ${n}`,
      custom: true,
    }));
    const { rerender } = render(wizard());
    connectOrgs();
    listState = { ...listState, data: { objects: many } };
    rerender(wizard());

    fireEvent.click(screen.getByTestId('select-all-checkbox'));
    expect(useAutopilotStore.getState().selectedObjects).toHaveLength(670);
    expect(mockCountMutate).not.toHaveBeenCalled();

    // One click, one page: the first fifty objects shown.
    fireEvent.click(screen.getByTestId('count-shown-button'));
    expect(mockCountMutate).toHaveBeenCalledTimes(1);
    expect(mockCountMutate.mock.calls[0][0].objectApiNames).toEqual(
      many.slice(0, AUTOPILOT_COUNTS_PER_REQUEST).map((o) => o.apiName),
    );

    countState = { ...countState, loading: true };
    rerender(wizard());
    const counted = Object.fromEntries(
      many.slice(0, AUTOPILOT_COUNTS_PER_REQUEST).map((o, n) => [o.apiName, n]),
    );
    countState = { ...countState, loading: false, data: { counts: counted } };
    rerender(wizard());
    // Answered, nothing more is asked until the user asks again.
    expect(mockCountMutate).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('count-shown-button'));
    expect(mockCountMutate).toHaveBeenCalledTimes(2);
    expect(mockCountMutate.mock.calls[1][0].objectApiNames).toEqual(
      many
        .slice(AUTOPILOT_COUNTS_PER_REQUEST, 2 * AUTOPILOT_COUNTS_PER_REQUEST)
        .map((o) => o.apiName),
    );
  });

  it('does not let an object the target lacks be picked, by itself or by "select all"', () => {
    const { rerender } = render(wizard());
    connectOrgs();
    listState = {
      ...listState,
      data: {
        objects: [
          ...LISTING,
          { apiName: 'Ghost__c', label: 'Ghost', custom: true, missingInTarget: true },
        ],
      },
    };
    rerender(wizard());

    fireEvent.click(screen.getByTestId('object-Ghost__c'));
    expect(useAutopilotStore.getState().selectedObjects).toEqual([]);

    fireEvent.click(screen.getByTestId('select-all-checkbox'));
    expect(useAutopilotStore.getState().selectedObjects).toEqual([
      'Account',
      'Contact',
      'Invoice__c',
    ]);
    expect((screen.getByTestId('select-all-checkbox') as HTMLInputElement).checked).toBe(true);
  });

  it('names the target by its alias in what it copies for the target’s admin', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const { rerender } = render(wizard());
    connectOrgs();
    listState = {
      ...listState,
      data: {
        objects: [
          ...LISTING,
          { apiName: 'Ghost__c', label: 'Ghost', custom: true, missingInTarget: true },
        ],
      },
    };
    rerender(wizard());

    await act(async () => {
      fireEvent.click(screen.getByTestId('step2-admin-copy'));
    });
    expect(writeText).toHaveBeenCalledWith(
      expect.stringMatching(
        /^Changes to make in the Setup of QASandbox .*\n\n- Deploy Ghost__c to QASandbox /,
      ),
    );
    vi.unstubAllGlobals();
  });

  it('should show an error banner when the listing fails', () => {
    const { rerender } = render(wizard());
    connectOrgs();

    listState = { ...listState, loading: false, error: 'boom' };
    rerender(wizard());

    expect(screen.getByTestId('autopilot-scan-error')).toBeDefined();
    expect(useAutopilotStore.getState().step).toBe('connect');
  });

  it('scans the objects picked, then asks for their plan, the selection kept as picked', () => {
    const { rerender } = render(wizard());
    toObjects(rerender);

    fireEvent.click(screen.getByTestId('object-Account'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));

    expect(mockScanMutate).toHaveBeenCalledTimes(1);
    expect(mockScanMutate).toHaveBeenLastCalledWith({
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      selectedObjects: ['Account'],
      includeStandardObjects: true,
    });

    scanState = { ...scanState, data: { graph: GRAPH } };
    rerender(wizard());
    // No compliance step between the objects and the review: the plan is
    // asked at once, for the framework chosen so far.
    expect(mockPlanMutate).toHaveBeenCalledTimes(1);
    // No cap of records: the extension holds the plan to the records-per-object
    // setting as it scans, and a 0 sent here was read by nothing.
    expect(mockPlanMutate).toHaveBeenLastCalledWith({
      complianceFramework: 'none',
      objectFilters: {},
      overrides: [],
    });
    expect(useAutopilotStore.getState().step).toBe('objects');
    // Asked once per scan answer, however often the wizard renders again.
    rerender(wizard());
    expect(mockPlanMutate).toHaveBeenCalledTimes(1);
    // The scan's parents are not picked for the user.
    expect(useAutopilotStore.getState().selectedObjects).toEqual(['Account']);
  });

  it('asks for the plan of every personal field in the mode everything, a framework picked staying the one picked', () => {
    useAnonymizationModeStore.setState({ setting: 'everything' });
    try {
      const { rerender } = render(wizard());
      toObjects(rerender);
      fireEvent.click(screen.getByTestId('object-Account'));
      fireEvent.click(screen.getByTestId('seed-wizard-next'));
      scanState = { ...scanState, data: { graph: GRAPH } };
      rerender(wizard());

      expect(mockPlanMutate).toHaveBeenLastCalledWith({
        complianceFramework: 'every_personal_field',
        objectFilters: {},
        overrides: [],
      });
      expect(useAutopilotStore.getState().complianceFramework).toBe('every_personal_field');
    } finally {
      useAnonymizationModeStore.setState({ setting: undefined });
    }
  });

  it('scans even when every listed object is picked: no earlier scan covers them', () => {
    const { rerender } = render(wizard());
    toObjects(rerender);

    fireEvent.click(screen.getByTestId('select-all-checkbox'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));

    expect(mockScanMutate).toHaveBeenCalledWith(
      expect.objectContaining({ selectedObjects: ['Account', 'Contact', 'Invoice__c'] }),
    );
    expect(useAutopilotStore.getState().step).toBe('objects');
  });

  it('keeps what was picked when the user goes back and the orgs are listed again', () => {
    const { rerender } = render(wizard());
    toObjects(rerender);
    fireEvent.click(screen.getByTestId('object-Contact'));

    fireEvent.click(screen.getByTestId('seed-wizard-back'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));
    listState = { ...listState, data: { objects: LISTING.slice(1) } };
    rerender(wizard());

    expect(mockListMutate).toHaveBeenCalledTimes(2);
    expect(useAutopilotStore.getState().selectedObjects).toEqual(['Contact']);
  });

  it('is headed Autopilot, as its running view is, and its first step asks to choose the two orgs', () => {
    // "Autopilot Setup" over the wizard, "Autopilot" over the run; and
    // "Connect source and target" read as signing in, where the step only
    // picks two orgs already connected.
    render(wizard());

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(en.autopilot.title);
    expect(screen.getByTestId('seed-step-connect').textContent).toBe('1Choose the two orgs');
  });

  it('has three steps: the compliance framework is an advanced choice of the review', () => {
    render(wizard());
    expect(screen.queryByText(en.autopilot.step4.title)).not.toBeNull();
    expect(screen.queryByText('Compliance Framework')).toBeNull();
  });

  it('names each step by its title alone, the step saying its description once, in its body', () => {
    // The sidebar repeated each step's description under its title, both cut
    // short in its narrow column, while the step's body said it in full.
    render(wizard());

    const sidebar = screen.getByTestId('seed-step-indicator');
    expect(sidebar.textContent).toBe(
      [
        '1',
        en.autopilot.step1.title,
        '2',
        en.autopilot.step2.title,
        '3',
        en.autopilot.step4.title,
      ].join(''),
    );
    expect(screen.getAllByText(en.autopilot.step1.description)).toHaveLength(1);
    // Wrapped, not cut: the title keeps every word in the narrow column.
    for (const title of [en.autopilot.step1.title, en.autopilot.step2.title]) {
      expect(screen.getByText(title).className).not.toContain('truncate');
    }
  });

  it('builds the plan again when the review picks a framework, and neutralizes contact points by default', () => {
    const { rerender } = render(wizard());
    toReview(rerender);

    expect((screen.getByTestId('step4-contact-points-toggle') as HTMLInputElement).checked).toBe(
      true,
    );
    fireEvent.click(screen.getByTestId('framework-gdpr'));

    expect(useAutopilotStore.getState().complianceFramework).toBe('gdpr');
    expect(mockPlanMutate).toHaveBeenLastCalledWith({
      complianceFramework: 'gdpr',
      objectFilters: {},
      overrides: [],
    });

    fireEvent.click(screen.getByTestId('step4-contact-points-toggle'));
    expect(useAutopilotStore.getState().neutralizeContactPoints).toBe(false);
  });

  it('names the two orgs in the ribbon past the step that picks them, by alias and never by id', () => {
    // The review said "Source: org-1 → Target: org-2", a UUID in a real
    // install, on the one screen where the target is checked.
    const { rerender } = render(wizard());
    expect(screen.queryByTestId('org-ribbon')).toBeNull();

    toReview(rerender);

    const ribbon = screen.getByTestId('org-ribbon');
    expect(screen.getByTestId('org-ribbon-source-name').textContent).toBe('DevSandbox');
    expect(screen.getByTestId('org-ribbon-target-name').textContent).toBe('QASandbox');
    expect(screen.getByTestId('org-ribbon-source-url').textContent).toBe('dev.salesforce.com');
    expect(ribbon.textContent).not.toContain('org-1');
    expect(ribbon.textContent).not.toContain('org-2');
    // It replaces the header of the review: nothing names the orgs twice.
    expect(screen.queryByTestId('step4-orgs')).toBeNull();
  });

  it('should land on review with plan stats on plan-ready', () => {
    const { rerender } = render(wizard());
    toReview(rerender);

    expect(useAutopilotStore.getState().step).toBe('review');
    expect(screen.getByTestId('step4-review')).toBeDefined();
    expect(screen.getByTestId('stat-waves').textContent).toContain('2');
    expect(screen.getByTestId('stat-records').textContent).toContain('180');
  });

  it('has one button that writes on its review, Copy into the target, beside the review’s one Back', () => {
    // The wizard's Confirm started the run under the review's own Copy into
    // the target: two buttons that wrote, one under the other.
    const { rerender } = render(wizard());
    toReview(rerender);

    expect(screen.queryByTestId('seed-wizard-finish')).toBeNull();
    expect(screen.queryByTestId('seed-wizard-back')).toBeNull();
    expect(screen.getAllByRole('button', { name: en.common.back })).toHaveLength(1);
    expect(screen.getByTestId('execute-button').textContent).toBe(
      en.autopilot.step4.copyInto.replace('{{target}}', 'QASandbox'),
    );

    fireEvent.click(screen.getByTestId('step4-back'));

    expect(useAutopilotStore.getState().step).toBe('objects');
    expect(onExecute).not.toHaveBeenCalled();
  });

  it('should call onExecute when the execute button is clicked', () => {
    const { rerender } = render(wizard());
    toReview(rerender);

    fireEvent.click(screen.getByTestId('execute-button'));
    expect(onExecute).toHaveBeenCalled();
  });

  it('says why Next waits while the objects are listed, as a status a screen reader reads out', () => {
    // Next is unavailable while the listing runs, and the line saying why was
    // drawn alone: a screen reader on Next heard nothing of it.
    const { rerender } = render(wizard());
    connectOrgs();

    listState = { ...listState, loading: true };
    rerender(wizard());

    expect(screen.getByRole('status').textContent).toBe(en.autopilot.status.listing);
    expect(screen.getByTestId('seed-wizard-next').getAttribute('aria-disabled')).toBe('true');
  });

  it('says why Next waits while the selection is scanned, as a status a screen reader reads out', () => {
    const { rerender } = render(wizard());
    toObjects(rerender);
    fireEvent.click(screen.getByTestId('object-Account'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));

    scanState = { ...scanState, loading: true };
    rerender(wizard());

    expect(screen.getByRole('status').textContent).toBe(en.autopilot.status.scanning);
    expect(screen.getByTestId('seed-wizard-next').getAttribute('aria-disabled')).toBe('true');
  });

  it('says why Next waits while the plan is built, as a status a screen reader reads out', () => {
    const { rerender } = render(wizard());
    toScanned(rerender);

    planState = { ...planState, loading: true };
    rerender(wizard());

    expect(screen.getByRole('status').textContent).toBe(en.autopilot.status.planning);
    expect(screen.getByTestId('seed-wizard-next').getAttribute('aria-disabled')).toBe('true');
  });

  it('should go back to step 1 from step 2 (store-backed navigation)', () => {
    const { rerender } = render(wizard());
    toObjects(rerender);

    fireEvent.click(screen.getByTestId('seed-wizard-back'));
    expect(screen.getByTestId('step1-connect')).toBeDefined();
  });
});
