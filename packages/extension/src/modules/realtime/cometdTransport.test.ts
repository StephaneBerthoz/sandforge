import { describe, it, expect, vi } from 'vitest';
import jsforce from 'jsforce';
import {
  fayeTransport,
  SubscriptionRefused,
  type BayeuxExtension,
  type BayeuxMessage,
  type StreamingClientFactory,
} from './cometdTransport';

/**
 * A Faye client that runs its extension the way Faye does: every message out
 * goes through `outgoing`, every answer in through `incoming`.
 */
function fakeStreaming(answer: (subscribe: BayeuxMessage) => BayeuxMessage) {
  let extension: BayeuxExtension | undefined;
  const sent: BayeuxMessage[] = [];
  const listeners = new Map<string, (message: unknown) => void>();
  const network = new Map<string, () => void>();
  const disconnect = vi.fn();
  const streaming: StreamingClientFactory = {
    createClient(extensions) {
      extension = extensions[0];
      return {
        subscribe(channel, onMessage) {
          listeners.set(channel, onMessage);
          return {
            then(onAccepted, onRefused) {
              extension?.outgoing(
                { channel: '/meta/subscribe', subscription: channel },
                (outgoing) => {
                  if (outgoing === null) return;
                  sent.push(outgoing);
                  extension?.incoming(answer(outgoing), (incoming) => {
                    if (incoming?.successful) onAccepted();
                    else onRefused({ message: 'Faye trims the answer' });
                  });
                },
              );
              return undefined;
            },
          };
        },
        on(event, listener) {
          network.set(event, listener);
        },
        removeListener(event, listener) {
          if (network.get(event) === listener) network.delete(event);
        },
        disconnect,
      };
    },
  };
  /** Deliver a message from the server, through the extension. */
  const deliver = (message: BayeuxMessage): void => {
    extension?.incoming(message, (incoming) => {
      if (incoming) listeners.get(incoming.channel)?.(incoming.data);
    });
  };
  /** What Faye says of its network. */
  const say = (event: 'transport:down' | 'transport:up'): void => network.get(event)?.();
  return { streaming, sent, deliver, disconnect, say, network };
}

const accept = (subscribe: BayeuxMessage): BayeuxMessage => ({
  channel: '/meta/subscribe',
  subscription: subscribe.subscription,
  successful: true,
});

