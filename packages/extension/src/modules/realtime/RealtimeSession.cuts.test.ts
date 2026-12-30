/**
 * A session whose connection to its source org is cut: the network between
 * them, this machine asleep, the login ended meanwhile. The page went on
 * saying "Syncing" for minutes, and what changed in the source meanwhile was
 * lost for an object that had had no change yet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigStore } from '../../core/storage/ConfigStore';
import { OrgConnectionError } from '../../core/connection/OrgConnectionError';
import { RealtimeSession, type ChangeApplier, type SessionSnapshot } from './RealtimeSession';
import { SubscriptionRefused, type CometdTransport } from './cometdTransport';
import { ReplayStore } from './ReplayStore';

const START = Date.parse('2026-09-23T12:00:00.000Z');
const LEAD = '/data/LeadChangeEvent';
const MINUTE = 60_000;
const at = (ms: number): string => new Date(START + ms).toISOString();

/** A change of a lead on the wire, committed at `committed`. */
function change(replayId: number, committed: number): unknown {
  return {
    event: { replayId },
    payload: {
      ChangeEventHeader: {
        entityName: 'Lead',
        changeType: 'UPDATE',
        recordIds: [`00Q00000000000${replayId}AA`],
        commitTimestamp: committed,
        changedFields: ['Title'],
      },
      Title: `T${replayId}`,
    },
  };
}

/** An org that keeps its changes three days, and sends each connection those it asks for. */
function sourceOrg() {
  const kept: Array<{ replayId: number; committed: number }> = [];
  const open: Array<{ from: number; onMessage: (message: unknown) => void; heard: () => void }> =
    [];
  let last = 0;
  let reached = true;
  return {
    /** Someone edits a lead: every connection the network carries to it hears of it. */
    edit(): number {
      kept.push({ replayId: ++last, committed: Date.now() });
      if (reached) {
        for (const { onMessage, heard } of open) {
          heard();
          onMessage(change(last, Date.now()));
        }
      }
      return last;
    },
    set reached(on: boolean) {
      reached = on;
      // What it sent to a connection the network lost, nobody reads again.
      if (!on) open.length = 0;
    },
    subscribe(from: number, onMessage: (message: unknown) => void, heard: () => void): void {
      const holds = kept.filter(({ committed }) => Date.now() - committed < 3 * 24 * 60 * MINUTE);
      if (from > 0 && !holds.some(({ replayId }) => replayId === from)) {
        throw new SubscriptionRefused(LEAD, `400::The replayId {${from}} you provided was invalid`);
      }
      heard();
      open.push({ from, onMessage, heard });
      for (const { replayId, committed } of from === -1 ? [] : holds) {
        if (replayId > from) onMessage(change(replayId, committed));
      }
    },
  };
}

/** A stored key and its value, as the extension's database keeps them. */
function configStore(): ConstructorParameters<typeof ReplayStore>[0] {
  const kept = new Map<string, unknown>();
  return {
    get: <T>(key: string) => kept.get(key) as T | undefined,
    set: (key: string, value: unknown) => void kept.set(key, value),
    delete: (key: string) => void kept.delete(key),
    getByCategory: () => Object.fromEntries(kept),
  } as unknown as ConfigStore;
}

