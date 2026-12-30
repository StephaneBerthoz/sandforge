import { describe, it, expect, vi, beforeEach } from 'vitest';

import type { BaseMessage, PipelineStep } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import { DataOpsVerifyHandler } from './DataOpsVerifyHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { registerPipelineSteps } from './pipelineSteps.js';
import { ANONYMIZATION_TEMPLATES } from '../templates/anonymizationTemplates.js';
import { StepExecutor } from '../../modules/automation/StepExecutor.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import type { SafetyTier } from '../../core/precheck/ProductionGuard.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { stoppingPointOf } from '../../test/keptMaskings.js';
import { followInFeed, type FollowedOptions } from '../../test/followedOrg.js';

// What the org runs as a masking writes its records: nothing.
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
 * Field history and a masking run: what the history keeps of the fields a
 * run writes, said before it writes them, and its lines deleted after, when
 * asked. Asked live of a scratch org, a masking of a tracked Email wrote the
 * original address into ContactHistory, and said nothing of it.
 */

const CONTACT_FIELDS = [
  'Id',
  'FirstName',
  'LastName',
  'Email',
  'Phone',
  'MailingStreet',
  'MailingCity',
  'MailingPostalCode',
  'Department',
  'Description',
  'CreatedDate',
];

const contactDescribe = {
  name: 'Contact',
  label: 'Contact',
  createable: true,
  updateable: true,
  deletable: true,
  queryable: true,
  fields: CONTACT_FIELDS.map((name) => ({
    name,
    label: name,
    // A long text area, whose changes the org tracks without their value.
    ...(name === 'Description'
      ? { type: 'textarea', length: 32000, extraTypeInfo: 'plaintextarea' }
      : { type: name === 'Id' ? 'id' : name === 'CreatedDate' ? 'datetime' : 'string' }),
    createable: name !== 'Id' && name !== 'CreatedDate',
    updateable: name !== 'Id' && name !== 'CreatedDate',
    permissionable: name !== 'Id' && name !== 'CreatedDate',
  })),
  recordTypeInfos: [],
  childRelationships: [
    { childSObject: 'ContactHistory', field: 'ContactId', relationshipName: 'Histories' },
  ],
};

/** A contact id, fake but shaped like one. */
function contactId(n: number): string {
  return `003${String(n).padStart(12, '0')}AAA`;
}

/** `count` contacts, the first `scoped` under the last name the filter picks. */
function contactsOf(count: number, scoped: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, i) => ({
    Id: contactId(i + 1),
    FirstName: `First${i + 1}`,
    LastName: i < scoped ? `Scoped${i + 1}` : `Other${i + 1}`,
    Email: `person${i + 1}@example.com`,
    Phone: `+33 1 00 00 ${String(i + 1).padStart(2, '0')}`,
    MailingStreet: `${i + 1} rue Example`,
    MailingCity: 'Example City',
    MailingPostalCode: '75000',
    Department: 'Unmasked',
    // Long before any run.
    CreatedDate: '2026-01-05T09:00:00.000+0000',
    Description: `Met person ${i + 1} at the fair.`,
  }));
}

const WHERE = "LastName LIKE 'Scoped%'";

interface Line {
  Id: string;
  ContactId: string;
  Field: string;
}

/**
 * An org of contacts whose history tracks Email and Phone: each update of
 * either writes a line into ContactHistory, as the org did; a count, a read
 * by `Field IN` and `ContactId IN`, FieldDefinition on Tooling, and a
 * composite delete of lines, each answered on its own.
 */
