import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../../i18n';
import { ConflictResolutionPanel } from './ConflictResolutionPanel';
import { useConflictStore } from '../../stores/useConflictStore';
import type { UIConflict } from '@sandforge/shared';

const mockPostMessage = vi.fn();

vi.mock('../../hooks/useVSCodeApi', () => ({
  getVscodeApi: () => ({
    postMessage: mockPostMessage,
    getState: () => undefined,
    setState: () => undefined,
  }),
  useVSCodeApi: () => ({
    postMessage: mockPostMessage,
    getState: () => undefined,
    setState: () => undefined,
  }),
}));

/** Create a mock UIConflict. */
function makeMockConflict(opts?: Partial<UIConflict>): UIConflict {
  return {
    id: 'Account:001:1',
    objectApiName: 'Account',
    recordId: '001',
    conflictType: 'edit/edit',
    sourceValues: { Name: 'Source Corp', Industry: 'Tech' },
    targetValues: { Name: 'Target Corp', Industry: 'Finance' },
    conflictFields: ['Name', 'Industry'],
    timestamp: '2026-03-27T00:00:00Z',
    resolved: false,
    ...opts,
  };
}

describe('ConflictResolutionPanel', () => {
  beforeEach(() => {
    useConflictStore.setState({
      conflicts: [makeMockConflict()],
      selectedConflictId: null,
      filterObject: null,
      filterType: null,
    });
    mockPostMessage.mockClear();
  });

  it('should render per-field resolution controls', () => {
    render(<ConflictResolutionPanel conflict={makeMockConflict()} />);

    expect(screen.getByTestId('conflict-resolution-panel')).toBeDefined();
    expect(screen.getByTestId('field-resolutions')).toBeDefined();
    expect(screen.getByTestId('field-resolution-Name')).toBeDefined();
    expect(screen.getByTestId('field-resolution-Industry')).toBeDefined();
  });

  it('should update local state when selecting source for a field', () => {
    render(<ConflictResolutionPanel conflict={makeMockConflict()} />);

    const pickSource = screen.getByTestId('pick-source-Name');
    fireEvent.click(pickSource);

    // The button should now have the selected styling (border-status-info)
    expect(pickSource.className).toContain('border-status-info');
  });

  it('should update local state when selecting target for a field', () => {
    render(<ConflictResolutionPanel conflict={makeMockConflict()} />);

    const pickTarget = screen.getByTestId('pick-target-Industry');
    fireEvent.click(pickTarget);

    expect(pickTarget.className).toContain('border-status-success');
  });

  it('should disable Apply button until all fields have a resolution', () => {
    render(<ConflictResolutionPanel conflict={makeMockConflict()} />);

    const applyBtn = screen.getByTestId('apply-resolution-btn');
    expect(applyBtn).toHaveProperty('disabled', true);

    // Resolve one field
    fireEvent.click(screen.getByTestId('pick-source-Name'));
    expect(applyBtn).toHaveProperty('disabled', true);

    // Resolve second field
    fireEvent.click(screen.getByTestId('pick-target-Industry'));
    expect(applyBtn).toHaveProperty('disabled', false);
  });

  it('should send resolve message when Apply is clicked with all fields resolved', () => {
    render(<ConflictResolutionPanel conflict={makeMockConflict()} />);

    fireEvent.click(screen.getByTestId('pick-source-Name'));
    fireEvent.click(screen.getByTestId('pick-target-Industry'));

    const applyBtn = screen.getByTestId('apply-resolution-btn');
    fireEvent.click(applyBtn);

    expect(mockPostMessage).toHaveBeenCalledTimes(1);
    // The store posts through the broker envelope: unwrap it to assert on
    // the actual bridge message.
    const envelope = mockPostMessage.mock.calls[0][0] as {
      payload: { type: string; payload: Record<string, unknown> };
    };
    expect(envelope.payload.type).toBe('realtime:resolve-conflict');
    expect(envelope.payload.payload.conflictId).toBe('Account:001:1');
  });

  // Both asked to type CONFIRM, in English in every language, for a choice
  // the button can say in words: which side wins, and in how many conflicts.
  it.each([
    ['bulk-source-btn', 'Apply source to all', 'Apply the source to 3 conflicts', 'source_wins'],
    ['bulk-target-btn', 'Apply target to all', 'Apply the target to 3 conflicts', 'target_wins'],
  ])(
    '%s asks a question with no field to type, its button saying the side and the count',
    (button, title, confirm, resolution) => {
      useConflictStore.setState({
        conflicts: [
          makeMockConflict(),
          makeMockConflict({ id: 'Account:002:1', recordId: '002' }),
          makeMockConflict({ id: 'Account:003:1', recordId: '003' }),
          makeMockConflict({ id: 'Account:004:1', recordId: '004', resolved: true }),
        ],
      });
      render(<ConflictResolutionPanel conflict={makeMockConflict()} />);
      fireEvent.click(screen.getByTestId(button));

      expect(screen.getByTestId('danger-title').textContent).toBe(title);
      expect(screen.queryByTestId('danger-input')).toBeNull();
      expect(screen.queryByText(/CONFIRM/)).toBeNull();
      const armed = screen.getByTestId('danger-confirm-btn');
      expect(armed.textContent).toBe(confirm);
      expect(armed.hasAttribute('disabled')).toBe(false);

      fireEvent.click(armed);
      // The store posts through the broker envelope: unwrap it.
      const sent = mockPostMessage.mock.calls
        .map(
          ([envelope]) =>
            (envelope as { payload: { type: string; payload: { resolution: string } } }).payload,
        )
        .filter((message) => message.type === 'realtime:resolve-conflict');
      expect(sent.map((message) => message.payload.resolution)).toEqual([
        resolution,
        resolution,
        resolution,
      ]);
      expect(screen.queryByTestId('danger-title')).toBeNull();
    },
  );

  it('names the one conflict it resolves in the singular', () => {
    render(<ConflictResolutionPanel conflict={makeMockConflict()} />);
    fireEvent.click(screen.getByTestId('bulk-target-btn'));
    expect(screen.getByTestId('danger-confirm-btn').textContent).toBe(
      'Apply the target to 1 conflict',
    );
  });

  it('should show read-only summary for resolved conflicts', () => {
    const resolved = makeMockConflict({
      resolved: true,
      resolution: 'manual',
      fieldResolutions: {
        Name: { value: 'Custom Name', source: 'manual' },
        Industry: { value: 'Tech', source: 'source' },
      },
    });

    render(<ConflictResolutionPanel conflict={resolved} />);

    expect(screen.getByTestId('resolved-summary')).toBeDefined();
    // Should not show field resolution controls
    expect(screen.queryByTestId('field-resolutions')).toBeNull();
  });

  it('should allow manual edit for a field', () => {
    render(<ConflictResolutionPanel conflict={makeMockConflict()} />);

    // Click manual edit for Name
    fireEvent.click(screen.getByTestId('pick-manual-Name'));

    // Should show input, named: a bare text box reads as "edit, blank"
    const input = screen.getByTestId('manual-input-Name');
    expect(screen.getByRole('textbox', { name: 'Manual edit' })).toBe(input);

    fireEvent.change(input, { target: { value: 'Custom Value' } });
    fireEvent.click(screen.getByTestId('manual-confirm-Name'));

    // Manual button should now show the custom value
    const manualBtn = screen.getByTestId('pick-manual-Name');
    expect(manualBtn.textContent).toBe('Custom Value');
  });
});
