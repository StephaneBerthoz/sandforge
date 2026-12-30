import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  RealtimeSession,
  type ChangeApplier,
  type FeedEvent,
  type SessionSnapshot,
  type SettledEvent,
} from './RealtimeSession';
import { SubscriptionRefused, type CometdTransport } from './cometdTransport';
import { REALTIME_CLIENT_ID, changeEventChannel, type ChangeEvent } from './changeEvent';
import {
  OwnWriteLedger,
  RealtimeApplier,
  type HeldChange,
  type OrgReader,
  type Resolution,
  type TargetWrite,
} from './RealtimeApplier';
import { ReplayStore } from './ReplayStore';
import type { Say } from '../../core/common/say';
import { sayIn } from '../../test/sayIn';

/** A CometD connection the test drives: which channels the org accepts, what it sends, and when it gives up. */
function fakeTransport(refused: Record<string, string> = {}) {
  const handlers = new Map<string, (message: unknown) => void>();
  let down: ((reason: string) => void) | undefined;
  const transport: CometdTransport = {
    subscribe: vi.fn(async (channel: string, _from: number, onMessage: (m: unknown) => void) => {
      if (refused[channel]) throw new SubscriptionRefused(channel, refused[channel]);
      handlers.set(channel, onMessage);
    }),
    onDown: (listener) => {
      down = listener;
    },
    onNetwork: () => undefined,
    heardAt: () => undefined,
    disconnect: vi.fn(),
  };
  return {
    transport,
    send: (channel: string, message: unknown) => handlers.get(channel)?.(message),
    goDown: (reason: string) => down?.(reason),
  };
}

/** A change event message on the wire. */
function wire(
  replayId: number,
  entityName = 'Lead',
  header: Record<string, unknown> = {},
  fields: Record<string, unknown> = { Title: `T${replayId}` },
) {
  return {
    event: { replayId },
    payload: {
      ChangeEventHeader: {
        entityName,
        changeType: 'UPDATE',
        recordIds: [`00Q00000000000${replayId}AA`],
        commitTimestamp: 1_000,
        changedFields: Object.keys(fields),
        ...header,
      },
      ...fields,
    },
  };
}

function sink() {
  const batches: FeedEvent[][] = [];
  const conflicts: HeldChange[] = [];
  const statuses: SessionSnapshot[] = [];
  /** What changes shown came to since, told in one go or several. */
  const settled: SettledEvent[][] = [];
  return {
    batches,
    conflicts,
    statuses,
    settled,
    sink: {
      events: (batch: FeedEvent[]) => batches.push(batch),
      settled: (changes: SettledEvent[]) => settled.push(changes),
      conflict: (change: HeldChange) => conflicts.push(change),
      status: (snapshot: SessionSnapshot) => statuses.push(snapshot),
    },
  };
}

function replayStore() {
  const saved: Array<Map<string, number>> = [];
  return {
    saved,
    get: vi.fn(() => undefined),
    save: (positions: Map<string, number>) => saved.push(new Map(positions)),
  };
}

function applying(
  results: (events: readonly ChangeEvent[]) => ReturnType<ChangeApplier['apply']>,
): ChangeApplier {
  return { apply: vi.fn(results), resolve: vi.fn() };
}

const heldLead: HeldChange = {
  conflictId: 'Lead:00Q000000000001AA:3',
  objectApiName: 'Lead',
  recordId: '00Q000000000001AA',
  replayId: 3,
  changeType: 'UPDATE',
  kind: 'upsert',
  record: { Title: 'Buyer', Ext__c: 'K1' },
  targetId: '00QTARGET0000001AA',
  targetValues: { Title: 'Old' },
  targetLastModified: '2026-09-23T11:00:00.000Z',
};

