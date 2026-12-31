import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PROTOCOL_VERSION } from '@sandforge/shared';
import { useCDCLiveStore } from './useCDCLiveStore';
import type { CDCFeedEvent, CDCSettledEvent } from './useCDCLiveStore';
import { unresolvedCount, useConflictStore } from './useConflictStore';
import { CERTIFICATE_REFUSED, CERTIFICATE_REFUSED_SAID } from '../test/orgNotReached';

/** Envelope shape posted to the extension host (see sendBridgeMessage). */
interface PostedEnvelope {
  protocolVersion: number;
  correlationId?: string;
  payload: { type: string; payload?: Record<string, unknown> };
}

/** Create a mock CDCFeedEvent with the given replay ID. */
function makeMockEvent(replayId: number): CDCFeedEvent {
  return {
    replayId,
    objectApiName: 'Account',
    changeType: 'UPDATE',
    recordIds: [`001${String(replayId).padStart(15, '0')}`],
    commitTimestamp: `2026-03-27T00:00:${String(replayId % 60).padStart(2, '0')}Z`,
    changedFields: { Name: `Account ${replayId}` },
    commitUser: '005xx000001Sv0pAAC',
    applied: false,
  };
}

/** Post a mock postMessage from the extension to the window. */
const mockPostMessage = vi.fn();

vi.mock('../hooks/useVSCodeApi', () => ({
  getVscodeApi: () => ({
    postMessage: mockPostMessage,
    getState: () => undefined,
    setState: () => undefined,
  }),
}));

