import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseMessage, SubjectSearchResult } from '@sandforge/shared';

import { DataOpsComplianceHandler } from './DataOpsComplianceHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import type { SaveDialogAdapter } from '../../adapters/fs/SaveDialogAdapter.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { followInFeed, type FollowedOptions } from '../../test/followedOrg.js';

// What the org runs as an erasure writes over the person's records: nothing.
vi.mock('../../modules/forge/TargetAutomationReader.js', () => ({
  TargetAutomationReader: class {
    read(_orgId: string, objects: readonly string[]) {
      return Promise.resolve({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      });
    }
  },
  targetAutomationQueries: () => ({}),
}));

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/**
 * An erasure in place and the field history of the person's records: what
 * the history keeps of the fields it overwrites, said in its review, and its
 * lines deleted once it has written, when asked — as a masking does.
 */

const JANE = 'jane.doe@example.com';
const JANE_ID = '003000000000001AAA';
const OTHER_ID = '003000000000002AAA';

const contactDescribe = {
  name: 'Contact',
  label: 'Contact',
  queryable: true,
  updateable: true,
  deletable: true,
  fields: [
    { name: 'Id', label: 'Contact ID', type: 'id', filterable: true, updateable: false },
    {
      name: 'FirstName',
      label: 'First Name',
      type: 'string',
      filterable: true,
      updateable: true,
      nillable: true,
    },
    {
      name: 'LastName',
      label: 'Last Name',
      type: 'string',
      filterable: true,
      updateable: true,
      nillable: false,
    },
    {
      name: 'Email',
      label: 'Email',
      type: 'email',
      filterable: true,
      updateable: true,
      nillable: true,
    },
  ],
  childRelationships: [
    { childSObject: 'ContactHistory', field: 'ContactId', relationshipName: 'Histories' },
  ],
};

const janeRecord = { Id: JANE_ID, FirstName: 'Jane', LastName: 'Doe', Email: JANE };

interface Line {
  Id: string;
  ContactId: string;
  Field: string;
}

/** Jane's org, whose history tracks Email: an update of it writes a line, as the org did. */
function janeOrg(deletable: boolean) {
  let next = 0;
  const line = (ContactId: string, Field: string): Line => ({
    Id: `017${String(++next).padStart(15, '0')}`,
    ContactId,
    Field,
  });
  const lines: Line[] = [line(JANE_ID, 'created'), line(JANE_ID, 'Email'), line(OTHER_ID, 'Email')];
  const historyOf = (soql: string): Line[] => {
    const names = (/Field IN \(([^)]*)\)/.exec(soql)?.[1] ?? '')
      .split(',')
      .map((n) => n.trim().replace(/'/g, ''));
    const parents = /ContactId IN \(([^)]*)\)/
      .exec(soql)?.[1]
      ?.split(',')
      .map((p) => p.trim().replace(/'/g, ''));
    return lines.filter(
      (l) => names.includes(l.Field) && (parents === undefined || parents.includes(l.ContactId)),
    );
  };
  const update = vi.fn(async (records: Array<Record<string, unknown>>) =>
    records.map((r) => {
      if (r.Email !== undefined && r.Email !== JANE) lines.push(line(String(r.Id), 'Email'));
      return { success: true, id: r.Id };
    }),
  );
  const destroy = vi.fn(async (_type: string, ids: string[]) =>
    ids.map((id) => {
      const at = lines.findIndex((l) => l.Id === id);
      if (at >= 0) lines.splice(at, 1);
      return { id, success: true, errors: [] };
    }),
  );
  const query = vi.fn(async (soql: string) => {
    if (soql.includes('FROM ContactHistory')) {
      const found = historyOf(soql);
      return soql.startsWith('SELECT COUNT()')
        ? { totalSize: found.length, records: [], done: true }
        : { totalSize: found.length, records: found.map((l) => ({ Id: l.Id })), done: true };
    }
    if (soql.startsWith('SELECT COUNT()')) return { totalSize: 1, records: [], done: true };
    return { totalSize: 1, records: [janeRecord], done: true };
  });
  const conn = {
    describe: vi.fn(async (name: string) =>
      name === 'ContactHistory' ? { name, deletable, fields: [] } : contactDescribe,
    ),
    describeGlobal: vi.fn(async () => ({ sobjects: [] })),
    query,
    queryMore: vi.fn(),
    limitInfo: {},
    sobject: vi.fn(() => ({ update, destroy: vi.fn() })),
    destroy,
    tooling: {
      query: vi.fn(async (soql: string) => ({
        done: true,
        records: soql.includes("'Contact'")
          ? ['FirstName', 'LastName', 'Email'].map((f) => ({
              QualifiedApiName: f,
              IsFieldHistoryTracked: f === 'Email',
            }))
          : [],
      })),
      queryMore: vi.fn(),
    },
    soap: { getServerTimestamp: vi.fn(async () => ({ timestamp: new Date().toISOString() })) },
  };
  vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
  /** The FieldDefinition statements sent for an object. */
  const definitionReads = (object: string): number =>
    conn.tooling.query.mock.calls.filter(
      ([soql]) => soql.includes('FROM FieldDefinition') && soql.includes(`'${object}'`),
    ).length;
  return { conn, lines, update, destroy, definitionReads };
}

/** Jane's org, which follows her name in the feed of her record, and a post of a change of it. */
function followedJaneOrg(options: Partial<FollowedOptions> = {}) {
  const org = janeOrg(true);
  const feed = followInFeed(org.conn, {
    ...{ objectApiName: 'Contact', fields: ['FirstName', 'LastName'], recordOf: () => janeRecord },
    ...options,
  });
  const post = feed.post({
    ParentId: JANE_ID,
    changes: [{ FieldName: 'Contact.LastName', OldValue: 'Roe', NewValue: 'Doe' }],
  });
  const written = feed.post({ ParentId: JANE_ID, Type: 'TextPost' });
  return { ...org, feed, post, written };
}

function createDeps(): HandlerDeps {
  const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
  configStore.initialize();
  let id = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() },
    orgManager: { getOrg: vi.fn(() => ({ orgType: 'Sandbox', alias: 'dev' })) },
    orgRegistry: {},
    configStore,
    nextId: () => String(++id),
    infraServices: { productionGuard: new ProductionGuard(), piiDetector: new PIIDetector() },
  } as unknown as HandlerDeps;
}

