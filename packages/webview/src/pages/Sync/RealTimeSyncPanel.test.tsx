import React from 'react';
import { beforeAll, describe, it, expect, vi, beforeEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { RealTimePublishingObject, UIConflict } from '@sandforge/shared';
import '../../i18n';
import { loadHintWords } from '../../hooks/useHintWords';
import { RealTimeSyncPanel } from './RealTimeSyncPanel';
import { ConflictResolutionPanel } from './ConflictResolutionPanel';
import { useCDCLiveStore } from '../../stores/useCDCLiveStore';
import { useConflictStore } from '../../stores/useConflictStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { developerOrg } from '../Checkpoint/testing/checkpointFixtures';

const mockPostMessage = vi.fn();

vi.mock('../../hooks/useVSCodeApi', () => ({
  getVscodeApi: () => ({
    postMessage: mockPostMessage,
    getState: () => undefined,
    setState: () => undefined,
  }),
}));

/** What the host answers `realtime:objects` with, and how the panel asked. */
let objectsAnswer: {
  data: { objects: RealTimePublishingObject[] } | null;
  loading: boolean;
  error: string | null;
  errorCode?: string | null;
  refetch?: () => void;
};
const queries: Array<{ type: string; payload?: Record<string, unknown>; skip?: boolean }> = [];

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (
    type: string,
    payload?: Record<string, unknown>,
    options?: { skip?: boolean },
  ) => {
    queries.push({ type, payload, skip: options?.skip });
    return { refetch: vi.fn(), ...objectsAnswer };
  },
}));

/** Mock VirtualList for jsdom (no layout engine). */
vi.mock('../../components/ui/VirtualList', () => ({
  VirtualList: <T,>({
    items,
    renderItem,
    keyExtractor,
  }: {
    items: T[];
    renderItem: (item: T, index: number) => React.ReactNode;
    keyExtractor: (item: T, index: number) => string;
  }) => (
    <div data-testid="virtual-list" role="list">
      {items.map((item, index) => (
        <div key={keyExtractor(item, index)} role="listitem">
          {renderItem(item, index)}
        </div>
      ))}
    </div>
  ),
}));

const LEAD: RealTimePublishingObject = {
  objectApiName: 'Lead',
  channel: 'ActivityEngagementVirtualChannel',
  inTarget: true,
  externalIdFields: [],
  syncConfigs: [],
};

const orgs = { sourceOrgId: 'org-src-001', targetOrgId: 'org-tgt-001' };

/** Types of the messages the panel posted, unwrapped from their envelopes. */
function sentTypes(): string[] {
  return mockPostMessage.mock.calls.map(
    ([envelope]) => (envelope as { payload: { type: string } }).payload.type,
  );
}

beforeAll(async () => {
  await loadHintWords();
});