describe('fayeTransport', () => {
  it('asks the org to replay each channel from its own point', async () => {
    const { streaming, sent } = fakeStreaming(accept);
    const transport = fayeTransport(streaming);

    await transport.subscribe('/data/LeadChangeEvent', 30_071_889, () => {});
    await transport.subscribe('/data/ContactChangeEvent', -1, () => {});

    expect(sent.map((m) => m.ext)).toEqual([
      { replay: { '/data/LeadChangeEvent': 30_071_889 } },
      { replay: { '/data/ContactChangeEvent': -1 } },
    ]);
  });

  it('refuses with the org’s own answer, code included', async () => {
    const { streaming } = fakeStreaming((subscribe) => ({
      channel: '/meta/subscribe',
      subscription: subscribe.subscription,
      successful: false,
      error: '403::User not allowed to subscribe CDC without required permissions',
    }));
    const transport = fayeTransport(streaming);

    const refusal = await transport
      .subscribe('/data/AccountChangeEvent', -1, () => {})
      .catch((err: unknown) => err);

    expect(refusal).toBeInstanceOf(SubscriptionRefused);
    expect((refusal as SubscriptionRefused).answer).toBe(
      '403::User not allowed to subscribe CDC without required permissions',
    );
    expect((refusal as SubscriptionRefused).replayIdRefused).toBe(false);
  });

  it('tells a refused replay id from a refused channel', () => {
    const refusal = new SubscriptionRefused(
      '/data/LeadChangeEvent',
      '400::The replayId {12} you provided was invalid. Please provide a valid ID, -2 to replay all events, or -1 to replay only new events.',
    );
    expect(refusal.replayIdRefused).toBe(true);
  });

  it('hands every change on, and resumes a re-subscription after the last one received', async () => {
    const { streaming, sent, deliver } = fakeStreaming(accept);
    const transport = fayeTransport(streaming);
    const received: unknown[] = [];
    await transport.subscribe('/data/LeadChangeEvent', -1, (m) => received.push(m));

    const data = { event: { replayId: 77 }, payload: {} };
    deliver({ channel: '/data/LeadChangeEvent', data });
    expect(received).toEqual([data]);

    // Faye re-subscribes by itself after a re-handshake; the replay map is
    // what that subscribe carries.
    await transport.subscribe('/data/LeadChangeEvent', 77, () => {});
    expect(sent[sent.length - 1].ext).toEqual({ replay: { '/data/LeadChangeEvent': 77 } });
  });

  it('reports a connection the org closed for good, once', async () => {
    const { streaming, deliver } = fakeStreaming(accept);
    const transport = fayeTransport(streaming);
    const down = vi.fn();
    transport.onDown(down);
    await transport.subscribe('/data/LeadChangeEvent', -1, () => {});

    // A transient failure is Faye's to retry.
    deliver({ channel: '/meta/connect', successful: false, advice: { reconnect: 'retry' } });
    expect(down).not.toHaveBeenCalled();

    deliver({
      channel: '/meta/handshake',
      successful: false,
      error: '403::Handshake denied',
      advice: { reconnect: 'none' },
    });
    deliver({ channel: '/meta/connect', successful: false, advice: { reconnect: 'none' } });
    expect(down).toHaveBeenCalledTimes(1);
    expect(down).toHaveBeenCalledWith('403::Handshake denied');
  });

  it('says the org answers no more, then that it does, and nothing of its first answer', () => {
    const { streaming, say } = fakeStreaming(accept);
    const transport = fayeTransport(streaming);
    const network: boolean[] = [];
    transport.onNetwork((answers) => network.push(answers));

    say('transport:up');
    expect(network).toEqual([]);
    say('transport:down');
    say('transport:up');
    expect(network).toEqual([false, true]);

    transport.disconnect();
    say('transport:down');
    expect(network).toEqual([false, true]);
  });

  it('dates the last answer of the org, whatever it answers', async () => {
    const { streaming, deliver } = fakeStreaming(accept);
    let now = 1_000;
    const transport = fayeTransport(streaming, () => now);
    expect(transport.heardAt()).toBeUndefined();

    await transport.subscribe('/data/LeadChangeEvent', -1, () => {});
    expect(transport.heardAt()).toBe(1_000);
    now = 2_000;
    deliver({ channel: '/meta/connect', successful: true });
    expect(transport.heardAt()).toBe(2_000);
  });

  it('once closed, hands no change on and asks for nothing: the connection opened since does', async () => {
    const { streaming, sent, deliver, disconnect, say } = fakeStreaming(accept);
    const transport = fayeTransport(streaming);
    const received: unknown[] = [];
    await transport.subscribe('/data/LeadChangeEvent', -1, (m) => received.push(m));
    transport.disconnect();

    deliver({ channel: '/data/LeadChangeEvent', data: { event: { replayId: 77 } } });
    void transport.subscribe('/data/ContactChangeEvent', -1, () => {});
    expect(received).toEqual([]);
    expect(sent).toHaveLength(1);
    // Ignored by a client that was shaking hands, the disconnect is said again.
    say('transport:up');
    expect(disconnect).toHaveBeenCalledTimes(2);
  });

  it('hears no more of the network once closed', () => {
    const { streaming, network } = fakeStreaming(accept);
    const transport = fayeTransport(streaming);
    expect([...network.keys()]).toEqual(['transport:down', 'transport:up']);
    transport.disconnect();
    // The other is kept for a client closed as it shook hands.
    expect([...network.keys()]).toEqual(['transport:up']);
  });

  it('disconnects the client it opened', () => {
    const { streaming, disconnect } = fakeStreaming(accept);
    fayeTransport(streaming).disconnect();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('disables the WebSocket transport as its extension is added, before the client chooses one', () => {
    // As jsforce makes a client: each extension added, Faye telling it of
    // the client, then the transport chosen.
    const said: string[] = [];
    const streaming: StreamingClientFactory = {
      createClient(extensions) {
        for (const extension of extensions) {
          extension.added?.({ disable: (feature) => said.push(`disable ${feature}`) });
        }
        said.push('choose a transport');
        return {
          subscribe: () => ({ then: () => undefined }),
          on: () => undefined,
          removeListener: () => undefined,
          disconnect: vi.fn(),
        };
      },
    };

    fayeTransport(streaming);

    expect(said).toEqual(['disable websocket', 'choose a transport']);
  });

  it('makes no WebSocket in the client jsforce makes: its refused try left a rejection nobody handled', () => {
    // The real client, over an org that is never reached: jsforce chooses
    // long-polling as it makes it, and Faye tried a WebSocket all the same.
    const conn = new jsforce.Connection({
      instanceUrl: 'https://org.invalid',
      accessToken: 'token',
      version: '62.0',
    });
    let made: { _dispatcher: { transports: Record<string, unknown>; _disabled: string[] } } = {
      _dispatcher: { transports: {}, _disabled: [] },
    };

    fayeTransport({
      createClient(extensions) {
        const client = conn.streaming.createClient(extensions as never);
        made = client as unknown as typeof made;
        return client as unknown as ReturnType<StreamingClientFactory['createClient']>;
      },
    });

    expect(made._dispatcher._disabled).toContain('websocket');
    expect(made._dispatcher.transports['websocket']).toBeUndefined();
  });
});
