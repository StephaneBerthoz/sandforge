/**
 * What the transport says of the network, over the client jsforce makes and an
 * org of this machine that stops answering, answers again, and forgets a
 * connection: what Faye does then is its own, which a fake of it guessed.
 */
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import jsforce from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fayeTransport,
  type BayeuxMessage,
  type CometdTransport,
  type FayeClientLike,
} from './cometdTransport';
import { RealtimeSession } from './RealtimeSession';
import { ReplayStore } from './ReplayStore';

const LEAD = '/data/LeadChangeEvent';

/** An org's Streaming API: long polling, each connect held open until something is sent. */
class StreamingOrg {
  readonly asked: string[] = [];
  /** Per subscription asked for, where it asks to be replayed from. */
  readonly from: unknown[] = [];
  private server: Server | undefined;
  private port = 0;
  private waiting: Array<{ response: ServerResponse; messages: BayeuxMessage[] }> = [];
  private clients = 0;
  /** Set to answer the next connect as an org that forgot its client. */
  forgets = false;
  /** Holds the answers to handshakes until called. */
  holdHandshake: Promise<void> | undefined;

  async start(): Promise<void> {
    this.server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => (body += chunk.toString()));
      request.on('end', () => void this.answer(body, response));
    });
    await new Promise<void>((resolve) => this.server?.listen(this.port, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  /** Cut: each request it holds is dropped, and none is taken. */
  async stop(): Promise<void> {
    const { server } = this;
    this.waiting = [];
    if (!server?.listening) return;
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  private async answer(body: string, response: ServerResponse): Promise<void> {
    const messages = [JSON.parse(body) as BayeuxMessage | BayeuxMessage[]].flat();
    this.asked.push(...messages.map(({ channel }) => channel));
    for (const { channel, subscription, ext } of messages) {
      const replay = ext?.['replay'] as Record<string, unknown> | undefined;
      if (channel === '/meta/subscribe') this.from.push(replay?.[subscription ?? '']);
    }
    if (messages.some(({ channel }) => channel === '/meta/handshake')) await this.holdHandshake;
    // A connect sent along with something else is not held open.
    if (messages.every(({ channel }) => channel === '/meta/connect') && !this.forgets) {
      this.waiting.push({ response, messages });
    } else {
      this.send(response, messages);
    }
  }

  /** Whether it holds a connect open: a cut then breaks it, and is noticed. */
  get holds(): boolean {
    return this.waiting.length > 0;
  }

  /** Answer each connect it holds, with the `changes` made since: none unless given. */
  answerConnects(changes: readonly unknown[] = []): void {
    const waiting = this.waiting.splice(0);
    for (const { response, messages } of waiting) this.send(response, messages, changes);
  }

  private send(
    response: ServerResponse,
    messages: BayeuxMessage[],
    changes: readonly unknown[] = [],
  ): void {
    response.setHeader('Content-Type', 'application/json');
    const answers = messages.map((message) => this.answerTo(message));
    response.end(JSON.stringify([...answers, ...changes.map((data) => ({ channel: LEAD, data }))]));
  }

  private answerTo({ channel, id, subscription }: BayeuxMessage): Record<string, unknown> {
    const answer = { channel, id, successful: true };
    if (channel === '/meta/handshake') {
      return {
        ...answer,
        clientId: `client-${++this.clients}`,
        version: '1.0',
        supportedConnectionTypes: ['long-polling'],
        advice: { reconnect: 'retry', interval: 0, timeout: 110_000 },
      };
    }
    if (channel === '/meta/connect' && this.forgets) {
      this.forgets = false;
      return {
        ...answer,
        successful: false,
        error: '403::Unknown client',
        advice: { reconnect: 'handshake', interval: 0 },
      };
    }
    return { ...answer, subscription };
  }
}

describe('fayeTransport, the network under it', () => {
  let org: StreamingOrg;
  let transport: CometdTransport;
  let network: boolean[];

  /** A connection to the org, over the client jsforce makes. */
  function open(): CometdTransport {
    const conn = new jsforce.Connection({
      instanceUrl: org.url,
      accessToken: 'token',
      version: '62.0',
    });
    return fayeTransport({
      createClient(extensions) {
        const client = conn.streaming.createClient(
          extensions as never,
        ) as unknown as FayeClientLike;
        // Five seconds between two tries, as Faye has it, is long for a test.
        (client as unknown as { _dispatcher: { retry: number } })._dispatcher.retry = 0.05;
        return client;
      },
    });
  }

  beforeEach(async () => {
    org = new StreamingOrg();
    await org.start();
    transport = open();
    network = [];
    transport.onNetwork((answers) => network.push(answers));
  });
  afterEach(async () => {
    transport.disconnect();
    await org.stop();
  });

  it('says once that the org answers no more, and once that it answers again', async () => {
    const before = Date.now();
    await transport.subscribe(LEAD, -1, () => undefined);
    expect(network).toEqual([]);
    expect(transport.heardAt()).toBeGreaterThanOrEqual(before);
    await vi.waitFor(() => expect(org.holds).toBe(true));

    await org.stop();
    await vi.waitFor(() => expect(network).toEqual([false]));
    const heard = transport.heardAt() ?? 0;
    // Tried again and again meanwhile, it is said once.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(network).toEqual([false]);
    expect(transport.heardAt()).toBe(heard);

    const asked = org.asked.length;
    await org.start();
    await vi.waitFor(() => expect(org.asked.length).toBeGreaterThan(asked));
    org.answerConnects();
    await vi.waitFor(() => expect(network).toEqual([false, true]));
    expect(transport.heardAt()).toBeGreaterThan(heard);
  });

  it('says an org that forgot the connection answers again: what it sent meanwhile was not heard', async () => {
    await transport.subscribe(LEAD, -1, () => undefined);
    org.forgets = true;
    await vi.waitFor(() => {
      org.answerConnects();
      expect(org.forgets).toBe(false);
    });

    await vi.waitFor(() => expect(network).toEqual([true]));
  });

  it('closed while it shakes hands, asks the org for nothing more', async () => {
    let shake: () => void = () => {};
    org.holdHandshake = new Promise((resolve) => {
      shake = resolve;
    });
    void transport.subscribe(LEAD, -1, () => undefined);
    await vi.waitFor(() => expect(org.asked).toEqual(['/meta/handshake']));

    transport.disconnect();
    shake();
    await vi.waitFor(() => expect(org.asked).toContain('/meta/disconnect'));
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(org.asked).toEqual(['/meta/handshake', '/meta/disconnect']);
  });

  it.each(['cut', 'forgotten'] as const)(
    'lets a session listen again on a connection of its own once %s, the one before closed',
    async (how) => {
      const kept = new Map<string, unknown>();
      const shown: number[] = [];
      const session = new RealtimeSession(
        {
          sessionId: 'session-1',
          watchedObjects: ['Lead'],
          appliers: new Map(),
          flushIntervalMs: 10,
          maxBatchSize: 100,
        },
        {
          openTransport: async () => open(),
          replayStore: new ReplayStore(
            {
              get: <T>(key: string) => kept.get(key) as T | undefined,
              set: (key: string, value: unknown) => void kept.set(key, value),
              delete: (key: string) => void kept.delete(key),
              getByCategory: () => Object.fromEntries(kept),
            } as unknown as ConstructorParameters<typeof ReplayStore>[0],
            'org-source',
          ),
          sink: {
            events: (batch) => shown.push(...batch.map(({ replayId }) => replayId)),
            settled: () => undefined,
            conflict: () => undefined,
            status: () => undefined,
          },
          log: () => undefined,
        },
      );
      const change = (replayId: number): unknown => ({
        event: { replayId },
        payload: {
          ChangeEventHeader: {
            entityName: 'Lead',
            changeType: 'UPDATE',
            recordIds: ['00Q000000000001AAA'],
            commitTimestamp: Date.now(),
            changedFields: ['Title'],
          },
          Title: 'Buyer',
        },
      });
      const count = (channel: string): number =>
        org.asked.filter((name) => name === channel).length;
      await session.start();
      expect(org.from).toEqual([-1]);
      await vi.waitFor(() => {
        org.answerConnects([change(3)]);
        expect(shown).toContain(3);
      });

      if (how === 'cut') {
        await vi.waitFor(() => expect(org.holds).toBe(true));
        await org.stop();
        await org.start();
      } else {
        org.forgets = true;
      }
      await vi.waitFor(() => {
        org.answerConnects();
        expect(org.from).toHaveLength(2);
      });

      // From the last change it was done with, and once: the client that was
      // cut subscribed again beside it, and each change came twice.
      expect(org.from).toEqual([-1, 3]);
      await vi.waitFor(() => {
        org.answerConnects([change(4)]);
        expect(shown).toContain(4);
      });
      await vi.waitFor(() => expect(count('/meta/disconnect')).toBe(1));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(count('/meta/handshake')).toBe(2);
      expect(org.from).toHaveLength(2);
      expect(session.snapshot().status).toBe('syncing');
      await session.stop();
    },
  );
});
