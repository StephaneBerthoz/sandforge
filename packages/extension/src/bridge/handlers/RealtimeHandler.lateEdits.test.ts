/**
 * What someone types in the target between a real-time session's reading of a
 * record and its write to it, against a target that dates its records and
 * refuses, alone, one modified since the date an update carries
 * (`If-Unmodified-Since`), as an org does.
 *
 * The session settled a change by its strategy from what it read, then wrote:
 * an edit made in the seconds between the two was written over, whatever the
 * strategy.
 *
 * And what is said since of each record one change names, some of which such an
 * edit keeps from being written.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { BaseMessage, ConflictStrategy } from '@sandforge/shared';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
  connectionAnnouncing: vi.fn(),
  sessionRefusedOn: vi.fn(),
}));

import {
  connectionAnnouncing,
  getJsforceConnection,
} from '../../core/connection/ConnectionHelper.js';
import { CHANGED_SINCE_REFUSAL } from '../../core/common/updateUnlessChanged.js';
import { clearDescribeCache } from '../../core/connection/describeCache.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import type { CometdTransport } from '../../modules/realtime/cometdTransport.js';
import type { DescribedField, OrgReader } from '../../modules/realtime/RealtimeApplier.js';
import { SyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { createMockBroker, inboundRequest } from '../../test/mockFactories.js';
import { fakeId } from '../../test/sampleSource.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes';
import { liveOrgAccess, RealtimeHandler, type RealtimeOrgAccess } from './RealtimeHandler';

type Row = Record<string, unknown>;

const [SOURCE_LEAD, OTHER_SOURCE] = [fakeId('00Q', 1), fakeId('00Q', 5)];
/** The lead the target holds under the key `K1`. */
const TARGET_LEAD = fakeId('00Q', 2);
const SESSION_USER = '005000000000001AAA';
const COLLEAGUE = '005000000000002AAA';

/** When the source's record changed; the session hears of it a few seconds after. */
const COMMIT = Date.parse('2026-09-23T10:00:00.000Z');
const HEARD = COMMIT + 5_500;
const LONG_AGO = '2026-09-23T09:00:00.000+0000';

const field = (name: string, type = 'string', written = true): DescribedField => ({
  name,
  type,
  createable: written,
  updateable: written,
});
const FIELDS: DescribedField[] = [
  field('Id', 'id', false),
  { ...field('Ext__c'), externalId: true },
  field('Title'),
  field('Phone', 'phone'),
  field('Company'),
  field('LastModifiedDate', 'datetime', false),
  field('LastModifiedById', 'reference', false),
];

/** An org of leads, each dated to the second of its last change and named by who made it. */
class DatedOrg implements OrgReader {
  readonly rows = new Map<string, Row>();
  /** Told each statement once it is answered: what is typed from there on the reader does not know. */
  answered: (soql: string) => void = () => undefined;
  /** Told each call that writes as it reaches the org, before the org takes it. */
  arriving: (call: number) => void = () => undefined;
  /** Told each update once the org took it, before the session hears of it. */
  taken: () => void = () => undefined;
  /** Every call that wrote: what it was, its rows, the date it was held to. */
  readonly calls: Array<{ call: string; rows: Row[]; since?: string }> = [];
  private made = 0;

  constructor(rows: readonly Row[]) {
    for (const row of rows) this.rows.set(String(row.Id), { ...row });
  }

  /** Change a record as `by` does, now. */
  edit(id: string, fields: Row, by = COLLEAGUE): void {
    this.rows.set(id, {
      ...this.rows.get(id),
      ...fields,
      Id: id,
      LastModifiedDate: new Date(Math.floor(Date.now() / 1000) * 1000).toISOString(),
      LastModifiedById: by,
    });
  }

  /** What a record holds, without its stamps. */
  held(id: string): Row | undefined {
    const row = this.rows.get(id);
    return (
      row &&
      Object.fromEntries(Object.entries(row).filter(([name]) => !name.startsWith('LastModified')))
    );
  }

  async query(soql: string): Promise<Row[]> {
    if (soql === 'SELECT PermissionsViewEncryptedData FROM UserPermissionAccess') {
      return [{ PermissionsViewEncryptedData: true }];
    }
    const whole = soql.replace('FIELDS(ALL)', FIELDS.map(({ name }) => name).join(', '));
    const statement = parseSoql(whole);
    const found = selectFrom([...this.rows.values()], statement).map((row) =>
      Object.fromEntries((statement.columns ?? []).map((name) => [name, row[name] ?? null])),
    );
    this.answered(soql);
    return found;
  }

  async describe() {
    return { fields: FIELDS };
  }

  /** The records of an object, as a connection writes them. */
  readonly sobject = {
    update: async (rows: Row[], options?: { headers?: Record<string, string> }) => {
      const since = options?.headers?.['If-Unmodified-Since'];
      this.take('update', rows, since);
      const answers = rows.map(({ Id, ...fields }) => {
        const id = String(Id);
        const record = this.rows.get(id);
        if (!record) return refusal('ENTITY_IS_DELETED', 'entity is deleted');
        if (since && Date.parse(String(record.LastModifiedDate)) > Date.parse(since)) {
          return refusal(CHANGED_SINCE_REFUSAL.statusCode, CHANGED_SINCE_REFUSAL.message);
        }
        this.edit(id, fields, SESSION_USER);
        return { id, success: true, errors: [] };
      });
      this.taken();
      return answers;
    },
    upsert: async (rows: Row[], key: string) => {
      this.take('upsert', rows);
      return rows.map((row) => {
        const found = [...this.rows.values()].find((record) => record[key] === row[key]);
        const id = found ? String(found.Id) : fakeId('00Q', 100 + ++this.made);
        this.edit(id, row, SESSION_USER);
        return { id, success: true, created: !found, errors: [] };
      });
    },
    destroy: async (ids: string[]) => {
      this.take(
        'delete',
        ids.map((Id) => ({ Id })),
      );
      return ids.map((id) => ({ id, success: this.rows.delete(id), errors: [] }));
    },
  };

