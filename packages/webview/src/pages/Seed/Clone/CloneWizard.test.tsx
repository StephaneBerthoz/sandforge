import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import '../../../i18n';
import en from '../../../i18n/locales/en.json';
import { OrgSafetyTier } from '@sandforge/shared';
import type { CloneExecutionResult, ClonePreviewResult, SalesforceOrg } from '@sandforge/shared';
import { useOrgStore } from '../../../stores/useOrgStore';
import { useAppStore } from '../../../stores/useAppStore';
import { keyboardOn, pressFromTheKeyboard } from '../../../test/keyboardFocus';
import { CloneWizard } from './CloneWizard';

/* ------------------------------------------------------------------ */
/* Mocks                                                               */
/* ------------------------------------------------------------------ */

const mockDescribeMutate = vi.fn();
const mockDescribeReset = vi.fn();
const mockPreviewMutate = vi.fn();
const mockPreviewReset = vi.fn();
const mockExecuteMutate = vi.fn();
const mockExecuteReset = vi.fn();

/** What `seed:clone:describe-source` answers with, once a source is picked. */
let describedObjects: { objects: Array<{ apiName: string; label: string }> } | null = null;
/** Whether that answer is awaited, and why it failed. */
let listingObjects = false;
let listingFailure: string | null = null;
/** What `seed:clone:preview` answers with, or how it fails: set by a test, dropped by a reset. */
let previewAnswer: ClonePreviewResult | null = null;
let previewFailure: string | null = null;
/** What `seed:clone:execute` answers with: set by a test, dropped by a reset. */
let executeAnswer: CloneExecutionResult | null = null;

/** `execution:abort`, which the running step's Stop sends. */
const mockAbortMutate = vi.fn();

/* What the wizard posts outside its mutations: the org picked as its target. */
const mockPostMessage = vi.fn();
const vscodeApi = {
  postMessage: mockPostMessage,
  getState: () => undefined,
  setState: () => undefined,
};
vi.mock('../../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => vscodeApi,
  getVscodeApi: () => vscodeApi,
}));

/** The messages the wizard posted, unwrapped from their envelope. */
function posted(type: string): Array<{ type: string; payload: Record<string, unknown> }> {
  return mockPostMessage.mock.calls
    .map(
      ([envelope]) =>
        (envelope as { payload: { type: string; payload: Record<string, unknown> } }).payload,
    )
    .filter((message) => message.type === type);
}

vi.mock('../../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string) => {
    if (type === 'execution:abort') {
      return { mutate: mockAbortMutate, data: null, loading: false, error: null, reset: vi.fn() };
    }
    if (type === 'seed:clone:describe-source') {
      return {
        mutate: mockDescribeMutate,
        data: describedObjects,
        loading: listingObjects,
        error: listingFailure,
        reset: mockDescribeReset,
      };
    }
    if (type === 'seed:clone:preview') {
      return {
        mutate: mockPreviewMutate,
        data: previewAnswer,
        loading: false,
        error: previewFailure,
        reset: () => {
          mockPreviewReset();
          previewAnswer = null;
          previewFailure = null;
        },
        requestId: 'wv-preview',
      };
    }
    if (type === 'seed:clone:execute') {
      return {
        mutate: mockExecuteMutate,
        data: executeAnswer,
        loading: false,
        error: null,
        reset: () => {
          mockExecuteReset();
          executeAnswer = null;
        },
        requestId: 'wv-clone-run',
      };
    }
    return { mutate: vi.fn(), data: null, loading: false, error: null, reset: vi.fn() };
  },
}));

const mockOrgs: SalesforceOrg[] = [
  {
    id: 'org-1',
    alias: 'dev1',
    username: 'user@dev1.com',
    instanceUrl: 'https://dev1.salesforce.com',
    orgId: '00D000000000001',
    orgType: 'Sandbox',
    authMethod: 'oauth_web',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#0070d2', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '59.0', edition: 'Developer Edition' },
    status: 'connected',
    lastConnected: '2024-01-01T00:00:00Z',
    tags: [],
  },
  {
    id: 'org-2',
    alias: 'dev2',
    username: 'user@dev2.com',
    instanceUrl: 'https://dev2.salesforce.com',
    orgId: '00D000000000002',
    orgType: 'Sandbox',
    authMethod: 'oauth_web',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#0070d2', icon: 'cloud', position: 1 },
    metadata: { apiVersion: '59.0', edition: 'Developer Edition' },
    status: 'connected',
    lastConnected: '2024-01-01T00:00:00Z',
    tags: [],
  },
];