describe('useCDCLiveStore', () => {
  beforeEach(() => {
    useCDCLiveStore.getState().reset();
    mockPostMessage.mockClear();
  });

  it('should start with default state', () => {
    const state = useCDCLiveStore.getState();
    expect(state.status).toBe('disconnected');
    expect(state.watchedObjects).toEqual([]);
    expect(state.events).toEqual([]);
    expect(state.eventCount).toBe(0);
    expect(state.sourceOrgId).toBeNull();
    expect(state.targetOrgId).toBeNull();
  });

  it('should push events to ring buffer and retain only last 5000 when overflow', () => {
    const batch: CDCFeedEvent[] = [];
    for (let i = 1; i <= 6000; i++) {
      batch.push(makeMockEvent(i));
    }
    useCDCLiveStore.getState().pushEvents(batch);

    const state = useCDCLiveStore.getState();
    expect(state.events).toHaveLength(5000);
    expect(state.eventCount).toBe(6000);
    // First event should be #1001 (oldest retained)
    expect(state.events[0].replayId).toBe(1001);
    // Last event should be #6000 (newest)
    expect(state.events[4999].replayId).toBe(6000);
  });

  it('should push a batch of events and maintain order', () => {
    const batch = [makeMockEvent(10), makeMockEvent(20), makeMockEvent(30)];
    useCDCLiveStore.getState().pushEvents(batch);

    const state = useCDCLiveStore.getState();
    expect(state.events).toHaveLength(3);
    expect(state.events[0].replayId).toBe(10);
    expect(state.events[1].replayId).toBe(20);
    expect(state.events[2].replayId).toBe(30);
    expect(state.eventCount).toBe(3);
  });

  describe('what changes of the feed came to since', () => {
    const say = (outcomes: CDCSettledEvent[]): void => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'realtime:outcomes', id: 'x', payload: { outcomes } },
        }),
      );
    };
    const held: CDCFeedEvent = {
      ...makeMockEvent(20),
      recordIds: ['001A', '001B'],
      outcome: 'in-part',
      parts: [
        { outcome: 'applied', recordIds: ['001A'] },
        { outcome: 'held', recordIds: ['001B'] },
      ],
    };

    it('takes the place of what was said of the change, and of no other', () => {
      const other = { ...makeMockEvent(20), objectApiName: 'Contact', outcome: 'held' as const };
      const before = { ...makeMockEvent(10), applied: true, outcome: 'applied' as const };
      useCDCLiveStore.getState().pushEvents([before, held, other]);

      say([{ objectApiName: 'Account', replayId: 20, applied: true, outcome: 'applied' }]);

      const { events, eventCount } = useCDCLiveStore.getState();
      const line = { ...held, applied: true, outcome: 'applied', parts: undefined };
      expect(events).toEqual([before, line, other]);
      // The change was received once.
      expect(eventCount).toBe(3);
    });

    it('follows a change decided one record at a time, then nothing more', () => {
      useCDCLiveStore.getState().pushEvents([{ ...held, outcome: 'held', parts: undefined }]);
      const still: CDCSettledEvent = {
        objectApiName: 'Account',
        replayId: 20,
        applied: false,
        outcome: 'in-part',
        parts: [
          { outcome: 'kept-target', recordIds: ['001A'] },
          { outcome: 'held', recordIds: ['001B'] },
        ],
      };
      say([still]);
      expect(useCDCLiveStore.getState().events[0]).toMatchObject(still);

      const kept: CDCSettledEvent = {
        objectApiName: 'Account',
        replayId: 20,
        applied: false,
        outcome: 'kept-target',
      };
      say([kept]);
      expect(useCDCLiveStore.getState().events[0]).toMatchObject(kept);
      expect(useCDCLiveStore.getState().events[0].parts).toBeUndefined();

      say([{ ...kept, outcome: 'undecided' }]);
      expect(useCDCLiveStore.getState().events[0].outcome).toBe('kept-target');
    });

    it('leaves the feed alone for a change it no longer holds', () => {
      useCDCLiveStore.getState().pushEvents([held]);
      const { events } = useCDCLiveStore.getState();

      say([{ objectApiName: 'Account', replayId: 7, applied: true, outcome: 'applied' }]);

      expect(useCDCLiveStore.getState().events).toBe(events);
    });
  });

  it('should toggle auto-sync and create entry with default strategy', () => {
    useCDCLiveStore.getState().toggleAutoSync('Account');

    const state = useCDCLiveStore.getState();
    expect(state.autoSyncObjects['Account']).toEqual({
      enabled: true,
      conflictStrategy: 'source_wins',
      match: null,
      applyDeletes: false,
    });

    // Toggle again removes it
    useCDCLiveStore.getState().toggleAutoSync('Account');
    expect(useCDCLiveStore.getState().autoSyncObjects['Account']).toBeUndefined();
  });

  it('should set conflict strategy for an existing auto-sync entry', () => {
    useCDCLiveStore.getState().toggleAutoSync('Contact');
    useCDCLiveStore.getState().setConflictStrategy('Contact', 'newest_wins');

    const state = useCDCLiveStore.getState();
    expect(state.autoSyncObjects['Contact'].conflictStrategy).toBe('newest_wins');
  });

  it('should clear events and reset ring buffer', () => {
    useCDCLiveStore.getState().pushEvents([makeMockEvent(1), makeMockEvent(2)]);
    expect(useCDCLiveStore.getState().events).toHaveLength(2);

    useCDCLiveStore.getState().clearEvents();

    const state = useCDCLiveStore.getState();
    expect(state.events).toEqual([]);
    expect(state.eventCount).toBe(0);
  });

  it('should post an enveloped realtime:start message when startStream is called', () => {
    useCDCLiveStore.getState().setOrgs('org-src', 'org-tgt');
    useCDCLiveStore.getState().setWatchedObjects(['Account', 'Contact']);
    useCDCLiveStore.getState().startStream();

    expect(mockPostMessage).toHaveBeenCalledTimes(1);
    const envelope = mockPostMessage.mock.calls[0][0] as PostedEnvelope;
    expect(envelope.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(envelope.payload.type).toBe('realtime:start');
    expect(envelope.payload.payload?.sourceOrgId).toBe('org-src');
    expect(envelope.payload.payload?.targetOrgId).toBe('org-tgt');
    expect(envelope.payload.payload?.watchedObjects).toEqual(['Account', 'Contact']);
    expect(envelope.payload.payload?.apply).toEqual([]);
    expect(useCDCLiveStore.getState().status).toBe('connecting');
  });

  it('asks the host to write only the auto-synced objects that have a match', () => {
    const store = useCDCLiveStore.getState();
    store.setWatchedObjects(['Account', 'Contact', 'Lead']);
    store.toggleAutoSync('Account', { kind: 'externalId', field: 'Ext__c' });
    store.setApplyDeletes('Account', true);
    store.toggleAutoSync('Contact');
    store.toggleAutoSync('Case', { kind: 'id' });

    store.startStream();

    const envelope = mockPostMessage.mock.calls[0][0] as PostedEnvelope;
    // Contact waits for a match; Case is no longer watched.
    expect(envelope.payload.payload?.apply).toEqual([
      {
        objectApiName: 'Account',
        match: { kind: 'externalId', field: 'Ext__c' },
        applyDeletes: true,
        conflictStrategy: 'source_wins',
      },
    ]);
  });

  it('asks each object written for the conflict strategy picked for it', () => {
    const store = useCDCLiveStore.getState();
    store.setOrgs('org-src', 'org-tgt');
    store.setWatchedObjects(['Account', 'Contact']);
    store.toggleAutoSync('Account', { kind: 'id' });
    store.toggleAutoSync('Contact', { kind: 'id' });
    store.setConflictStrategy('Contact', 'target_wins');

    store.startStream();

    const sent = (mockPostMessage.mock.calls[0][0] as PostedEnvelope).payload.payload;
    // Two strategies used to put the whole session in manual, without a word.
    expect(
      (sent?.apply as Array<{ objectApiName: string; conflictStrategy: string }>).map((a) => [
        a.objectApiName,
        a.conflictStrategy,
      ]),
    ).toEqual([
      ['Account', 'source_wins'],
      ['Contact', 'target_wins'],
    ]);
  });

  it('asks the host to neutralize emails and phone numbers unless the session keeps them', () => {
    const store = useCDCLiveStore.getState();
    store.setWatchedObjects(['Contact']);
    store.toggleAutoSync('Contact', { kind: 'id' });

    store.startStream();
    expect(
      (mockPostMessage.mock.calls[0][0] as PostedEnvelope).payload.payload?.keepContactPoints,
    ).toBeUndefined();

    store.setKeepContactPoints(true);
    useCDCLiveStore.getState().startStream();
    expect(
      (mockPostMessage.mock.calls[1][0] as PostedEnvelope).payload.payload?.keepContactPoints,
    ).toBe(true);
  });

  it('changes the match of an applied object, and of no other', () => {
    const store = useCDCLiveStore.getState();
    store.toggleAutoSync('Account', { kind: 'id' });

    store.setMatch('Account', { kind: 'syncConfig', configId: 'cfg-1' });
    store.setMatch('Contact', { kind: 'id' });

    expect(useCDCLiveStore.getState().autoSyncObjects).toEqual({
      Account: {
        enabled: true,
        conflictStrategy: 'source_wins',
        match: { kind: 'syncConfig', configId: 'cfg-1' },
        applyDeletes: false,
      },
    });
  });

  /** A message from the host, as the window receives it. */
  const fromHost = (type: string, payload: Record<string, unknown>): void => {
    window.dispatchEvent(new MessageEvent('message', { data: { type, payload } }));
  };

  it('keeps as the session’s target the org its start named, whatever is picked once it runs', () => {
    // The pickers can change while a session runs: the org it writes to is
    // the one its start request named.
    const store = useCDCLiveStore.getState();
    store.setOrgs('org-src', 'org-tgt');
    store.startStream();
    expect(useCDCLiveStore.getState().sessionTargetOrgId).toBeNull();
    store.setOrgs('org-src', 'org-other');
    fromHost('realtime:started', { success: true, sessionId: 'session-1' });
    expect(useCDCLiveStore.getState().sessionTargetOrgId).toBe('org-tgt');

    useCDCLiveStore.getState().setOrgs('org-src', 'org-later');
    expect(useCDCLiveStore.getState().sessionTargetOrgId).toBe('org-tgt');
    // A status of the same session leaves it; the session's end too.
    fromHost('realtime:status:response', { status: 'syncing', sessionId: 'session-1' });
    fromHost('realtime:stopped', {});
    expect(useCDCLiveStore.getState().sessionTargetOrgId).toBe('org-tgt');
  });

  it('takes the notes a session stopped with, those of its last batch among them', () => {
    fromHost('realtime:started', { success: true, sessionId: 'session-1', notes: ['One went'] });
    fromHost('realtime:stopped', { sessionId: 'session-1', notes: ['Two went'] });
    expect(useCDCLiveStore.getState().notes).toEqual(['Two went']);

    fromHost('realtime:stopped', { sessionId: 'session-1' });
    expect(useCDCLiveStore.getState().notes).toEqual(['Two went']);
  });

  it('keeps with each change of the feed when its session started', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-30T14:00:00.000Z') });
    try {
      const store = useCDCLiveStore.getState();
      const starts = (): Array<string | undefined> =>
        useCDCLiveStore.getState().events.map((event) => event.sessionStartedAt);
      store.setOrgs('src-org', 'tgt-org');
      store.startStream();
      fromHost('realtime:started', { success: true, sessionId: 'session-1' });
      store.pushEvents([makeMockEvent(1)]);
      fromHost('realtime:stopped', { sessionId: 'session-1' });

      vi.setSystemTime(Date.parse('2026-12-30T15:00:00.000Z'));
      store.startStream();
      // Its first changes can come before the answer that names it.
      store.pushEvents([makeMockEvent(2)]);
      fromHost('realtime:started', { success: true, sessionId: 'session-2' });
      store.pushEvents([makeMockEvent(3)]);
      expect(starts()).toEqual([
        '2026-12-30T14:00:00.000Z',
        '2026-12-30T15:00:00.000Z',
        '2026-12-30T15:00:00.000Z',
      ]);

      // Another panel's: the host says when, and its word on this one changes nothing.
      const status = { status: 'syncing', watchedObjects: [] };
      const at = '2026-12-30T16:00:00.000Z';
      fromHost('realtime:status:response', { ...status, sessionId: 'session-2', startedAt: at });
      store.pushEvents([makeMockEvent(4)]);
      fromHost('realtime:status:response', { ...status, sessionId: 'session-3', startedAt: at });
      store.pushEvents([makeMockEvent(5)]);
      expect(starts().slice(3)).toEqual(['2026-12-30T15:00:00.000Z', at]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('knows no target for a refused start, nor for a session this panel did not start', () => {
    const store = useCDCLiveStore.getState();
    store.setOrgs('org-src', 'org-tgt');
    store.startStream();
    fromHost('realtime:started', { success: false, error: 'refused' });
    expect(useCDCLiveStore.getState().sessionTargetOrgId).toBeNull();

    useCDCLiveStore.getState().startStream();
    fromHost('realtime:started', { success: true, sessionId: 'session-1' });
    expect(useCDCLiveStore.getState().sessionTargetOrgId).toBe('org-tgt');
    // Another session, learned from the host's status: not the one started here.
    fromHost('realtime:status:response', { status: 'syncing', sessionId: 'session-2' });
    expect(useCDCLiveStore.getState().sessionTargetOrgId).toBeNull();
  });

  it('learns the target of a session that outlived a reload from the host’s status', () => {
    // A panel opened again since the session started never sent its start:
    // only the host can say the org it writes to.
    fromHost('realtime:status:response', {
      status: 'syncing',
      sessionId: 'session-1',
      targetOrgId: 'org-tgt',
    });
    expect(useCDCLiveStore.getState().sessionId).toBe('session-1');
    expect(useCDCLiveStore.getState().sessionTargetOrgId).toBe('org-tgt');

    // The host's word holds over the target recorded for an earlier session.
    fromHost('realtime:status:response', {
      status: 'syncing',
      sessionId: 'session-2',
      targetOrgId: 'org-other',
    });
    expect(useCDCLiveStore.getState().sessionTargetOrgId).toBe('org-other');

    // A status that names no target, from a host that did not say it, leaves
    // the session's as it was; one of another session clears it.
    fromHost('realtime:status:response', { status: 'connecting', sessionId: 'session-2' });
    expect(useCDCLiveStore.getState().sessionTargetOrgId).toBe('org-other');
    fromHost('realtime:status:response', { status: 'syncing', sessionId: 'session-3' });
    expect(useCDCLiveStore.getState().sessionTargetOrgId).toBeNull();
  });

  it('knows the last cut of the session’s connection from its status, and none for the next session', () => {
    const since = '2026-09-23T12:00:00.000Z';
    const session = { sessionId: 'session-1', watchedObjects: ['Lead'] };
    fromHost('realtime:status:response', { ...session, status: 'connecting', cut: { since } });
    expect(useCDCLiveStore.getState()).toMatchObject({ status: 'connecting', cut: { since } });

    const over = { since, backAt: '2026-09-23T12:03:00.000Z' };
    fromHost('realtime:status:response', { ...session, status: 'syncing', cut: over });
    expect(useCDCLiveStore.getState()).toMatchObject({ status: 'syncing', cut: over });

    useCDCLiveStore.getState().startStream();
    expect(useCDCLiveStore.getState().cut).toBeNull();
    // Cut as it started, then started: nothing was missed.
    fromHost('realtime:status:response', { ...session, status: 'connecting', cut: { since } });
    fromHost('realtime:started', { success: true, ...session });
    expect(useCDCLiveStore.getState()).toMatchObject({ status: 'syncing', cut: null });
  });

  /** What the host says a session writes: Lead by its Id, held on a collision. */
  const LEAD_APPLIED = {
    objectApiName: 'Lead',
    match: { kind: 'id' },
    applyDeletes: false,
    conflictStrategy: 'manual',
  };

  it('learns what a session writes, and between which orgs, from the host’s status', () => {
    fromHost('realtime:status:response', {
      status: 'syncing',
      sessionId: 'session-1',
      watchedObjects: ['Lead', 'Contact'],
      sourceOrgId: 'org-src',
      targetOrgId: 'org-tgt',
      apply: [LEAD_APPLIED],
      keepContactPoints: true,
    });

    let state = useCDCLiveStore.getState();
    expect(state.sessionSourceOrgId).toBe('org-src');
    expect(state.autoSyncObjects).toEqual({
      Lead: {
        enabled: true,
        match: { kind: 'id' },
        applyDeletes: false,
        conflictStrategy: 'manual',
      },
    });
    expect(state.keepContactPoints).toBe(true);

    // A status that does not say it leaves what is known; another session's source is not this one's.
    fromHost('realtime:status:response', { status: 'connecting', sessionId: 'session-1' });
    expect(useCDCLiveStore.getState().sessionSourceOrgId).toBe('org-src');
    expect(Object.keys(useCDCLiveStore.getState().autoSyncObjects)).toEqual(['Lead']);
    fromHost('realtime:status:response', { status: 'syncing', sessionId: 'session-2' });
    state = useCDCLiveStore.getState();
    expect(state.sessionSourceOrgId).toBeNull();
  });

  it('leaves nothing ticked for the orgs picked when a session of others ends, and the choices of its own', () => {
    const store = useCDCLiveStore.getState();
    const running = {
      status: 'syncing',
      sessionId: 'session-1',
      watchedObjects: ['Lead'],
      sourceOrgId: 'org-src',
      targetOrgId: 'org-tgt',
      apply: [LEAD_APPLIED],
    };
    store.setOrgs('org-src', 'org-tgt');
    fromHost('realtime:status:response', running);
    fromHost('realtime:stopped', {});
    expect(useCDCLiveStore.getState().watchedObjects).toEqual(['Lead']);
    expect(Object.keys(useCDCLiveStore.getState().autoSyncObjects)).toEqual(['Lead']);

    // Those of another pair would have been written to the target picked now.
    for (const ending of ['stopped', 'gave up']) {
      store.setOrgs('org-src', 'org-other');
      fromHost('realtime:status:response', running);
      expect(useCDCLiveStore.getState().watchedObjects).toEqual(['Lead']);
      if (ending === 'stopped') fromHost('realtime:stopped', {});
      else fromHost('realtime:status:response', { ...running, status: 'error', error: 'closed' });
      expect(useCDCLiveStore.getState().watchedObjects).toEqual([]);
      expect(useCDCLiveStore.getState().autoSyncObjects).toEqual({});
    }
  });

  it('starts under no name of the session that gave up before it', () => {
    fromHost('realtime:status:response', {
      status: 'error',
      sessionId: 'session-1',
      error: 'closed',
    });
    useCDCLiveStore.getState().startStream();
    expect(useCDCLiveStore.getState().sessionId).toBeNull();
  });

  describe('the answer to a start', () => {
    /** A message of the host that answers the request `correlationId`. */
    const answering = (correlationId: string, payload: Record<string, unknown>): void => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'realtime:started', correlationId, payload },
        }),
      );
    };
    const starting = {
      status: 'connecting',
      sessionId: 'session-1',
      watchedObjects: [],
      sourceOrgId: 'org-src',
      targetOrgId: 'org-tgt',
      apply: [LEAD_APPLIED],
    };
    const stopped = { success: false, stopped: true, sessionId: 'session-1' };
    const askedStatus = (): number =>
      mockPostMessage.mock.calls.filter(
        ([sent]) => (sent as PostedEnvelope).payload.type === 'realtime:status',
      ).length;

    it('that was stopped before it leaves the session ended, and nothing wrong', () => {
      fromHost('realtime:status:response', starting);
      useCDCLiveStore.getState().stopStream();
      fromHost('realtime:stopped', { sessionId: 'session-1' });
      answering('another-panel', stopped);
      expect(useCDCLiveStore.getState()).toMatchObject({
        status: 'disconnected',
        sessionId: null,
        error: null,
      });
    });

    it('ends no wait but its own: the next start, asked meanwhile, goes on', () => {
      const store = useCDCLiveStore.getState();
      store.setOrgs('org-src', 'org-tgt');
      store.startStream();
      const pending = useCDCLiveStore.getState().pendingStartId;

      answering('another-panel', stopped);
      expect(useCDCLiveStore.getState()).toMatchObject({
        status: 'connecting',
        pendingStartId: pending,
      });

      answering(String(pending), { success: true, sessionId: 'session-2' });
      expect(useCDCLiveStore.getState()).toMatchObject({
        status: 'syncing',
        sessionId: 'session-2',
        sessionSourceOrgId: 'org-src',
      });
      expect(askedStatus()).toBe(0);
    });

    it('asked by a panel closed since keeps the orgs the host named, and has it say what runs', () => {
      fromHost('realtime:status:response', starting);

      answering('another-panel', {
        success: true,
        sessionId: 'session-1',
        watchedObjects: ['Lead'],
      });

      expect(useCDCLiveStore.getState()).toMatchObject({
        status: 'syncing',
        sessionId: 'session-1',
        sessionSourceOrgId: 'org-src',
        sessionTargetOrgId: 'org-tgt',
      });
      expect(askedStatus()).toBe(1);
    });
  });

  it('reads what the host refused and settled for off realtime:started', () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'realtime:started',
          payload: {
            success: true,
            sessionId: 'session-1',
            watchedObjects: ['Lead'],
            refused: [{ objectApiName: 'Account', reason: '403::refused' }],
            notes: ['Lead: replayed from the oldest event held.'],
          },
        },
      }),
    );

    const state = useCDCLiveStore.getState();
    expect(state.status).toBe('syncing');
    expect(state.sessionId).toBe('session-1');
    expect(state.refused).toEqual([{ objectApiName: 'Account', reason: '403::refused' }]);
    expect(state.notes).toEqual(['Lead: replayed from the oldest event held.']);
    expect(state.error).toBeNull();
  });

  it('reads off realtime:started, and off a status a reopened panel asks, the encrypted fields the changes go without', () => {
    const encryptedLeftOut = [{ objectApiName: 'Contact', fields: ['SSN__c'] }];
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'realtime:started',
          payload: { success: true, sessionId: 'session-1', encryptedLeftOut },
        },
      }),
    );
    expect(useCDCLiveStore.getState().encryptedLeftOut).toEqual(encryptedLeftOut);

    useCDCLiveStore.setState({ encryptedLeftOut: [] });
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'realtime:status:response',
          payload: { status: 'syncing', sessionId: 'session-1', encryptedLeftOut },
        },
      }),
    );
    expect(useCDCLiveStore.getState().encryptedLeftOut).toEqual(encryptedLeftOut);
  });

  it('ends the wait for its own start on an error answering it, and only then', () => {
    useCDCLiveStore.getState().setWatchedObjects(['Lead']);
    useCDCLiveStore.getState().startStream();
    const envelope = mockPostMessage.mock.calls[0][0] as PostedEnvelope & {
      payload: { id: string };
    };

    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'realtime:error',
          correlationId: 'someone-elses-request',
          payload: { message: 'not mine' },
        },
      }),
    );
    expect(useCDCLiveStore.getState().status).toBe('connecting');

    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'realtime:error',
          correlationId: envelope.payload.id,
          payload: { message: 'Invalid payload — apply: Every applied object must be watched.' },
        },
      }),
    );
    expect(useCDCLiveStore.getState().status).toBe('error');
    expect(useCDCLiveStore.getState().error).toBe(
      'Invalid payload — apply: Every applied object must be watched.',
    );
  });

  it('says in the words of the page that a certificate kept its start from an org', () => {
    useCDCLiveStore.getState().setWatchedObjects(['Lead']);
    useCDCLiveStore.getState().startStream();
    const { payload } = mockPostMessage.mock.calls[0][0] as PostedEnvelope & {
      payload: { id: string };
    };

    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'realtime:error', correlationId: payload.id, payload: CERTIFICATE_REFUSED },
      }),
    );

    expect(useCDCLiveStore.getState().error).toBe(CERTIFICATE_REFUSED_SAID);
  });

  it('says so of a start the host answers as refused', () => {
    const { message, code, connection } = CERTIFICATE_REFUSED;
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'realtime:started',
          payload: { success: false, error: message, code, connection },
        },
      }),
    );

    expect(useCDCLiveStore.getState()).toMatchObject({
      status: 'error',
      error: CERTIFICATE_REFUSED_SAID,
    });
  });

  it('says after what the host says of a session it could not reopen what kept it from the org', () => {
    const { code, connection } = CERTIFICATE_REFUSED;
    const error = 'The connection was closed and could not be reopened.';
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'realtime:status:response',
          payload: { status: 'error', sessionId: 'session-9', error, code, connection },
        },
      }),
    );

    expect(useCDCLiveStore.getState().error).toBe(`${error} ${CERTIFICATE_REFUSED_SAID}`);
  });

  it('learns the session a reloaded panel did not start, and what went wrong with it', () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'realtime:status:response',
          payload: {
            status: 'connecting',
            sessionId: 'session-9',
            watchedObjects: ['Lead', 'Contact'],
            error: 'The connection to the source org was closed (401); reconnecting.',
          },
        },
      }),
    );

    let state = useCDCLiveStore.getState();
    expect(state.sessionId).toBe('session-9');
    expect(state.watchedObjects).toEqual(['Lead', 'Contact']);
    expect(state.status).toBe('connecting');
    expect(state.error).toContain('reconnecting');

    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'realtime:status:response',
          payload: { status: 'syncing', sessionId: 'session-9' },
        },
      }),
    );
    state = useCDCLiveStore.getState();
    expect(state.status).toBe('syncing');
    expect(state.error).toBeNull();
  });

  it('puts a conflict back to undecided when the host could not apply the decision', () => {
    useConflictStore.setState({ conflicts: [] });
    useConflictStore.getState().addConflict({
      id: 'Lead:00Q1:9',
      objectApiName: 'Lead',
      recordId: '00Q1',
      conflictType: 'edit/edit',
      sourceValues: { Title: 'A' },
      targetValues: { Title: 'B' },
      conflictFields: ['Title'],
      timestamp: '2026-09-23T11:00:00.000Z',
      resolved: false,
    });
    useConflictStore.getState().resolveConflict('Lead:00Q1:9', 'source_wins');
    expect(useConflictStore.getState().conflicts[0].resolved).toBe(true);

    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'realtime:conflict-resolved',
          payload: { conflictId: 'Lead:00Q1:9', resolution: 'source_wins', success: false },
        },
      }),
    );

    expect(useConflictStore.getState().conflicts[0]).toMatchObject({
      resolved: false,
      resolution: undefined,
    });
  });

  it('notes a decision the host settled without a write, and none it wrote', () => {
    const decided = (id: string) => ({
      id,
      objectApiName: 'Lead',
      recordId: '00Q1',
      conflictType: 'edit/edit' as const,
      sourceValues: { Title: 'a' },
      targetValues: { Title: 'b' },
      conflictFields: ['Title'],
      timestamp: '2026-09-23T11:00:00.000Z',
      resolved: true,
    });
    useConflictStore.setState({ conflicts: [decided('Lead:00Q1:1'), decided('Lead:00Q1:2')] });

    const answer = (conflictId: string, resolvedValues: Record<string, unknown>): void =>
      fromHost('realtime:conflict-resolved', {
        conflictId,
        resolution: 'manual',
        success: true,
        resolvedValues,
      });
    answer('Lead:00Q1:1', {});
    answer('Lead:00Q1:2', { Title: 'a', Id: '00Q1' });

    expect(useConflictStore.getState().conflicts.map((c) => c.nothingWritten)).toEqual([
      true,
      undefined,
    ]);
  });

  describe('a decision on many held changes', () => {
    const held = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `Contact:003${i}:${i}`,
        objectApiName: 'Contact',
        recordId: `003${i}`,
        conflictType: 'edit/edit' as const,
        sourceValues: { Title: 'a' },
        targetValues: { Title: 'b' },
        conflictFields: ['Title'],
        timestamp: '2026-09-23T11:00:00.000Z',
        resolved: false,
      }));
    const sent = (type: string) =>
      mockPostMessage.mock.calls
        .map(
          ([envelope]) =>
            (envelope as PostedEnvelope).payload as {
              id: string;
              type: string;
              payload?: Record<string, unknown>;
            },
        )
        .filter((message) => message.type === type);
    const fromHost = (data: Record<string, unknown>) =>
      window.dispatchEvent(new MessageEvent('message', { data }));

    it('goes in one message, whatever the number of changes', () => {
      // One message each, the host took the first 100 and dropped the rest,
      // which the tab showed decided.
      useConflictStore.setState({ conflicts: held(300) });

      useConflictStore.getState().resolveAllSource();

      expect(sent('realtime:resolve-conflict')).toEqual([]);
      const [bulk] = sent('realtime:resolve-conflicts');
      expect(bulk.payload).toEqual({
        conflictIds: held(300).map((c) => c.id),
        resolution: 'source_wins',
      });
    });

    it('puts back undecided the changes of a decision the host dropped', () => {
      useConflictStore.setState({ conflicts: held(3) });
      useConflictStore.getState().resolveConflict('Contact:0030:0', 'source_wins');
      useConflictStore.getState().resolveAllTarget();
      const [bulk] = sent('realtime:resolve-conflicts');

      fromHost({
        type: 'bridge:error',
        correlationId: bulk.id,
        payload: { reason: 'rate-limited', details: 'dropped' },
      });

      expect(unresolvedCount(useConflictStore.getState().conflicts)).toBe(2);
      const [one] = sent('realtime:resolve-conflict');
      fromHost({
        type: 'bridge:error',
        correlationId: one.id,
        payload: { reason: 'rate-limited', details: 'dropped' },
      });
      expect(unresolvedCount(useConflictStore.getState().conflicts)).toBe(3);
    });
  });

  it('should update status via setStatus', () => {
    useCDCLiveStore.getState().setStatus('syncing');
    expect(useCDCLiveStore.getState().status).toBe('syncing');

    useCDCLiveStore.getState().setStatus('error');
    expect(useCDCLiveStore.getState().status).toBe('error');
  });

  it('should set orgs via setOrgs', () => {
    useCDCLiveStore.getState().setOrgs('src-1', 'tgt-1');

    const state = useCDCLiveStore.getState();
    expect(state.sourceOrgId).toBe('src-1');
    expect(state.targetOrgId).toBe('tgt-1');
  });

  it('should post an enveloped realtime:stop message when stopStream is called', () => {
    useCDCLiveStore.getState().stopStream();

    expect(mockPostMessage).toHaveBeenCalledTimes(1);
    const envelope = mockPostMessage.mock.calls[0][0] as PostedEnvelope;
    expect(envelope.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(envelope.payload.type).toBe('realtime:stop');
  });

  it('keeps with a held deletion what the target would delete along with the record', () => {
    useConflictStore.setState({ conflicts: [] });
    const goesAlong = [{ objectApiName: 'Task', records: 2 }];
    const held = { objectApiName: 'Account', changeType: 'DELETE', replayId: 7 };

    fromHost('realtime:conflict', { ...held, recordIds: ['001A'], goesAlong });
    fromHost('realtime:conflict', { ...held, recordIds: ['001B'], goesAlongUnread: 'Cut' });

    const [told, unread] = useConflictStore.getState().conflicts;
    expect(told).toMatchObject({ conflictType: 'delete/edit', goesAlong });
    expect(unread).toMatchObject({ goesAlongUnread: 'Cut' });
  });

  it('should forward realtime:conflict messages to useConflictStore', () => {
    // Reset conflict store
    useConflictStore.setState({
      conflicts: [],
      selectedConflictId: null,
      filterObject: null,
      filterType: null,
    });

    // Simulate a realtime:conflict message from the extension
    const conflictPayload = {
      objectApiName: 'Account',
      recordIds: ['001000000000001'],
      changeType: 'UPDATE',
      sourceValues: { Name: 'Source Name', Industry: 'Tech' },
      targetValues: { Name: 'Target Name', Industry: 'Tech' },
      replayId: 42,
      targetLastModified: '2026-03-27T12:00:00Z',
    };

    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'realtime:conflict', payload: conflictPayload },
      }),
    );

    const conflicts = useConflictStore.getState().conflicts;
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].id).toBe('Account:001000000000001:42');
    expect(conflicts[0].objectApiName).toBe('Account');
    expect(conflicts[0].recordId).toBe('001000000000001');
    expect(conflicts[0].conflictType).toBe('edit/edit');
    expect(conflicts[0].conflictFields).toContain('Name');
    expect(conflicts[0].conflictFields).not.toContain('Industry'); // Same value, not a conflict
    expect(conflicts[0].resolved).toBe(false);
    expect(conflicts[0].timestamp).toBe('2026-03-27T12:00:00Z');
  });

  it('shows the changes the session holds already when the panel opens on it, each once', () => {
    useConflictStore.setState({ conflicts: [] });
    const held = [41, 42].map((replayId) => ({
      objectApiName: 'Account',
      recordIds: ['001000000000001'],
      changeType: 'UPDATE',
      recordName: 'Edited',
      sourceValues: { Name: `New ${replayId}` },
      targetValues: { Name: 'Edited' },
      replayId,
      targetLastModified: '2026-03-27T12:00:00Z',
    }));
    const arrives = (type: string, payload: unknown): void => {
      window.dispatchEvent(new MessageEvent('message', { data: { type, payload } }));
    };

    arrives('realtime:conflict', held[1]);
    arrives('realtime:status:response', {
      status: 'syncing',
      sessionId: 's-1',
      watchedObjects: ['Account'],
      held,
    });

    const { conflicts } = useConflictStore.getState();
    expect(conflicts.map((conflict) => conflict.id)).toEqual([
      'Account:001000000000001:42',
      'Account:001000000000001:41',
    ]);
    expect(conflicts[1]).toMatchObject({
      recordName: 'Edited',
      conflictType: 'edit/edit',
      conflictFields: ['Name'],
      resolved: false,
    });
  });

  // A change the org sent as a gap, values left out, is held as the change it
  // stands for: a held GAP_DELETE showed as an edit, whose Apply resolution
  // the host refuses for a deletion.
  it.each([
    ['GAP_DELETE', 'delete/edit'],
    ['GAP_CREATE', 'create/edit'],
    ['GAP_UPDATE', 'edit/edit'],
    ['DELETE', 'delete/edit'],
  ])('shows a held %s as a %s conflict', (changeType, conflictType) => {
    useConflictStore.setState({ conflicts: [] });

    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'realtime:conflict',
          payload: {
            objectApiName: 'Account',
            recordIds: ['001000000000001'],
            changeType,
            sourceValues: {},
            targetValues: {},
            replayId: 43,
            targetLastModified: '2026-03-27T12:00:00Z',
          },
        },
      }),
    );

    expect(useConflictStore.getState().conflicts[0]?.conflictType).toBe(conflictType);
  });
});