  private take(call: string, rows: Row[], since?: string): void {
    this.calls.push({
      call,
      rows: rows.map((row) => ({ ...row })),
      ...(since === undefined ? {} : { since }),
    });
    this.arriving(this.calls.length);
  }
}

const refusal = (statusCode: string, message: string) => ({
  success: false,
  errors: [{ statusCode, message, fields: [] }],
});

/** A disk that forgets nothing and is read by no one. */
function memoryRuns(): SyncRunCreations {
  const files = new Map<string, string>();
  return new SyncRunCreations({
    storagePath: '/storage',
    readFile: async (file) =>
      files.get(file) ?? Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })),
    writeFile: async (file, content) => void files.set(file, content),
    appendFile: async (file, content) => void files.set(file, (files.get(file) ?? '') + content),
    rename: async (from, to) => void files.set(to, files.get(from) ?? ''),
    mkdir: async () => undefined,
    rm: async (file) => void files.delete(file),
    listFiles: async () => [],
  });
}

function change(
  replayId: number,
  changeType: string,
  values: Row,
  recordIds: string | readonly string[] = SOURCE_LEAD,
) {
  return {
    event: { replayId },
    payload: {
      ChangeEventHeader: {
        entityName: 'Lead',
        changeType,
        recordIds: [recordIds].flat(),
        commitTimestamp: Date.now() - (HEARD - COMMIT),
        changedFields: Object.keys(values),
      },
      ...values,
    },
  };
}

/** The many leads one change names, in the source and the target, `n` from 0. */
const manyIn = {
  source: (n: number): string => fakeId('00Q', 1_000 + n),
  target: (n: number): string => fakeId('00Q', 5_000 + n),
};

let requests = 0;
const request = (type: string, payload: Row): InboundRequest =>
  inboundRequest({
    id: `req-${++requests}`,
    type,
    timestamp: Date.now(),
    payload,
  } as BaseMessage);

/** A session under `strategy` writing leads found by their key, over Sync's own writer. */
async function running(
  strategy: ConflictStrategy,
  {
    held = [
      {
        Id: TARGET_LEAD,
        Ext__c: 'K1',
        Title: 'Old',
        Phone: null,
        Company: 'Acme',
        LastModifiedDate: LONG_AGO,
        LastModifiedById: SESSION_USER,
      },
    ],
    many = 0,
    keepContactPoints = true,
  }: {
    held?: Row[];
    /** How many leads more both orgs hold, by {@link manyIn}. */
    many?: number;
    keepContactPoints?: boolean;
  } = {},
) {
  const broker = createMockBroker();
  const store = new Map<string, unknown>();
  const deps = {
    log: vi.fn(),
    broker,
    configStore: {
      get: (key: string) => store.get(key),
      set: (key: string, value: unknown) => void store.set(key, value),
      delete: (key: string) => store.delete(key),
      getByCategory: () => ({}),
    },
    orgManager: { getOrg: () => ({ orgType: 'Sandbox' }) },
    orgRegistry: {},
    nextId: () => 'ext',
    infraServices: { productionGuard: new ProductionGuard() },
  } as unknown as HandlerDeps;
  const source = new DatedOrg([
    { Id: SOURCE_LEAD, Ext__c: 'K1', Title: 'Buyer', Phone: '0100', Company: 'Globex' },
    { Id: OTHER_SOURCE, Ext__c: 'K2', Title: 'New', Phone: '0200', Company: 'Initech' },
    ...Array.from({ length: many }, (_, n) => ({ Id: manyIn.source(n), Ext__c: `M${n}` })),
  ]);
  const target = new DatedOrg([
    ...held,
    ...Array.from({ length: many }, (_, n) => ({
      Id: manyIn.target(n),
      Ext__c: `M${n}`,
      Phone: null,
      LastModifiedDate: LONG_AGO,
      LastModifiedById: SESSION_USER,
    })),
  ]);
  const connection = {
    instanceUrl: 'https://target.example.invalid',
    request: async () => ({}),
    query: async (soql: string) => ({ records: await target.query(soql), done: true }),
    describe: async () => ({ name: 'Lead', createable: true, updateable: true, fields: FIELDS }),
    soap: { getServerTimestamp: async () => ({ timestamp: new Date().toISOString() }) },
    sobject: () => target.sobject,
    bulk2: {
      createJob: () => {
        target.calls.push({ call: 'job', rows: [] });
        throw new Error('a job is held to no date');
      },
    },
  } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>;
  vi.mocked(getJsforceConnection).mockResolvedValue(connection);
  vi.mocked(connectionAnnouncing).mockResolvedValue(connection);
  let hear: (message: unknown) => void = () => undefined;
  const transport: CometdTransport = {
    subscribe: async (_channel, _from, onMessage) => {
      hear = onMessage;
    },
    onDown: () => undefined,
    onNetwork: () => undefined,
    heardAt: () => undefined,
    disconnect: () => undefined,
  };
  const access: RealtimeOrgAccess = {
    openTransport: async () => transport,
    reader: (orgId) => (orgId === 'org-source' ? source : target),
    writer: liveOrgAccess(deps).writer,
    tooling: async () => [],
    identity: async () => ({ user_id: SESSION_USER }),
  };
  const handler = new RealtimeHandler(deps, access);
  const kept: Row[] = [];
  const runs = memoryRuns();
  handler.setRunCreations(runs);
  handler.setBackupRecordStore({
    begin: async () => undefined,
    append: async (_id, _object, records) => void kept.push(...(records as Row[])),
  });
  const starts = (): Promise<boolean> =>
    handler.handle(
      request('realtime:start', {
        sourceOrgId: 'org-source',
        targetOrgId: 'org-target',
        watchedObjects: ['Lead'],
        apply: [
          {
            objectApiName: 'Lead',
            match: { kind: 'externalId', field: 'Ext__c' },
            applyDeletes: true,
          },
        ],
        conflictStrategy: strategy,
        flushIntervalMs: 150,
        maxBatchSize: 100,
        keepContactPoints,
      }),
    );
  await starts();
  const said = (type: string): Row[] =>
    broker.postToWebview.mock.calls
      .map(([message]) => message as BaseMessage & { payload: Row })
      .filter((message) => message.type === type)
      .map(({ payload }) => payload);
  let replayId = 0;
  return {
    target,
    kept,
    said,
    /** Have the session hear of a change of the source, and write it. */
    async hears(
      changeType: string,
      values: Row,
      recordIds?: string | readonly string[],
    ): Promise<void> {
      hear(change(++replayId, changeType, values, recordIds));
      await vi.advanceTimersByTimeAsync(3_000);
    },
    /** Stop the session: what its run file and the audit trail then keep of it. */
    async stops() {
      const sessionId = String(said('realtime:started').at(-1)?.sessionId);
      await handler.handle(request('realtime:stop', { sessionId }));
      return {
        run: await runs.get(sessionId),
        entry: new AuditTrailStore(deps.configStore).read()[0],
      };
    },
    async metrics(): Promise<Row> {
      await handler.handle(request('realtime:metrics', {}));
      return said('realtime:metrics:response').at(-1)?.metrics as Row;
    },
    /** Stop the session, and start the next one, which goes on where it stopped. */
    async restarts(): Promise<void> {
      await handler.handle(request('realtime:stop', { sessionId: '' }));
      await starts();
      expect(said('realtime:started').map(({ success }) => success)).toEqual(
        Array(said('realtime:stopped').length + 1).fill(true),
      );
    },
    async decides(conflictId: string, resolution: ConflictStrategy): Promise<Row> {
      await handler.handle(request('realtime:resolve-conflict', { conflictId, resolution }));
      return said('realtime:conflict-resolved').at(-1) ?? {};
    },
    /** What each of these changes, decided together, came to. */
    async decidesAll(conflictIds: string[], resolution: ConflictStrategy): Promise<Row[]> {
      const answers = handler.handle(
        request('realtime:resolve-conflicts', { conflictIds, resolution }),
      );
      await vi.advanceTimersByTimeAsync(3_000);
      await answers;
      return said('realtime:conflict-resolved').slice(-conflictIds.length);
    },
    /** What each change came to, in the order they were written. */
    outcomes: () =>
      said('realtime:events-batch').flatMap(({ events }) =>
        (events as Row[]).map(({ outcome }) => outcome),
      ),
  };
}

