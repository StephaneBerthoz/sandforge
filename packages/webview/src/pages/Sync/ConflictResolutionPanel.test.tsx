import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { ConflictResolutionPanel } from './ConflictResolutionPanel';
import { useConflictStore } from '../../stores/useConflictStore';
import { useCDCLiveStore } from '../../stores/useCDCLiveStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { developerOrg } from '../Checkpoint/testing/checkpointFixtures';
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
    // The session this page started writes to DEV-SB; UAT-SB is picked too.
    useOrgStore.setState({
      orgs: [
        developerOrg({ id: 'org-tgt', alias: 'DEV-SB' }),
        developerOrg({ id: 'org-uat', alias: 'UAT-SB', orgId: '00Dxx0000005678AAA' }),
      ],
    });
    useCDCLiveStore.setState({ targetOrgId: 'org-tgt', sessionTargetOrgId: 'org-tgt' });
    mockPostMessage.mockClear();
  });

  /**
   * The decisions the panel sent, one per conflict, unwrapped from the broker
   * envelope: a decision on several goes in one message naming each.
   */
  const resolutionsSent = (): string[] =>
    mockPostMessage.mock.calls
      .map(
        ([envelope]) =>
          (
            envelope as {
              payload: {
                type: string;
                payload: { resolution: string; conflictIds?: string[] };
              };
            }
          ).payload,
      )
      .flatMap((message) =>
        message.type === 'realtime:resolve-conflict'
          ? [message.payload.resolution]
          : message.type === 'realtime:resolve-conflicts'
            ? (message.payload.conflictIds ?? []).map(() => message.payload.resolution)
            : [],
      );

  /** Three undecided conflicts and one decided, `deleted` of them a deletion by the source. */
  const threeUndecided = (deleted = 0): void => {
    useConflictStore.setState({
      conflicts: [
        makeMockConflict(),
        makeMockConflict({ id: 'Account:002:1', recordId: '002' }),
        makeMockConflict({ id: 'Account:003:1', recordId: '003' }),
        makeMockConflict({ id: 'Account:004:1', recordId: '004', resolved: true }),
      ].map((conflict, at) =>
        at < deleted ? { ...conflict, conflictType: 'delete/edit' as const } : conflict,
      ),
    });
  };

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
  // Each says what the target receives.
  it.each([
    [
      'bulk-source-btn',
      'Apply source to all',
      "3 records of DEV-SB are overwritten with the source's changes, and deleted where the source deleted them.",
      'Apply the source to 3 conflicts',
      'source_wins',
    ],
    [
      'bulk-target-btn',
      'Apply target to all',
      "Nothing is written to DEV-SB: the source's 3 changes are dropped.",
      'Apply the target to 3 conflicts',
      'target_wins',
    ],
  ])(
    '%s, with no deletion among the changes, asks a question saying what the target receives',
    (button, title, description, confirm, resolution) => {
      threeUndecided();
      render(<ConflictResolutionPanel conflict={makeMockConflict()} />);
      fireEvent.click(screen.getByTestId(button));

      expect(screen.getByTestId('danger-title').textContent).toBe(title);
      expect(screen.getByText(description)).toBeDefined();
      expect(screen.queryByTestId('danger-input')).toBeNull();
      expect(screen.queryByText(/CONFIRM/)).toBeNull();
      const armed = screen.getByTestId('danger-confirm-btn');
      expect(armed.textContent).toBe(confirm);
      expect(armed.hasAttribute('disabled')).toBe(false);

      fireEvent.click(armed);
      expect(resolutionsSent()).toEqual([resolution, resolution, resolution]);
      expect(screen.queryByTestId('danger-title')).toBeNull();
    },
  );

  it('counts the records overwritten, not the changes, when two of them bear on one record', () => {
    useConflictStore.setState({
      conflicts: [1, 2, 3].map((n) =>
        makeMockConflict({ id: `Account:001:${n}`, recordId: n === 3 ? '003' : '001' }),
      ),
    });
    render(<ConflictResolutionPanel conflict={makeMockConflict()} />);

    fireEvent.click(screen.getByTestId('bulk-source-btn'));
    expect(screen.getByText(/^2 records of DEV-SB are overwritten/)).toBeDefined();
    // What is decided stays what the list counts.
    expect(screen.getByTestId('danger-confirm-btn').textContent).toBe(
      'Apply the source to 3 conflicts',
    );
  });

  it('arms the source side by the target org’s name when a change it applies deletes a record', () => {
    // Applying the source deletes in the target each record the source
    // deleted: a delete, armed by the org's name as every delete of the panel.
    threeUndecided(1);
    render(<ConflictResolutionPanel conflict={makeMockConflict()} />);
    fireEvent.click(screen.getByTestId('bulk-source-btn'));

    const input = screen.getByTestId('danger-input');
    const confirm = screen.getByTestId('danger-confirm-btn');
    expect(confirm.textContent).toBe('Apply the source to 3 conflicts');
    expect(confirm.hasAttribute('disabled')).toBe(true);
    fireEvent.change(input, { target: { value: 'CONFIRM' } });
    expect(confirm.hasAttribute('disabled')).toBe(true);
    fireEvent.change(input, { target: { value: 'DEV-SB' } });
    expect(confirm.hasAttribute('disabled')).toBe(false);

    fireEvent.click(confirm);
    expect(resolutionsSent()).toEqual(['source_wins', 'source_wins', 'source_wins']);
  });

  it('asks for the org the session writes to, not the target picked since it started', () => {
    // The pickers can change while the session runs: a confirmation naming
    // the org picked now would arm a delete in another org by its name.
    threeUndecided(1);
    useCDCLiveStore.setState({ targetOrgId: 'org-uat' });
    render(<ConflictResolutionPanel conflict={makeMockConflict()} />);
    fireEvent.click(screen.getByTestId('bulk-source-btn'));

    expect(screen.getByText(/3 records of DEV-SB are overwritten/)).toBeDefined();
    const input = screen.getByTestId('danger-input');
    const confirm = screen.getByTestId('danger-confirm-btn');
    fireEvent.change(input, { target: { value: 'UAT-SB' } });
    expect(confirm.hasAttribute('disabled')).toBe(true);
    fireEvent.change(input, { target: { value: 'DEV-SB' } });
    expect(confirm.hasAttribute('disabled')).toBe(false);
  });

  it('keeps the target side a question when a change is a deletion: keeping the target writes nothing', () => {
    threeUndecided(1);
    render(<ConflictResolutionPanel conflict={makeMockConflict()} />);
    fireEvent.click(screen.getByTestId('bulk-target-btn'));

    expect(screen.queryByTestId('danger-input')).toBeNull();
    expect(screen.getByTestId('danger-confirm-btn').hasAttribute('disabled')).toBe(false);
  });

  it.each([
    ['a session this page did not start', null],
    ['an org no longer listed', 'org-gone'],
  ])(
    'holds the source side, a deletion among its changes, for %s, whatever is picked',
    (_case, sessionTargetOrgId) => {
      threeUndecided(1);
      useCDCLiveStore.setState({ targetOrgId: 'org-uat', sessionTargetOrgId });
      render(<ConflictResolutionPanel conflict={makeMockConflict()} />);
      fireEvent.click(screen.getByTestId('bulk-source-btn'));

      expect(
        screen.getByText(
          "3 records of the target org are overwritten with the source's changes, and deleted where the source deleted them.",
        ),
      ).toBeDefined();
      expect(screen.queryByTestId('danger-input')).toBeNull();
      expect(screen.getByTestId('danger-held').textContent).toContain(
        'This page did not start the session these changes come from',
      );
      expect(screen.getByTestId('danger-confirm-btn').hasAttribute('disabled')).toBe(true);
    },
  );

  describe('a held deletion', () => {
    const deletion = () =>
      makeMockConflict({
        id: 'Account:001:7',
        conflictType: 'delete/edit',
        sourceValues: {},
        targetValues: {},
        conflictFields: [],
      });

    it('offers to delete the target record or keep it, not a resolution that writes nothing', () => {
      // Apply resolution sent manual with no field: Resolved said, nothing deleted.
      useConflictStore.setState({ conflicts: [deletion()] });
      render(<ConflictResolutionPanel conflict={deletion()} />);

      expect(screen.queryByTestId('apply-resolution-btn')).toBeNull();
      expect(screen.getByTestId('held-deletion').textContent).toBe(
        'The source deleted this record, and it was edited in DEV-SB afterwards. Delete it there too, or keep it.',
      );
      fireEvent.click(screen.getByTestId('keep-target-record-btn'));
      expect(resolutionsSent()).toEqual(['target_wins']);
    });

    it('deletes the target record once the target org is typed', () => {
      useConflictStore.setState({ conflicts: [deletion()] });
      render(<ConflictResolutionPanel conflict={deletion()} />);
      fireEvent.click(screen.getByTestId('delete-target-record-btn'));

      const confirm = screen.getByTestId('danger-confirm-btn');
      expect(confirm.textContent).toBe('Delete the record');
      expect(
        screen.getByText('The record is deleted in DEV-SB, with the edits made there since.'),
      ).toBeDefined();
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'DEV-SB' } });
      fireEvent.click(confirm);
      expect(resolutionsSent()).toEqual(['source_wins']);
    });

    it('says what the target would delete along with the record, one deletion counted and several named', () => {
      const along = (records: number) => [{ objectApiName: 'Contact', records }];
      const one = {
        ...deletion(),
        goesAlong: [...along(1200), { objectApiName: 'Task', records: 1 }],
      };
      const other = { ...deletion(), id: 'Account:002:8', recordId: '002', goesAlong: along(1) };
      useConflictStore.setState({ conflicts: [one, other] });
      render(<ConflictResolutionPanel conflict={one} />);

      fireEvent.click(screen.getByTestId('delete-target-record-btn'));
      expect(screen.getByTestId('held-goes-along').textContent).toBe(
        'With it, the target would also delete what hung from it there when the change was held, ' +
          'whoever made it: Contact: 1,200, Task: 1.',
      );
      fireEvent.click(screen.getByTestId('danger-dismiss-btn'));

      fireEvent.click(screen.getByTestId('bulk-source-btn'));
      expect(screen.getAllByTestId('held-goes-along').at(-1)?.textContent).toBe(
        'With the records it deletes, the target also deletes what hangs from them there, whoever ' +
          'made it (Contact and Task).',
      );
    });

    it('cannot delete from a page that does not know the org the session writes to', () => {
      useCDCLiveStore.setState({ sessionTargetOrgId: null });
      useConflictStore.setState({ conflicts: [deletion()] });
      render(<ConflictResolutionPanel conflict={deletion()} />);
      fireEvent.click(screen.getByTestId('delete-target-record-btn'));

      expect(screen.getByTestId('danger-held').textContent).toContain(
        'the record cannot be deleted from here',
      );
      expect(screen.getByTestId('danger-confirm-btn').hasAttribute('disabled')).toBe(true);
    });
  });

  it('names the one conflict it resolves in the singular', () => {
    render(<ConflictResolutionPanel conflict={makeMockConflict()} />);
    fireEvent.click(screen.getByTestId('bulk-target-btn'));
    expect(screen.getByTestId('danger-confirm-btn').textContent).toBe(
      'Apply the target to 1 conflict',
    );
  });

  it('says a decided conflict was settled without a write, once the host said it wrote nothing', () => {
    const decided = makeMockConflict({ resolved: true, resolution: 'manual' });
    const { rerender } = render(<ConflictResolutionPanel conflict={decided} />);
    expect(screen.queryByTestId('resolved-unwritten')).toBeNull();

    rerender(<ConflictResolutionPanel conflict={{ ...decided, nothingWritten: true }} />);
    expect(screen.getByTestId('resolved-unwritten').textContent).toBe(
      'Nothing was written: the target keeps the record as it holds it.',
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

  it('names where each value came from in the interface language, as its choices are called', async () => {
    const resolved = makeMockConflict({
      resolved: true,
      resolution: 'manual',
      fieldResolutions: {
        Name: { value: 'Custom Name', source: 'manual' },
        Industry: { value: 'Tech', source: 'source' },
        Rating: { value: 'Hot', source: 'target' },
      },
    });
    const { rerender } = render(<ConflictResolutionPanel conflict={resolved} />);
    const summary = () => screen.getByTestId('resolved-summary').textContent ?? '';
    expect(summary()).toContain('Name:Custom NameManual edit');
    expect(summary()).toContain('Industry:TechSource value');
    expect(summary()).toContain('Rating:HotTarget value');

    i18n.addResourceBundle('fr', 'translation', fr);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    try {
      rerender(<ConflictResolutionPanel conflict={{ ...resolved }} />);
      const words = fr.sync.conflictResolution;
      expect(summary()).toContain(`Name\u00a0:Custom Name${words.manualEdit}`);
      expect(summary()).toContain(`Industry\u00a0:Tech${words.sourceValue}`);
      expect(summary()).toContain(`Rating\u00a0:Hot${words.targetValue}`);
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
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