describe('RealtimeSession, its connection to the source cut', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A session on Lead, over connections the test cuts and gives back. */
  function setup({
    applier,
    watched = ['Lead'],
  }: { applier?: ChangeApplier; watched?: string[] } = {}) {
    const org = sourceOrg();
    const connections: Array<{
      down?: (reason: string) => void;
      network?: (answers: boolean) => void;
      /** The org answers a connect with nothing changed. */
      hear?: () => void;
      disconnect: ReturnType<typeof vi.fn>;
    }> = [];
    const openTransport = vi.fn(async (): Promise<CometdTransport> => {
      let heard: number | undefined;
      const hear = (): void => {
        heard = Date.now();
      };
      const connection: (typeof connections)[number] = { hear, disconnect: vi.fn() };
      connections.push(connection);
      return {
        subscribe: async (channel, from, onMessage) => {
          if (channel === LEAD) {
            org.subscribe(from, onMessage, hear);
          }
        },
        onDown: (listener) => {
          connection.down = listener;
        },
        onNetwork: (listener) => {
          connection.network = listener;
        },
        heardAt: () => heard,
        disconnect: connection.disconnect as () => void,
      };
    });
    const statuses: SessionSnapshot[] = [];
    const shown: number[] = [];
    const subject = new RealtimeSession(
      {
        sessionId: 'session-1',
        watchedObjects: watched,
        appliers: new Map(applier ? [['Lead', applier]] : []),
        flushIntervalMs: 150,
        maxBatchSize: 100,
      },
      {
        openTransport,
        replayStore: new ReplayStore(configStore(), 'org-source', 'org-target'),
        sink: {
          events: (batch) => shown.push(...batch.map(({ replayId }) => replayId)),
          settled: () => undefined,
          conflict: () => undefined,
          status: (snapshot) => statuses.push(snapshot),
        },
        log: vi.fn(),
      },
    );
    return {
      subject,
      org,
      connections,
      openTransport,
      statuses,
      shown,
      /** The network between them is cut, which the client notices, or mended. */
      cut: (): void => {
        org.reached = false;
        connections.at(-1)?.network?.(false);
      },
      mend: (): void => {
        org.reached = true;
        connections.at(-1)?.network?.(true);
      },
    };
  }

  it('says since when it is connecting again, then that it listens and what was made meanwhile is taken', async () => {
    const { subject, org, statuses, shown, cut, mend, connections } = setup();
    await subject.start();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    org.edit();
    await vi.advanceTimersByTimeAsync(MINUTE);

    cut();
    expect(statuses).toEqual([]);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(statuses).toEqual([
      expect.objectContaining({ status: 'connecting', cut: { since: at(5 * MINUTE) } }),
    ]);
    // Stop is still taken: it runs.
    expect(subject.running).toBe(true);

    // Edited while nothing was heard.
    org.edit();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    mend();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(statuses).toHaveLength(2);
    const back = at(8 * MINUTE + 8_000);
    expect(statuses[1]).toMatchObject({ status: 'syncing', watchedObjects: ['Lead'] });
    expect(statuses[1].cut).toEqual({ since: at(5 * MINUTE), backAt: back });
    // Once each, whatever was replayed.
    expect(shown).toEqual([1, 2]);
    // The connection that was cut is closed: it would send them again.
    expect(connections[0].disconnect).toHaveBeenCalledTimes(1);
  });

  it('loses no change of an object that had none before the cut, and calls none lost', async () => {
    // From its next change, as the client resumed it, that one was never sent.
    const { subject, org, statuses, shown, cut, mend } = setup();
    await subject.start();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);

    cut();
    await vi.advanceTimersByTimeAsync(MINUTE);
    org.edit();
    await vi.advanceTimersByTimeAsync(MINUTE);
    mend();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(shown).toEqual([1]);
    expect(statuses.at(-1)?.cut?.missed).toBeUndefined();
    expect(statuses.at(-1)?.notes).toEqual([]);
  });

  it('says nothing of a cut of a few seconds, and takes what was made meanwhile all the same', async () => {
    const { subject, org, statuses, shown, cut, mend } = setup();
    await subject.start();
    cut();
    org.edit();
    await vi.advanceTimersByTimeAsync(5_000);
    mend();
    await vi.advanceTimersByTimeAsync(MINUTE);

    expect(statuses).toEqual([]);
    expect(subject.snapshot().cut).toBeUndefined();
    expect(shown).toEqual([1]);
  });

  it('says since when changes may be missing once the org no longer holds them all', async () => {
    const { subject, org, statuses, shown, cut, mend } = setup();
    await subject.start();
    org.edit();
    await vi.advanceTimersByTimeAsync(1_000);
    cut();
    org.edit();
    await vi.advanceTimersByTimeAsync(4 * 24 * 60 * MINUTE);
    org.edit();
    // The connection of the session ended with the days that went.
    mend();
    await vi.advanceTimersByTimeAsync(1_000);

    // The second is older than what the org holds: it is lost, and said so.
    expect(shown).toEqual([1, 3]);
    expect(statuses.at(-1)).toMatchObject({ status: 'syncing' });
    expect(statuses.at(-1)?.cut).toMatchObject({ since: at(0), missed: true });
    expect(statuses.at(-1)?.notes).toEqual([
      expect.stringMatching(/^Lead: the org no longer holds the point it was last read to/),
    ]);
  });

  it('says nothing missing of an object whose last change is older than what the org holds', async () => {
    // Its point refused, the org having dropped that change, all it held was
    // said to be what was left, at each cut.
    const { subject, org, statuses, shown, cut, mend, connections } = setup();
    await subject.start();
    org.edit();
    await vi.advanceTimersByTimeAsync(5 * 24 * 60 * MINUTE);
    connections[0].hear?.();
    cut();
    org.edit();
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    mend();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(shown).toEqual([1, 2]);
    expect(statuses.at(-1)?.notes).toEqual([]);
    expect(statuses.at(-1)?.cut).toMatchObject({ since: at(5 * 24 * 60 * MINUTE) });
    expect(statuses.at(-1)?.cut?.missed).toBeUndefined();
  });

  it('asks an org that is not reached again until it answers, and gives up on none for the network’s sake', async () => {
    const { subject, org, statuses, shown, openTransport, cut, mend } = setup();
    await subject.start();
    cut();
    await vi.advanceTimersByTimeAsync(MINUTE);
    // Back for an instant, then gone for the whole of an evening.
    const open = openTransport.getMockImplementation() as () => Promise<CometdTransport>;
    openTransport.mockRejectedValue(
      new OrgConnectionError('ORG_NOT_REACHED', 'org-source', 'getaddrinfo ENOTFOUND'),
    );
    mend();
    org.reached = false;
    await vi.advanceTimersByTimeAsync(5 * 60 * MINUTE);
    expect(subject.running).toBe(true);
    expect(statuses.map(({ status }) => status)).toEqual(['connecting']);
    org.edit();

    openTransport.mockImplementation(open);
    org.reached = true;
    await vi.advanceTimersByTimeAsync(31_000);

    expect(statuses.map(({ status }) => status)).toEqual(['connecting', 'syncing']);
    expect(shown).toEqual([1]);
  });

  it('gives up on an org that refuses it after a cut, and says what refused it', async () => {
    const { subject, statuses, openTransport, cut, mend } = setup();
    await subject.start();
    cut();
    await vi.advanceTimersByTimeAsync(MINUTE);
    const ended = new OrgConnectionError(
      'ORG_AUTH_EXPIRED',
      'org-source',
      'expired access/refresh token',
    );
    openTransport.mockRejectedValue(ended);
    mend();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);

    expect(statuses.map(({ status }) => status)).toEqual(['connecting', 'error']);
    expect(statuses[1].error).toContain('expired access/refresh token');
    expect(subject.lostTo()).toBe(ended);
    expect(openTransport).toHaveBeenCalledTimes(4);
  });

  it('takes again what the login that ended during a cut kept it from hearing', async () => {
    const { subject, org, statuses, shown, connections, cut } = setup();
    await subject.start();
    cut();
    await vi.advanceTimersByTimeAsync(MINUTE);
    org.edit();
    org.reached = true;
    // The network is back, and the first answer is a refusal of the login.
    connections[0].down?.('401::Authentication invalid');
    await vi.advanceTimersByTimeAsync(2_500);

    expect(shown).toEqual([1]);
    expect(statuses.at(-1)).toMatchObject({
      status: 'syncing',
      cut: { since: at(0), backAt: at(MINUTE + 2_000) },
    });
    expect(statuses.at(-1)?.error).toBeUndefined();
  });

  it('opens its connection again as this machine wakes, and says since when it slept', async () => {
    const { subject, org, statuses, shown, connections } = setup();
    await subject.start();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    org.edit();
    await vi.advanceTimersByTimeAsync(1_000);

    // Asleep: no timer runs, and the connection dies without a word.
    org.reached = false;
    vi.setSystemTime(START + 65 * MINUTE);
    org.edit();
    org.reached = true;
    await vi.advanceTimersByTimeAsync(16_000);

    expect(statuses.map(({ status }) => status)).toEqual(['connecting', 'syncing']);
    expect(statuses[1].cut?.since).toBe(at(5 * MINUTE));
    expect(shown).toEqual([1, 2]);
    expect(connections[0].disconnect).toHaveBeenCalledTimes(1);
  });

  it('goes on listening when only the target is cut: a write that fails is no stream that is down', async () => {
    const applier: ChangeApplier = {
      apply: vi.fn(async () => {
        throw new Error('getaddrinfo ENOTFOUND');
      }),
      resolve: vi.fn(),
    };
    const { subject, org, statuses } = setup({ applier });
    await subject.start();
    org.edit();
    await vi.advanceTimersByTimeAsync(MINUTE);

    expect(applier.apply).toHaveBeenCalledTimes(1);
    expect(statuses).toEqual([]);
    expect(subject.snapshot()).toMatchObject({ status: 'syncing' });
    expect(subject.snapshot().cut).toBeUndefined();
  });

  it('stopped while it is cut, stays stopped once the network is back', async () => {
    const { subject, statuses, openTransport, cut, mend } = setup();
    await subject.start();
    cut();
    await vi.advanceTimersByTimeAsync(3_000);
    await subject.stop();
    mend();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);

    expect(statuses).toEqual([]);
    expect(openTransport).toHaveBeenCalledTimes(1);
    expect(subject.snapshot().status).toBe('disconnected');
    // Nothing of it is left waiting.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cut while it waits for some of its objects, takes what the others missed', async () => {
    const { subject, org, shown, openTransport, cut, mend } = setup({ watched: ['Lead', 'Case'] });
    const open = openTransport.getMockImplementation() as () => Promise<CometdTransport>;
    let accept: () => void = () => {};
    openTransport.mockImplementationOnce(async () => {
      const transport = await open();
      return {
        ...transport,
        subscribe: (channel, from, onMessage) =>
          channel === LEAD
            ? transport.subscribe(channel, from, onMessage)
            : new Promise<void>((resolve) => {
                accept = resolve;
              }),
      };
    });
    const started = subject.start();
    await vi.advanceTimersByTimeAsync(0);
    // Lead is listened to, Case is not yet.
    cut();
    org.edit();
    await vi.advanceTimersByTimeAsync(3_000);
    mend();
    accept();
    expect((await started).subscribed).toEqual(['Lead', 'Case']);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(shown).toEqual([1]);
    expect(openTransport).toHaveBeenCalledTimes(2);
    expect(subject.snapshot()).toMatchObject({
      status: 'syncing',
      watchedObjects: ['Lead', 'Case'],
    });
  });

  describe('as it starts', () => {
    it('asks once more on a new login when the org refuses the one it held', async () => {
      const { subject, openTransport, connections } = setup();
      const open = openTransport.getMockImplementation() as () => Promise<CometdTransport>;
      openTransport.mockImplementationOnce(async () => ({
        ...(await open()),
        // Refused as it shakes hands, what it asked is never answered.
        subscribe: () => {
          queueMicrotask(() => connections[0].down?.('401::Authentication invalid'));
          return new Promise<void>(() => undefined);
        },
      }));

      expect((await subject.start()).subscribed).toEqual(['Lead']);

      expect(openTransport).toHaveBeenCalledTimes(2);
      expect(connections[0].disconnect).toHaveBeenCalledTimes(1);
      expect(subject.snapshot()).toMatchObject({ status: 'syncing', notes: [] });
    });

    it('ends in error, in the org’s words, when it is refused again', async () => {
      const { subject, openTransport, connections } = setup();
      const open = openTransport.getMockImplementation() as () => Promise<CometdTransport>;
      openTransport.mockImplementation(async () => ({
        ...(await open()),
        subscribe: () => {
          queueMicrotask(() => connections.at(-1)?.down?.('403::Handshake denied'));
          return new Promise<void>(() => undefined);
        },
      }));

      await expect(subject.start()).rejects.toThrow(
        'The connection to the source org was closed (403::Handshake denied) and could not be reopened.',
      );
      expect(openTransport).toHaveBeenCalledTimes(2);
      expect(subject.snapshot().status).toBe('error');
      await vi.advanceTimersByTimeAsync(5 * MINUTE);
      expect(openTransport).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('tells the page the org does not answer, and once started nothing of a cut that cost nothing', async () => {
      const { subject, openTransport, connections, statuses } = setup();
      const open = openTransport.getMockImplementation() as () => Promise<CometdTransport>;
      let accept: () => void = () => {};
      openTransport.mockImplementationOnce(async () => ({
        ...(await open()),
        subscribe: () =>
          new Promise<void>((resolve) => {
            accept = resolve;
          }),
      }));
      const started = subject.start();
      await vi.advanceTimersByTimeAsync(0);
      connections[0].network?.(false);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(statuses).toEqual([
        expect.objectContaining({ status: 'connecting', sessionId: 'session-1' }),
      ]);

      connections[0].network?.(true);
      accept();
      await started;

      expect(subject.snapshot()).toMatchObject({ status: 'syncing' });
      expect(subject.snapshot().cut).toBeUndefined();
      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(openTransport).toHaveBeenCalledTimes(1);
      await subject.stop();
    });
  });
});