/** Has someone type `fields` once, right after the target answered the first statement that `reads`. */
function typedAfter(target: DatedOrg, reads: RegExp, id: string, fields: Row): void {
  let done = false;
  target.answered = (soql) => {
    if (done || !reads.test(soql)) return;
    done = true;
    target.edit(id, fields);
  };
}

/** The session's own reading of the record, by its key, before it settles a change. */
const SETTLED_FROM = /LastModifiedDate.* WHERE Ext__c IN/;

describe('RealtimeHandler: what someone types between the reading of a record and its write', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(HEARD);
    clearDescribeCache();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** When it is typed: right after the session's reading, or as its update reaches the org. */
  const moments: ReadonlyArray<[string, (target: DatedOrg, fields: Row) => void]> = [
    [
      'after the reading',
      (target, fields) => typedAfter(target, SETTLED_FROM, TARGET_LEAD, fields),
    ],
    [
      'as the update goes',
      (target, fields) => {
        target.arriving = (call) => {
          if (call === 1) target.edit(TARGET_LEAD, fields);
        };
      },
    ],
  ];

  describe.each(moments)('%s', (_when, typed) => {
    it.each(['target_wins', 'newest_wins'] as const)(
      'stays in the target under %s, and the change is said not written',
      async (strategy) => {
        const session = await running(strategy);
        typed(session.target, { Phone: '0999' });

        await session.hears('UPDATE', { Phone: '0100', Company: 'Globex' });

        expect(session.target.held(TARGET_LEAD)).toMatchObject({ Phone: '0999', Company: 'Acme' });
        expect(session.outcomes()).toEqual(['kept-target']);
      },
    );

    it('is held for a decision with the change under manual, as it stands in the target', async () => {
      const session = await running('manual');
      typed(session.target, { Phone: '0999' });

      await session.hears('UPDATE', { Phone: '0100', Company: 'Globex' });

      expect(session.target.held(TARGET_LEAD)).toMatchObject({ Phone: '0999', Company: 'Acme' });
      expect(session.outcomes()).toEqual(['held']);
      expect(session.said('realtime:conflict')).toEqual([
        expect.objectContaining({
          recordIds: [SOURCE_LEAD],
          sourceValues: { Phone: '0100', Company: 'Globex' },
          targetValues: { Phone: '0999', Company: 'Acme' },
          targetLastModified: '2026-09-23T10:00:05.000Z',
        }),
      ]);
    });

    it('stays under merge where the source has no value, the rest of the change written', async () => {
      const session = await running('merge');
      typed(session.target, { Phone: '0999' });

      await session.hears('UPDATE', { Phone: null, Company: 'Globex' });

      expect(session.target.held(TARGET_LEAD)).toMatchObject({ Phone: '0999', Company: 'Globex' });
      expect(session.outcomes()).toEqual(['applied']);
    });

    it('keeps a change of other fields from nothing: it is written, what was typed left as it is', async () => {
      const session = await running('target_wins');
      typed(session.target, { Title: 'Typed' });

      await session.hears('UPDATE', { Phone: '0100' });

      expect(session.target.held(TARGET_LEAD)).toMatchObject({ Phone: '0100', Title: 'Typed' });
      expect(session.outcomes()).toEqual(['applied']);
    });
  });

  it('is written over when the source wins, its value kept for the removal of the session', async () => {
    const session = await running('source_wins');
    typedAfter(session.target, SETTLED_FROM, TARGET_LEAD, { Phone: '0999' });

    await session.hears('UPDATE', { Phone: '0100' });

    expect(session.target.held(TARGET_LEAD)).toMatchObject({ Phone: '0100' });
    expect(session.outcomes()).toEqual(['applied']);
    expect(session.kept).toEqual([{ Id: TARGET_LEAD, Phone: '0999' }]);
  });

  it('is kept for the removal of the session where merge writes the source’s value over it', async () => {
    const session = await running('merge');
    session.target.arriving = (call) => {
      if (call === 1) session.target.edit(TARGET_LEAD, { Phone: '0999' });
    };

    await session.hears('UPDATE', { Phone: '0100', Company: 'Globex' });

    expect(session.target.held(TARGET_LEAD)).toMatchObject({ Phone: '0100', Company: 'Globex' });
    // As the first call, refused, found the record, then what was typed.
    expect(session.kept).toEqual([
      { Id: TARGET_LEAD, Phone: null, Company: 'Acme' },
      { Id: TARGET_LEAD, Phone: '0999' },
    ]);
  });

  it('stays from the next change, made before it, once the session wrote another field', async () => {
    const session = await running('target_wins');
    session.target.arriving = (call) => {
      if (call === 1) session.target.edit(TARGET_LEAD, { Phone: '0999' });
    };
    await session.hears('UPDATE', { Company: 'Globex' });

    // Made in the source two seconds before the phone was typed.
    await session.hears('UPDATE', { Phone: '0100' });

    expect(session.target.held(TARGET_LEAD)).toMatchObject({ Phone: '0999', Company: 'Globex' });
    expect(session.outcomes()).toEqual(['applied', 'kept-target']);
  });

  it('stays under merge from the next change, made before it, that clears it too', async () => {
    const session = await running('merge', {
      held: [
        {
          Id: TARGET_LEAD,
          Ext__c: 'K1',
          Title: 'Old',
          Phone: '0999',
          Company: 'Acme',
          LastModifiedDate: new Date(HEARD - 1_500).toISOString(),
          LastModifiedById: COLLEAGUE,
        },
      ],
    });
    await session.hears('UPDATE', { Phone: null, Company: 'Globex' });
    await session.hears('UPDATE', { Phone: null, Title: 'Chief' });

    expect(session.target.held(TARGET_LEAD)).toMatchObject({
      Phone: '0999',
      Company: 'Globex',
      Title: 'Chief',
    });
    expect(session.outcomes()).toEqual(['applied', 'applied']);
  });

  it('is held to the date of the reading, by an update of the record by its Id', async () => {
    const session = await running('target_wins');

    await session.hears('UPDATE', { Phone: '0100' });

    expect(session.target.calls).toEqual([
      {
        call: 'update',
        rows: [{ Id: TARGET_LEAD, Phone: '0100' }],
        since: new Date(LONG_AGO).toUTCString(),
      },
    ]);
  });

  it('is left where the session writes a later change of the record, once the first was kept from it', async () => {
    const session = await running('target_wins');
    typedAfter(session.target, SETTLED_FROM, TARGET_LEAD, { Phone: '0999' });
    await session.hears('UPDATE', { Phone: '0100' });

    // Made in the source after what was typed in the target: no collision.
    await vi.advanceTimersByTimeAsync(60_000);
    await session.hears('UPDATE', { Company: 'Globex' });

    expect(session.target.held(TARGET_LEAD)).toMatchObject({ Phone: '0999', Company: 'Globex' });
    expect(session.outcomes()).toEqual(['kept-target', 'applied']);
  });

  it.each([
    ['target_wins', 'kept-target'],
    ['newest_wins', 'kept-target'],
    ['manual', 'held'],
  ] as const)(
    'stays in a record someone made with the key of one the session creates, under %s, and nothing is sent',
    async (strategy, outcome) => {
      const session = await running(strategy);
      const theirs = fakeId('00Q', 9);
      typedAfter(session.target, SETTLED_FROM, theirs, { Ext__c: 'K2', Phone: '0999' });

      await session.hears(
        'CREATE',
        { Ext__c: 'K2', Phone: '0200', Company: 'Initech' },
        OTHER_SOURCE,
      );

      // Sent with its key alone, it changed no value but the record's date and who edited it last.
      expect(session.target.calls).toEqual([]);
      expect(session.target.rows.get(theirs)).toEqual({
        Id: theirs,
        Ext__c: 'K2',
        Phone: '0999',
        LastModifiedDate: '2026-09-23T10:00:05.000Z',
        LastModifiedById: COLLEAGUE,
      });
      expect(session.outcomes()).toEqual([outcome]);
      expect(session.said('realtime:conflict')).toHaveLength(outcome === 'held' ? 1 : 0);
    },
  );

  it('stays in a record the session itself created', async () => {
    const session = await running('target_wins', { held: [] });
    await session.hears('CREATE', { Ext__c: 'K1', Phone: '0100', Company: 'Acme' });
    const [made] = [...session.target.rows.keys()];
    typedAfter(session.target, SETTLED_FROM, made, { Phone: '0999' });

    await vi.advanceTimersByTimeAsync(60_000);
    await session.hears('UPDATE', { Phone: '0101' });

    expect(session.target.held(made)).toMatchObject({ Phone: '0999' });
    expect(session.outcomes()).toEqual(['applied', 'kept-target']);
  });

  /** The session's reading of the date its write left, once it is answered. */
  const NOTED = /^SELECT Id, LastModifiedDate\b.* WHERE Id IN/;

  it.each([
    [
      'before the session reads the date its write left',
      (target: DatedOrg, type: () => void) => {
        target.taken = () => {
          target.taken = () => undefined;
          type();
        };
      },
    ],
    [
      'in the second of that write',
      (target: DatedOrg) => typedAfter(target, NOTED, TARGET_LEAD, { Phone: '0999' }),
    ],
  ])('is not taken for the session’s own write when it comes %s', async (_when, typed) => {
    const session = await running('target_wins');
    typed(session.target, () => session.target.edit(TARGET_LEAD, { Phone: '0999' }));
    await session.hears('UPDATE', { Phone: '0100' });

    // Made in the source before what was typed, and heard of after.
    await session.hears('UPDATE', { Phone: '0101' });

    expect(session.target.held(TARGET_LEAD)).toMatchObject({ Phone: '0999' });
    expect(session.outcomes()).toEqual(['applied', 'kept-target']);
  });

  it('is kept from a change the org sends twice, which is written again where nobody typed', async () => {
    const session = await running('target_wins');
    await session.hears('UPDATE', { Phone: '0100' });
    await session.hears('UPDATE', { Phone: '0100' });
    expect(session.outcomes()).toEqual(['applied', 'applied']);

    session.target.edit(TARGET_LEAD, { Phone: '0999' });
    await session.hears('UPDATE', { Phone: '0100' });

    expect(session.target.held(TARGET_LEAD)).toMatchObject({ Phone: '0999' });
    expect(session.outcomes()).toEqual(['applied', 'applied', 'kept-target']);
  });

  it('is told from what the last session wrote, once the next one goes on from there', async () => {
    const session = await running('target_wins');
    await session.hears('UPDATE', { Phone: '0100' });
    await session.restarts();

    // Made in the source before the last session wrote the record, and heard of by the next one.
    await session.hears('UPDATE', { Phone: '0101' });
    expect(session.target.held(TARGET_LEAD)).toMatchObject({ Phone: '0101' });

    session.target.edit(TARGET_LEAD, { Phone: '0999' });
    await session.restarts();
    await session.hears('UPDATE', { Phone: '0102' });

    expect(session.target.held(TARGET_LEAD)).toMatchObject({ Phone: '0999' });
    expect(session.outcomes()).toEqual(['applied', 'applied', 'kept-target']);
  });

  it('makes no record again of one deleted in the target meanwhile, and says the org’s words', async () => {
    const session = await running('target_wins');
    session.target.answered = (soql) => {
      if (SETTLED_FROM.test(soql)) session.target.rows.delete(TARGET_LEAD);
    };

    await session.hears('UPDATE', { Phone: '0100' });

    expect(session.target.rows.size).toBe(0);
    expect(session.said('realtime:events-batch').flatMap(({ events }) => events)).toEqual([
      expect.objectContaining({
        outcome: 'failed',
        error: expect.stringContaining('entity is deleted'),
      }),
    ]);
  });

  describe('in a record the source deleted, once the session read it', () => {
    /** The source's record is in its recycle bin, where the session reads its key. */
    const deletes = (session: Awaited<ReturnType<typeof running>>): Promise<void> =>
      session.hears('DELETE', {});
    const deleted = (target: DatedOrg): Row[][] =>
      target.calls.filter(({ call }) => call === 'delete').map(({ rows }) => rows);

    it.each(['target_wins', 'newest_wins', 'merge'] as const)(
      'keeps the record under %s, and the deletion is said not written',
      async (strategy) => {
        const session = await running(strategy);
        typedAfter(session.target, SETTLED_FROM, TARGET_LEAD, { Phone: '0999' });

        await deletes(session);

        expect(session.target.held(TARGET_LEAD)).toMatchObject({ Phone: '0999' });
        expect(deleted(session.target)).toEqual([]);
        expect(session.outcomes()).toEqual(['kept-target']);
      },
    );

    it('has the deletion held for a decision under manual', async () => {
      const session = await running('manual');
      typedAfter(session.target, SETTLED_FROM, TARGET_LEAD, { Phone: '0999' });

      await deletes(session);

      expect(deleted(session.target)).toEqual([]);
      expect(session.outcomes()).toEqual(['held']);
      expect(session.said('realtime:conflict')).toEqual([
        expect.objectContaining({
          recordIds: [SOURCE_LEAD],
          changeType: 'DELETE',
          targetLastModified: '2026-09-23T10:00:05.000Z',
        }),
      ]);
    });

    it('goes with the record when the source wins', async () => {
      const session = await running('source_wins');
      typedAfter(session.target, SETTLED_FROM, TARGET_LEAD, { Phone: '0999' });

      await deletes(session);

      expect(deleted(session.target)).toEqual([[{ Id: TARGET_LEAD }]]);
      expect(session.outcomes()).toEqual(['applied']);
    });

    it('is no reason to keep a record nobody edited', async () => {
      const session = await running('target_wins');

      await deletes(session);

      expect(session.target.rows.size).toBe(0);
      expect(session.outcomes()).toEqual(['applied']);
    });

    it('has the decision to delete it delete nothing, then what it was decided on again', async () => {
      const session = await running('manual', {
        held: [
          {
            Id: TARGET_LEAD,
            Ext__c: 'K1',
            Phone: '0999',
            LastModifiedDate: new Date(HEARD - 1_500).toISOString(),
            LastModifiedById: COLLEAGUE,
          },
        ],
      });
      await deletes(session);
      expect(session.outcomes()).toEqual(['held']);
      await vi.advanceTimersByTimeAsync(60_000);
      session.target.edit(TARGET_LEAD, { Phone: '0888' });

      const answer = session.decides(`Lead:${SOURCE_LEAD}:1`, 'source_wins');
      await vi.advanceTimersByTimeAsync(3_000);

      expect(await answer).toMatchObject({
        success: false,
        // Conflicts shows no value of a record to delete: only its date moves there.
        error:
          'Someone edited the record in the target after its deletion was shown for a decision, ' +
          'so nothing was deleted. Open the record in the target, then decide again.',
      });
      expect(session.target.held(TARGET_LEAD)).toMatchObject({ Phone: '0888' });
      expect(session.said('realtime:conflict').at(-1)).toMatchObject({
        recordIds: [SOURCE_LEAD],
        targetLastModified: '2026-09-23T10:01:08.000Z',
      });

      const again = session.decides(`Lead:${SOURCE_LEAD}:1`, 'source_wins');
      await vi.advanceTimersByTimeAsync(3_000);

      expect(await again).toMatchObject({ success: true });
      expect(session.target.rows.size).toBe(0);
    });
  });

  describe('in one of three hundred records one change names', () => {
    const all = Array.from({ length: 300 }, (_, n) => manyIn.source(n));
    /** One of the second call. */
    const theirs = manyIn.target(250);
    const sizes = (target: DatedOrg): Array<[string, number]> =>
      target.calls.map(({ call, rows }) => [call, rows.length]);

    it('stays when typed as the second call goes, no job being opened for them', async () => {
      const session = await running('target_wins', { many: 300 });
      session.target.arriving = (call) => {
        if (call === 2) session.target.edit(theirs, { Phone: '0999' });
      };

      await session.hears('UPDATE', { Phone: '0100' }, all);

      expect(sizes(session.target)).toEqual([
        ['update', 200],
        ['update', 100],
      ]);
      expect(session.target.calls.map(({ since }) => since)).toEqual(
        Array(2).fill(new Date(LONG_AGO).toUTCString()),
      );
      expect(session.target.held(theirs)).toMatchObject({ Phone: '0999' });
      expect(session.target.held(manyIn.target(299))).toMatchObject({ Phone: '0100' });
    });

    it('keeps its record when typed as the first call of their deletion goes', async () => {
      const session = await running('target_wins', { many: 300 });
      session.target.arriving = (call) => {
        if (call === 1) session.target.edit(theirs, { Phone: '0999' });
      };

      await session.hears('DELETE', {}, all);

      expect(sizes(session.target)).toEqual([
        ['delete', 200],
        ['delete', 99],
      ]);
      expect([...session.target.rows.keys()]).toEqual([TARGET_LEAD, theirs]);
    });

    it('goes with a job when the source wins, as every write of so many does', async () => {
      const session = await running('source_wins', { many: 300 });

      await session.hears('UPDATE', { Phone: '0100' }, all);

      expect(sizes(session.target)).toEqual([['job', 0]]);
    });
  });

  describe('and the decision on a change held for it', () => {
    const conflictId = `Lead:${SOURCE_LEAD}:1`;
    /** A change of the phone and the company held for a decision, the target's phone typed since. */
    async function holding() {
      const session = await running('manual');
      typedAfter(session.target, SETTLED_FROM, TARGET_LEAD, { Phone: '0999' });
      await session.hears('UPDATE', { Phone: '0100', Company: 'Globex' });
      expect(session.outcomes()).toEqual(['held']);
      await vi.advanceTimersByTimeAsync(60_000);
      return session;
    }

    it.each([
      ['before the decision reads the record', false],
      ['as its update goes', true],
    ])('writes nothing over what was typed since it was shown, %s', async (_when, late) => {
      const session = await holding();
      const typed = (): void => session.target.edit(TARGET_LEAD, { Phone: '0888' });
      if (late) {
        const sent = session.target.calls.length;
        session.target.arriving = (call) => {
          if (call === sent + 1) typed();
        };
      } else typed();

      const answer = session.decides(conflictId, 'source_wins');
      await vi.advanceTimersByTimeAsync(3_000);

      expect(await answer).toMatchObject({
        success: false,
        error:
          'Someone edited the record in the target after the change was shown for a decision, so ' +
          'nothing was written. Conflicts shows what the record holds now: decide again.',
      });
      expect(session.target.held(TARGET_LEAD)).toMatchObject({ Phone: '0888', Company: 'Acme' });
      // Held on, as the record stands now.
      expect(session.said('realtime:conflict').at(-1)).toMatchObject({
        recordIds: [SOURCE_LEAD],
        targetValues: { Phone: '0888', Company: 'Acme' },
        targetLastModified: '2026-09-23T10:01:08.000Z',
      });

      // Decided on what it holds, it goes.
      session.target.arriving = () => undefined;
      const again = session.decides(conflictId, 'source_wins');
      await vi.advanceTimersByTimeAsync(3_000);

      expect(await again).toMatchObject({ success: true });
      expect(session.target.held(TARGET_LEAD)).toMatchObject({ Phone: '0100', Company: 'Globex' });
    });

    it('writes it over an edit of a field it does not write', async () => {
      const session = await holding();
      session.target.edit(TARGET_LEAD, { Title: 'Typed' });

      const answer = session.decides(conflictId, 'source_wins');
      await vi.advanceTimersByTimeAsync(3_000);

      expect(await answer).toMatchObject({ success: true });
      expect(session.target.held(TARGET_LEAD)).toMatchObject({ Title: 'Typed', Phone: '0100' });
    });
  });

  describe('once a decision wrote a record other changes are held for', () => {
    const [first, second] = [`Lead:${SOURCE_LEAD}:1`, `Lead:${SOURCE_LEAD}:2`];
    /** Two changes of the lead held for a decision, both made before a colleague edited it. */
    async function holdingTwo(
      changes: ReadonlyArray<readonly [changeType: string, values: Row]>,
      options: { keepContactPoints?: boolean } = {},
    ) {
      const session = await running('manual', {
        held: [
          {
            Id: TARGET_LEAD,
            Ext__c: 'K1',
            Title: 'Old',
            Phone: null,
            Company: 'Acme',
            LastModifiedDate: new Date(HEARD - 1_500).toISOString(),
            LastModifiedById: COLLEAGUE,
          },
        ],
        ...options,
      });
      for (const [changeType, values] of changes) await session.hears(changeType, values);
      expect(session.outcomes()).toEqual(['held', 'held']);
      await vi.advanceTimersByTimeAsync(60_000);
      const decides = async (conflictId: string): Promise<Row> => {
        const answer = session.decides(conflictId, 'source_wins');
        await vi.advanceTimersByTimeAsync(3_000);
        return answer;
      };
      return { ...session, decides };
    }
    const TITLES = [
      ['UPDATE', { Title: 'Buyer', Phone: '0100' }],
      ['UPDATE', { Title: 'Chief', Company: 'Globex' }],
    ] as const;

    it('has the next one show what that decision wrote, and written in its turn', async () => {
      const session = await holdingTwo(TITLES);

      expect(await session.decides(first)).toMatchObject({ success: true });

      expect(session.said('realtime:conflict').at(-1)).toEqual(
        expect.objectContaining({
          replayId: 2,
          sourceValues: { Title: 'Chief', Company: 'Globex' },
          targetValues: { Title: 'Buyer', Company: 'Acme' },
          targetLastModified: '2026-09-23T10:01:11.000Z',
        }),
      );
      expect(await session.decides(second)).toMatchObject({ success: true });
      expect(session.target.held(TARGET_LEAD)).toMatchObject({
        Title: 'Chief',
        Phone: '0100',
        Company: 'Globex',
      });
    });

    it('writes them all when they are decided together, the newest value left', async () => {
      const session = await holdingTwo(TITLES);

      const answers = await session.decidesAll([first, second], 'source_wins');

      expect(answers).toMatchObject([
        { conflictId: first, success: true },
        { conflictId: second, success: true },
      ]);
      expect(session.target.held(TARGET_LEAD)).toMatchObject({
        Title: 'Chief',
        Phone: '0100',
        Company: 'Globex',
      });
      // None is offered again: both went.
      expect(session.said('realtime:conflict')).toHaveLength(2);
    });

    it('takes the number the session wrote in place of the source’s for its own', async () => {
      const session = await holdingTwo(
        [
          ['UPDATE', { Phone: '+33 1 40 20 50 50' }],
          ['UPDATE', { Phone: '+33 1 40 20 50 51' }],
        ],
        { keepContactPoints: false },
      );

      const answers = await session.decidesAll([first, second], 'source_wins');

      expect(answers).toMatchObject([{ success: true }, { success: true }]);
    });

    it.each([
      ['before the first decision, on a field it does not write', { Company: 'Typed' }, true],
      ['after it, on one both write', { Title: 'Typed' }, false],
    ])('writes nothing over what someone typed %s', async (_when, typed, before) => {
      const session = await holdingTwo(TITLES);
      if (before) session.target.edit(TARGET_LEAD, typed);
      expect(await session.decides(first)).toMatchObject({ success: true });
      if (!before) session.target.edit(TARGET_LEAD, typed);

      expect(await session.decides(second)).toMatchObject({
        success: false,
        error: expect.stringMatching(/^Someone edited the record in the target/),
      });

      expect(session.target.held(TARGET_LEAD)).toMatchObject(typed);
      expect(session.said('realtime:conflict').at(-1)).toMatchObject({
        replayId: 2,
        targetValues: typed,
      });
      expect(await session.decides(second)).toMatchObject({ success: true });
      expect(session.target.held(TARGET_LEAD)).toMatchObject({
        Title: 'Chief',
        Company: 'Globex',
      });
    });

    it('deletes it by the next decision, unless someone edited it since it was shown', async () => {
      const changes = [
        ['UPDATE', { Phone: '0100' }],
        ['DELETE', {}],
      ] as const;
      const untouched = await holdingTwo(changes);
      await untouched.decides(first);
      expect(await untouched.decides(second)).toMatchObject({ success: true });
      expect(untouched.target.rows.size).toBe(0);

      vi.setSystemTime(HEARD);
      const edited = await holdingTwo(changes);
      edited.target.edit(TARGET_LEAD, { Title: 'Typed' });
      await edited.decides(first);

      expect(await edited.decides(second)).toMatchObject({ success: false });

      expect(edited.target.held(TARGET_LEAD)).toMatchObject({ Title: 'Typed', Phone: '0100' });
      expect(edited.said('realtime:conflict').at(-1)).toMatchObject({
        replayId: 2,
        changeType: 'DELETE',
        targetLastModified: '2026-09-23T10:01:11.000Z',
      });
      expect(await edited.decides(second)).toMatchObject({ success: true });
      expect(edited.target.rows.size).toBe(0);
    });

    it('makes the record again, by its key, once one deleted it and the next restores it', async () => {
      const session = await holdingTwo([
        ['DELETE', {}],
        ['UNDELETE', { Ext__c: 'K1', Title: 'Buyer', Phone: '0100', Company: 'Globex' }],
      ]);

      expect(await session.decides(first)).toMatchObject({ success: true });
      expect(session.target.rows.size).toBe(0);
      expect(await session.decides(second)).toMatchObject({ success: true });

      expect([...session.target.rows.values()]).toMatchObject([
        { Ext__c: 'K1', Title: 'Buyer', Phone: '0100', Company: 'Globex' },
      ]);
    });
  });

  describe('what is said of each record one change names', () => {
    /** What the page was told of the one change it was shown, first then as decisions were taken. */
    const shown = (session: Pick<Awaited<ReturnType<typeof running>>, 'said'>): Row[] => [
      ...session
        .said('realtime:events-batch')
        .flatMap(({ events }) => events as Row[])
        .map(({ applied, outcome, error, parts }) => ({ applied, outcome, error, parts })),
      ...session.said('realtime:outcomes').flatMap(({ outcomes }) => outcomes as Row[]),
    ];
    const sourceIds = (count: number): string[] =>
      Array.from({ length: count }, (_, n) => manyIn.source(n));

    it('names the one a colleague’s edit kept among three hundred, and counts the others written', async () => {
      const session = await running('target_wins', { many: 300 });
      session.target.arriving = (call) => {
        if (call === 2) session.target.edit(manyIn.target(250), { Phone: '0999' });
      };

      await session.hears('UPDATE', { Phone: '0100' }, sourceIds(300));

      const written = sourceIds(300).filter((id) => id !== manyIn.source(250));
      expect(shown(session)).toEqual([
        {
          applied: false,
          outcome: 'in-part',
          parts: [
            { outcome: 'applied', recordIds: written },
            { outcome: 'kept-target', recordIds: [manyIn.source(250)] },
          ],
        },
      ]);
      expect(await session.metrics()).toMatchObject({
        eventsReceived: 1,
        eventsApplied: 299,
        eventsFailed: 0,
        recordsKept: 1,
        recordsHeld: 0,
      });
      const { run, entry } = await session.stops();
      expect(entry).toMatchObject({
        outcome: 'success',
        objects: [{ objectApiName: 'Lead', created: 0, updated: 299, deleted: 0, failed: 0 }],
        details: { keptInTarget: 1 },
      });
      // What its removal puts back: the record left is not among them.
      expect(run?.overwritten).toHaveLength(1);
      expect(run?.overwritten?.[0].ids).toHaveLength(299);
      expect(run?.overwritten?.[0].ids).not.toContain(manyIn.target(250));
    });

    it('names those a deletion left, and keeps for the removal those it deleted alone', async () => {
      const session = await running('target_wins', { many: 8 });
      const theirs = [2, 5];
      for (const n of theirs) session.target.edit(manyIn.target(n), { Phone: '0999' });

      await session.hears('DELETE', {}, sourceIds(8));

      const gone = [0, 1, 3, 4, 6, 7];
      expect(shown(session)).toMatchObject([
        {
          outcome: 'in-part',
          parts: [
            { outcome: 'applied', recordIds: gone.map(manyIn.source) },
            { outcome: 'kept-target', recordIds: theirs.map(manyIn.source) },
          ],
        },
      ]);
      expect([...session.target.rows.keys()]).toEqual([TARGET_LEAD, ...theirs.map(manyIn.target)]);
      const { run, entry } = await session.stops();
      expect(run?.deleted).toEqual([{ objectApiName: 'Lead', ids: gone.map(manyIn.target) }]);
      expect(entry).toMatchObject({
        objects: [{ objectApiName: 'Lead', deleted: 6, failed: 0 }],
        details: { keptInTarget: 2 },
      });
    });

    /** A change of three leads, two of which a colleague edited after it was made. */
    async function holdingTwoOfThree() {
      const session = await running('manual', { many: 3 });
      for (const n of [0, 1]) session.target.edit(manyIn.target(n), { Phone: '0999' });
      await session.hears('UPDATE', { Phone: '0100' }, sourceIds(3));
      await vi.advanceTimersByTimeAsync(60_000);
      const decides = async (n: number, resolution: ConflictStrategy): Promise<Row> => {
        const answer = session.decides(`Lead:${manyIn.source(n)}:1`, resolution);
        await vi.advanceTimersByTimeAsync(3_000);
        return answer;
      };
      return { ...session, decides };
    }

    it('says the third written while two wait, then what each decision did', async () => {
      const session = await holdingTwoOfThree();
      const [first, second, third] = sourceIds(3);

      expect(shown(session)).toMatchObject([
        {
          applied: false,
          outcome: 'in-part',
          parts: [
            { outcome: 'applied', recordIds: [third] },
            { outcome: 'held', recordIds: [first, second] },
          ],
        },
      ]);
      expect(await session.metrics()).toMatchObject({ eventsApplied: 1, recordsHeld: 2 });

      expect(await session.decides(0, 'source_wins')).toMatchObject({ success: true });
      expect(await session.decides(1, 'target_wins')).toMatchObject({ success: true });

      expect(shown(session).slice(1)).toMatchObject([
        {
          objectApiName: 'Lead',
          replayId: 1,
          parts: [
            { outcome: 'applied', recordIds: [first, third] },
            { outcome: 'held', recordIds: [second] },
          ],
        },
        {
          outcome: 'in-part',
          parts: [
            { outcome: 'applied', recordIds: [first, third] },
            { outcome: 'kept-target', recordIds: [second] },
          ],
        },
      ]);
      expect(await session.metrics()).toMatchObject({
        eventsApplied: 2,
        recordsKept: 1,
        recordsHeld: 0,
      });
      const { run, entry } = await session.stops();
      expect(run?.overwritten?.flatMap(({ ids }) => ids).sort()).toEqual(
        [0, 2].map(manyIn.target).sort(),
      );
      expect(entry).toMatchObject({
        objects: [{ objectApiName: 'Lead', updated: 2, failed: 0 }],
        details: { keptInTarget: 1 },
      });
    });

    it('says the change written once every decision wrote its record', async () => {
      const session = await holdingTwoOfThree();

      await session.decides(0, 'source_wins');
      await session.decides(1, 'source_wins');

      expect(shown(session).at(-1)).toEqual({
        objectApiName: 'Lead',
        replayId: 1,
        applied: true,
        outcome: 'applied',
      });
      expect(await session.metrics()).toMatchObject({ eventsApplied: 3, recordsHeld: 0 });
    });

    it('goes on saying a record held when its decision could not be written', async () => {
      const session = await holdingTwoOfThree();
      session.target.edit(manyIn.target(0), { Phone: '0888' });

      expect(await session.decides(0, 'source_wins')).toMatchObject({ success: false });

      expect(session.said('realtime:outcomes')).toEqual([]);
      expect(await session.metrics()).toMatchObject({ eventsApplied: 1, recordsHeld: 2 });
    });

    it('says of those held as the session stops that they were not written', async () => {
      const session = await holdingTwoOfThree();
      const [first, second, third] = sourceIds(3);

      const { entry } = await session.stops();

      expect(shown(session).at(-1)).toMatchObject({
        outcome: 'in-part',
        parts: [
          { outcome: 'applied', recordIds: [third] },
          { outcome: 'undecided', recordIds: [first, second] },
        ],
      });
      expect(entry).toMatchObject({
        objects: [{ objectApiName: 'Lead', updated: 1 }],
        details: { heldUndecided: 2 },
      });
    });

    it('says what the org answered for the one it refused, and ends the session as having written the others', async () => {
      const session = await running('target_wins', { many: 3 });
      session.target.answered = (soql) => {
        if (SETTLED_FROM.test(soql)) session.target.rows.delete(manyIn.target(1));
      };

      await session.hears('UPDATE', { Phone: '0100' }, sourceIds(3));

      const [first, second, third] = sourceIds(3);
      expect(shown(session)).toMatchObject([
        {
          applied: false,
          outcome: 'in-part',
          parts: [
            { outcome: 'applied', recordIds: [first, third] },
            {
              outcome: 'failed',
              recordIds: [second],
              error: expect.stringContaining('entity is deleted'),
            },
          ],
        },
      ]);
      expect(await session.metrics()).toMatchObject({ eventsApplied: 2, eventsFailed: 1 });
      const { run, entry } = await session.stops();
      expect(run?.end).toMatchObject({ status: 'partial' });
      expect(entry).toMatchObject({
        outcome: 'partial',
        objects: [{ objectApiName: 'Lead', updated: 2, failed: 1 }],
      });
    });
  });
});