describe('RealtimeSession', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-23T12:00:00.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function session(
    options: {
      transport?: ReturnType<typeof fakeTransport>;
      appliers?: Map<string, ChangeApplier>;
      watched?: string[];
      maxBatchSize?: number;
      say?: Say;
    } = {},
  ) {
    const transport = options.transport ?? fakeTransport();
    const out = sink();
    const store = replayStore();
    const openTransport = vi.fn(async () => transport.transport);
    const subject = new RealtimeSession(
      {
        sessionId: 'session-1',
        watchedObjects: options.watched ?? ['Lead'],
        appliers: options.appliers ?? new Map(),
        flushIntervalMs: 150,
        maxBatchSize: options.maxBatchSize ?? 100,
      },
      { openTransport, replayStore: store, sink: out.sink, log: vi.fn(), say: options.say },
    );
    return { subject, transport, out, store, openTransport };
  }

  it('subscribes to the watched objects and says what the org refused', async () => {
    const transport = fakeTransport({
      '/data/AccountChangeEvent':
        '403::User not allowed to subscribe CDC without required permissions',
    });
    const { subject } = session({ transport, watched: ['Lead', 'Account'] });

    const outcome = await subject.start();

    expect(outcome.subscribed).toEqual(['Lead']);
    expect(subject.snapshot()).toEqual({
      status: 'syncing',
      sessionId: 'session-1',
      startedAt: '2026-09-23T12:00:00.000Z',
      watchedObjects: ['Lead'],
      refused: [
        {
          objectApiName: 'Account',
          reason: '403::User not allowed to subscribe CDC without required permissions',
        },
      ],
      notes: [],
    });
  });

  it('ends in error, disconnected, when the org refuses every watched object', async () => {
    const transport = fakeTransport({ '/data/CaseChangeEvent': '403::refused' });
    const { subject } = session({ transport, watched: ['Case'] });

    await subject.start();

    expect(subject.snapshot().status).toBe('error');
    expect(subject.snapshot().error).toContain('refused a subscription to every watched object');
    expect(transport.transport.disconnect).toHaveBeenCalledTimes(1);
    expect(subject.running).toBe(false);
  });

  it('counts over the session the prices gone at the target’s standard price, and the lines without their list price', async () => {
    const { subject, out } = session();
    await subject.start();

    subject.notePricesAtStandard(undefined);
    subject.noteListPrices(undefined);
    expect(subject.snapshot().notes).toEqual([]);
    subject.notePricesAtStandard(1);
    expect(out.statuses.at(-1)?.notes).toEqual([
      '1 price that uses the standard price (UseStandardPrice) went in at the amount the target ' +
        'holds it at, not the one read in the source, as Salesforce requires.',
    ]);
    subject.notePricesAtStandard(2);
    subject.noteListPrices(1);

    expect(out.statuses.at(-1)?.notes).toEqual([
      expect.stringMatching(/^3 prices that use the standard price \(UseStandardPrice\) went in/),
      expect.stringMatching(/^1 order product went in without the list price/),
    ]);
  });

  describe('stopped while it starts', () => {
    /** A session whose connection opens, or fails to, once the test says so. */
    function opening() {
      const made = session();
      const settle = { open: (): void => {}, fail: (_reason: string): void => {} };
      made.openTransport.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            settle.open = () => resolve(made.transport.transport);
            settle.fail = (reason) => reject(new Error(reason));
          }),
      );
      return { ...made, settle };
    }

    it('answers its start at once with nothing subscribed, and closes the connection when it opens', async () => {
      const { subject, transport, out, settle } = opening();
      const started = subject.start();
      await subject.stop();

      expect(await started).toEqual({ subscribed: [], refused: [], notes: [] });
      settle.open();
      await vi.advanceTimersByTimeAsync(60_000);

      expect(transport.transport.disconnect).toHaveBeenCalledTimes(1);
      expect(transport.transport.subscribe).not.toHaveBeenCalled();
      expect(subject.snapshot()).toMatchObject({ status: 'disconnected', watchedObjects: [] });
      expect(subject.snapshot().error).toBeUndefined();
      expect(out.statuses).toEqual([]);
    });

    it('stays stopped, without an error, when the connection fails after', async () => {
      const { subject, settle } = opening();
      const started = subject.start();
      await subject.stop();
      settle.fail('ETIMEDOUT');

      expect(await started).toEqual({ subscribed: [], refused: [], notes: [] });
      await vi.advanceTimersByTimeAsync(0);
      expect(subject.snapshot().status).toBe('disconnected');
      expect(subject.snapshot().error).toBeUndefined();
    });
  });

  it('shows a change of an object it only watches, and applies nothing', async () => {
    const { subject, transport, out, store } = session();
    await subject.start();

    transport.send('/data/LeadChangeEvent', wire(1));
    expect(out.batches).toEqual([]);
    await vi.advanceTimersByTimeAsync(150);

    expect(out.batches).toHaveLength(1);
    expect(out.batches[0][0]).toMatchObject({
      replayId: 1,
      objectApiName: 'Lead',
      changeType: 'UPDATE',
      changedFields: { Title: 'T1' },
      applied: false,
      outcome: 'watched',
    });
    expect(store.saved).toEqual([new Map([['/data/LeadChangeEvent', 1]])]);
  });

  it('applies the changes of an applied object, in one batch, and stores where it got to', async () => {
    const applier = applying(async (events) => ({
      results: events.map((e) =>
        e.replayId === 2
          ? { outcome: 'failed' as const, error: 'refused' }
          : { outcome: 'applied' as const },
      ),
      held: [],
      written: [],
    }));
    const { subject, transport, out, store } = session({ appliers: new Map([['Lead', applier]]) });
    await subject.start();

    transport.send('/data/LeadChangeEvent', wire(1));
    transport.send('/data/LeadChangeEvent', wire(2));
    await vi.advanceTimersByTimeAsync(150);

    expect(applier.apply).toHaveBeenCalledTimes(1);
    expect(vi.mocked(applier.apply).mock.calls[0][0].map((e) => e.replayId)).toEqual([1, 2]);
    expect(out.batches[0].map((e) => [e.replayId, e.outcome, e.applied, e.error])).toEqual([
      [1, 'applied', true, undefined],
      [2, 'failed', false, 'refused'],
    ]);
    expect(store.saved).toEqual([new Map([['/data/LeadChangeEvent', 2]])]);
    expect(subject.metrics()).toMatchObject({
      eventsReceived: 2,
      eventsApplied: 1,
      eventsFailed: 1,
      recordsKept: 0,
      recordsHeld: 0,
      eventsPerMinute: 2,
      errorRate: 50,
    });
  });

  it('writes the accounts of a batch before its contacts, and every other object as its changes came', async () => {
    const order: string[] = [];
    const naming = (name: string): ChangeApplier =>
      applying(async (events) => {
        order.push(name);
        return { results: events.map(() => ({ outcome: 'applied' })), held: [], written: [] };
      });
    const watched = ['Lead', 'Contact', 'Case', 'Account'];
    const { subject, transport } = session({
      watched,
      appliers: new Map(watched.map((name) => [name, naming(name)])),
    });
    await subject.start();

    // The platform writes the contact of a person account with its account.
    watched.forEach((name, at) => {
      transport.send(`/data/${name}ChangeEvent`, wire(at + 1, name));
    });
    await vi.advanceTimersByTimeAsync(150);
    expect(order).toEqual(['Lead', 'Account', 'Contact', 'Case']);
  });

  it('deletes a record with the one it hangs from, when a batch deletes both, whichever change came first', async () => {
    const LOT = 'a01000000000001AAA';
    const PARCELS = ['a02000000000001AAA', 'a02000000000002AAA'];
    const rows = new Map([
      [LOT, { objectApiName: 'Lot__c', under: '' }],
      ...PARCELS.map((id) => [id, { objectApiName: 'Parcel__c', under: LOT }] as const),
    ]);
    const describe = async (name: string) => ({
      fields: [{ name: 'Id', type: 'id' }],
      childRelationships:
        name === 'Lot__c'
          ? [
              { childSObject: 'Parcel__c', field: 'Lot__c', cascadeDelete: true },
              { childSObject: 'Case', field: 'Lot__c', cascadeDelete: false },
            ]
          : [],
    });
    const org: OrgReader = {
      query: async (soql) =>
        [...rows]
          .filter(([id, row]) => soql.includes(`FROM ${row.objectApiName} `) && soql.includes(id))
          .map(([Id, { under }]) => ({
            Id,
            Lot__c: under,
            LastModifiedDate: '1970-01-01T00:00:00.000+0000',
          })),
      describe,
    };
    const sent: Array<{ objectApiName: string; ids: unknown[] }> = [];
    let refused = false;
    const write: TargetWrite = async ({ objectApiName }, records) => {
      const ids = records.map(({ Id }) => String(Id));
      sent.push({ objectApiName, ids });
      return {
        outcomes: ids.map((id) => {
          if (refused && objectApiName === 'Lot__c') {
            return { id, success: false, errors: ['kept by a rule'] };
          }
          for (const [key, { under }] of rows) if (key === id || under === id) rows.delete(key);
          return { id, success: true, errors: [] };
        }),
        notes: [],
      };
    };
    const watched = ['Parcel__c', 'Lot__c'];
    const appliers = new Map(
      watched.map((objectApiName) => [
        objectApiName,
        new RealtimeApplier(
          {
            objectApiName,
            keyField: 'Id',
            keySource: 'Id',
            fieldMappings: [],
            addOnFields: [],
            transformRules: [],
            applyDeletes: true,
          },
          {
            source: org,
            target: org,
            write,
            conflictStrategy: 'source_wins',
            ownWrites: new OwnWriteLedger(),
          },
        ),
      ]),
    );
    const { subject, transport, out } = session({ watched, appliers });
    await subject.start();
    const deleted = (replayId: number, name: string, recordIds: string[]): void =>
      transport.send(
        changeEventChannel(name),
        wire(replayId, name, { changeType: 'DELETE', recordIds }, {}),
      );

    // Kept in the target, the lot takes nothing along: the parcel goes on its
    // own, and the lot once more, in case that kept it.
    refused = true;
    deleted(1, 'Parcel__c', [PARCELS[0]]);
    deleted(2, 'Lot__c', [LOT]);
    await vi.advanceTimersByTimeAsync(150);
    expect(sent).toEqual([
      { objectApiName: 'Lot__c', ids: [LOT] },
      { objectApiName: 'Parcel__c', ids: [PARCELS[0]] },
      { objectApiName: 'Lot__c', ids: [LOT] },
    ]);

    refused = false;
    sent.length = 0;
    deleted(3, 'Parcel__c', [PARCELS[1]]);
    deleted(4, 'Lot__c', [LOT]);
    await vi.advanceTimersByTimeAsync(150);

    // One deleted on its own first would stay in the bin as the lot comes back.
    expect(sent).toEqual([{ objectApiName: 'Lot__c', ids: [LOT] }]);
    expect(out.batches.map((batch) => batch.map(({ outcome }) => outcome))).toEqual([
      ['applied', 'failed'],
      ['applied', 'applied'],
    ]);
  });

  it('shows in the feed the fields a change was written without', async () => {
    const leftOut = [{ field: 'Status', reason: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad' }];
    const applier = applying(async (events) => ({
      results: events.map(() => ({ outcome: 'applied' as const, leftOut })),
      held: [],
      written: [],
    }));
    const { subject, transport, out } = session({ appliers: new Map([['Lead', applier]]) });
    await subject.start();

    transport.send('/data/LeadChangeEvent', wire(1));
    await vi.advanceTimersByTimeAsync(150);

    expect(out.batches[0][0]).toMatchObject({ outcome: 'applied', applied: true, leftOut });
  });

  it('resumes a channel that had no change in the earlier session from when that one listened', async () => {
    const data = new Map<string, unknown>();
    const store = new ReplayStore(
      {
        get: <T>(key: string) => data.get(key) as T | undefined,
        set: (key: string, value: unknown) => void data.set(key, value),
        delete: (key: string) => data.delete(key),
        getByCategory: () => Object.fromEntries(data),
      },
      'org-source',
    );
    const run = async () => {
      const transport = fakeTransport();
      const subject = new RealtimeSession(
        {
          sessionId: 's',
          watchedObjects: ['Account', 'Contact'],
          appliers: new Map(),
          flushIntervalMs: 150,
          maxBatchSize: 100,
        },
        {
          openTransport: async () => transport.transport,
          replayStore: store,
          sink: sink().sink,
          log: vi.fn(),
        },
      );
      await subject.start();
      return { subject, transport };
    };

    const one = await run();
    one.transport.send('/data/AccountChangeEvent', wire(7, 'Account'));
    await vi.advanceTimersByTimeAsync(150);
    await one.subject.stop();
    const two = await run();
    await two.subject.stop();

    expect(
      vi
        .mocked(two.transport.transport.subscribe)
        .mock.calls.map(([channel, from]) => [channel, from]),
    ).toEqual([
      ['/data/AccountChangeEvent', 7],
      // Started at new events again, Contact's changes made in between were lost.
      ['/data/ContactChangeEvent', -2],
    ]);
  });

  it('is sent the changes of a quiet channel made before it was first listened to once, not at every start', async () => {
    const data = new Map<string, unknown>();
    const store = new ReplayStore(
      {
        get: <T>(key: string) => data.get(key) as T | undefined,
        set: (key: string, value: unknown) => void data.set(key, value),
        delete: (key: string) => data.delete(key),
        getByCategory: () => Object.fromEntries(data),
      },
      'org-source',
    );
    const run = async () => {
      const transport = fakeTransport();
      const out = sink();
      const subject = new RealtimeSession(
        {
          sessionId: 's',
          watchedObjects: ['Contact'],
          appliers: new Map(),
          flushIntervalMs: 150,
          maxBatchSize: 100,
        },
        {
          openTransport: async () => transport.transport,
          replayStore: store,
          sink: out.sink,
          log: vi.fn(),
        },
      );
      await subject.start();
      return { subject, transport, out };
    };
    const dayBefore = Date.now() - 24 * 60 * 60_000;

    const one = await run();
    await one.subject.stop();
    // Replayed from what the org holds: two changes made the day before.
    const two = await run();
    two.transport.send(
      '/data/ContactChangeEvent',
      wire(3, 'Contact', { commitTimestamp: dayBefore }),
    );
    two.transport.send(
      '/data/ContactChangeEvent',
      wire(4, 'Contact', { commitTimestamp: dayBefore }),
    );
    await vi.advanceTimersByTimeAsync(150);
    await two.subject.stop();
    const three = await run();
    await three.subject.stop();

    expect(two.out.batches).toEqual([]);
    expect(vi.mocked(two.transport.transport.subscribe).mock.calls[0]?.[1]).toBe(-2);
    // Subscribed again from what the org holds, the backlog came at each start.
    expect(vi.mocked(three.transport.transport.subscribe).mock.calls[0]?.[1]).toBe(4);
  });

  it('never applies a change its own write caused', async () => {
    const applier = applying(async (events) => ({
      results: events.map(() => ({ outcome: 'applied' as const })),
      held: [],
      written: [],
    }));
    const { subject, transport, out } = session({ appliers: new Map([['Lead', applier]]) });
    await subject.start();

    transport.send(
      '/data/LeadChangeEvent',
      wire(1, 'Lead', {
        changeOrigin: `com/salesforce/api/rest/66.0;client=${REALTIME_CLIENT_ID}`,
      }),
    );
    await vi.advanceTimersByTimeAsync(150);

    expect(applier.apply).not.toHaveBeenCalled();
    expect(out.batches[0][0].outcome).toBe('own-write');
  });

  it('processes a full batch without waiting for the interval', async () => {
    const { subject, transport, out } = session({ maxBatchSize: 2 });
    await subject.start();

    transport.send('/data/LeadChangeEvent', wire(1));
    transport.send('/data/LeadChangeEvent', wire(2));
    await vi.advanceTimersByTimeAsync(0);

    expect(out.batches).toHaveLength(1);
    expect(out.batches[0]).toHaveLength(2);
  });

  it('reports every change of a batch the applier could not write at all', async () => {
    const applier = applying(async () => {
      throw new Error('INVALID_SESSION_ID: Session expired or invalid');
    });
    const { subject, transport, out } = session({ appliers: new Map([['Lead', applier]]) });
    await subject.start();

    transport.send('/data/LeadChangeEvent', wire(1));
    await vi.advanceTimersByTimeAsync(150);

    expect(out.batches[0][0]).toMatchObject({
      outcome: 'failed',
      error: 'INVALID_SESSION_ID: Session expired or invalid',
    });
  });

  it('pushes a held change and decides it through the applier that held it', async () => {
    const applier: ChangeApplier = {
      apply: vi.fn(async () => ({
        results: [{ outcome: 'held' as const }],
        held: [heldLead],
        written: [],
      })),
      resolve: vi.fn(async () => ({
        success: true,
        resolvedValues: { Title: 'Buyer', Ext__c: 'K1' },
      })),
    };
    const { subject, transport, out } = session({ appliers: new Map([['Lead', applier]]) });
    await subject.start();
    transport.send('/data/LeadChangeEvent', wire(3));
    await vi.advanceTimersByTimeAsync(150);

    expect(out.conflicts).toEqual([heldLead]);
    const decided = await subject.resolveConflict(heldLead.conflictId, 'source_wins');
    expect(decided.success).toBe(true);
    expect(applier.resolve).toHaveBeenCalledWith(heldLead, 'source_wins', undefined);

    const again = await subject.resolveConflict(heldLead.conflictId, 'source_wins');
    expect(again.success).toBe(false);
    expect(again.error).toContain('no longer held');
  });

  describe('a change that names several records', () => {
    const [A, B, C] = ['00Q00000000000AAA', '00Q00000000000BAA', '00Q00000000000CAA'];
    const heldOf = (recordId: string, replayId = 3, earlier?: number[]): HeldChange => ({
      ...heldLead,
      conflictId: `Lead:${recordId}:${replayId}`,
      recordId,
      replayId,
      ...(earlier ? { earlierReplayIds: earlier } : {}),
    });
    const both: Resolution = { success: true, resolvedValues: { Title: 'Buyer', Ext__c: 'K1' } };
    const kept: Resolution = { success: true, resolvedValues: {} };

    /** A session shown one change of the three leads, `held` of which wait for a decision. */
    async function shown(held: string[], resolve: ChangeApplier['resolve'] = async () => both) {
      const parts = [
        { outcome: 'applied' as const, recordIds: [A, B, C].filter((id) => !held.includes(id)) },
        { outcome: 'held' as const, recordIds: held },
      ].filter(({ recordIds }) => recordIds.length > 0);
      const applier: ChangeApplier = {
        apply: vi.fn(async () => ({
          results: [
            parts.length > 1
              ? { outcome: 'in-part' as const, parts }
              : { outcome: 'held' as const },
          ],
          held: held.map((id) => heldOf(id)),
          written: [],
        })),
        resolve: vi.fn(resolve),
      };
      const opened = session({ appliers: new Map([['Lead', applier]]) });
      await opened.subject.start();
      opened.transport.send('/data/LeadChangeEvent', wire(3, 'Lead', { recordIds: [A, B, C] }));
      await vi.advanceTimersByTimeAsync(150);
      return opened;
    }

    it('is shown with what became of each, and its records are what is counted', async () => {
      const { subject, out } = await shown([B, C]);

      expect(out.batches[0]).toEqual([
        expect.objectContaining({
          applied: false,
          outcome: 'in-part',
          parts: [
            { outcome: 'applied', recordIds: [A] },
            { outcome: 'held', recordIds: [B, C] },
          ],
        }),
      ]);
      expect(subject.metrics()).toMatchObject({
        eventsReceived: 1,
        eventsApplied: 1,
        eventsFailed: 0,
        recordsKept: 0,
        recordsHeld: 2,
      });
    });

    it('takes each decision as what became of its record, then of the change', async () => {
      const { subject, out } = await shown([B, C]);

      await subject.resolveConflict(heldOf(B).conflictId, 'source_wins');
      await vi.advanceTimersByTimeAsync(1_000);
      expect(out.settled.flat()).toEqual([
        {
          objectApiName: 'Lead',
          replayId: 3,
          applied: false,
          outcome: 'in-part',
          parts: [
            { outcome: 'applied', recordIds: [A, B] },
            { outcome: 'held', recordIds: [C] },
          ],
        },
      ]);

      await subject.resolveConflict(heldOf(C).conflictId, 'source_wins');
      // Every record of it is written: said as of any change that is.
      expect(out.settled.flat().at(-1)).toEqual({
        objectApiName: 'Lead',
        replayId: 3,
        applied: true,
        outcome: 'applied',
      });
      expect(subject.metrics()).toMatchObject({ eventsApplied: 3, recordsHeld: 0 });
    });

    it('goes on saying which record a decision kept as the target has it', async () => {
      const { subject, out } = await shown([C], async () => kept);

      await subject.resolveConflict(heldOf(C).conflictId, 'target_wins');

      expect(out.settled.flat()).toMatchObject([
        {
          applied: false,
          outcome: 'in-part',
          parts: [
            { outcome: 'applied', recordIds: [A, B] },
            { outcome: 'kept-target', recordIds: [C] },
          ],
        },
      ]);
      expect(subject.metrics()).toMatchObject({
        eventsApplied: 2,
        recordsKept: 1,
        recordsHeld: 0,
      });
    });

    it('goes on waiting for a decision the org refused, and says the fields one went without', async () => {
      const leftOut = [{ field: 'Title', reason: 'STRING_TOO_LONG: too long' }];
      const answers: Resolution[] = [
        { success: false, resolvedValues: {}, error: 'ENTITY_IS_LOCKED: locked' },
        { ...both, leftOut },
      ];
      const { subject, out } = await shown([C], async () => answers.shift() ?? both);

      await subject.resolveConflict(heldOf(C).conflictId, 'source_wins');
      expect(out.settled).toEqual([]);
      expect(subject.metrics()).toMatchObject({ eventsApplied: 2, recordsHeld: 1 });

      await subject.resolveConflict(heldOf(C).conflictId, 'source_wins');
      expect(out.settled.flat()).toMatchObject([
        {
          applied: true,
          outcome: 'applied',
          parts: [
            { outcome: 'applied', recordIds: [A, B] },
            { outcome: 'applied', recordIds: [C], leftOut },
          ],
        },
      ]);
      expect(subject.metrics()).toMatchObject({ eventsApplied: 3, recordsHeld: 0 });
    });

    it('says of a record held as the session stops that nobody decided it', async () => {
      const { subject, out } = await shown([C]);

      expect(await subject.stop()).toBe(1);

      expect(out.settled.flat()).toMatchObject([
        {
          outcome: 'in-part',
          parts: [
            { outcome: 'applied', recordIds: [A, B] },
            { outcome: 'undecided', recordIds: [C] },
          ],
        },
      ]);
      expect(subject.metrics()).toMatchObject({ eventsApplied: 2, recordsHeld: 1 });
    });

    it('tells the page of many decisions in a few messages, the last one among them', async () => {
      const { subject, out } = await shown([A, B, C]);

      await Promise.all(
        [A, B, C].map((id) => subject.resolveConflict(heldOf(id).conflictId, 'source_wins')),
      );

      expect(out.settled.length).toBeLessThan(3);
      expect(out.settled.flat().at(-1)).toMatchObject({ applied: true, outcome: 'applied' });
    });

    it('settles both changes of a record held as one', async () => {
      const applier: ChangeApplier = {
        apply: vi.fn(async () => ({
          results: [{ outcome: 'held' as const }, { outcome: 'held' as const }],
          held: [heldOf(A, 4, [3])],
          written: [],
        })),
        resolve: vi.fn(async () => both),
      };
      const { subject, transport, out } = session({ appliers: new Map([['Lead', applier]]) });
      await subject.start();
      for (const replayId of [3, 4]) {
        transport.send('/data/LeadChangeEvent', wire(replayId, 'Lead', { recordIds: [A] }));
      }
      await vi.advanceTimersByTimeAsync(150);

      await subject.resolveConflict(heldOf(A, 4).conflictId, 'source_wins');

      expect(out.settled.flat().map(({ replayId, outcome }) => [replayId, outcome])).toEqual([
        [3, 'applied'],
        [4, 'applied'],
      ]);
      expect(subject.metrics()).toMatchObject({ eventsApplied: 2, recordsHeld: 0 });
    });

    it('counts per object what it did in the target, a decision’s write included', async () => {
      const left = { targetId: 'T', values: {}, editedAt: 0 };
      const applier: ChangeApplier = {
        apply: vi.fn(async () => ({
          results: [
            {
              outcome: 'in-part' as const,
              parts: [
                { outcome: 'applied' as const, recordIds: [A] },
                { outcome: 'failed' as const, recordIds: [B], error: 'refused' },
                { outcome: 'held' as const, recordIds: [C] },
              ],
            },
          ],
          held: [heldOf(C)],
          written: [
            { recordId: A, replayId: 3, fields: ['Title'], did: 'created' as const },
            // Deleted in the target already: nothing was sent.
            { recordId: 'gone', replayId: 3 },
          ],
        })),
        resolve: vi.fn(async () => ({ ...both, left })),
      };
      const { subject, transport } = session({ appliers: new Map([['Lead', applier]]) });
      await subject.start();
      transport.send('/data/LeadChangeEvent', wire(3, 'Lead', { recordIds: [A, B, C] }));
      await vi.advanceTimersByTimeAsync(150);
      expect(subject.objectCounts()).toEqual([
        { objectApiName: 'Lead', created: 1, updated: 0, deleted: 0, failed: 1 },
      ]);

      await subject.resolveConflict(heldOf(C).conflictId, 'source_wins');

      expect(subject.objectCounts()).toEqual([
        { objectApiName: 'Lead', created: 1, updated: 1, deleted: 0, failed: 1 },
      ]);
    });
  });

  describe('while a decision is on its way to the target', () => {
    /** A session holding one change, whose decision the target answers when told to. */
    async function deciding() {
      const answers: Array<{
        ok: (values?: Record<string, unknown>) => void;
        refuse: (error: string) => void;
        fail: (error: Error) => void;
      }> = [];
      const applier: ChangeApplier = {
        apply: vi.fn(async () => ({
          results: [{ outcome: 'held' as const }],
          held: [heldLead],
          written: [],
        })),
        resolve: vi.fn(
          () =>
            new Promise<Resolution>((resolve, reject) => {
              answers.push({
                ok: (values = { Title: 'Buyer' }) =>
                  resolve({ success: true, resolvedValues: values }),
                refuse: (error) => resolve({ success: false, resolvedValues: {}, error }),
                fail: reject,
              });
            }),
        ),
      };
      const made = session({ appliers: new Map([['Lead', applier]]) });
      await made.subject.start();
      made.transport.send('/data/LeadChangeEvent', wire(3));
      await vi.advanceTimersByTimeAsync(150);
      return { ...made, applier, answers };
    }

    it('shows its change no more among those to decide', async () => {
      const { subject, answers } = await deciding();
      expect(subject.heldChanges()).toEqual([heldLead]);

      const decided = subject.resolveConflict(heldLead.conflictId, 'source_wins');
      await vi.advanceTimersByTimeAsync(0);
      expect(subject.heldChanges()).toEqual([]);

      answers[0].ok();
      expect((await decided).success).toBe(true);
      expect(subject.heldChanges()).toEqual([]);
    });

    it('writes the same decision taken twice once, and answers both as the write was', async () => {
      const { subject, applier, answers } = await deciding();
      const both = [
        subject.resolveConflict(heldLead.conflictId, 'source_wins'),
        subject.resolveConflict(heldLead.conflictId, 'source_wins'),
      ];
      await vi.advanceTimersByTimeAsync(0);
      answers[0].ok();

      expect((await Promise.all(both)).map((answer) => answer.success)).toEqual([true, true]);
      expect(applier.resolve).toHaveBeenCalledTimes(1);
    });

    it('takes another decision on it once the first is known: refused when it was written', async () => {
      const { subject, applier, answers } = await deciding();
      const first = subject.resolveConflict(heldLead.conflictId, 'source_wins');
      const other = subject.resolveConflict(heldLead.conflictId, 'target_wins');
      await vi.advanceTimersByTimeAsync(0);
      answers[0].ok();

      expect((await first).success).toBe(true);
      expect(await other).toMatchObject({
        success: false,
        error: expect.stringContaining('already decided') as string,
      });
      expect(applier.resolve).toHaveBeenCalledTimes(1);
    });

    it('holds the change for a decision again, and tells the page, when the target refuses it', async () => {
      const { subject, out, answers } = await deciding();
      const decided = subject.resolveConflict(heldLead.conflictId, 'source_wins');
      await vi.advanceTimersByTimeAsync(0);
      expect(out.conflicts).toHaveLength(1);
      answers[0].refuse('FIELD_INTEGRITY_EXCEPTION');

      expect((await decided).success).toBe(false);
      expect(subject.heldChanges()).toEqual([heldLead]);
      expect(out.conflicts).toEqual([heldLead, heldLead]);
    });

    it('answers a write that broke as a decision not applied, the change held again', async () => {
      const { subject, answers } = await deciding();
      const decided = subject.resolveConflict(heldLead.conflictId, 'source_wins');
      await vi.advanceTimersByTimeAsync(0);
      answers[0].fail(new Error('socket hang up'));

      expect(await decided).toEqual({
        success: false,
        resolvedValues: {},
        error: 'socket hang up',
      });
      expect(subject.heldChanges()).toEqual([heldLead]);
    });

    it('waits for it as the session stops, and does not count its change among those dropped', async () => {
      const { subject, answers } = await deciding();
      const decided = subject.resolveConflict(heldLead.conflictId, 'source_wins');
      await vi.advanceTimersByTimeAsync(0);
      let dropped: number | undefined;
      const stopped = subject.stop().then((count) => (dropped = count));
      await vi.advanceTimersByTimeAsync(0);
      expect(dropped).toBeUndefined();

      answers[0].ok();
      await stopped;
      expect((await decided).success).toBe(true);
      expect(dropped).toBe(0);
    });
  });

  it('refuses to write a held change decided while a batch was writing a later change of its record', async () => {
    let written: (() => void) | undefined;
    const applier: ChangeApplier = {
      apply: vi.fn(async (events: readonly ChangeEvent[]) => {
        if (events[0].replayId === 3) {
          return { results: [{ outcome: 'held' as const }], held: [heldLead], written: [] };
        }
        await new Promise<void>((resolve) => (written = resolve));
        return {
          results: [{ outcome: 'applied' as const }],
          held: [],
          written: [{ recordId: heldLead.recordId, replayId: 4, fields: ['Title'] }],
        };
      }),
      resolve: vi.fn(async () => ({ success: true, resolvedValues: {} })),
    };
    const { subject, transport } = session({ appliers: new Map([['Lead', applier]]) });
    await subject.start();
    transport.send('/data/LeadChangeEvent', wire(3, 'Lead', { recordIds: [heldLead.recordId] }));
    await vi.advanceTimersByTimeAsync(150);
    transport.send('/data/LeadChangeEvent', wire(4, 'Lead', { recordIds: [heldLead.recordId] }));
    await vi.advanceTimersByTimeAsync(150);

    // The later change is being written: decided now, the held one waits for it.
    const decided = subject.resolveConflict(heldLead.conflictId, 'source_wins');
    await vi.advanceTimersByTimeAsync(0);
    written?.();

    expect(await decided).toMatchObject({
      success: false,
      error: expect.stringMatching(/^A later change of this record was written/) as string,
    });
    expect(applier.resolve).not.toHaveBeenCalled();
  });

  it('refuses to write a held change once a later change of its record was written', async () => {
    // Decided for the source, the held change wrote its older values over the
    // later one, already in the target.
    const applier: ChangeApplier = {
      apply: vi.fn(async (events: readonly ChangeEvent[]) =>
        events[0].replayId === 3
          ? { results: [{ outcome: 'held' as const }], held: [heldLead], written: [] }
          : {
              results: [{ outcome: 'applied' as const }],
              held: [],
              written: [{ recordId: heldLead.recordId, replayId: 4, fields: ['Title'] }],
            },
      ),
      resolve: vi.fn(async () => ({ success: true, resolvedValues: {} })),
    };
    const { subject, transport } = session({ appliers: new Map([['Lead', applier]]) });
    await subject.start();
    transport.send('/data/LeadChangeEvent', wire(3, 'Lead', { recordIds: [heldLead.recordId] }));
    await vi.advanceTimersByTimeAsync(150);
    transport.send('/data/LeadChangeEvent', wire(4, 'Lead', { recordIds: [heldLead.recordId] }));
    await vi.advanceTimersByTimeAsync(150);

    const written = await subject.resolveConflict(heldLead.conflictId, 'source_wins');
    expect(written).toEqual({
      success: false,
      resolvedValues: {},
      error:
        'A later change of this record was written to the target after this one was held: ' +
        'written now, it would put older values over it. Keep the target, which holds the ' +
        'later change.',
    });
    expect(applier.resolve).not.toHaveBeenCalled();

    const kept = await subject.resolveConflict(heldLead.conflictId, 'target_wins');
    expect(kept.success).toBe(true);
    expect(applier.resolve).toHaveBeenCalledWith(heldLead, 'target_wins', undefined);
  });

  it('refuses to write a held change once a later held change of its record was decided and written', async () => {
    // Deciding the later one first wrote it; the older one, decided next,
    // put its values over it.
    const later: HeldChange = { ...heldLead, conflictId: 'Lead:00Q000000000001AA:4', replayId: 4 };
    const applier: ChangeApplier = {
      apply: vi.fn(async (events: readonly ChangeEvent[]) => ({
        results: [{ outcome: 'held' as const }],
        held: [events[0].replayId === 3 ? heldLead : later],
        written: [],
      })),
      resolve: vi.fn(async (change: HeldChange, resolution: string) => ({
        success: true,
        resolvedValues: resolution === 'source_wins' ? { ...change.record } : {},
      })),
    };
    const { subject, transport } = session({ appliers: new Map([['Lead', applier]]) });
    await subject.start();
    transport.send('/data/LeadChangeEvent', wire(3, 'Lead', { recordIds: [heldLead.recordId] }));
    await vi.advanceTimersByTimeAsync(150);
    transport.send('/data/LeadChangeEvent', wire(4, 'Lead', { recordIds: [heldLead.recordId] }));
    await vi.advanceTimersByTimeAsync(150);

    expect((await subject.resolveConflict(later.conflictId, 'source_wins')).success).toBe(true);
    const older = await subject.resolveConflict(heldLead.conflictId, 'source_wins');

    expect(older.success).toBe(false);
    expect(older.error).toMatch(/^A later change of this record was written to the target/);
    expect(applier.resolve).toHaveBeenCalledTimes(1);
  });

  describe('a held change some of whose fields a later change wrote', () => {
    const change: HeldChange = {
      ...heldLead,
      record: { Title: 'Buyer', Company: 'Acme', Ext__c: 'K1' },
      targetValues: { Title: 'Old', Company: 'Old Co' },
    };

    /** The change held, then a later one of its record written with `fields`, or deleted. */
    async function overtakenBy(fields: string[] | undefined, held: HeldChange = change) {
      const applier: ChangeApplier = {
        apply: vi.fn(async (events: readonly ChangeEvent[]) =>
          events[0].replayId === 3
            ? { results: [{ outcome: 'held' as const }], held: [held], written: [] }
            : {
                results: [{ outcome: 'applied' as const }],
                held: [],
                written: [
                  {
                    recordId: held.recordId,
                    replayId: 4,
                    ...(fields === undefined ? {} : { fields }),
                  },
                ],
              },
        ),
        resolve: vi.fn(async (decided: HeldChange) => ({
          success: true,
          resolvedValues: { ...decided.record },
        })),
      };
      const { subject, transport } = session({ appliers: new Map([['Lead', applier]]) });
      await subject.start();
      for (const replayId of [3, 4]) {
        transport.send(
          '/data/LeadChangeEvent',
          wire(replayId, 'Lead', { recordIds: [held.recordId] }),
        );
        await vi.advanceTimersByTimeAsync(150);
      }
      return { subject, resolve: vi.mocked(applier.resolve) };
    }

    // One field of the later change refused the whole decision: the other,
    // which nothing wrote since, could never reach the target.
    it('is written without them, and names them', async () => {
      const { subject, resolve } = await overtakenBy(['Title']);

      const decided = await subject.resolveConflict(change.conflictId, 'source_wins');

      expect(resolve.mock.calls[0][0].record).toEqual({ Company: 'Acme', Ext__c: 'K1' });
      expect(decided).toEqual({
        success: true,
        resolvedValues: { Company: 'Acme', Ext__c: 'K1' },
        overtaken: ['Title'],
      });
    });

    it('is written whole when the later change wrote other fields', async () => {
      const { subject, resolve } = await overtakenBy(['Phone']);

      const decided = await subject.resolveConflict(change.conflictId, 'source_wins');

      expect(resolve).toHaveBeenCalledWith(change, 'source_wins', undefined);
      expect(decided).not.toHaveProperty('overtaken');
    });

    it('is refused when the fields picked are among them, and written when another is picked', async () => {
      const { subject, resolve } = await overtakenBy(['Title']);

      const title = await subject.resolveConflict(change.conflictId, 'manual', {
        Title: { value: 'Buyer', source: 'source' },
      });
      expect(title.success).toBe(false);
      expect(title.error).toMatch(/^A later change of this record was written to the target/);
      expect(resolve).not.toHaveBeenCalled();

      const company = await subject.resolveConflict(change.conflictId, 'manual', {
        Company: { value: 'Acme', source: 'source' },
      });
      expect(company.success).toBe(true);
    });

    it('is refused when merging leaves nothing but them', async () => {
      const cleared: HeldChange = {
        ...change,
        record: { Title: 'Buyer', Company: null, Ext__c: 'K1' },
      };
      const { subject, resolve } = await overtakenBy(['Title'], cleared);

      expect((await subject.resolveConflict(cleared.conflictId, 'merge')).success).toBe(false);
      expect(resolve).not.toHaveBeenCalled();
    });

    it('is refused whole once the record was deleted, and a held deletion once it was written', async () => {
      const deletedSince = await overtakenBy(undefined);
      expect(
        (await deletedSince.subject.resolveConflict(change.conflictId, 'source_wins')).success,
      ).toBe(false);
      // Though the target has no field of it: its key alone would make the record again.
      const nothingShown = { ...change, record: { Ext__c: 'K1' }, targetValues: {} };
      const keyAlone = await overtakenBy(undefined, nothingShown);
      expect(
        (await keyAlone.subject.resolveConflict(change.conflictId, 'source_wins')).success,
      ).toBe(false);
      expect(keyAlone.resolve).not.toHaveBeenCalled();

      const deletion: HeldChange = {
        ...change,
        kind: 'delete',
        changeType: 'DELETE',
        record: { Ext__c: 'K1' },
        targetValues: {},
      };
      const writtenSince = await overtakenBy(['Phone'], deletion);
      expect(
        (await writtenSince.subject.resolveConflict(deletion.conflictId, 'source_wins')).success,
      ).toBe(false);
      expect(writtenSince.resolve).not.toHaveBeenCalled();
    });
  });

  describe('two held changes of one record, the later decided first', () => {
    const recordIds = [heldLead.recordId];
    const older = 'Lead:00Q000000000001AA:3';
    const later = 'Lead:00Q000000000001AA:5';

    /**
     * Both changes held by the applier that writes them, over a target whose
     * lead was edited since and which refuses the value `refused`.
     */
    async function bothHeld(
      olderFields: Record<string, unknown>,
      laterFields: Record<string, unknown>,
      refused?: string,
    ) {
      const lead: Record<string, unknown> = {
        Id: heldLead.recordId,
        Title: 'Edited',
        Company: 'Beta',
        Rating: 'Cold',
        LastModifiedDate: '2026-09-23T11:00:00.000+0000',
      };
      const org: OrgReader = {
        query: async () => [{ ...lead }],
        describe: async () => ({
          fields: ['Title', 'Company', 'Rating'].map((name) => ({
            name,
            type: 'string',
            createable: true,
            updateable: true,
          })),
        }),
      };
      const write: TargetWrite = async (_config, records) => ({
        outcomes: records.map((record) => {
          const taken = Object.entries(record).filter(([, value]) => value !== refused);
          const leftOut = Object.keys(record)
            .filter((field) => record[field] === refused)
            .map((field) => ({ field, reason: 'STRING_TOO_LONG: refused' }));
          Object.assign(lead, Object.fromEntries(taken));
          return {
            id: heldLead.recordId,
            success: true,
            errors: [],
            ...(leftOut.length > 0 ? { leftOut } : {}),
          };
        }),
        notes: [],
      });
      const applier = new RealtimeApplier(
        {
          objectApiName: 'Lead',
          keyField: 'Id',
          keySource: 'Id',
          fieldMappings: [],
          addOnFields: [],
          transformRules: [],
          applyDeletes: false,
        },
        {
          source: org,
          target: org,
          write,
          conflictStrategy: 'manual',
          ownWrites: new OwnWriteLedger(),
        },
      );
      const { subject, transport, out } = session({ appliers: new Map([['Lead', applier]]) });
      await subject.start();
      transport.send('/data/LeadChangeEvent', wire(3, 'Lead', { recordIds }, olderFields));
      await vi.advanceTimersByTimeAsync(150);
      transport.send('/data/LeadChangeEvent', wire(5, 'Lead', { recordIds }, laterFields));
      await vi.advanceTimersByTimeAsync(150);
      expect(out.conflicts.map((change) => change.conflictId)).toEqual([older, later]);
      return { subject, lead };
    }

    // The page offers only the fields the two orgs differ on: the company of
    // the later change, equal in both, was not among the fields its decision
    // wrote, and the older change put its own over it.
    it('does not write an older value of a field the later one carried and its decision left alone', async () => {
      const { subject, lead } = await bothHeld(
        { Title: 'A', Company: 'Acme old' },
        { Title: 'B', Company: 'Beta' },
      );
      const picked = await subject.resolveConflict(later, 'manual', {
        Title: { value: 'B', source: 'source' },
      });
      expect(picked.success).toBe(true);

      const decided = await subject.resolveConflict(older, 'source_wins');

      expect(decided.success).toBe(false);
      expect(decided.error).toMatch(/^A later change of this record was written to the target/);
      expect(lead).toMatchObject({ Title: 'B', Company: 'Beta' });
    });

    it('does not write an older value of a field of the later one the target refused', async () => {
      const { subject, lead } = await bothHeld(
        { Title: 'A', Company: 'Acme old' },
        { Title: 'B', Company: 'Gamma' },
        'Gamma',
      );
      const taken = await subject.resolveConflict(later, 'source_wins');
      expect(taken.resolvedValues).toEqual({ Id: heldLead.recordId, Title: 'B' });

      expect((await subject.resolveConflict(older, 'source_wins')).success).toBe(false);
      expect(lead).toMatchObject({ Title: 'B', Company: 'Beta' });
    });

    it('writes the fields the later one did not carry, and names the others', async () => {
      const { subject, lead } = await bothHeld(
        { Title: 'A', Company: 'Acme old', Rating: 'Hot' },
        { Title: 'B', Company: 'Beta' },
      );
      await subject.resolveConflict(later, 'manual', { Title: { value: 'B', source: 'source' } });

      const decided = await subject.resolveConflict(older, 'source_wins');

      expect(decided).toEqual({
        success: true,
        resolvedValues: { Id: heldLead.recordId, Rating: 'Hot' },
        overtaken: ['Title', 'Company'],
      });
      expect(lead).toMatchObject({ Title: 'B', Company: 'Beta', Rating: 'Hot' });
    });

    it('settles the older one picked from the target field by field, over a later write too, and writes nothing', async () => {
      const { subject, lead } = await bothHeld({ Title: 'A' }, { Title: 'B' });
      await subject.resolveConflict(later, 'source_wins');

      expect(
        await subject.resolveConflict(older, 'manual', {
          Title: { value: 'Old', source: 'target' },
        }),
      ).toEqual({ success: true, resolvedValues: {} });
      expect(lead['Title']).toBe('B');
      expect(subject.heldChanges()).toEqual([]);
    });

    it('writes the older one whole once the later was decided for the target, which wrote nothing', async () => {
      const { subject, lead } = await bothHeld({ Title: 'A' }, { Title: 'B' });
      await subject.resolveConflict(later, 'target_wins');

      expect(await subject.resolveConflict(older, 'source_wins')).toEqual({
        success: true,
        resolvedValues: { Id: heldLead.recordId, Title: 'A' },
      });
      expect(lead['Title']).toBe('A');
    });
  });

  it('stops without processing what it had not got to, so the next session replays it', async () => {
    const applier: ChangeApplier = {
      apply: vi.fn(async () => ({
        results: [{ outcome: 'held' as const }],
        held: [heldLead],
        written: [],
      })),
      resolve: vi.fn(),
    };
    const { subject, transport, out, store } = session({ appliers: new Map([['Lead', applier]]) });
    await subject.start();
    transport.send('/data/LeadChangeEvent', wire(3));
    await vi.advanceTimersByTimeAsync(150);
    transport.send('/data/LeadChangeEvent', wire(4));

    const dropped = await subject.stop();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(dropped).toBe(1);
    expect(out.batches).toHaveLength(1);
    expect(store.saved).toEqual([new Map([['/data/LeadChangeEvent', 3]])]);
    expect(transport.transport.disconnect).toHaveBeenCalledTimes(1);
    expect(subject.snapshot().status).toBe('disconnected');
  });

  it('reconnects a connection the org closed, from the stored points, and says so', async () => {
    const { subject, transport, out, openTransport } = session();
    await subject.start();

    transport.goDown('401::Authentication invalid');
    await vi.advanceTimersByTimeAsync(0);
    expect(out.statuses[0]).toMatchObject({ status: 'connecting' });
    expect(out.statuses[0].error).toContain('401::Authentication invalid');

    await vi.advanceTimersByTimeAsync(2_000);
    expect(openTransport).toHaveBeenCalledTimes(2);
    expect(out.statuses[1]).toMatchObject({ status: 'syncing', watchedObjects: ['Lead'] });
    expect(out.statuses[1].error).toBeUndefined();
  });

  it('stopped while its reconnection opens, closes what it opened and says nothing more', async () => {
    // It subscribed again once stopped and said it was syncing: the page,
    // running the next session by then, took that status for the session it
    // held.
    const { subject, transport, out, openTransport } = session();
    await subject.start();
    const reopened = fakeTransport();
    let answer: () => void = () => {};
    openTransport.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return reopened.transport;
    });

    transport.goDown('connection lost');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(openTransport).toHaveBeenCalledTimes(2);
    await subject.stop();
    answer();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(out.statuses.map((status) => status.status)).toEqual(['connecting']);
    expect(subject.snapshot().status).toBe('disconnected');
    expect(reopened.transport.disconnect).toHaveBeenCalledTimes(1);
    expect(openTransport).toHaveBeenCalledTimes(2);
    reopened.send('/data/LeadChangeEvent', wire(5));
    await vi.advanceTimersByTimeAsync(150);
    expect(out.batches).toEqual([]);
  });

  it('gives up after its reconnection attempts, in error, saying why', async () => {
    const { subject, transport, out, openTransport } = session();
    await subject.start();
    openTransport.mockRejectedValue(new Error('No credentials for org'));

    transport.goDown('401::Authentication invalid');
    await vi.advanceTimersByTimeAsync(60_000);

    const last = out.statuses[out.statuses.length - 1];
    expect(last.status).toBe('error');
    expect(last.error).toContain('could not be reopened');
  });

  it('says why it reconnects, why it gave up and what it no longer holds in the language it is given', async () => {
    const { subject, transport, out, openTransport } = session({ say: sayIn('fr') });
    await subject.start();
    openTransport.mockRejectedValue(new Error('No credentials for org'));

    transport.goDown('401::Authentication invalid');
    await vi.advanceTimersByTimeAsync(60_000);

    expect(out.statuses[0]?.error).toBe(
      "La connexion à l'org source a été fermée (401::Authentication invalid) ; reconnexion en cours.",
    );
    expect(out.statuses.at(-1)?.error).toBe(
      "La connexion à l'org source a été fermée (401::Authentication invalid) et n'a pas pu être rouverte.",
    );
    const decided = await subject.resolveConflict('Lead:00Q:1', 'source_wins');
    expect(decided.error).toMatch(/^Cette modification n'est plus en attente/);
  });
});