function orgOf(
  rows: Array<Record<string, unknown>>,
  options: { deletable: boolean; tracked?: string[] },
) {
  const statements: string[] = [];
  const tracked = options.tracked ?? ['Email', 'Phone'];
  let next = 0;
  const lines: Line[] = rows.flatMap((row) => [
    { Id: `017${String(++next).padStart(15, '0')}`, ContactId: String(row.Id), Field: 'created' },
    { Id: `017${String(++next).padStart(15, '0')}`, ContactId: String(row.Id), Field: 'Email' },
  ]);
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
  const kept = (soql: string): Array<Record<string, unknown>> => {
    const like = /\((\w+) LIKE '([^']*)%'\)/.exec(soql) ?? /(\w+) LIKE '([^']*)%'/.exec(soql);
    const after = /\bId > '(\w+)'/.exec(soql)?.[1];
    const inList = /\bId IN \(([^)]*)\)/.exec(soql)?.[1];
    const ids = inList?.split(',').map((id) => id.trim().replace(/'/g, ''));
    const since = /\bCreatedDate >= (\S+)/.exec(soql)?.[1];
    return rows.filter(
      (r) =>
        (since === undefined || Date.parse(String(r.CreatedDate)) >= Date.parse(since)) &&
        (!like || String(r[like[1]]).startsWith(like[2])) &&
        (after === undefined || String(r.Id) > after) &&
        (ids === undefined || ids.includes(String(r.Id))),
    );
  };
  const query = vi.fn(async (soql: string) => {
    statements.push(soql);
    if (soql === 'SELECT Id FROM Organization') {
      return { records: [{ Id: '00D000000000001AAA' }], done: true, totalSize: 1 };
    }
    if (soql.includes('IsDeleted = true')) return { records: [], done: true, totalSize: 0 };
    // No task, case nor email is tied to them.
    if (/ FROM (Task|Event|Case|EmailMessage\w*)\b/.test(soql)) {
      return { records: [], done: true, totalSize: 0 };
    }
    if (soql.includes('FROM ContactHistory')) {
      const found = historyOf(soql);
      return soql.startsWith('SELECT COUNT() ')
        ? { records: [], done: true, totalSize: found.length }
        : { records: found.map((l) => ({ Id: l.Id })), done: true, totalSize: found.length };
    }
    if (soql.startsWith('SELECT COUNT() ')) {
      return { records: [], done: true, totalSize: kept(soql).length };
    }
    const fields = /^SELECT (.+?) FROM /.exec(soql)?.[1].split(', ') ?? [];
    const limit = Number(/\bLIMIT (\d+)/.exec(soql)?.[1] ?? rows.length);
    const records = kept(soql)
      .slice(0, limit)
      .map((r) => Object.fromEntries(fields.map((f) => [f, r[f]])));
    return { records, done: true, totalSize: records.length };
  });
  const update = vi.fn(async (batch: Array<Record<string, unknown>>) =>
    batch.map((sent) => {
      const row = rows.find((r) => r.Id === sent.Id) ?? {};
      for (const field of Object.keys(sent)) {
        if (field !== 'Id' && tracked.includes(field) && row[field] !== sent[field]) {
          lines.push({
            Id: `017${String(++next).padStart(15, '0')}`,
            ContactId: String(sent.Id),
            Field: field,
          });
        }
      }
      Object.assign(row, sent);
      return { success: true, id: sent.Id };
    }),
  );
  const destroy = vi.fn(async (_type: string, ids: string[]) =>
    ids.map((id) => {
      const at = lines.findIndex((l) => l.Id === id);
      if (at >= 0) lines.splice(at, 1);
      return { id, success: true, errors: [] };
    }),
  );
  const toolingQuery = vi.fn(async (soql: string) => {
    statements.push(soql);
    return {
      done: true,
      records: soql.includes("'Contact'")
        ? CONTACT_FIELDS.map((f) => ({
            QualifiedApiName: f,
            IsFieldHistoryTracked: tracked.includes(f),
          }))
        : [],
    };
  });
  const conn = {
    query,
    queryMore: vi.fn(),
    describe: vi.fn(async (name: string) => {
      if (name === 'ContactHistory') return { name, deletable: options.deletable, fields: [] };
      return contactDescribe;
    }),
    sobject: vi.fn(() => ({ update, upsert: vi.fn() })),
    destroy,
    tooling: { query: toolingQuery, queryMore: vi.fn() },
    soap: { undelete: vi.fn(async () => []) },
  };
  vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
  return { conn, statements, lines, update, destroy, toolingQuery };
}

/** The same org, which follows the name of a contact in the feed of its record. */
function followedOrgOf(
  rows: Array<Record<string, unknown>>,
  options: Partial<FollowedOptions> = {},
) {
  const org = orgOf(rows, { deletable: true });
  const feed = followInFeed(org.conn, {
    objectApiName: 'Contact',
    fields: ['FirstName', 'LastName', 'Department'],
    recordOf: (id) => rows.find((row) => row.Id === id),
    ...options,
  });
  return { ...org, feed };
}

/** A post of a name changed before any run: what an org copied from another holds. */
const nameChanged = (id: string, was: string) => ({
  ParentId: id,
  changes: [{ FieldName: 'Contact.LastName', OldValue: was, NewValue: `${was} Lee` }],
});

describe('DataOpsHandler — field history of what a masking writes', () => {
  let deps: HandlerDeps;
  let handler: DataOpsHandler;
  let store: ConfigStore;
  let requestConfirmation: ReturnType<
    typeof vi.fn<(impactSummary: string, orgTier: SafetyTier) => Promise<boolean>>
  >;

  beforeEach(() => {
    vi.clearAllMocks();
    store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    requestConfirmation = vi.fn(async () => false);
    let ids = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn(() => ({ alias: 'ORG', orgType: 'Sandbox' })) },
      orgRegistry: {},
      configStore: store,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      services: { getSandforgeSetting: (_key: string, fallback: unknown) => fallback },
      infraServices: {
        productionGuard: new ProductionGuard({ requestConfirmation }),
        backgroundRegistry: new BackgroundOperationRegistry(),
      },
      nextId: () => String(++ids),
    } as unknown as HandlerDeps;
    handler = new DataOpsHandler(deps);
  });

  async function send(type: string, payload: Record<string, unknown>, id = `req-${type}`) {
    await handler.handle(
      inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage),
    );
  }

  function last(type: string): (BaseMessage & { payload: Record<string, unknown> }) | undefined {
    return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0] as BaseMessage & { payload: Record<string, unknown> })
      .filter((m) => m.type === type)
      .at(-1);
  }

  const scope = {
    orgId: 'org-1',
    templateId: 'tpl-gdpr-standard',
    objects: ['Contact'],
    where: WHERE,
  };

  /** The maskings that wait, as a run of other records says them beside its own end. */
  async function besideAnother(): Promise<Array<Record<string, unknown>>> {
    const others = { ...scope, where: "LastName LIKE 'Other%'" };
    await send('dataops:anonymize', others, `run-beside-${String(Math.random())}`);
    const said = last('dataops:anonymize:response')?.payload.waiting;
    return (said ?? []) as Array<Record<string, unknown>>;
  }

  it('says before a run the fields it writes that the history tracks, the lines holding their values for its records, and whether they can be deleted', async () => {
    orgOf(contactsOf(5, 3), { deletable: false });

    await send('dataops:anonymize:coverage', scope);

    expect(last('dataops:anonymize:coverage:response')?.payload.history).toEqual([
      {
        objectApiName: 'Contact',
        historyObject: 'ContactHistory',
        trackedFields: ['Email', 'Phone'],
        // One Email line per contact the filter selects; the created lines hold no value.
        rows: 3,
        deletable: false,
      },
    ]);
  });

  it('says nothing of history for an object whose history tracks none of the fields written', async () => {
    orgOf(contactsOf(5, 3), { deletable: true, tracked: ['Department'] });

    await send('dataops:anonymize:coverage', scope);

    expect(last('dataops:anonymize:coverage:response')?.payload.history).toBeUndefined();
  });

  it('refuses a run asked to delete the history where the user may not, before the guard and before any write, with the two gestures', async () => {
    const { update } = orgOf(contactsOf(5, 3), { deletable: false });

    await send('dataops:anonymize', { ...scope, purgeHistory: true }, 'run-1');

    const error = last('dataops:error');
    expect(error?.payload.code).toBe('HISTORY_NOT_DELETABLE');
    expect(String(error?.payload.message)).toContain('Enable Delete from Field History');
    expect(String(error?.payload.message)).toContain('Delete From Field History');
    expect(update).not.toHaveBeenCalled();
    expect(requestConfirmation).not.toHaveBeenCalled();
    expect(new AuditTrailStore(store).list().entries[0]).toMatchObject({
      outcome: 'stopped',
      details: { code: 'HISTORY_NOT_DELETABLE' },
    });
  });

  it('deletes the lines of the masked fields of the masked records only, keeps the created lines, and says the counts', async () => {
    const rows = contactsOf(5, 3);
    const { lines, destroy } = orgOf(rows, { deletable: true });

    await send('dataops:anonymize', { ...scope, purgeHistory: true }, 'run-2');

    const answer = last('dataops:anonymize:response');
    expect(answer?.payload.recordsProcessed).toBe(3);
    // The three masked contacts: their Email line from before, and the Email
    // and Phone lines the run wrote, all deleted.
    expect(answer?.payload.history).toEqual({
      purge: true,
      objects: [
        {
          objectApiName: 'Contact',
          historyObject: 'ContactHistory',
          trackedFields: ['Email', 'Phone'],
          deleted: 9,
          refused: 0,
          left: 0,
        },
      ],
    });
    expect(String(answer?.payload.message)).toContain('Field history: 9 line(s) deleted');
    const masked = new Set(rows.slice(0, 3).map((r) => String(r.Id)));
    expect(lines.filter((l) => masked.has(l.ContactId)).map((l) => l.Field)).toEqual([
      'created',
      'created',
      'created',
    ]);
    // The two contacts the filter leaves keep their lines.
    expect(lines.filter((l) => !masked.has(l.ContactId) && l.Field === 'Email')).toHaveLength(2);
    expect(destroy.mock.calls.every(([, ids]) => (ids as string[]).length <= 200)).toBe(true);
    expect(new AuditTrailStore(store).list().entries[0]).toMatchObject({
      details: { historyDeleted: 9, historyRefused: 0, historyLeft: 0 },
    });
    expect(vi.mocked(deps.log).mock.calls.map(([line]) => line)).toContainEqual(
      expect.stringContaining('Field history: 9 line(s) deleted'),
    );
  });

  it('says a long text tracked without its value, counts none of its lines, and refuses no run for it', async () => {
    // As Case tracks Description: the org writes its line with no old value nor new.
    const { update, lines } = orgOf(contactsOf(5, 3), {
      deletable: false,
      tracked: ['Description'],
    });
    await send('dataops:anonymization-template:save', {
      name: 'Notes',
      rules: [
        { fieldPattern: 'Contact.Phone', ruleType: 'mask' },
        { fieldPattern: 'Contact.Description', ruleType: 'nullify' },
      ],
    });
    const templateId = String(
      (last('dataops:anonymization-template:save:response')?.payload.template as { id: string }).id,
    );

    await send('dataops:anonymize:coverage', { ...scope, templateId });
    expect(last('dataops:anonymize:coverage:response')?.payload.history).toEqual([
      {
        objectApiName: 'Contact',
        historyObject: 'ContactHistory',
        trackedFields: [],
        withoutValue: ['Description'],
        // The Email lines of the fixture are of a field this template does not write.
        rows: 0,
        deletable: false,
      },
    ]);

    // Nothing the user may not delete holds a value: the run is not refused.
    await send('dataops:anonymize', { ...scope, templateId, purgeHistory: true }, 'run-long');
    expect(last('dataops:error')).toBeUndefined();
    expect(update).toHaveBeenCalled();
    expect(lines.filter((l) => l.Field === 'Description')).toHaveLength(3);
  });

  it('reads no history and deletes nothing for a run not asked to', async () => {
    const { destroy, toolingQuery } = orgOf(contactsOf(5, 3), { deletable: true });

    await send('dataops:anonymize', scope, 'run-3');

    expect(last('dataops:anonymize:response')?.payload.recordsProcessed).toBe(3);
    expect(last('dataops:anonymize:response')?.payload.history).toBeUndefined();
    expect(destroy).not.toHaveBeenCalled();
    expect(toolingQuery).not.toHaveBeenCalled();
  });

  it('names as it ends the object it masked whose feed the org does not follow now', async () => {
    const { conn } = orgOf(contactsOf(5, 3), { deletable: true });
    vi.mocked(conn.describe).mockResolvedValue({ ...contactDescribe, feedEnabled: false } as never);

    await send('dataops:anonymize', scope, 'run-3');

    expect(last('dataops:anonymize:response')?.payload.feedsNotFollowed).toEqual(['Contact']);
  });

  it('keeps for a resume the masked records whose history a cancel came before, and the resume deletes it', async () => {
    const rows = contactsOf(5, 3);
    const { lines, update } = orgOf(rows, { deletable: true });
    const registry = deps.infraServices!.backgroundRegistry as BackgroundOperationRegistry;
    // The run is cancelled once its first update is in, before its history is deleted.
    const original = update.getMockImplementation()!;
    update.mockImplementationOnce(async (batch) => {
      const answer = await original(batch);
      registry.abort('run-4');
      return answer;
    });

    await send('dataops:anonymize', { ...scope, purgeHistory: true }, 'run-4');

    // Every record was masked before the cancel came: the run is said
    // stopped, with the history it did not reach.
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({
      ...{ cancelled: true, status: 'partial', recordsProcessed: 3, recordsNotMasked: 0 },
      message: expect.stringContaining('Anonymization cancelled: 3 masked before the cancel'),
      history: { purge: true, objects: [{ deleted: 0, notReached: 3 }] },
    });
    expect(last('operation:completed')?.payload).toMatchObject({ result: { aborted: true } });
    expect(new AuditTrailStore(store).list().entries[0]).toMatchObject({ outcome: 'cancelled' });
    const checkpoint = stoppingPointOf<{ id: string; history?: unknown }>(
      store,
      'org-1',
      'tpl-gdpr-standard',
    );
    expect(checkpoint?.id).toBe('run-4');
    expect(checkpoint?.history).toEqual({
      purge: true,
      pending: [{ objectApiName: 'Contact', ids: rows.slice(0, 3).map((r) => String(r.Id)) }],
    });
    const masked = new Set(rows.slice(0, 3).map((r) => String(r.Id)));
    expect(lines.filter((l) => masked.has(l.ContactId) && l.Field !== 'created')).not.toHaveLength(
      0,
    );

    // Said beside another masking, it stopped before its end.
    expect(await besideAnother()).toMatchObject([{ id: 'run-4', historyOf: 3 }]);
    expect((await besideAnother())[0]).not.toHaveProperty('wentToEnd');

    // The resume is not asked to delete the history: the run it resumes was.
    await send('dataops:anonymize', { ...scope, resumeFrom: 'run-4' }, 'run-5');

    expect(lines.filter((l) => masked.has(l.ContactId) && l.Field !== 'created')).toEqual([]);
    expect(last('dataops:anonymize:response')?.payload.history).toEqual({
      purge: true,
      objects: [expect.objectContaining({ deleted: 9, left: 0 })],
    });
    // Nothing is left for another resume.
    expect(stoppingPointOf(store, 'org-1', 'tpl-gdpr-standard')).toBeUndefined();
  });

  it('says stopped a resume cancelled as it deletes the history it was left, and that it changed the org', async () => {
    const { lines, update, destroy } = orgOf(contactsOf(100, 100), { deletable: true });
    const registry = deps.infraServices!.backgroundRegistry as BackgroundOperationRegistry;
    const masks = update.getMockImplementation()!;
    update.mockImplementationOnce(async (batch) => {
      registry.abort('run-4');
      return masks(batch);
    });
    await send('dataops:anonymize', { ...scope, purgeHistory: true }, 'run-4');
    const left = lines.length;
    // Three lines a contact: two calls delete them, and the cancel comes between.
    const deletes = destroy.getMockImplementation()!;
    destroy.mockImplementationOnce(async (type, ids) => {
      registry.abort('run-5');
      return deletes(type, ids);
    });

    await send('dataops:anonymize', { ...scope, resumeFrom: 'run-4' }, 'run-5');

    expect(lines).toHaveLength(left - 200);
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({
      ...{ cancelled: true, status: 'partial', recordsNotMasked: 0 },
      message: expect.stringContaining('Anonymization cancelled: it had no record left to mask.'),
      history: { objects: [{ deleted: 200, notReached: 100 }] },
    });
    expect(new AuditTrailStore(store).list().entries[0]).toMatchObject({ outcome: 'cancelled' });
    expect((await besideAnother())[0]).not.toHaveProperty('wentToEnd');
  });

  it('says stopped one the org’s day of requests stopped as it deletes the history, and ended one the org would not read it for', async () => {
    const { conn, update } = orgOf(contactsOf(5, 3), { deletable: true });
    const masks = update.getMockImplementation()!;
    update.mockImplementationOnce(async (batch) => {
      Object.assign(conn, { limitInfo: { apiUsage: { used: 96, limit: 100 } } });
      return masks(batch);
    });
    await send('dataops:anonymize', { ...scope, purgeHistory: true }, 'run-4');

    const stopped = last('dataops:anonymize:response')?.payload;
    expect(stopped).toMatchObject({
      stoppedAtApiLimit: true,
      history: { objects: [{ notReached: 3 }] },
    });
    expect(stopped).not.toHaveProperty('cancelled');
    Object.assign(conn, { limitInfo: undefined });
    expect((await besideAnother())[0]).not.toHaveProperty('wentToEnd');

    // The org will not read the lines, now or at the last try: no stop came.
    const answers = conn.query.getMockImplementation()!;
    conn.query.mockImplementation(async (soql) => {
      if (soql.startsWith('SELECT Id FROM ContactHistory')) throw new Error('QUERY_TIMEOUT');
      return answers(soql);
    });
    await send('dataops:anonymize', { ...scope, resumeFrom: 'run-4' }, 'run-5');

    const ended = last('dataops:anonymize:response')?.payload;
    expect(ended).toMatchObject({ history: { objects: [{ deleted: 0, notRead: 3 }] } });
    expect(ended).not.toHaveProperty('cancelled');
    expect(ended).not.toHaveProperty('stoppedAtApiLimit');
    expect(await besideAnother()).toMatchObject([{ historyOf: 3, wentToEnd: true }]);
  });

  it('says stopped one cancelled before it counted the posts of all it masked, with nothing left to resume', async () => {
    const rows = contactsOf(250, 250);
    const { conn, feed } = followedOrgOf(rows);
    feed.post(nameChanged(String(rows[0].Id), 'Scoped1'));
    const registry = deps.infraServices!.backgroundRegistry as BackgroundOperationRegistry;
    const answers = conn.query;
    // Cancelled as the posts of the first two hundred are counted.
    conn.query = vi.fn(async (soql: string) => {
      if (/FROM (FeedItem|ContactFeed)/.test(soql)) registry.abort('run-1');
      return answers(soql);
    });

    await send('dataops:anonymize', scope, 'run-1');

    expect(last('dataops:anonymize:response')?.payload).toMatchObject({
      ...{ cancelled: true, status: 'success', recordsProcessed: 250, recordsNotMasked: 0 },
      history: { purge: false, objects: [{ left: 1, atLeast: true, notRead: 50, stopped: true }] },
    });
    expect(new AuditTrailStore(store).list().entries[0]).toMatchObject({ outcome: 'success' });
    expect(stoppingPointOf(store, 'org-1', 'tpl-gdpr-standard')).toBeUndefined();
  });

  it('gives up a masking asked to delete the history once a run of every record deleted it too, not one that kept it', async () => {
    const rows = contactsOf(5, 3);
    const { lines, update } = orgOf(rows, { deletable: true });
    // The org refuses the third contact; the history of the two masked is deleted.
    const original = update.getMockImplementation()!;
    update.mockImplementationOnce(async (batch) => [
      ...(await original(batch.slice(0, 2))),
      { success: false, errors: [{ message: 'refused' }] } as never,
    ]);
    await send('dataops:anonymize', { ...scope, purgeHistory: true }, 'run-1');
    expect(stoppingPointOf(store, 'org-1', 'tpl-gdpr-standard')).toMatchObject({
      id: 'run-1',
      history: { purge: true, pending: [] },
    });
    const held = (): Line[] =>
      lines.filter((l) => l.ContactId === String(rows[2].Id) && l.Field !== 'created');
    const all = { ...scope, where: undefined };

    await send('dataops:anonymize', all, 'run-2');

    const kept = last('dataops:anonymize:response')?.payload;
    expect(kept).toMatchObject({ status: 'success', waiting: [{ id: 'run-1' }] });
    expect(kept).not.toHaveProperty('covered');
    expect(held()).not.toHaveLength(0);

    await send('dataops:anonymize', { ...all, purgeHistory: true }, 'run-3');

    const purged = last('dataops:anonymize:response')?.payload;
    expect(purged).toMatchObject({ status: 'success', covered: [{ id: 'run-1' }] });
    expect(purged).not.toHaveProperty('waiting');
    expect(held()).toHaveLength(0);
    expect(stoppingPointOf(store, 'org-1', 'tpl-gdpr-standard')).toBeUndefined();
  });

  describe("a pipeline's Anonymize step", () => {
    const request = {
      orgId: 'org-1',
      templateId: 'tpl-gdpr-standard',
      object: 'Contact',
      where: WHERE,
      pipeline: { name: 'Nightly refresh' },
      answer: { approved: false },
    };

    it("says in its dry run what field history keeps of what it would write, as the page's coverage says it", async () => {
      const { update } = orgOf(contactsOf(5, 3), { deletable: true });

      const preview = await handler.previewMaskingForPipeline(request);

      expect(preview.history).toEqual([
        {
          objectApiName: 'Contact',
          historyObject: 'ContactHistory',
          trackedFields: ['Email', 'Phone'],
          rows: 3,
          deletable: true,
        },
      ]);
      expect(update).not.toHaveBeenCalled();
    });

    it('is refused in its dry run and in its run, nothing written, when the history it would delete cannot be', async () => {
      const { update } = orgOf(contactsOf(5, 3), { deletable: false });

      await expect(
        handler.previewMaskingForPipeline({ ...request, purgeHistory: true }),
      ).rejects.toMatchObject({ code: 'HISTORY_NOT_DELETABLE' });
      await expect(
        handler.anonymizeForPipeline({ ...request, purgeHistory: true }),
      ).rejects.toMatchObject({ code: 'HISTORY_NOT_DELETABLE' });
      expect(update).not.toHaveBeenCalled();
      // Without the purge, its dry run is not refused for it, and says it.
      await expect(handler.previewMaskingForPipeline(request)).resolves.toMatchObject({
        history: [expect.objectContaining({ deletable: false })],
      });
    });

    it('masks, deletes the history of what it masked, and verifies it clean, the verdict in its result', async () => {
      const rows = contactsOf(5, 3);
      const { lines } = orgOf(rows, { deletable: true });
      const verifier = new DataOpsVerifyHandler(deps);
      const executor = new StepExecutor();
      registerPipelineSteps(executor, {
        orgName: () => 'ORG',
        newId: () => 'id-1',
        backup: vi.fn(),
        compare: vi.fn(),
        readOrgHealth: vi.fn(),
        orgTier: () => 'development',
        maskingTemplates: () =>
          ANONYMIZATION_TEMPLATES.map((template) => ({ ...template, builtIn: true })),
        anonymize: (asked, signal) => handler.anonymizeForPipeline(asked, signal),
        verifyMasking: (asked, signal) => verifier.verify(asked, signal),
      });
      const step: PipelineStep = {
        id: 's-mask',
        name: 'Mask',
        type: 'anonymize',
        config: {
          orgId: 'org-1',
          templateId: 'tpl-gdpr-standard',
          object: 'Contact',
          where: WHERE,
          purgeHistory: true,
          verify: true,
        },
        continueOnError: false,
      };
      const context = {
        variables: {},
        previousResults: [],
        pipelineId: 'p-1',
        pipelineName: 'Nightly refresh',
        runId: 'run-1',
      };

      expect(executor.check(step, { steps: [step], index: 0, declared: new Set() })).toBe(
        undefined,
      );
      const result = await executor.execute(step, context);

      expect(result.status).toBe('completed');
      expect(result.summary).toContain('Field history: 9 line(s) deleted for good');
      expect(result.summary).toMatch(
        /Verified against the snapshot \S+: no value left, 3 of 3 records read again, and no line of field history holds one\.$/,
      );
      expect(result.output).toMatchObject({
        history: { purge: true, objects: [expect.objectContaining({ deleted: 9, left: 0 })] },
        verification: { verdict: 'clean', totals: { verified: 3, historyLeft: 0 } },
      });
      const masked = new Set(rows.slice(0, 3).map((r) => String(r.Id)));
      expect(lines.filter((l) => masked.has(l.ContactId) && l.Field !== 'created')).toEqual([]);
      // No value read from the org, and no record Id, in what the run keeps of the step.
      const kept = JSON.stringify(result);
      for (const row of rows.slice(0, 3)) {
        expect(kept).not.toContain(String(row.Email));
        expect(kept).not.toContain(String(row.Id));
      }
    });
  });

  it('leaves no post of the names it masks in the feed, where the org follows them', async () => {
    const rows = contactsOf(5, 3);
    const { feed, update } = followedOrgOf(rows);

    await send('dataops:anonymize', scope, 'run-feed');

    expect(last('dataops:anonymize:response')?.payload.recordsProcessed).toBe(3);
    // As many calls as through REST, and the values of the org are masked.
    expect(feed.soapCalls).toHaveLength(1);
    expect(update).toHaveBeenCalledTimes(1);
    expect(rows.slice(0, 3).some((r) => /^(?:Scoped|First)\d/.test(String(r.LastName)))).toBe(
      false,
    );
    expect(feed.posts).toEqual([]);
    expect(last('dataops:anonymize:response')?.payload.history).toBeUndefined();
  });

  /** An org that follows a contact's name, one of whose descriptions names it, and a template that redacts it. */
  async function redacting(text = 'Description', options: Partial<FollowedOptions> = {}) {
    const rows = contactsOf(5, 3);
    rows[0][text] = 'Write to person1@example.com first.';
    const org = followedOrgOf(rows, options);
    Object.assign(org.conn.soap, {
      getServerTimestamp: async () => ({ timestamp: new Date().toISOString() }),
    });
    await send(
      'dataops:anonymization-template:save',
      {
        name: 'mine',
        rules: [
          { fieldPattern: `Contact.${text}`, ruleType: 'redact', config: {} },
          { fieldPattern: 'Contact.LastName', ruleType: 'fake', config: {} },
        ],
      },
      'save',
    );
    const saved = last('dataops:anonymization-template:save:response')?.payload.template;
    return { ...org, rows, templateId: (saved as { id: string }).id };
  }

  it.each([
    [
      'refused',
      {
        invalid: (row: Record<string, unknown>) =>
          'LastName' in row && row.Id === contactId(1) ? 'A name of ours' : undefined,
      },
      'dataops:anonymize:response',
      { failed: 1, notMasked: 1 },
    ],
    ['left without an answer', { soapSays: () => 'unread' }, 'dataops:error', { notMasked: 3 }],
  ])('says the text it wrote of a record whose other values were %s', async (_, org, type, of) => {
    const { rows, templateId } = await redacting('Description', org);

    await send('dataops:anonymize', { ...scope, templateId }, 'run-half');

    expect(rows[0].Description).not.toContain('person1@example.com');
    expect(rows[0].LastName).toBe('Scoped1');
    const { message, objects, wroteNothing } = last(type)?.payload ?? {};
    expect(objects).toMatchObject([{ ...of, textsAlone: { records: 1, ids: [contactId(1)] } }]);
    expect(message).toContain(
      'still hold their original values' + (type === 'dataops:error' ? ' (Contact 3)' : ''),
    );
    expect(message).toContain(', but for the texts of 1 of them, redacted already.');
    expect(wroteNothing).toBeUndefined();
  });

  it('makes none either of a record a text of which it redacts, whose update is held to the read of the text', async () => {
    const { rows, feed, update, templateId } = await redacting();

    await send('dataops:anonymize', { ...scope, templateId }, 'run-text');

    expect(last('dataops:anonymize:response')?.payload.recordsProcessed).toBe(3);
    expect(rows[0].Description).not.toContain('person1@example.com');
    expect(String(rows[0].LastName)).not.toContain('Scoped');
    expect(feed.posts).toEqual([]);
    expect(last('dataops:anonymize:response')?.payload.namesElsewhere).toEqual(['Contact']);
    // The text alone goes in the update held to its read, which only REST can hold.
    const [[held, options]] = update.mock.calls as unknown as [
      [Array<Record<string, unknown>>, { headers: Record<string, string> }],
    ];
    expect(held).toEqual([{ Id: contactId(1), Description: rows[0].Description }]);
    expect(options.headers).toHaveProperty('If-Unmodified-Since');
  });

  it('says before a run the posts that already hold a value of what it writes, and of whose comments', async () => {
    const { feed } = followedOrgOf(contactsOf(5, 3));
    feed.post(nameChanged(contactId(1), 'Real'));
    feed.post({ ...nameChanged(contactId(2), 'Real'), CommentCount: 3 });
    feed.post({ ParentId: contactId(2), Type: 'TextPost' });
    feed.post(nameChanged(contactId(5), 'Real'));

    await send('dataops:anonymize:coverage', scope);

    const said = last('dataops:anonymize:coverage:response')?.payload.history as unknown[];
    expect(said[1]).toEqual({
      ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true },
      ...{ trackedFields: ['LastName'], rows: 2, commented: 1, deletable: true },
    });
    expect(JSON.stringify(said)).not.toContain('Real');
  });

  it('counts as it ends the posts of before it that a run not asked to delete them leaves', async () => {
    const { feed, destroy } = followedOrgOf(contactsOf(5, 3));
    feed.post(nameChanged(contactId(1), 'Real'));
    feed.post(nameChanged(contactId(5), 'Real'));

    await send('dataops:anonymize', scope, 'run-left');

    const answer = last('dataops:anonymize:response')?.payload;
    expect(answer?.history).toEqual({
      purge: false,
      objects: [
        {
          ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true },
          ...{ trackedFields: ['LastName'], left: 1 },
        },
      ],
    });
    expect(String(answer?.message)).toContain(
      'Feed: 1 post(s) of the masked records still hold a value of a masked field',
    );
    expect(destroy).not.toHaveBeenCalled();
    expect(feed.posts).toHaveLength(2);
    expect(new AuditTrailStore(store).list().entries[0]).toMatchObject({
      details: { postsLeft: 1 },
    });
  });

  it.each([
    ['counts, when not asked to delete them,', {}, { left: 2 }],
    ['leaves to the resume, when asked to,', { purgeHistory: true }, { deleted: 1, left: 0 }],
  ])(
    '%s the posts of a record that may be masked, someone having changed it',
    async (_, asked, of) => {
      const { conn, feed, update } = followedOrgOf(contactsOf(5, 3), { soap: false });
      const { sobject } = conn as { sobject: (name: string) => Record<string, unknown> };
      // The connection says so of a record its second look found changed.
      Object.assign(conn, {
        sobject: (name: string) => ({
          ...sobject(name),
          update: async (rows: Array<Record<string, unknown>>) =>
            (await update(rows)).map((row) =>
              row.id === contactId(2)
                ? {
                    ...row,
                    success: false,
                    errors: [{ statusCode: 'MAY_BE_WRITTEN_THEN_CHANGED' }],
                  }
                : row,
            ),
        }),
      });
      feed.post(nameChanged(contactId(1), 'Real'));
      feed.post(nameChanged(contactId(2), 'Real'));

      await send('dataops:anonymize', { ...scope, ...asked }, 'run-may-be');

      const { mayBeMasked } = (last('dataops:anonymize:response')?.payload.objects as never[])[0];
      expect(mayBeMasked).toBe(1);
      expect(feedLeft().entry).toMatchObject(of);
    },
  );

  /** What the end of the last run says of the feed it left: its entry, and its sentence. */
  const feedLeft = (): { entry: unknown; said: string } => {
    const answer = last('dataops:anonymize:response')?.payload;
    const { objects } = answer?.history as { objects: Array<{ feed?: true }> };
    return { entry: objects.find((o) => o.feed), said: String(answer?.message) };
  };

  it('says as its own the posts its updates made where the org takes no call that makes none, and what deletes them', async () => {
    const { feed } = followedOrgOf(contactsOf(5, 3), { soap: false });

    await send('dataops:anonymize', scope, 'run-made');

    expect(feed.posts).toHaveLength(3);
    const { entry, said } = feedLeft();
    expect(entry).toMatchObject({ left: 3, made: 3, madeBecause: ['refused'] });
    expect(said).toContain(
      'Feed: 3 post(s) of the masked records still hold a value of a masked field (ContactFeed ' +
        '3): this run made them, because the SOAP API of the org, which alone takes an update ' +
        'that makes no post, refused its calls. A run asked to delete the field history deletes ' +
        'them.',
    );
    expect(said).not.toContain('did not make');
    expect(new AuditTrailStore(store).list().entries[0]).toMatchObject({
      details: { postsLeft: 3, postsMade: 3 },
    });
  });

  it('tells the post a redacted text of 255 characters or fewer made from those of before the run', async () => {
    const { feed, templateId } = await redacting('Department');
    feed.post(nameChanged(contactId(1), 'Real'));
    feed.post(nameChanged(contactId(2), 'Real'));

    await send('dataops:anonymize', { ...scope, templateId }, 'run-short');

    expect(feed.posts).toHaveLength(3);
    const { entry, said } = feedLeft();
    expect(entry).toMatchObject({ left: 3, made: 1, madeBecause: ['held'] });
    expect(said).toContain(
      '(ContactFeed 3): this run made 1 of them, because it redacts a text only where nobody ' +
        'changed the record since it read it, which an update that makes no post cannot ask; ' +
        'the others say changes it did not make. A run asked to delete the field history ' +
        'deletes them all.',
    );
  });

  it('deletes the posts with the history, those of before the run too, and none a person wrote or commented on', async () => {
    const { feed } = followedOrgOf(contactsOf(5, 3));
    feed.post(nameChanged(contactId(1), 'Real'));
    const commented = feed.post({ ...nameChanged(contactId(2), 'Real'), CommentCount: 1 });
    const written = feed.post({ ParentId: contactId(2), Type: 'TextPost' });
    const beside = feed.post(nameChanged(contactId(5), 'Real'));
    const notMasked = feed.post({
      ParentId: contactId(1),
      changes: [{ FieldName: 'Contact.Department', OldValue: 'a', NewValue: 'b' }],
    });

    await send('dataops:anonymize', { ...scope, purgeHistory: true }, 'run-posts');

    expect(feed.posts).toEqual([commented, written, beside, notMasked]);
    const answer = last('dataops:anonymize:response')?.payload;
    const { objects } = answer?.history as { objects: unknown[] };
    expect(objects[1]).toMatchObject({ feed: true, deleted: 1, refused: 0, left: 1, commented: 1 });
    expect(String(answer?.message)).toContain('Feed: 1 post(s) deleted for good (ContactFeed 1)');

    await send(
      'dataops:anonymize',
      { ...scope, where: undefined, purgeHistory: true, purgeCommentedPosts: true },
      'run-comments',
    );
    expect(feed.posts).toEqual([written, notMasked]);
  });

  it('deletes the posts its own updates made, where the org takes no call that asks for none', async () => {
    const rows = contactsOf(5, 3);
    const { feed } = followedOrgOf(rows, { soap: false });

    await send('dataops:anonymize', { ...scope, purgeHistory: true }, 'run-rest');

    expect(last('dataops:anonymize:response')?.payload.recordsProcessed).toBe(3);
    expect(feed.soapCalls).toHaveLength(1);
    const { objects } = last('dataops:anonymize:response')?.payload.history as {
      objects: unknown[];
    };
    expect(objects[1]).toMatchObject({ feed: true, deleted: 3, left: 0 });
    expect(feed.posts).toEqual([]);
  });

  it('says the posts the org refuses to delete, and what it takes', async () => {
    const { feed } = followedOrgOf(contactsOf(5, 3), { refuses: () => true });
    feed.post(nameChanged(contactId(1), 'Real'));

    await send('dataops:anonymize', { ...scope, purgeHistory: true }, 'run-refused');

    const answer = last('dataops:anonymize:response')?.payload;
    expect(answer?.status).toBe('success');
    expect(String(answer?.message)).toContain('1 refused by the org, 1 left');
    expect(String(answer?.message)).toContain('"Moderate Chatter"');
  });

  describe('asked to delete the history by a user who may not delete a post', () => {
    const asked = { ...scope, purgeHistory: true };
    const step = {
      ...{ orgId: 'org-1', templateId: 'tpl-gdpr-standard', object: 'Contact', where: WHERE },
      ...{ purgeHistory: true, pipeline: { name: 'Nightly' }, answer: { approved: false } },
    };

    it('masks where the feed holds no post of what it writes, as its dry run says', async () => {
      const { feed, update } = followedOrgOf(contactsOf(5, 3), { deletable: false });
      // Of a contact the run does not mask.
      feed.post(nameChanged(contactId(5), 'Real'));

      await expect(handler.previewMaskingForPipeline(step)).resolves.toMatchObject({
        history: [{ deletable: true }, { feed: true, rows: 0, deletable: false }],
      });
      await send('dataops:anonymize', asked, 'run-empty');

      expect(last('dataops:error')).toBeUndefined();
      expect(update).toHaveBeenCalled();
      const answer = last('dataops:anonymize:response')?.payload;
      expect(answer).toMatchObject({ status: 'success', recordsProcessed: 3 });
      expect(answer?.history).toMatchObject({ purge: true, objects: [{ left: 0 }] });
    });

    it('is refused where the feed holds one, in its dry run and in its run, nothing written', async () => {
      const { feed, update } = followedOrgOf(contactsOf(5, 3), { deletable: false });
      feed.post(nameChanged(contactId(1), 'Real'));

      await expect(handler.previewMaskingForPipeline(step)).rejects.toMatchObject({
        code: 'HISTORY_NOT_DELETABLE',
      });
      await send('dataops:anonymize', asked, 'run-held');

      const { code, message } = last('dataops:error')?.payload ?? {};
      expect(code).toBe('HISTORY_NOT_DELETABLE');
      expect(message).toContain('the posts of its feed (ContactFeed)');
      expect(update).not.toHaveBeenCalled();
    });

    it('says the posts its updates made all the same, and who may delete them', async () => {
      const { feed } = followedOrgOf(contactsOf(5, 3), { deletable: false, soap: false });

      await send('dataops:anonymize', asked, 'run-own');

      expect(feed.posts).toHaveLength(3);
      const { entry, said } = feedLeft();
      expect(entry).toMatchObject({ left: 3, made: 3, notDeletable: true });
      expect(entry).not.toHaveProperty('deleted');
      expect(said).toContain('refused its calls. This user may not delete them. The posts of a');
      expect(said).not.toContain('A run asked to delete the field history deletes');
    });
  });

  it('ends partial, and keeps for a resume, where the org would not read the posts it was asked to delete', async () => {
    let answers = false;
    const { feed } = followedOrgOf(contactsOf(5, 3), {
      readRefused: () => (answers ? undefined : 'QUERY_TIMEOUT: Your query request was running'),
    });
    feed.post(nameChanged(contactId(1), 'Real'));

    await send('dataops:anonymize', { ...scope, purgeHistory: true }, 'run-unread');

    const answer = last('dataops:anonymize:response')?.payload;
    expect(answer).toMatchObject({ status: 'partial', recordsProcessed: 3, recordsNotMasked: 0 });
    const { entry, said } = feedLeft();
    expect(entry).toMatchObject({ notRead: 3, unread: expect.stringContaining('QUERY_TIMEOUT') });
    expect(entry).not.toHaveProperty('left');
    expect(said).toContain(
      'Whether the feed of 3 masked record(s) still holds a value of a masked field is not ' +
        'known. The org said: QUERY_TIMEOUT: Your query request was running',
    );
    expect(said).toContain('Resume deletes what it left of the history and the feed');
    expect(stoppingPointOf(store, 'org-1', 'tpl-gdpr-standard')).toMatchObject({
      left: 0,
      history: { pending: [{ objectApiName: 'Contact', ids: [1, 2, 3].map(contactId) }] },
    });
    expect(new AuditTrailStore(store).list().entries[0]).toMatchObject({
      ...{ outcome: 'partial', details: { postsNotRead: 3 } },
    });
    // What its resume does, as the page and a dry run of it say it.
    await send('dataops:anonymize:coverage', scope);
    expect(last('dataops:anonymize:coverage:response')?.payload.checkpoint).toMatchObject({
      objects: [{ objectApiName: 'Contact', done: true, toRetry: 0, historyOf: 3 }],
    });

    answers = true;
    await send('dataops:anonymize', { ...scope, resumeFrom: 'run-unread' }, 'run-again');

    expect(feed.posts).toEqual([]);
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
    expect(feedLeft().entry).toMatchObject({ deleted: 1, left: 0 });
    expect(stoppingPointOf(store, 'org-1', 'tpl-gdpr-standard')).toBeUndefined();
  });

  it('keeps no run for a resume where it was not asked to delete the posts it could not count', async () => {
    followedOrgOf(contactsOf(5, 3), { readRefused: () => 'QUERY_TIMEOUT' });

    await send('dataops:anonymize', scope, 'run-uncounted');

    expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
    const { entry, said } = feedLeft();
    expect(entry).toMatchObject({ notRead: 3 });
    expect(entry).not.toHaveProperty('left');
    expect(said).not.toContain('Resume deletes');
    expect(stoppingPointOf(store, 'org-1', 'tpl-gdpr-standard')).toBeUndefined();
  });

  it('refuses the comments’ choice without the history’s', async () => {
    const { update } = orgOf(contactsOf(5, 3), { deletable: true });
    await send('dataops:anonymize', { ...scope, purgeCommentedPosts: true }, 'run-alone');
    expect(String(last('dataops:error')?.payload.message)).toContain('give purgeHistory');
    expect(update).not.toHaveBeenCalled();
  });
});
