import { describe, it, expect, vi } from 'vitest';
import { CdcSubscription } from './CdcSubscription';
import { SubscriptionRefused, type CometdTransport } from './cometdTransport';
import type { ChangeEvent } from './changeEvent';
import { sayIn } from '../../test/sayIn';

/** A transport the test drives: what the org accepts, and what it sends. */
function mockTransport(
  refuse: (channel: string, from: number) => string | undefined = () => undefined,
) {
  const handlers = new Map<string, (message: unknown) => void>();
  const subscribe = vi.fn(
    async (channel: string, from: number, onMessage: (message: unknown) => void) => {
      const answer = refuse(channel, from);
      if (answer) throw new SubscriptionRefused(channel, answer);
      handlers.set(channel, onMessage);
    },
  );
  const transport: CometdTransport = {
    subscribe,
    onDown: vi.fn(),
    onNetwork: () => undefined,
    heardAt: () => undefined,
    disconnect: vi.fn(),
  };
  const send = (channel: string, message: unknown): void => handlers.get(channel)?.(message);
  return { transport, subscribe, send };
}

function replayStore(stored: Record<string, number> = {}) {
  return { get: (channel: string) => stored[channel] };
}

const leadUpdate = {
  event: { replayId: 5 },
  payload: {
    ChangeEventHeader: {
      entityName: 'Lead',
      changeType: 'UPDATE',
      recordIds: ['00Q000000000001AAA'],
      commitTimestamp: 1_790_000_000_000,
      changedFields: ['Title'],
    },
    Title: 'Buyer',
  },
};

