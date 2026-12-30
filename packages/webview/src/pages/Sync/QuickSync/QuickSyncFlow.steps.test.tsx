import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../../../i18n';
import { QuickSyncFlow } from './QuickSyncFlow';
import type { QuickSyncFlowActions, QuickSyncFlowState } from './useQuickSyncFlow';

/**
 * How the flow moves between its screens and what it tells the page, its
 * state set by hand: the hook and the screens are tested on their own.
 */

let flowState: QuickSyncFlowState;
const goToOrgs = vi.fn();
const reset = vi.fn();

vi.mock('./useQuickSyncFlow', () => ({
  useQuickSyncFlow: (): QuickSyncFlowActions => ({
    state: flowState,
    setSourceOrg: vi.fn(),
    setTargetOrg: vi.fn(),
    addObject: vi.fn(),
    removeObject: vi.fn(),
    addParentObject: vi.fn(),
    goToOrgs,
    goToObjects: vi.fn(),
    goToPreview: vi.fn(),
    setMuteAutomation: vi.fn(),
    setCheckpointFirst: vi.fn(),
    execute: vi.fn(),
    reset,
    canGoToObjects: true,
    canGoToPreview: true,
  }),
}));

vi.mock('./QuickSyncOrgStep', () => ({
  QuickSyncOrgStep: () => <div data-testid="quick-sync-org-step" />,
}));
vi.mock('./QuickSyncObjectStep', () => ({
  QuickSyncObjectStep: ({ onBack }: { onBack: () => void }) => (
    <button type="button" data-testid="quick-sync-object-back" onClick={onBack}>
      Back
    </button>
  ),
}));
vi.mock('./QuickSyncPreviewStep', () => ({
  QuickSyncPreviewStep: () => <div data-testid="quick-sync-preview-step" />,
}));

const OBJECTS: QuickSyncFlowState = {
  step: 'objects',
  sourceOrgId: 'org-1',
  targetOrgId: 'org-2',
  selectedObjects: ['Account'],
  parentObjects: [],
  preview: null,
  previewLoading: false,
  result: null,
  isExecuting: false,
  leftRunning: false,
  runOperationId: null,
  underWay: undefined,
  error: null,
  errorCode: null,
  muteAutomation: false,
  checkpointFirst: false,
  stoppedCheckpoint: undefined,
  stoppedRun: undefined,
  cutRunId: null,
};

describe('QuickSyncFlow between its screens', () => {
  beforeEach(() => {
    flowState = { ...OBJECTS };
    goToOrgs.mockClear();
    reset.mockClear();
  });

  it('goes back from the objects to the orgs without starting over', () => {
    render(<QuickSyncFlow onBack={vi.fn()} />);

    fireEvent.click(screen.getByTestId('quick-sync-object-back'));

    expect(goToOrgs).toHaveBeenCalledTimes(1);
    expect(reset).not.toHaveBeenCalled();
  });

  it('tells the page the pair it copies between, and each pair picked after it', () => {
    const onPairChange = vi.fn();
    const { rerender } = render(<QuickSyncFlow onBack={vi.fn()} onPairChange={onPairChange} />);
    expect(onPairChange).toHaveBeenLastCalledWith('org-1', 'org-2');

    flowState = { ...OBJECTS, targetOrgId: 'org-3' };
    rerender(<QuickSyncFlow onBack={vi.fn()} onPairChange={onPairChange} />);
    expect(onPairChange).toHaveBeenLastCalledWith('org-1', 'org-3');

    // Told once per pair, however often the flow draws.
    rerender(<QuickSyncFlow onBack={vi.fn()} onPairChange={onPairChange} />);
    expect(onPairChange).toHaveBeenCalledTimes(2);
  });

  it('tells the page where its run is, prepared, sent, then over', () => {
    const onRunChange = vi.fn();
    const { rerender } = render(<QuickSyncFlow onBack={vi.fn()} onRunChange={onRunChange} />);
    expect(onRunChange).toHaveBeenLastCalledWith('none');

    // Prepared, not sent yet: no run in the extension.
    flowState = { ...OBJECTS, step: 'executing', isExecuting: true };
    rerender(<QuickSyncFlow onBack={vi.fn()} onRunChange={onRunChange} />);
    expect(onRunChange).toHaveBeenLastCalledWith('preparing');

    flowState = { ...OBJECTS, step: 'executing', isExecuting: true, runOperationId: 'op-1' };
    rerender(<QuickSyncFlow onBack={vi.fn()} onRunChange={onRunChange} />);
    // By the request the run was sent by, whose answer the page hears itself.
    expect(onRunChange).toHaveBeenLastCalledWith('sent', 'op-1');

    flowState = { ...OBJECTS, step: 'results' };
    rerender(<QuickSyncFlow onBack={vi.fn()} onRunChange={onRunChange} />);
    expect(onRunChange).toHaveBeenLastCalledWith('none');
    expect(onRunChange).toHaveBeenCalledTimes(4);
  });

  it('tells the page its run is not to come when it goes while preparing, and nothing of one it sent', () => {
    // A flow that broke before it sent its run left the page holding every
    // saved configuration's Run for it, until the panel was reloaded.
    const onRunChange = vi.fn();
    flowState = { ...OBJECTS, step: 'executing', isExecuting: true };
    const preparing = render(<QuickSyncFlow onBack={vi.fn()} onRunChange={onRunChange} />);
    expect(onRunChange).toHaveBeenLastCalledWith('preparing');
    preparing.unmount();
    expect(onRunChange).toHaveBeenLastCalledWith('none');

    flowState = { ...OBJECTS, step: 'executing', isExecuting: true, runOperationId: 'op-1' };
    const sent = render(<QuickSyncFlow onBack={vi.fn()} onRunChange={onRunChange} />);
    sent.unmount();
    expect(onRunChange).toHaveBeenLastCalledWith('sent', 'op-1');
  });

  it('draws the arrow of its back link and the chevrons between its steps', () => {
    render(<QuickSyncFlow onBack={vi.fn()} />);

    const back = screen.getByTestId('quick-sync-back-to-wizard');
    expect(back.querySelector('svg[data-testid="icon-arrow-left"]')).not.toBeNull();
    expect(
      screen
        .getByTestId('quick-sync-step-indicator')
        .querySelectorAll('svg[data-testid="icon-chevron-right"]'),
    ).toHaveLength(2);
    expect(back.textContent).toBe('Back to full wizard');
  });
});