describe('CloneWizard', () => {
  beforeEach(() => {
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' });
    describedObjects = null;
    listingObjects = false;
    listingFailure = null;
    previewAnswer = null;
    previewFailure = null;
    executeAnswer = null;
    mockDescribeMutate.mockClear();
    mockDescribeReset.mockClear();
    mockPreviewMutate.mockClear();
    mockPreviewReset.mockClear();
    mockExecuteMutate.mockClear();
    mockExecuteReset.mockClear();
    mockPostMessage.mockClear();
  });

  it('should render the clone wizard container', () => {
    render(<CloneWizard onBack={vi.fn()} />);

    expect(screen.getByTestId('clone-wizard-container')).toBeDefined();
    expect(screen.getByTestId('clone-wizard')).toBeDefined();
  });

  it('should render 4-step wizard with step indicators', () => {
    render(<CloneWizard onBack={vi.fn()} />);

    expect(screen.getByTestId('clone-step-indicator')).toBeDefined();
    expect(screen.getByTestId('clone-step-indicator').children.length).toBe(4);
  });

  it('should start on step 1 -- source org picker', () => {
    render(<CloneWizard onBack={vi.fn()} />);

    expect(screen.getByTestId('clone-source-picker')).toBeDefined();
  });

  it('should show source org select excluding target org', () => {
    render(<CloneWizard onBack={vi.fn()} />);

    const select = screen.getByTestId('clone-source-select') as HTMLSelectElement;
    const options = Array.from(select.querySelectorAll('option'));
    const optionValues = options.map((o) => o.value).filter((v) => v !== '');

    // org-1 is the selected/target org, should be excluded
    expect(optionValues).not.toContain('org-1');
    expect(optionValues).toContain('org-2');
  });

  it('should disable next button when no source org is selected', () => {
    render(<CloneWizard onBack={vi.fn()} />);

    const nextBtn = screen.getByTestId('clone-wizard-next');
    expect(nextBtn.getAttribute('aria-disabled')).toBe('true');
  });

  it('should render wizard with correct test ID prefix', () => {
    render(<CloneWizard onBack={vi.fn()} />);

    expect(screen.getByTestId('clone-wizard-back')).toBeDefined();
    expect(screen.getByTestId('clone-wizard-next')).toBeDefined();
  });

  it('says the objects of the source are being read, while Next waits for them', () => {
    const view = render(<CloneWizard onBack={vi.fn()} />);
    expect(screen.queryByTestId('clone-objects-reading')).toBeNull();

    fireEvent.change(screen.getByTestId('clone-source-select'), { target: { value: 'org-2' } });
    listingObjects = true;
    view.rerender(<CloneWizard onBack={vi.fn()} />);

    expect(screen.getByTestId('clone-objects-reading').textContent).toBe(
      'Reading the objects of dev2…',
    );
    expect(screen.getByTestId('clone-wizard-next').getAttribute('aria-disabled')).toBe('true');
  });

  it('says once why the objects of the source could not be read, and reads them again on Retry', () => {
    const view = render(<CloneWizard onBack={vi.fn()} />);
    fireEvent.change(screen.getByTestId('clone-source-select'), { target: { value: 'org-2' } });
    listingFailure = 'ECONNRESET: the connection was closed';
    view.rerender(<CloneWizard onBack={vi.fn()} />);

    expect(screen.getByTestId('clone-objects-error').textContent).toContain('ECONNRESET');
    expect(screen.queryByTestId('clone-error')).toBeNull();

    mockDescribeMutate.mockClear();
    mockDescribeReset.mockImplementationOnce(() => {
      listingFailure = null;
    });
    fireEvent.click(screen.getByTestId('clone-objects-retry'));
    expect(mockDescribeMutate).toHaveBeenCalledWith({
      sourceOrgId: 'org-2',
      targetOrgId: 'org-1',
    });
    view.rerender(<CloneWizard onBack={vi.fn()} />);
    expect(screen.queryByTestId('clone-error')).toBeNull();
    expect(screen.queryByTestId('clone-objects-error')).toBeNull();
  });

  describe('the preview, which goes from one org to the other', () => {
    /** Pick org-2 as the source, and Account on the objects step. */
    function pickSourceAndAccount(): void {
      describedObjects = { objects: [{ apiName: 'Account', label: 'Account' }] };
      fireEvent.change(screen.getByTestId('clone-source-select'), { target: { value: 'org-2' } });
      fireEvent.click(screen.getByTestId('clone-wizard-next'));
      fireEvent.click(screen.getByTestId('clone-obj-check-Account'));
    }

    it('picks the target on the first step, which waits for it, and the target picked is the org selected everywhere', () => {
      // The step said to select the target and showed it read-only: with
      // none selected, it sent the user to the Organizations page.
      useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: null });
      render(<CloneWizard onBack={vi.fn()} />);
      describedObjects = { objects: [{ apiName: 'Account', label: 'Account' }] };
      fireEvent.change(screen.getByTestId('clone-source-select'), { target: { value: 'org-2' } });

      const next = screen.getByTestId('clone-wizard-next');
      expect(next.getAttribute('aria-disabled')).toBe('true');
      fireEvent.change(screen.getByTestId('clone-target-select'), { target: { value: 'org-1' } });

      expect(useOrgStore.getState().selectedOrgId).toBe('org-1');
      expect(posted('org:select').map((message) => message.payload)).toEqual([{ orgId: 'org-1' }]);
      // The empty line of the picker: no target, and nothing more sent.
      fireEvent.change(screen.getByTestId('clone-target-select'), { target: { value: '' } });
      expect(useOrgStore.getState().selectedOrgId).toBeNull();
      expect(posted('org:select')).toHaveLength(1);
      fireEvent.change(screen.getByTestId('clone-target-select'), { target: { value: 'org-1' } });
      expect(screen.getByTestId('clone-wizard-next').getAttribute('aria-disabled')).toBeNull();
      fireEvent.click(screen.getByTestId('clone-wizard-next'));
      fireEvent.click(screen.getByTestId('clone-obj-check-Account'));
      fireEvent.click(screen.getByTestId('clone-wizard-next'));
      expect(mockPreviewMutate).toHaveBeenCalledWith({
        sourceOrgId: 'org-2',
        targetOrgId: 'org-1',
        objects: [{ objectApiName: 'Account' }],
      });
    });

    it('is not sent once its target is gone, and the objects step says why', () => {
      // With no org selected the preview went out with an empty target, and
      // the wizard showed the bridge's refusal as it was written:
      // "Invalid payload — targetOrgId: …".
      render(<CloneWizard onBack={vi.fn()} />);
      pickSourceAndAccount();
      act(() => {
        useOrgStore.setState({ selectedOrgId: null });
      });

      const next = screen.getByTestId('clone-wizard-next');
      expect(next.getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(next);
      expect(mockPreviewMutate).not.toHaveBeenCalled();
      expect(screen.getByTestId('clone-needs-both-orgs').textContent).toBe(
        en.seed.clone.wizard.needsBothOrgs,
      );
    });

    it('is sent once both orgs are there, with nothing said of a missing one', () => {
      render(<CloneWizard onBack={vi.fn()} />);
      pickSourceAndAccount();

      expect(screen.queryByTestId('clone-needs-both-orgs')).toBeNull();
      fireEvent.click(screen.getByTestId('clone-wizard-next'));
      expect(mockPreviewMutate).toHaveBeenCalledWith({
        sourceOrgId: 'org-2',
        targetOrgId: 'org-1',
        objects: [{ objectApiName: 'Account' }],
      });
    });

    it('shows the preview being prepared on its step, in words a screen reader reads out', () => {
      // Next left the wizard on the objects until the answer came: nothing
      // said a preview was on its way, and Next stayed on to send another.
      const view = render(<CloneWizard onBack={vi.fn()} />);
      pickSourceAndAccount();

      fireEvent.click(screen.getByTestId('clone-wizard-next'));

      const loading = screen.getByTestId('clone-preview-loading');
      expect(within(loading).getByRole('status').textContent).toBe(en.seed.clone.preview.loading);
      expect(screen.getByTestId('clone-wizard-next').getAttribute('aria-disabled')).toBe('true');
      expect(screen.getByTestId('clone-wizard-back').getAttribute('aria-disabled')).toBeNull();

      previewAnswer = {
        objects: [
          { objectApiName: 'Account', recordCount: 3, sampleRecords: [], relationships: [] },
        ],
        insertOrder: ['Account'],
      };
      view.rerender(<CloneWizard onBack={vi.fn()} />);

      expect(screen.queryByTestId('clone-preview-loading')).toBeNull();
      expect(screen.getByTestId('clone-preview-panel')).toBeDefined();
    });

    it('takes the keyboard off Next to the preview step, where Next would run the clone once the preview came', () => {
      // Left on Next, a second Enter ran the clone as soon as the preview came,
      // before anyone had read it.
      const view = render(<CloneWizard onBack={vi.fn()} />);
      pickSourceAndAccount();
      const next = screen.getByTestId('clone-wizard-next');
      next.focus();

      fireEvent.click(next);

      const previewStep = screen.getByRole('group', { name: en.seed.clone.wizard.stepPreview });
      expect(document.activeElement).toBe(previewStep);
      previewAnswer = {
        objects: [
          { objectApiName: 'Account', recordCount: 3, sampleRecords: [], relationships: [] },
        ],
        insertOrder: ['Account'],
      };
      view.rerender(<CloneWizard onBack={vi.fn()} />);
      expect(screen.getByTestId('clone-preview-panel')).toBeDefined();
      expect(document.activeElement).toBe(previewStep);
      expect(mockExecuteMutate).not.toHaveBeenCalled();
    });

    it('sets the preview being prepared aside on Back, and stays on the objects', () => {
      // Its answer would have brought the wizard back to a preview of what
      // was picked before.
      render(<CloneWizard onBack={vi.fn()} />);
      pickSourceAndAccount();
      fireEvent.click(screen.getByTestId('clone-wizard-next'));
      mockPreviewReset.mockClear();

      fireEvent.click(screen.getByTestId('clone-wizard-back'));

      expect(mockPreviewReset).toHaveBeenCalled();
      expect(screen.queryByTestId('clone-preview-loading')).toBeNull();
      expect(screen.getByTestId('clone-obj-check-Account')).toHaveProperty('checked', true);
      expect(screen.getByTestId('clone-wizard-next').getAttribute('aria-disabled')).toBeNull();
    });

    it('dismisses only the banner of a failed preview: the objects stay picked', () => {
      // Dismissing the banner reset the wizard to its first step, the source
      // and the objects picked gone with it.
      const view = render(<CloneWizard onBack={vi.fn()} />);
      pickSourceAndAccount();
      fireEvent.click(screen.getByTestId('clone-wizard-next'));
      previewFailure =
        'Invoice__c could not be described in the target org: NOT_FOUND: The requested resource does not exist';
      view.rerender(<CloneWizard onBack={vi.fn()} />);
      const banner = screen.getByTestId('clone-error');

      fireEvent.click(within(banner).getByRole('button', { name: en.common.dismiss }));

      expect(screen.queryByTestId('clone-error')).toBeNull();
      expect(screen.getByTestId('clone-obj-check-Account')).toHaveProperty('checked', true);
      expect(screen.getByTestId('clone-wizard-next').getAttribute('aria-disabled')).toBeNull();
    });

    it('copies, under the refusal of an object the target does not show, what its admin has to do, and goes with the refusal', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal('navigator', { clipboard: { writeText } });
      render(<CloneWizard onBack={vi.fn()} />);
      pickSourceAndAccount();
      fireEvent.click(screen.getByTestId('clone-wizard-next'));
      expect(screen.queryByTestId('clone-admin-copy')).toBeNull();
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: 'host-error',
              type: 'seed:clone:error',
              timestamp: Date.now(),
              correlationId: 'wv-preview',
              payload: {
                message: 'Invoice__c is not in the target org, or …',
                code: 'OBJECT_NOT_IN_TARGET',
                retryable: false,
                objectApiName: 'Invoice__c',
                org: 'dev1',
              },
            },
          }),
        );
      });

      const copy = screen.getByTestId('clone-admin-copy');
      expect(copy.textContent).toBe("Copy for the target's admin");
      await act(async () => {
        fireEvent.click(copy);
      });
      expect(writeText).toHaveBeenCalledWith(
        expect.stringContaining('- Deploy Invoice__c to dev1 if it is not there'),
      );
      expect(screen.getByTestId('clone-admin-copy-copied').textContent).toBe('Copied');

      fireEvent.click(
        within(screen.getByTestId('clone-error')).getByRole('button', { name: en.common.dismiss }),
      );
      expect(screen.queryByTestId('clone-admin-copy')).toBeNull();
      vi.unstubAllGlobals();
    });
  });

  describe('the run, which goes by its preview', () => {
    /** Accounts of org-2, previewed for org-1. */
    const PREVIEW: ClonePreviewResult = {
      objects: [{ objectApiName: 'Account', recordCount: 3, sampleRecords: [], relationships: [] }],
      insertOrder: ['Account'],
    };

    /** What the clone of those accounts answers. */
    const RESULT: CloneExecutionResult = {
      status: 'success',
      objectResults: [
        {
          objectApiName: 'Account',
          sourceCount: 3,
          insertedCount: 3,
          failedCount: 0,
          idMappings: [],
          errors: [],
        },
      ],
      totalSourceRecords: 3,
      totalInserted: 3,
      totalFailed: 0,
      durationMs: 1200,
    };

    /** Pick org-2 and its accounts, ask for the preview, and show its answer. */
    function previewShown(): ReturnType<typeof render> {
      const view = render(<CloneWizard onBack={vi.fn()} />);
      describedObjects = { objects: [{ apiName: 'Account', label: 'Account' }] };
      fireEvent.change(screen.getByTestId('clone-source-select'), { target: { value: 'org-2' } });
      fireEvent.click(screen.getByTestId('clone-wizard-next'));
      fireEvent.click(screen.getByTestId('clone-obj-check-Account'));
      fireEvent.click(screen.getByTestId('clone-wizard-next'));
      previewAnswer = PREVIEW;
      view.rerender(<CloneWizard onBack={vi.fn()} />);
      expect(screen.getByTestId('clone-preview-panel')).toBeDefined();
      return view;
    }

    /** Deliver the `operation:failed` the extension posts for the run. */
    function runFailed(runId?: string): void {
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: 'host-failed',
              type: 'operation:failed',
              timestamp: Date.now(),
              payload: {
                operationId: 'wv-clone-run',
                error: 'STORAGE_LIMIT_EXCEEDED: storage limit exceeded',
                retryable: false,
                code: 'CLONE_FAILED',
                ...(runId !== undefined ? { runId } : {}),
              },
            },
          }),
        );
      });
    }

    it('goes to the orgs its preview was made for, naming that preview', () => {
      previewShown();

      fireEvent.click(screen.getByTestId('clone-preview-execute'));

      expect(mockExecuteMutate).toHaveBeenCalledWith({
        sourceOrgId: 'org-2',
        targetOrgId: 'org-1',
        objects: [{ objectApiName: 'Account' }],
        previewId: 'wv-preview',
      });
    });

    it('is not sent to an org selected after the preview: the preview is dropped, the banner says why, and Next previews again', () => {
      // The target is the org selected in SandForge: selected after the
      // preview, another org took the run the preview was made for.
      previewShown();

      act(() => {
        useOrgStore.setState({ selectedOrgId: 'org-3' });
      });

      expect(screen.queryByTestId('clone-preview-execute')).toBeNull();
      expect(screen.getByTestId('clone-error').textContent).toContain(
        en.seed.clone.wizard.targetChanged,
      );
      expect(screen.getByTestId('clone-obj-check-Account')).toHaveProperty('checked', true);
      expect(mockExecuteMutate).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('clone-wizard-next'));
      expect(mockPreviewMutate).toHaveBeenLastCalledWith({
        sourceOrgId: 'org-2',
        targetOrgId: 'org-3',
        objects: [{ objectApiName: 'Account' }],
      });
    });

    it('sets the preview aside, saying why, once another target is picked on the first step', () => {
      const uat: SalesforceOrg = { ...mockOrgs[1], id: 'org-3', alias: 'uat' };
      useOrgStore.setState({ orgs: [...mockOrgs, uat] });
      previewShown();
      fireEvent.click(screen.getByTestId('clone-preview-back'));
      fireEvent.click(screen.getByTestId('clone-wizard-back'));

      const target = screen.getByTestId('clone-target-select') as HTMLSelectElement;
      const offered = Array.from(target.options)
        .map((option) => option.value)
        .filter((value) => value !== '');
      // The source is not offered as the target.
      expect(offered).toEqual(['org-1', 'org-3']);
      fireEvent.change(target, { target: { value: 'org-3' } });

      expect(screen.getByTestId('clone-error').textContent).toContain(
        en.seed.clone.wizard.targetChanged,
      );
      fireEvent.click(screen.getByTestId('clone-wizard-next'));
      expect(screen.queryByTestId('clone-preview-execute')).toBeNull();
      expect(screen.getByTestId('clone-obj-check-Account')).toHaveProperty('checked', true);
      fireEvent.click(screen.getByTestId('clone-wizard-next'));
      expect(mockPreviewMutate).toHaveBeenLastCalledWith({
        sourceOrgId: 'org-2',
        targetOrgId: 'org-3',
        objects: [{ objectApiName: 'Account' }],
      });
      expect(mockExecuteMutate).not.toHaveBeenCalled();
    });

    it('has one footer under its preview, whose Execute Clone runs the clone: no Next beside it runs it too', () => {
      // The wizard's Back and Next sat under the preview's Back and Execute
      // Clone, and Next ran the clone as Execute Clone did.
      previewShown();

      expect(screen.queryByTestId('clone-wizard-next')).toBeNull();
      expect(screen.queryByTestId('clone-wizard-back')).toBeNull();
      expect(screen.getAllByRole('button', { name: en.common.back })).toHaveLength(1);
      expect(screen.getByTestId('clone-preview-back')).toBeDefined();

      fireEvent.click(screen.getByTestId('clone-preview-execute'));

      expect(mockExecuteMutate).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('clone-executing')).toBeDefined();
    });

    it('goes back to the objects from its preview’s Back, running nothing', () => {
      previewShown();

      fireEvent.click(screen.getByTestId('clone-preview-back'));

      expect(screen.getByTestId('clone-obj-check-Account')).toHaveProperty('checked', true);
      expect(mockExecuteMutate).not.toHaveBeenCalled();
    });

    it('keeps the keyboard on what says the clone runs, then on how it ended', () => {
      // Execute goes with the preview, and the focus it held fell to the page.
      const view = previewShown();
      pressFromTheKeyboard(screen.getByTestId('clone-preview-execute'));
      expect(keyboardOn()).toBe('clone-running');
      expect(
        screen
          .getByRole('group', { name: en.seed.clone.wizard.stepExecute })
          .contains(document.activeElement),
      ).toBe(true);

      executeAnswer = RESULT;
      view.rerender(<CloneWizard onBack={vi.fn()} />);
      expect(keyboardOn()).toBe('clone-result-sentence');
    });

    it('leaves the keyboard on the Stop of a running clone once pressed, then hands it to how it ended', () => {
      const stopped = previewShown();
      pressFromTheKeyboard(screen.getByTestId('clone-preview-execute'));
      pressFromTheKeyboard(screen.getByTestId('clone-stop'));
      expect(keyboardOn()).toBe('clone-stop');
      executeAnswer = { ...RESULT, status: 'partial', cancelled: true };
      stopped.rerender(<CloneWizard onBack={vi.fn()} />);
      expect(keyboardOn()).toBe('clone-result-sentence');
    });

    it('hands the keyboard to why a clone was refused', () => {
      previewShown();
      pressFromTheKeyboard(screen.getByTestId('clone-preview-execute'));
      runFailed();
      expect(keyboardOn()).toBe('clone-error');
    });

    it('stops a running clone by the id of its request, and says the page may not be left meanwhile', () => {
      // The running step drew bars and nothing to stop them with.
      mockAbortMutate.mockClear();
      const onRunningChange = vi.fn();
      const view = previewShown();
      view.rerender(<CloneWizard onBack={vi.fn()} onRunningChange={onRunningChange} />);
      fireEvent.click(screen.getByTestId('clone-preview-execute'));

      expect(onRunningChange).toHaveBeenLastCalledWith(true);
      fireEvent.click(screen.getByTestId('clone-stop'));

      expect(mockAbortMutate).toHaveBeenCalledWith({ operationId: 'wv-clone-run' });
      expect(screen.getByTestId('clone-stopping').textContent).toBe(en.common.runStopping);
    });

    it('stays on a run while it runs: neither Back nor the steps leave it', () => {
      previewShown();
      fireEvent.click(screen.getByTestId('clone-preview-execute'));

      expect(screen.getByTestId('clone-wizard-back').getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(screen.getByTestId('clone-wizard-back'));
      fireEvent.click(screen.getByTestId('clone-step-preview'));
      fireEvent.click(screen.getByTestId('clone-step-objects'));

      expect(screen.getByTestId('clone-executing')).toBeDefined();
      expect(mockExecuteMutate).toHaveBeenCalledTimes(1);
      expect(mockPreviewMutate).toHaveBeenCalledTimes(1);
    });

    it('shows the steps it has passed as not clickable while the clone runs, and as clickable once it ends', () => {
      // Clicks on them were ignored while it ran, and they kept the hover and
      // the pointer of a step the wizard goes back to.
      const view = previewShown();
      fireEvent.click(screen.getByTestId('clone-preview-execute'));

      for (const step of ['source', 'objects', 'preview']) {
        const passed = screen.getByTestId(`clone-step-${step}`);
        expect(passed).toHaveProperty('disabled', true);
        expect(passed.className).not.toContain('cursor-pointer');
        expect(passed.className).not.toContain('hover:');
      }

      executeAnswer = RESULT;
      view.rerender(<CloneWizard onBack={vi.fn()} />);

      const preview = screen.getByTestId('clone-step-preview');
      expect(preview).toHaveProperty('disabled', false);
      expect(preview.className).toContain('cursor-pointer');
    });

    it('shows a finished run again on Next from its preview, without running it twice', () => {
      const view = previewShown();
      fireEvent.click(screen.getByTestId('clone-preview-execute'));
      executeAnswer = RESULT;
      view.rerender(<CloneWizard onBack={vi.fn()} />);
      expect(screen.getByTestId('clone-results-panel')).toBeDefined();

      fireEvent.click(screen.getByTestId('clone-step-preview'));
      expect(screen.getByTestId('clone-preview-panel')).toBeDefined();
      // Back on the preview of a run that ended, the one footer is the
      // wizard's, whose Next shows that run: nothing there clones again.
      expect(screen.queryByTestId('clone-preview-execute')).toBeNull();
      expect(screen.getAllByRole('button', { name: en.common.back })).toHaveLength(1);
      fireEvent.click(screen.getByTestId('clone-wizard-next'));

      expect(screen.getByTestId('clone-results-panel')).toBeDefined();
      expect(mockExecuteMutate).toHaveBeenCalledTimes(1);
    });

    it('offers on its results a checkpoint of the org it wrote to, another selected since', () => {
      useAppStore.setState({ currentRoute: 'seed', navigationIntent: null });
      const view = previewShown();
      fireEvent.click(screen.getByTestId('clone-preview-execute'));
      executeAnswer = RESULT;
      view.rerender(<CloneWizard onBack={vi.fn()} />);
      act(() => useOrgStore.setState({ selectedOrgId: 'org-2' }));

      expect(screen.getByTestId('clone-checkpoint-now').textContent).toContain(
        'keep dev1 as it is now',
      );
      fireEvent.click(screen.getByTestId('clone-checkpoint-now-action'));
      expect(useAppStore.getState().navigationIntent).toEqual({
        route: 'checkpoint',
        takeCheckpoint: true,
        targetOrgId: 'org-1',
      });
    });

    it('asks what a run an error ended had created by then, for its deletion, and nothing of one that wrote nothing', () => {
      previewShown();
      fireEvent.click(screen.getByTestId('clone-preview-execute'));
      runFailed();
      expect(posted('seed:removal:info')).toEqual([]);

      fireEvent.click(screen.getByTestId('clone-preview-execute'));
      runFailed('wv-clone-run');
      expect(posted('seed:removal:info').map(({ payload }) => payload)).toEqual([
        { runId: 'wv-clone-run' },
      ]);
    });

    it('dismisses only the banner of a failed run: its preview stays, to run again', () => {
      previewShown();
      fireEvent.click(screen.getByTestId('clone-preview-execute'));
      runFailed();
      const banner = screen.getByTestId('clone-error');
      expect(banner.textContent).toContain(en.seed.clone.error.CLONE_FAILED);

      fireEvent.click(within(banner).getByRole('button', { name: en.common.dismiss }));

      expect(screen.queryByTestId('clone-error')).toBeNull();
      expect(screen.getByTestId('clone-preview-panel')).toBeDefined();
      fireEvent.click(screen.getByTestId('clone-preview-execute'));
      expect(mockExecuteMutate).toHaveBeenCalledTimes(2);
    });
  });
});