describe('RealTimeSyncPanel', () => {
  beforeEach(() => {
    useCDCLiveStore.getState().reset();
    useConflictStore.setState({ conflicts: [] });
    useOrgStore.setState({ orgs: [] });
    mockPostMessage.mockClear();
    queries.length = 0;
    objectsAnswer = { data: { objects: [LEAD] }, loading: false, error: null };
  });

  it('asks the host which objects the source publishes, for the pair picked', () => {
    render(<RealTimeSyncPanel {...orgs} />);

    expect(queries[0]).toEqual({ type: 'realtime:objects', payload: orgs, skip: false });
    expect(screen.getByTestId('cdc-object-checkbox-Lead')).toBeDefined();
    expect(screen.getByTestId('cdc-event-feed')).toBeDefined();
  });

  it('asks what session runs, since one outlives the panel', () => {
    render(<RealTimeSyncPanel {...orgs} />);

    expect(sentTypes()).toContain('realtime:status');
  });

  /*
   * The page reloaded while a session ran knew its id, not the org it writes
   * to: "Apply the source to all" over a deletion stayed held, "This page did
   * not start the session", though the host held the session's target.
   */
  it('after a reload, offers the source to all over a deletion, armed by the name of the org the host says the session writes to', () => {
    // The orgs picked now are another pair: the session's target is the host's word.
    useOrgStore.setState({
      orgs: [
        developerOrg({ id: 'org-tgt-001', alias: 'DEV-SB' }),
        developerOrg({ id: 'org-uat-001', alias: 'UAT-SB', orgId: '00Dxx0000005678AAA' }),
      ],
    });
    render(<RealTimeSyncPanel sourceOrgId="org-src-001" targetOrgId="org-uat-001" />);
    expect(sentTypes()).toContain('realtime:status');

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            type: 'realtime:status:response',
            payload: {
              status: 'syncing',
              sessionId: 'session-1',
              watchedObjects: ['Account'],
              targetOrgId: 'org-tgt-001',
            },
          },
        }),
      );
    });
    const deletion: UIConflict = {
      id: 'Account:001:1',
      objectApiName: 'Account',
      recordId: '001',
      conflictType: 'delete/edit',
      sourceValues: { Name: 'Source Corp' },
      targetValues: { Name: 'Target Corp' },
      conflictFields: ['Name'],
      timestamp: '2026-03-27T00:00:00Z',
      resolved: false,
    };
    useConflictStore.setState({ conflicts: [deletion] });
    render(<ConflictResolutionPanel conflict={deletion} />);
    fireEvent.click(screen.getByTestId('bulk-source-btn'));

    expect(screen.queryByTestId('danger-held')).toBeNull();
    expect(screen.getByText(/1 record of DEV-SB is overwritten/)).toBeDefined();
    const confirm = screen.getByTestId('danger-confirm-btn');
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'UAT-SB' } });
    expect(confirm.hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'DEV-SB' } });
    expect(confirm.hasAttribute('disabled')).toBe(false);
  });

  it('carries the org pair into the store it starts from', () => {
    render(<RealTimeSyncPanel {...orgs} />);

    expect(useCDCLiveStore.getState().sourceOrgId).toBe('org-src-001');
    expect(useCDCLiveStore.getState().targetOrgId).toBe('org-tgt-001');
  });

  it('asks nothing until both orgs are picked, and says so', () => {
    render(<RealTimeSyncPanel sourceOrgId="org-src-001" targetOrgId="" />);

    expect(queries[0].skip).toBe(true);
    expect(screen.getByTestId('realtime-pick-orgs').textContent).toBe(
      'Pick a source org and a target org on the Sync tab first.',
    );
    expect(screen.queryByTestId('cdc-subscription-panel')).toBeNull();
  });

  it('lists the earlier sessions that wrote, with their removal, whatever orgs are picked', async () => {
    const asked = { type: 'sync:removal:list', payload: { realtime: true }, skip: undefined };
    const { unmount } = render(<RealTimeSyncPanel {...orgs} />);
    await vi.waitFor(() => expect(queries).toContainEqual(asked));
    unmount();
    queries.length = 0;

    render(<RealTimeSyncPanel sourceOrgId="" targetOrgId="" />);

    await vi.waitFor(() => expect(queries).toContainEqual(asked));
  });

  /** What the host says of the session it holds, as its status names it. */
  const sessionSaid = (payload: Record<string, unknown> = {}): void => {
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            type: 'realtime:status:response',
            payload: {
              status: 'syncing',
              sessionId: 'session-1',
              watchedObjects: ['Lead'],
              sourceOrgId: 'org-src-001',
              targetOrgId: 'org-tgt-001',
              apply: [
                {
                  objectApiName: 'Lead',
                  match: { kind: 'externalId', field: 'Ext__c' },
                  applyDeletes: true,
                  conflictStrategy: 'manual',
                },
              ],
              ...payload,
            },
          },
        }),
      );
    });
  };
  const ticked = (testId: string): boolean =>
    (screen.getByTestId(testId) as HTMLInputElement).checked;

  /*
   * The page closed and opened again has no org picked: it asked for them and
   * said nothing of the session, which went on writing with no Stop in sight.
   */
  it('shows the session that runs, its Stop and what it writes, before any org is picked', () => {
    objectsAnswer = { data: null, loading: false, error: null };
    useOrgStore.setState({
      orgs: [
        developerOrg({ id: 'org-src-001', alias: 'SRC-SB' }),
        developerOrg({ id: 'org-tgt-001', alias: 'TGT-SB', orgId: '00Dxx0000005678AAA' }),
      ],
    });
    render(<RealTimeSyncPanel sourceOrgId="" targetOrgId="" />);
    expect(screen.getByTestId('realtime-pick-orgs')).toBeDefined();

    sessionSaid({ keepContactPoints: true });

    expect(screen.queryByTestId('realtime-pick-orgs')).toBeNull();
    expect(screen.getByTestId('realtime-session-orgs').textContent).toBe(
      'A session is running: it writes what changes in SRC-SB to TGT-SB.',
    );
    expect(ticked('cdc-object-checkbox-Lead')).toBe(true);
    expect(ticked('cdc-autosync-toggle-Lead')).toBe(true);
    expect(ticked('cdc-delete-toggle-Lead')).toBe(true);
    const match = screen.getByTestId('cdc-match-select-Lead') as HTMLSelectElement;
    expect(match.selectedOptions[0]?.textContent).toBe('External id Ext__c');
    expect((screen.getByTestId('cdc-conflict-select-Lead') as HTMLSelectElement).value).toBe(
      'manual',
    );
    expect(ticked('cdc-contact-points-toggle')).toBe(false);
    // The boxes offer what the session's own source publishes.
    expect(queries.filter(({ type }) => type === 'realtime:objects').at(-1)).toEqual({
      type: 'realtime:objects',
      payload: orgs,
      skip: false,
    });

    mockPostMessage.mockClear();
    fireEvent.click(screen.getByTestId('cdc-stop-btn'));
    expect(mockPostMessage.mock.calls[0]?.[0]).toMatchObject({
      payload: { type: 'realtime:stop', payload: { sessionId: 'session-1' } },
    });
  });

  it('says the session runs between other orgs than those picked, and leaves none of its boxes ticked for them once it stops', () => {
    render(<RealTimeSyncPanel sourceOrgId="org-other-1" targetOrgId="org-other-2" />);
    sessionSaid();

    // Neither org is known by name here.
    expect(screen.getByTestId('realtime-session-orgs').textContent).toBe(
      'A session is running: it writes what changes in the source org to the target org.',
    );
    expect(screen.getByTestId('cdc-stop-btn')).toBeDefined();

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', { data: { type: 'realtime:stopped', payload: {} } }),
      );
    });
    expect(screen.queryByTestId('realtime-session-orgs')).toBeNull();
    expect(ticked('cdc-object-checkbox-Lead')).toBe(false);
    expect(screen.queryByTestId('cdc-autosync-toggle-Lead')).toBeNull();
    expect(queries.filter(({ type }) => type === 'realtime:objects').at(-1)?.payload).toEqual({
      sourceOrgId: 'org-other-1',
      targetOrgId: 'org-other-2',
    });
  });

  it('shows the boxes of a session between the orgs picked as it writes them, and says a session that only shows as such', () => {
    render(<RealTimeSyncPanel {...orgs} />);
    sessionSaid();
    expect(screen.queryByTestId('realtime-session-orgs')).toBeNull();
    expect(ticked('cdc-autosync-toggle-Lead')).toBe(true);
    cleanup();

    render(<RealTimeSyncPanel sourceOrgId="" targetOrgId="" />);
    sessionSaid({ apply: [], targetOrgId: undefined });
    expect(screen.getByTestId('realtime-session-orgs').textContent).toBe(
      'A session is running: it shows what changes in the source org, and writes nothing.',
    );
    expect(ticked('cdc-autosync-toggle-Lead')).toBe(false);
  });

  it('keeps the Stop of a session whose source lists nothing, or refuses to say', () => {
    objectsAnswer = { data: { objects: [] }, loading: false, error: null };
    const { rerender } = render(<RealTimeSyncPanel {...orgs} />);
    sessionSaid();
    expect(screen.getByTestId('realtime-no-publishing')).toBeDefined();
    expect(screen.getByTestId('cdc-stop-btn')).toBeDefined();
    expect(ticked('cdc-object-checkbox-Lead')).toBe(true);

    objectsAnswer = { data: null, loading: false, error: 'INVALID_SESSION_ID: Session expired' };
    rerender(<RealTimeSyncPanel {...orgs} />);
    expect(screen.getByTestId('realtime-objects-error')).toBeDefined();
    expect(screen.getByTestId('cdc-stop-btn')).toBeDefined();
  });

  it('reads the objects again on Retry when the source would not say which it publishes', () => {
    const refetch = vi.fn();
    objectsAnswer = { data: null, loading: false, error: 'ECONNRESET', refetch };
    render(<RealTimeSyncPanel {...orgs} />);
    fireEvent.click(screen.getByTestId('realtime-objects-retry'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('says why a session gave up though no org is picked, and asks for them', () => {
    render(<RealTimeSyncPanel sourceOrgId="" targetOrgId="" />);
    sessionSaid({ status: 'error', error: 'The connection could not be reopened.' });

    expect(screen.getByTestId('realtime-session-error').textContent).toContain(
      'The connection could not be reopened.',
    );
    expect(screen.getByTestId('realtime-pick-orgs')).toBeDefined();
    expect(screen.queryByTestId('cdc-stop-btn')).toBeNull();
  });

  it('says why nothing can be watched when the source publishes nothing', () => {
    objectsAnswer = { data: { objects: [] }, loading: false, error: null };
    render(<RealTimeSyncPanel {...orgs} />);

    const empty = screen.getByTestId('realtime-no-publishing');
    expect(empty.textContent).toContain(
      'No object publishes change events on the source org: its Change Data Capture selection is empty.',
    );
    expect(empty.textContent).toContain('Setup → Change Data Capture');
    expect(screen.queryByTestId('cdc-subscription-panel')).toBeNull();
  });

  it('shows the org’s answer when it would not say what publishes', () => {
    objectsAnswer = {
      data: null,
      loading: false,
      error: "sObject type 'PlatformEventChannelMember' is not supported.",
    };
    render(<RealTimeSyncPanel {...orgs} />);

    expect(screen.getByTestId('realtime-objects-error').textContent).toContain(
      "sObject type 'PlatformEventChannelMember' is not supported.",
    );
  });

  it('gives the code of a refused listing its hint: the object the user cannot see', () => {
    // Passed no code, the banner showed the org's text with no hint at all.
    objectsAnswer = {
      data: null,
      loading: false,
      error: "INVALID_TYPE: sObject type 'PlatformEventChannelMember' is not supported.",
      errorCode: 'INVALID_TYPE',
    };
    render(<RealTimeSyncPanel {...orgs} />);

    expect(screen.getByTestId('realtime-objects-error').textContent).toContain(
      'This object does not exist in the org, or your user cannot see it.',
    );
  });

  it('gives a listing the org refused for want of access the access hint, and calls it no write', () => {
    // The listing is a Tooling read: the hint said the user lacked "the access
    // this write needs" under a banner whose request had written nothing.
    objectsAnswer = {
      data: null,
      loading: false,
      error: 'INSUFFICIENT_ACCESS: insufficient access rights on object id',
      errorCode: 'INSUFFICIENT_ACCESS',
    };
    render(<RealTimeSyncPanel {...orgs} />);

    const banner = screen.getByTestId('realtime-objects-error').textContent ?? '';
    expect(banner).toContain('Your user in the org lacks the access this operation needs.');
    expect(banner).not.toMatch(/\bwrit/i);
  });

  it('names only the permission for a refused object the org lists on the standard channel', () => {
    // Every refusal was blamed on the Change Data Capture selection, though
    // the page offers only the objects the org publishes: the 403 is the
    // subscription's permission.
    objectsAnswer = {
      data: {
        objects: [
          {
            objectApiName: 'Case',
            channel: 'ChangeEvents',
            inTarget: true,
            externalIdFields: [],
            syncConfigs: [],
          },
        ],
      },
      loading: false,
      error: null,
    };
    useCDCLiveStore.setState({
      status: 'syncing',
      refused: [
        {
          objectApiName: 'Case',
          reason: '403::User not allowed to subscribe CDC without required permissions',
        },
      ],
    });
    render(<RealTimeSyncPanel {...orgs} />);

    const hint = screen.getByTestId('realtime-refused-hint').textContent ?? '';
    expect(hint).toContain('View All Data, or View All on each object');
    expect(hint).not.toContain('Setup → Change Data Capture');
  });

  it('lists the objects the org refused, in its words, and how to enable them', () => {
    useCDCLiveStore.setState({
      status: 'syncing',
      refused: [
        {
          objectApiName: 'Account',
          reason: '403::User not allowed to subscribe CDC without required permissions',
        },
      ],
    });
    render(<RealTimeSyncPanel {...orgs} />);

    const refused = screen.getByTestId('realtime-refused');
    expect(refused.textContent).toContain(
      'Account: 403::User not allowed to subscribe CDC without required permissions',
    );
    // Not known to be on the standard channel: both causes, the permission first.
    expect(refused.textContent).toContain('needs View All Data');
    expect(refused.textContent).toContain('Setup → Change Data Capture');
  });

  it('names the encrypted fields the session writes no change of, read masked by the source user', () => {
    useCDCLiveStore.setState({
      status: 'syncing',
      encryptedLeftOut: [{ objectApiName: 'Contact', fields: ['SSN__c'] }],
    });
    render(<RealTimeSyncPanel {...orgs} />);

    expect(screen.getByTestId('realtime-encrypted').textContent).toBe(
      'Contact.SSN__c: encrypted fields the user SandForge reads the source org as sees masked, lacking View Encrypted Data. Left out of every record written, rather than copied as masks.',
    );
  });

  it('says why the session leaves them out when the org would not tell whether the source user views them', () => {
    useCDCLiveStore.setState({
      status: 'syncing',
      encryptedLeftOut: [
        { objectApiName: 'Contact', fields: ['SSN__c'], encryptedUnread: 'ECONNRESET' },
      ],
    });
    render(<RealTimeSyncPanel {...orgs} />);

    expect(screen.getByTestId('realtime-encrypted').textContent).toBe(
      'Contact.SSN__c: encrypted fields. Whether the user SandForge reads the source org as has View Encrypted Data could not be read (ECONNRESET): left out of every record written, as they may be masks. Run it again once the org answers.',
    );
  });

  it('says since when the source org has not answered, Stop still offered, then what the cut cost', () => {
    useOrgStore.setState({ orgs: [developerOrg({ id: 'org-src-001', alias: 'DEV-SB' })] });
    const today = (time: string): string => {
      const at = new Date();
      const [hours, minutes] = time.split(':').map(Number);
      at.setHours(hours, minutes, 0, 0);
      return at.toISOString();
    };
    useCDCLiveStore.setState({
      status: 'connecting',
      sessionId: 'session-1',
      sessionSourceOrgId: 'org-src-001',
      sessionTargetOrgId: 'org-tgt-001',
      watchedObjects: ['Lead'],
      cut: { since: today('9:02') },
    });
    render(<RealTimeSyncPanel {...orgs} />);

    expect(screen.getByTestId('realtime-cut').textContent).toMatch(
      /^Connecting again to DEV-SB: no answer since 9:02\sAM\. The changes made there meanwhile are taken once it answers: Salesforce keeps them for three days\.$/u,
    );
    fireEvent.click(screen.getByTestId('cdc-stop-btn'));
    expect(sentTypes()).toContain('realtime:stop');

    act(() => {
      useCDCLiveStore.setState({
        status: 'syncing',
        cut: { since: today('9:02'), backAt: today('9:05') },
      });
    });
    expect(screen.queryByTestId('realtime-cut')).toBeNull();
    expect(screen.getByTestId('realtime-cut-back').textContent).toMatch(
      /^The connection to DEV-SB was cut \(9:02\sAM – 9:05\sAM\)\. The changes made there meanwhile are taken from those Salesforce keeps\.$/u,
    );

    act(() => {
      useCDCLiveStore.setState({
        cut: { since: today('9:02'), backAt: today('9:05'), missed: true },
        notes: ['Lead: Changes older than that were not received.'],
      });
    });
    expect(screen.getByTestId('realtime-cut-back').textContent).toMatch(
      /Some of the changes made there since 9:02\sAM may be missing: the lines below say of which objects\.$/u,
    );

    // Once it is stopped, nothing is connecting nor was.
    act(() => {
      useCDCLiveStore.setState({ status: 'disconnected', sessionId: null });
    });
    expect(screen.queryByTestId('realtime-cut-back')).toBeNull();
  });

  it('shows why a session stopped working, and what it settled for', () => {
    useCDCLiveStore.setState({
      status: 'error',
      error: 'The connection to the source org was closed (401::Authentication invalid).',
      notes: ['Lead: every change the org still holds is replayed.'],
    });
    render(<RealTimeSyncPanel {...orgs} />);

    expect(screen.getByTestId('realtime-session-error').textContent).toContain(
      '401::Authentication invalid',
    );
    expect(screen.getByTestId('realtime-notes').textContent).toContain(
      'every change the org still holds is replayed',
    );
  });
});
