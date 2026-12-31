import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { RealTimePublishingObject } from '@sandforge/shared';
import '../../i18n';
import en from '../../i18n/locales/en.json';
import { CDCSubscriptionPanel, defaultMatch } from './CDCSubscriptionPanel';
import { useCDCLiveStore } from '../../stores/useCDCLiveStore';
import { useAnonymizationModeStore } from '../../stores/useAnonymizationModeStore';
import { keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';

const mockPostMessage = vi.fn();

vi.mock('../../hooks/useVSCodeApi', () => ({
  getVscodeApi: () => ({
    postMessage: mockPostMessage,
    getState: () => undefined,
    setState: () => undefined,
  }),
}));

function published(
  objectApiName: string,
  overrides: Partial<RealTimePublishingObject> = {},
): RealTimePublishingObject {
  return {
    objectApiName,
    channel: 'ChangeEvents',
    inTarget: true,
    externalIdFields: [],
    syncConfigs: [],
    ...overrides,
  };
}

const OBJECTS = [
  published('Lead', {
    channel: 'ActivityEngagementVirtualChannel',
    externalIdFields: ['Ext__c'],
    syncConfigs: [{ id: 'cfg-1', name: 'Leads nightly' }],
  }),
  published('Contact'),
  published('ListEmailSentResult', { inTarget: false }),
];

/** The application message of the last post, unwrapped from its envelope. */
function lastSent(): { type: string; payload: Record<string, unknown> } {
  const calls = mockPostMessage.mock.calls;
  return (
    calls[calls.length - 1][0] as { payload: { type: string; payload: Record<string, unknown> } }
  ).payload;
}

describe('CDCSubscriptionPanel', () => {
  beforeEach(() => {
    useCDCLiveStore.getState().reset();
    useAnonymizationModeStore.setState({ setting: undefined });
    mockPostMessage.mockClear();
  });

  it('shows the session status on its badge', () => {
    const { rerender } = render(<CDCSubscriptionPanel objects={OBJECTS} />);
    expect(screen.getByTestId('cdc-status-badge').textContent).toContain('Disconnected');

    useCDCLiveStore.getState().setStatus('syncing');
    rerender(<CDCSubscriptionPanel objects={OBJECTS} />);
    expect(screen.getByTestId('cdc-status-badge').textContent).toContain('Syncing');

    useCDCLiveStore.getState().setStatus('error');
    rerender(<CDCSubscriptionPanel objects={OBJECTS} />);
    expect(screen.getByTestId('cdc-status-badge').textContent).toContain('Error');
  });

  it('lists only the objects the source publishes, with the channel it lists them on', () => {
    render(<CDCSubscriptionPanel objects={OBJECTS} />);

    expect(screen.getByTestId('cdc-object-checkbox-Lead')).toBeDefined();
    expect(screen.getByTestId('cdc-object-checkbox-Contact')).toBeDefined();
    expect(screen.queryByTestId('cdc-object-checkbox-Account')).toBeNull();
    expect(screen.getByTestId('cdc-object-picker').textContent).toContain(
      '(ActivityEngagementVirtualChannel)',
    );
    // How to get an object that is not listed.
    expect(screen.getByTestId('cdc-how-to-enable').textContent).toContain(
      'Setup → Change Data Capture',
    );
  });

  it('ticks an object into the watched set, labelled by its name', () => {
    render(<CDCSubscriptionPanel objects={OBJECTS} />);

    fireEvent.click(screen.getByRole('checkbox', { name: /Lead/ }));

    expect(useCDCLiveStore.getState().watchedObjects).toEqual(['Lead']);
  });

  it('writes an applied object through its first external id until another match is picked', () => {
    useCDCLiveStore.getState().setWatchedObjects(['Lead']);
    render(<CDCSubscriptionPanel objects={OBJECTS} />);

    fireEvent.click(screen.getByTestId('cdc-autosync-toggle-Lead'));

    expect(useCDCLiveStore.getState().autoSyncObjects['Lead']).toEqual({
      enabled: true,
      conflictStrategy: 'source_wins',
      match: { kind: 'externalId', field: 'Ext__c' },
      applyDeletes: false,
    });
    const match = screen.getByRole('combobox', {
      name: 'How Lead records are found in the target',
    });
    expect([...match.querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'External id Ext__c',
      'Mapping of saved sync “Leads nightly”',
      'Record Id (orgs copied from the same production)',
    ]);

    fireEvent.change(match, { target: { value: 'syncConfig:cfg-1' } });
    expect(useCDCLiveStore.getState().autoSyncObjects['Lead'].match).toEqual({
      kind: 'syncConfig',
      configId: 'cfg-1',
    });
  });

  it('says, where objects are written, that what a session writes is kept, and where it is taken back', () => {
    useCDCLiveStore.getState().setWatchedObjects(['Lead']);
    render(<CDCSubscriptionPanel objects={OBJECTS} />);

    expect(screen.getByTestId('cdc-kept').textContent).toBe(
      'What a session writes is kept as it writes it: once it has stopped, Earlier sessions, ' +
        'below, lists it, and its removal gives back what it wrote over, brings back from the ' +
        'recycle bin what it deleted, and deletes what it created. A record it deleted does ' +
        'not come back when the one it hung from was deleted later.',
    );
    expect(screen.queryByText(/is not kept/)).toBeNull();
  });

  it('leaves deletions alone until they are asked for', () => {
    useCDCLiveStore.getState().setWatchedObjects(['Lead']);
    render(<CDCSubscriptionPanel objects={OBJECTS} />);
    fireEvent.click(screen.getByTestId('cdc-autosync-toggle-Lead'));

    const deletes = screen.getByRole('checkbox', { name: 'Apply deletions' }) as HTMLInputElement;
    expect(deletes.checked).toBe(false);
    fireEvent.click(deletes);

    expect(useCDCLiveStore.getState().autoSyncObjects['Lead'].applyDeletes).toBe(true);
  });

  it('says what the target deletes along with a record, once a session is let delete, before it starts', () => {
    useCDCLiveStore.getState().setWatchedObjects(['Account']);
    const accounts = published('Account', { goesAlong: ['Contact', 'Opportunity', 'Task'] });
    render(<CDCSubscriptionPanel objects={[accounts]} />);
    fireEvent.click(screen.getByTestId('cdc-autosync-toggle-Account'));
    expect(screen.queryByTestId('cdc-goes-along-Account')).toBeNull();

    fireEvent.click(screen.getByTestId('cdc-delete-toggle-Account'));

    expect(screen.getByTestId('cdc-goes-along-Account').textContent).toBe(
      'With a record of Account, the target also deletes what hangs from it there, whoever made ' +
        'it (Contact, Opportunity and Task), and what hangs from those in turn.',
    );
  });

  it('names each strategy select after its object', () => {
    useCDCLiveStore.getState().setWatchedObjects(['Lead']);
    render(<CDCSubscriptionPanel objects={OBJECTS} />);
    fireEvent.click(screen.getByTestId('cdc-autosync-toggle-Lead'));

    expect(
      screen.getByRole('combobox', {
        name: 'Lead: when the target record was edited after the change',
      }),
    ).toBeDefined();
  });

  it('cannot write an object the target org does not have', () => {
    useCDCLiveStore.getState().setWatchedObjects(['ListEmailSentResult']);
    render(<CDCSubscriptionPanel objects={OBJECTS} />);

    const toggle = screen.getByTestId(
      'cdc-autosync-toggle-ListEmailSentResult',
    ) as HTMLInputElement;
    expect(toggle.disabled).toBe(true);
    expect(screen.getByTestId('cdc-autosync-row-ListEmailSentResult').textContent).toContain(
      'not in the target org',
    );
  });

  it('starts a session carrying what is applied and how', () => {
    useCDCLiveStore.getState().setOrgs('org-src', 'org-tgt');
    useCDCLiveStore.getState().setWatchedObjects(['Lead', 'Contact']);
    render(<CDCSubscriptionPanel objects={OBJECTS} />);
    fireEvent.click(screen.getByTestId('cdc-autosync-toggle-Lead'));

    fireEvent.click(screen.getByTestId('cdc-start-btn'));

    const sent = lastSent();
    expect(sent.type).toBe('realtime:start');
    expect(sent.payload).toMatchObject({
      sourceOrgId: 'org-src',
      targetOrgId: 'org-tgt',
      watchedObjects: ['Lead', 'Contact'],
      apply: [
        {
          objectApiName: 'Lead',
          match: { kind: 'externalId', field: 'Ext__c' },
          applyDeletes: false,
        },
      ],
    });
  });

  it('neutralizes emails and phone numbers unless unticked, and starts a session that keeps them once it is', () => {
    useCDCLiveStore.getState().setOrgs('org-src', 'org-tgt');
    useCDCLiveStore.getState().setWatchedObjects(['Contact']);
    render(<CDCSubscriptionPanel objects={OBJECTS} />);
    const toggle = screen.getByTestId('cdc-contact-points-toggle') as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    // Kept as read, or the next change of the record would not find it.
    expect(screen.getByTestId('cdc-contact-points-hint').textContent).toContain(
      'The external id a record is found by is written as read all the same.',
    );
    expect(screen.getByTestId('cdc-contact-points-hint').textContent).toContain(
      'follows that configuration',
    );

    fireEvent.click(screen.getByTestId('cdc-start-btn'));
    expect(lastSent().payload.keepContactPoints).toBeUndefined();

    useCDCLiveStore.getState().setStatus('disconnected');
    fireEvent.click(toggle);
    expect(toggle.checked).toBe(false);
    fireEvent.click(screen.getByTestId('cdc-start-btn'));
    expect(lastSent().payload.keepContactPoints).toBe(true);
  });

  it('says before Start, in the mode everything, that a session writing changes copies the personal data as the source holds it', () => {
    // Sync and a clone from an org said it before they wrote; a session with
    // Auto-Sync wrote the same names, addresses and descriptions and said
    // nothing.
    useAnonymizationModeStore.setState({ setting: 'everything' });
    useCDCLiveStore.getState().setWatchedObjects(['Contact']);
    render(<CDCSubscriptionPanel objects={OBJECTS} />);
    // Only watched, a session writes nothing.
    expect(screen.queryByTestId('cdc-copied-as-held')).toBeNull();

    fireEvent.click(screen.getByTestId('cdc-autosync-toggle-Contact'));
    expect(screen.getByTestId('cdc-copied-as-held').textContent).toBe(
      en.anonymizationMode.copiedAsHeld.realtime,
    );
  });

  it('says nothing of it in any other mode', () => {
    useAnonymizationModeStore.setState({ setting: 'standard' });
    useCDCLiveStore.getState().setWatchedObjects(['Contact']);
    render(<CDCSubscriptionPanel objects={OBJECTS} />);
    fireEvent.click(screen.getByTestId('cdc-autosync-toggle-Contact'));

    expect(screen.queryByTestId('cdc-copied-as-held')).toBeNull();
  });

  it('stops the session it runs', () => {
    useCDCLiveStore.getState().setStatus('syncing');
    render(<CDCSubscriptionPanel objects={OBJECTS} />);

    fireEvent.click(screen.getByTestId('cdc-stop-btn'));

    expect(lastSent().type).toBe('realtime:stop');
  });

  it('keeps the keyboard of Start on Stop, which takes its place before it can stop anything', () => {
    useCDCLiveStore.getState().setWatchedObjects(['Contact']);
    render(<CDCSubscriptionPanel objects={OBJECTS} />);

    pressFromTheKeyboard(screen.getByTestId('cdc-start-btn'));

    expect(keyboardOn()).toBe('cdc-stop-btn');
  });

  it('stops a session connecting again, once the host named it, and none on its way', () => {
    useCDCLiveStore.getState().setStatus('connecting');
    const { rerender } = render(<CDCSubscriptionPanel objects={OBJECTS} />);
    fireEvent.click(screen.getByTestId('cdc-stop-btn'));
    expect(screen.getByTestId('cdc-stop-btn').getAttribute('aria-disabled')).toBe('true');
    expect(mockPostMessage).not.toHaveBeenCalled();

    useCDCLiveStore.setState({ sessionId: 'session-1' });
    rerender(<CDCSubscriptionPanel objects={OBJECTS} />);
    fireEvent.click(screen.getByTestId('cdc-stop-btn'));
    expect(lastSent()).toMatchObject({
      type: 'realtime:stop',
      payload: { sessionId: 'session-1' },
    });
  });

  it('shows how a session finds its records though the source lists no such field or mapping', () => {
    useCDCLiveStore.setState({
      status: 'syncing',
      watchedObjects: ['Contact', 'Lead'],
      autoSyncObjects: {
        Contact: {
          enabled: true,
          conflictStrategy: 'source_wins',
          match: { kind: 'externalId', field: 'Key__c' },
          applyDeletes: false,
        },
        Lead: {
          enabled: true,
          conflictStrategy: 'source_wins',
          match: { kind: 'syncConfig', configId: 'cfg-gone' },
          applyDeletes: false,
        },
      },
    });
    render(<CDCSubscriptionPanel objects={OBJECTS} />);

    const shown = (object: string): string | null | undefined =>
      (screen.getByTestId(`cdc-match-select-${object}`) as HTMLSelectElement).selectedOptions[0]
        ?.textContent;
    expect(shown('Contact')).toBe('External id Key__c');
    expect(shown('Lead')).toBe('Mapping of saved sync “cfg-gone”');
  });

  it('freezes what a session watches and writes while it runs', () => {
    useCDCLiveStore.getState().setWatchedObjects(['Lead']);
    useCDCLiveStore.getState().toggleAutoSync('Lead', { kind: 'id' });
    useCDCLiveStore.getState().setStatus('connecting');
    render(<CDCSubscriptionPanel objects={OBJECTS} />);

    expect((screen.getByTestId('cdc-object-checkbox-Lead') as HTMLInputElement).disabled).toBe(
      true,
    );
    expect((screen.getByTestId('cdc-autosync-toggle-Lead') as HTMLInputElement).disabled).toBe(
      true,
    );
    expect((screen.getByTestId('cdc-match-select-Lead') as HTMLSelectElement).disabled).toBe(true);
  });
});

describe('defaultMatch', () => {
  it('matches on the first external id, and on the record Id when there is none', () => {
    expect(defaultMatch(published('Lead', { externalIdFields: ['A__c', 'B__c'] }))).toEqual({
      kind: 'externalId',
      field: 'A__c',
    });
    expect(defaultMatch(published('Contact'))).toEqual({ kind: 'id' });
  });
});