describe('DataOpsComplianceHandler — field history of an erasure in place', () => {
  let deps: HandlerDeps;
  let handler: DataOpsComplianceHandler;

  beforeEach(() => {
    vi.mocked(getJsforceConnection).mockReset();
    deps = createDeps();
    handler = new DataOpsComplianceHandler(deps, { save: vi.fn() } as unknown as SaveDialogAdapter);
  });

  const answer = <T>(type: string): T =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map((c) => c[0] as BaseMessage & { payload?: unknown })
      .filter((m) => m.type === type)
      .at(-1)?.payload as T;

  async function eraseJane(payload: Record<string, unknown>): Promise<void> {
    await handler.handle(
      inboundRequest({
        id: 'req-search',
        type: 'dataops:dsr:search',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', objects: ['Contact'], email: JANE },
      }),
    );
    const { requestId } = answer<SubjectSearchResult>('dataops:dsr:search:response');
    await handler.handle(
      inboundRequest({
        id: 'req-erase',
        type: 'dataops:dsr:erase',
        timestamp: Date.now(),
        payload: {
          orgId: 'org-1',
          requestId,
          mode: 'anonymize',
          records: [{ objectApiName: 'Contact', ids: [JANE_ID] }],
          ...payload,
        },
      }),
    );
  }

  it('says in its review the fields it overwrites that the history tracks, and the lines holding their values for the person', async () => {
    janeOrg(false);

    await eraseJane({ dryRun: true });

    expect(answer<{ history?: unknown }>('dataops:dsr:erase:response').history).toEqual([
      {
        objectApiName: 'Contact',
        historyObject: 'ContactHistory',
        trackedFields: ['Email'],
        rows: 1,
        deletable: false,
      },
    ]);
  });

  it('reads FieldDefinition once per object for its classification and its history alike', async () => {
    const { definitionReads } = janeOrg(true);

    await eraseJane({ dryRun: true });
    expect(answer<{ history?: unknown[] }>('dataops:dsr:erase:response').history).toHaveLength(1);
    expect(definitionReads('Contact')).toBe(1);

    await eraseJane({ dryRun: false, purgeHistory: true });
    expect(answer<{ historyRun?: unknown }>('dataops:dsr:erase:response').historyRun).toBeDefined();
    expect(definitionReads('Contact')).toBe(2);
  });

  it('refuses an erasure asked to delete the history where the user may not, before anything is written', async () => {
    const { update } = janeOrg(false);

    await eraseJane({ dryRun: false, purgeHistory: true });

    const error = answer<{ code?: string; message: string }>('dataops:error');
    expect(error.code).toBe('HISTORY_NOT_DELETABLE');
    expect(error.message).toContain('Enable Delete from Field History');
    expect(update).not.toHaveBeenCalled();
    expect(new AuditTrailStore(deps.configStore).list().entries[0]).toMatchObject({
      action: 'subject_erase',
      outcome: 'stopped',
      details: { code: 'HISTORY_NOT_DELETABLE' },
    });
  });

  it('deletes the person’s lines of the fields it overwrote once it has written, and says the counts', async () => {
    const { lines } = janeOrg(true);

    await eraseJane({ dryRun: false, purgeHistory: true });

    const reply = answer<{ historyRun?: unknown; outcome?: unknown }>('dataops:dsr:erase:response');
    expect(reply.outcome).toMatchObject({ status: 'success', done: 1 });
    // Jane's line from before and the one the erasure wrote; her created line
    // and the other contact's stay.
    expect(reply.historyRun).toEqual({
      purge: true,
      objects: [
        {
          objectApiName: 'Contact',
          historyObject: 'ContactHistory',
          trackedFields: ['Email'],
          deleted: 2,
          refused: 0,
          left: 0,
        },
      ],
    });
    expect(lines.map((l) => [l.ContactId, l.Field])).toEqual([
      [JANE_ID, 'created'],
      [OTHER_ID, 'Email'],
    ]);
  });

  it('deletes nothing of the history of an erasure not asked to', async () => {
    const { destroy } = janeOrg(true);

    await eraseJane({ dryRun: false });

    expect(
      answer<{ historyRun?: unknown }>('dataops:dsr:erase:response').historyRun,
    ).toBeUndefined();
    expect(destroy).not.toHaveBeenCalled();
  });

  it('says in its review the posts of the person’s feed that hold a value of what it overwrites', async () => {
    followedJaneOrg();

    await eraseJane({ dryRun: true });

    const { history } = answer<{ history: unknown[] }>('dataops:dsr:erase:response');
    expect(history[1]).toEqual({
      ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true },
      ...{ trackedFields: ['LastName'], rows: 1, deletable: true },
    });
    expect(JSON.stringify(history)).not.toContain('Roe');
  });

  it('overwrites the person without a post in the feed, and deletes those of before with the history', async () => {
    const { feed, written } = followedJaneOrg();

    await eraseJane({ dryRun: false, purgeHistory: true });

    expect(feed.soapCalls).toHaveLength(1);
    expect(feed.posts).toEqual([written]);
    const { historyRun } = answer<{ historyRun: { objects: unknown[] } }>(
      'dataops:dsr:erase:response',
    );
    expect(historyRun.objects[1]).toMatchObject({ feed: true, deleted: 1, refused: 0, left: 0 });
  });

  it('counts the posts it leaves when it is not asked to delete them', async () => {
    const { feed, post, written, destroy } = followedJaneOrg();

    await eraseJane({ dryRun: false });

    expect(answer<{ historyRun?: unknown }>('dataops:dsr:erase:response').historyRun).toEqual({
      purge: false,
      objects: [
        {
          ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true },
          ...{ trackedFields: ['LastName'], left: 1 },
        },
      ],
    });
    expect(feed.posts).toEqual([post, written]);
    expect(destroy).not.toHaveBeenCalled();
  });

  it('tells the post its own update made, where the org takes no call that makes none, from that of before', async () => {
    const { feed } = followedJaneOrg({ soap: false });

    await eraseJane({ dryRun: false });

    expect(feed.posts).toHaveLength(3);
    expect(
      answer<{ historyRun: { objects: unknown[] } }>('dataops:dsr:erase:response').historyRun,
    ).toMatchObject({ purge: false, objects: [{ left: 2, made: 1, madeBecause: ['refused'] }] });
  });

  /** Jane's org, one case of which was hers before it was John's: its history says it by Ids and by names. */
  function caseOfJaneOrg(deletable = true) {
    const org = janeOrg(true);
    const JOHN_ID = '003000000000002AAA';
    const change = { CaseId: '500000000000001AAA', Field: 'Contact', CreatedDate: '2026-11-05' };
    const lines = [
      { ...{ Id: '017000000000901AAA', ...change }, OldValue: JANE_ID, NewValue: JOHN_ID },
      { ...{ Id: '017000000000902AAA', ...change }, OldValue: 'Jane Doe', NewValue: 'John Roe' },
    ];
    const { describe: ofContact, query, destroy } = org.conn;
    const describeObject = ofContact.getMockImplementation()!;
    const answer = query.getMockImplementation()!;
    const ownDestroy = destroy.getMockImplementation()!;
    ofContact.mockImplementation(async (name: string) => {
      if (name === 'CaseHistory') return { name, deletable, fields: [] };
      const described = await describeObject(name);
      if (name !== 'Contact') return described;
      const lookup = { childSObject: 'Case', field: 'ContactId', relationshipName: 'Cases' };
      return {
        ...{ ...contactDescribe, deletable: true },
        childRelationships: [...contactDescribe.childRelationships, lookup],
      };
    });
    org.conn.describeGlobal.mockResolvedValue({
      sobjects: ['Contact', 'Case', 'ContactHistory', 'CaseHistory'].map((name) => ({
        ...{ name, label: name },
      })),
    } as never);
    query.mockImplementation(async (soql: string) =>
      soql.includes('FROM CaseHistory')
        ? ({ totalSize: lines.length, records: [...lines], done: true } as never)
        : answer(soql),
    );
    destroy.mockImplementation(async (type: string, ids: string[]) => {
      if (type !== 'CaseHistory') return ownDestroy(type, ids);
      lines.splice(0, lines.length, ...lines.filter(({ Id }) => !ids.includes(Id)));
      return ids.map((id) => ({ id, success: true, errors: [] }));
    });
    const removed = vi.fn(async (ids: string[]) => ids.map((id) => ({ id, success: true })));
    org.conn.sobject.mockReturnValue({ update: org.update, destroy: removed } as never);
    return { ...org, lines, removed };
  }
  const OF_CASES = { objectApiName: 'Case', historyObject: 'CaseHistory', elsewhere: true };

  it.each(['anonymize', 'delete'])(
    'says in the review of an erasure that will %s what other records say of the person, and deletes it once done',
    async (mode) => {
      const { lines } = caseOfJaneOrg();

      await eraseJane({ dryRun: true, mode });
      const { history } = answer<{ history: unknown[] }>('dataops:dsr:erase:response');
      expect(history.at(-1)).toEqual({
        ...{ ...OF_CASES, trackedFields: ['ContactId'], rows: 2, deletable: true },
      });
      expect(JSON.stringify(history)).not.toMatch(/Jane|John/);

      await eraseJane({ dryRun: false, mode, purgeHistory: true });
      const { historyRun } = answer<{ historyRun: { purge: boolean; objects: unknown[] } }>(
        'dataops:dsr:erase:response',
      );
      expect(historyRun.purge).toBe(true);
      expect(historyRun.objects.at(-1)).toEqual({
        ...{ ...OF_CASES, trackedFields: ['ContactId'], deleted: 2, refused: 0, left: 0 },
      });
      expect(lines).toEqual([]);
    },
  );

  it('says at the end of an erasure not asked to delete it what other records still say of the person', async () => {
    const { lines, removed } = caseOfJaneOrg();

    await eraseJane({ dryRun: false, mode: 'delete' });

    expect(removed).toHaveBeenCalledWith([JANE_ID]);
    expect(answer<{ historyRun?: unknown }>('dataops:dsr:erase:response').historyRun).toEqual({
      purge: false,
      objects: [{ ...OF_CASES, trackedFields: ['ContactId'], left: 2 }],
    });
    expect(lines).toHaveLength(2);
  });

  it('erases nothing when it is to delete what other records say and the user may not', async () => {
    const { removed } = caseOfJaneOrg(false);

    await eraseJane({ dryRun: false, mode: 'delete', purgeHistory: true });

    const error = answer<{ code?: string; message: string }>('dataops:error');
    expect(error.code).toBe('HISTORY_NOT_DELETABLE');
    expect(error.message).toContain('what other records say of the person erased (CaseHistory)');
    expect(removed).not.toHaveBeenCalled();
  });
});