describe('CdcSubscription', () => {
  it('subscribes each object from where the last session stopped, new events otherwise', async () => {
    const { transport, subscribe } = mockTransport();
    const subscription = new CdcSubscription({
      transport,
      replayStore: replayStore({ '/data/LeadChangeEvent': 30_071_891 }),
      onEvent: vi.fn(),
      onUnreadable: vi.fn(),
    });

    const outcome = await subscription.open(['Lead', 'Contact']);

    expect(outcome).toEqual({ subscribed: ['Lead', 'Contact'], refused: [], notes: [] });
    expect(subscribe.mock.calls.map(([channel, from]) => [channel, from])).toEqual([
      ['/data/LeadChangeEvent', 30_071_891],
      ['/data/ContactChangeEvent', -1],
    ]);
  });

  it('closed while it opens, subscribes nothing more and closes the connection once it answers', async () => {
    // Faye ignores a disconnect while it connects, and connects again for a
    // subscription asked after one: the stream stayed open, read by nobody.
    const { transport, subscribe } = mockTransport();
    let answer: () => void = () => {};
    subscribe.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          answer = resolve;
        }),
    );
    const markSince = vi.fn();
    const subscription = new CdcSubscription({
      transport,
      replayStore: { ...replayStore(), markSince },
      onEvent: vi.fn(),
      onUnreadable: vi.fn(),
    });

    const opening = subscription.open(['Lead', 'Contact']);
    subscription.close();
    expect(transport.disconnect).toHaveBeenCalledTimes(1);
    answer();

    expect(await opening).toEqual({ subscribed: [], refused: [], notes: [] });
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(transport.disconnect).toHaveBeenCalledTimes(2);
    // Read by nobody, the channel is not one a session listened to.
    expect(markSince).not.toHaveBeenCalled();
  });

  it('replays a channel that had no change since it was first listened to, from then', async () => {
    // Listened to from the next event, a quiet channel stored no point, and
    // the next session started it at new events again: what was changed
    // while nothing listened was never received.
    const { transport, subscribe, send } = mockTransport();
    const onEvent = vi.fn();
    const since = new Map([['/data/LeadChangeEvent', 1_790_000_000_000]]);
    const subscription = new CdcSubscription({
      transport,
      replayStore: { get: () => undefined, since: (channel: string) => since.get(channel) },
      onEvent,
      onUnreadable: vi.fn(),
      now: () => 1_790_000_002_000,
    });

    const outcome = await subscription.open(['Lead']);
    const at = (commitTimestamp: number, replayId: number) => ({
      ...leadUpdate,
      event: { replayId },
      payload: {
        ...leadUpdate.payload,
        ChangeEventHeader: { ...leadUpdate.payload.ChangeEventHeader, commitTimestamp },
      },
    });
    // Ten minutes and more before it: never asked for. Within them, the org's
    // clock may run behind this machine's.
    send('/data/LeadChangeEvent', at(1_790_000_000_000 - 11 * 60_000, 3));
    send('/data/LeadChangeEvent', at(1_790_000_001_000, 4));

    expect(subscribe.mock.calls.map(([, from]) => from)).toEqual([-2]);
    expect(outcome.notes).toEqual([]);
    // What was made before it was first listened to was never asked for.
    expect(onEvent.mock.calls.map(([event]) => (event as ChangeEvent).replayId)).toEqual([4]);
  });

  it('stores as a quiet channel’s point the latest change it left out, before the first it hands on or at its close', async () => {
    // Nothing handed on stored no point: each start asked the org for every
    // change it holds again, and left them all out again.
    const { transport, send } = mockTransport();
    const steps: string[] = [];
    const subscription = new CdcSubscription({
      transport,
      replayStore: {
        get: () => undefined,
        since: () => 1_790_000_000_000,
        save: (positions) => {
          for (const [channel, replayId] of positions) steps.push(`save ${channel} ${replayId}`);
        },
      },
      onEvent: (event) => steps.push(`event ${event.channel} ${event.replayId}`),
      onUnreadable: vi.fn(),
      now: () => 1_790_000_002_000,
    });
    const at = (entityName: string, commitTimestamp: number, replayId: number) => ({
      event: { replayId },
      payload: {
        ...leadUpdate.payload,
        ChangeEventHeader: { ...leadUpdate.payload.ChangeEventHeader, entityName, commitTimestamp },
      },
    });
    const old = 1_790_000_000_000 - 60 * 60_000;

    await subscription.open(['Lead', 'Contact']);
    send('/data/LeadChangeEvent', at('Lead', old, 3));
    send('/data/LeadChangeEvent', at('Lead', old, 4));
    send('/data/LeadChangeEvent', at('Lead', 1_790_000_001_000, 6));
    send('/data/ContactChangeEvent', at('Contact', old, 7));
    subscription.close();

    expect(steps).toEqual([
      'save /data/LeadChangeEvent 4',
      'event /data/LeadChangeEvent 6',
      'save /data/ContactChangeEvent 7',
    ]);
  });

  it('notes when it first listens to a channel from its next event', async () => {
    const { transport } = mockTransport();
    const markSince = vi.fn();
    const subscription = new CdcSubscription({
      transport,
      replayStore: { get: () => undefined, since: () => undefined, markSince },
      onEvent: vi.fn(),
      onUnreadable: vi.fn(),
      now: () => 1_790_000_000_000,
    });

    await subscription.open(['Lead']);

    expect(markSince).toHaveBeenCalledWith('/data/LeadChangeEvent', 1_790_000_000_000);
  });

  it('says what a quiet channel lost when it was first listened to longer ago than the org keeps', async () => {
    const { transport, subscribe } = mockTransport();
    const subscription = new CdcSubscription({
      transport,
      replayStore: { get: () => undefined, since: () => 1_790_000_000_000 },
      onEvent: vi.fn(),
      onUnreadable: vi.fn(),
      now: () => 1_790_000_000_000 + 4 * 24 * 60 * 60_000,
    });

    const outcome = await subscription.open(['Lead']);

    expect(subscribe.mock.calls.map(([, from]) => from)).toEqual([-2]);
    expect(outcome.notes).toEqual([
      'Lead: no change had come when it was last listened to, more than three days ago, so ' +
        'every change the org still holds is replayed. Changes older than that were not ' +
        'received; a Sync run brings the target up to date.',
    ]);
  });

  it('keeps the org’s answer for an object it does not publish, and subscribes the rest', async () => {
    const { transport } = mockTransport((channel) =>
      channel === '/data/AccountChangeEvent'
        ? '403::User not allowed to subscribe CDC without required permissions'
        : undefined,
    );
    const subscription = new CdcSubscription({
      transport,
      replayStore: replayStore(),
      onEvent: vi.fn(),
      onUnreadable: vi.fn(),
    });

    const outcome = await subscription.open(['Account', 'Lead']);

    expect(outcome.subscribed).toEqual(['Lead']);
    expect(outcome.refused).toEqual([
      {
        objectApiName: 'Account',
        reason: '403::User not allowed to subscribe CDC without required permissions',
      },
    ]);
  });

  it('replays what the org still holds when the stored point is gone, and says so', async () => {
    const { transport, subscribe } = mockTransport((_channel, from) =>
      from === 12
        ? '400::The replayId {12} you provided was invalid. Please provide a valid ID, -2 to replay all events, or -1 to replay only new events.'
        : undefined,
    );
    const subscription = new CdcSubscription({
      transport,
      replayStore: replayStore({ '/data/LeadChangeEvent': 12 }),
      onEvent: vi.fn(),
      onUnreadable: vi.fn(),
    });

    const outcome = await subscription.open(['Lead']);

    expect(subscribe.mock.calls.map(([, from]) => from)).toEqual([12, -2]);
    expect(outcome.subscribed).toEqual(['Lead']);
    expect(outcome.notes).toHaveLength(1);
    expect(outcome.notes[0]).toContain('replay id 12');
    expect(outcome.notes[0]).toContain('up to three days');
  });

  it('says nothing lost of a channel whose last change is older than what the org holds, listened to since', async () => {
    // The org drops a change after three days, and refuses its replay id: all
    // it held was said to be what was left of a channel nothing changed in.
    const now = 1_790_000_000_000;
    const refused = '400::The replayId {12} you provided was invalid.';
    const { transport, subscribe, send } = mockTransport((_channel, from) =>
      from === 12 ? refused : undefined,
    );
    const onEvent = vi.fn();
    const replayStore = { get: () => 12, since: () => now - 60 * 60_000 };
    const subscription = new CdcSubscription({
      transport,
      replayStore,
      onEvent,
      onUnreadable: vi.fn(),
      now: () => now,
    });

    expect((await subscription.open(['Lead'])).notes).toEqual([]);
    expect(subscribe.mock.calls.map(([, from]) => from)).toEqual([12, -2]);
    const made = (replayId: number, commitTimestamp: number): unknown => ({
      event: { replayId },
      payload: {
        ...leadUpdate.payload,
        ChangeEventHeader: { ...leadUpdate.payload.ChangeEventHeader, commitTimestamp },
      },
    });
    // One it was there to receive is not handed on again, one made since is.
    send('/data/LeadChangeEvent', made(40, now - 5 * 60 * 60_000));
    send('/data/LeadChangeEvent', made(41, now - 60_000));
    expect(onEvent.mock.calls.map(([event]) => event.replayId)).toEqual([41]);
  });

  describe('until when a channel is known to have had no other change', () => {
    const LEADS = '/data/LeadChangeEvent';
    const NOW = 1_790_000_000_000;

    /** A subscription to Lead, closed once the org last answered at `heardAt`. */
    async function closed(options: {
      stored?: number;
      since?: number;
      heardAt?: number;
      received?: boolean;
      doneWith?: number;
    }): Promise<ReturnType<typeof vi.fn>> {
      let point = options.stored;
      const { transport, send } = mockTransport();
      transport.heardAt = () => options.heardAt;
      const quietUntil = vi.fn();
      const subscription = new CdcSubscription({
        transport,
        replayStore: { get: () => point, since: () => options.since, quietUntil },
        onEvent: vi.fn(),
        onUnreadable: vi.fn(),
        now: () => NOW,
      });
      await subscription.open(['Lead']);
      if (options.received) send(LEADS, leadUpdate);
      point = options.doneWith ?? point;
      subscription.close();
      return quietUntil;
    }

    it('is the org’s last answer, when it had none', async () => {
      const heardAt = NOW + 60_000;
      expect(await closed({ heardAt })).toHaveBeenCalledExactlyOnceWith(LEADS, heardAt);
      expect(await closed({})).not.toHaveBeenCalled();
    });

    it('is that too when each it had is done with, and is not said when one is not', async () => {
      const heardAt = NOW + 60_000;
      const received = { heardAt, received: true };
      expect(await closed({ ...received, doneWith: 5 })).toHaveBeenCalledTimes(1);
      expect(await closed(received)).not.toHaveBeenCalled();
      expect(await closed({ ...received, stored: 4 })).not.toHaveBeenCalled();
    });

    it('waits for what the org replays: it is not known yet right after it is asked', async () => {
      const soon = NOW + 60_000;
      const later = NOW + 20 * 60_000;
      expect(await closed({ stored: 4, heardAt: soon })).not.toHaveBeenCalled();
      expect(await closed({ stored: 4, heardAt: later })).toHaveBeenCalledTimes(1);
      expect(await closed({ since: NOW - 1, heardAt: soon })).not.toHaveBeenCalled();
      expect(await closed({ since: NOW - 1, heardAt: later })).toHaveBeenCalledTimes(1);
    });
  });

  it('says its notes in the language it is given', async () => {
    const { transport } = mockTransport((channel, from) =>
      channel === '/data/LeadChangeEvent' && from === 12
        ? '400::The replayId {12} you provided was invalid. Please provide a valid ID, -2 to replay all events, or -1 to replay only new events.'
        : undefined,
    );
    const now = Date.parse('2026-09-23T10:00:00.000Z');
    const subscription = new CdcSubscription({
      transport,
      replayStore: {
        ...replayStore({ '/data/LeadChangeEvent': 12 }),
        since: () => now - 5 * 24 * 60 * 60 * 1000,
      },
      onEvent: vi.fn(),
      onUnreadable: vi.fn(),
      now: () => now,
      say: sayIn('fr'),
    });

    const { notes } = await subscription.open(['Lead', 'Account']);

    expect(notes).toEqual([
      expect.stringMatching(/^Lead : l'org ne conserve plus le point .* \(replay id 12\)/),
      expect.stringMatching(
        /^Account : aucune modification n'était arrivée lors de la dernière écoute/,
      ),
    ]);
  });

  it('does not retry a refused channel as if its replay id were the problem', async () => {
    const { transport, subscribe } = mockTransport(
      () => '403::User not allowed to subscribe CDC without required permissions',
    );
    const subscription = new CdcSubscription({
      transport,
      replayStore: replayStore({ '/data/CaseChangeEvent': 99 }),
      onEvent: vi.fn(),
      onUnreadable: vi.fn(),
    });

    const outcome = await subscription.open(['Case']);

    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(outcome.refused).toHaveLength(1);
  });

  it('hands every change on, parsed, and reports a message that is not one', async () => {
    const { transport, send } = mockTransport();
    const onEvent = vi.fn<(event: ChangeEvent) => void>();
    const onUnreadable = vi.fn();
    const subscription = new CdcSubscription({
      transport,
      replayStore: replayStore(),
      onEvent,
      onUnreadable,
    });
    await subscription.open(['Lead']);

    send('/data/LeadChangeEvent', leadUpdate);
    send('/data/LeadChangeEvent', { event: { replayId: 6 } });

    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent.mock.calls[0][0]).toMatchObject({
      replayId: 5,
      objectApiName: 'Lead',
      values: { Title: 'Buyer' },
    });
    expect(onUnreadable).toHaveBeenCalledWith(
      '/data/LeadChangeEvent',
      expect.stringContaining('not a change event'),
    );
  });

  it('closes the connection under its subscriptions', async () => {
    const { transport } = mockTransport();
    const subscription = new CdcSubscription({
      transport,
      replayStore: replayStore(),
      onEvent: vi.fn(),
      onUnreadable: vi.fn(),
    });
    await subscription.open(['Lead']);

    subscription.close();

    expect(transport.disconnect).toHaveBeenCalledTimes(1);
  });
});
