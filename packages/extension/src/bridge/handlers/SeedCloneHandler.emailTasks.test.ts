/**
 * "Copy records from another org" of an email on a case, its relations, its
 * contacts and its tasks: Salesforce deletes the task the email names as it
 * ties it, and writes one a contact.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';
import type { BaseMessage, CloneExecutionResult } from '@sandforge/shared';
import { SeedCloneHandler } from './SeedCloneHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { EmailTarget } from '../../test/emailTarget.js';
import { served } from '../../test/emailTargetServed.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import {
  REFUSES_THE_FIRST,
  TASK_OF_KIM,
  emailsOfTheirTasks,
  tasksHeld,
  tasksNamed,
  theirTasks,
  tiedEmail,
  withoutItsRecipients,
  KIM,
  TYPED,
  LEE,
} from '../../test/tiedEmail.js';
import {
  nodeSeedRunCreations,
  type SeedRunCreations,
} from '../../modules/seed/SeedRunCreations.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
vi.mock('../../core/common/sforceLimitParser.js', () => ({ checkApiLimits: vi.fn() }));

/** The records written to the target org. */
const writer = vi.hoisted(() => ({
  insert: vi.fn(),
  update: vi.fn(),
  limitSmallerCallsBy: vi.fn(),
  limitCost: vi.fn(),
}));
const fetcher = vi.hoisted(() => ({
  fetchRecords: vi.fn(),
  countRecords: vi.fn(async () => 1),
  fetchSample: vi.fn(async () => []),
  fetchColumns: vi.fn(async () => []),
  describe: vi.fn((conn: { describe: (name: string) => Promise<unknown> }, name: string) =>
    conn.describe(name),
  ),
}));
vi.mock('../../modules/sync/BulkDataWriter.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../modules/sync/BulkDataWriter.js')>()),
  BulkDataWriter: vi.fn().mockImplementation(function () {
    return writer;
  }),
}));
vi.mock('../../modules/seed/CloneRecordFetcher.js', () => ({
  CloneRecordFetcher: vi.fn().mockImplementation(function () {
    return fetcher;
  }),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';

/** The rows of the source, as a test leaves them. */
let rows: Record<string, FakeRow[]>;
/** The tasks the target has archived. */
let archived: Set<unknown>;

const field = (name: string, type = 'string') => ({
  name,
  type,
  createable: true,
  updateable: true,
  nillable: true,
});
const lookup = (name: string, referenceTo: string[], nillable = true) => ({
  ...field(name, 'reference'),
  referenceTo,
  nillable,
});
const FIELDS: Record<string, unknown[]> = {
  Account: [field('Name')],
  Case: [field('Subject')],
  Contact: [field('LastName'), field('Email', 'email')],
  EmailMessage: [
    field('Subject'),
    field('FromAddress', 'email'),
    field('ToAddress', 'textarea'),
    field('CcAddress', 'textarea'),
    lookup('ParentId', ['Case']),
    lookup('RelatedToId', ['Account', 'Case']),
    { ...lookup('ActivityId', ['Task']), updateable: false },
  ],
  EmailMessageRelation: [
    { ...lookup('EmailMessageId', ['EmailMessage'], false), updateable: false },
    lookup('RelationId', ['Contact', 'Lead', 'User']),
    field('RelationType', 'picklist'),
    field('RelationAddress'),
  ],
  Task: [
    field('Subject'),
    field('Description', 'textarea'),
    field('Status', 'picklist'),
    { ...field('TaskSubtype', 'picklist'), updateable: false },
    {
      ...field('Nature__c', 'picklist'),
      restrictedPicklist: true,
      picklistValues: [{ value: 'Call', active: true }],
    },
    lookup('WhoId', ['Contact', 'Lead']),
    lookup('WhatId', ['Account', 'Case']),
  ],
};
const PREFIXES: Record<string, string> = {
  Account: '001',
  Case: '500',
  Contact: '003',
  EmailMessage: '02s',
  EmailMessageRelation: '0CZ',
  Task: '00T',
};
const ALL = ['Task', 'EmailMessageRelation', 'EmailMessage', 'Contact', 'Case'];

describe('SeedCloneHandler — the tasks of an email tied to its contacts', () => {
  let target: EmailTarget;
  let deps: HandlerDeps;

  beforeEach(() => {
    vi.clearAllMocks();
    target = new EmailTarget();
    rows = tiedEmail();
    archived = new Set();
    const connection = (read: (soql: string, options?: { scanAll?: boolean }) => FakeRow[]) => ({
      describe: vi.fn(async (name: string) => ({
        keyPrefix: PREFIXES[name],
        createable: true,
        fields: FIELDS[name] ?? [],
        recordTypeInfos: [],
      })),
      query: vi.fn(async (soql: string, options?: { scanAll?: boolean }) => {
        const records = read(soql, options);
        return { records, totalSize: records.length, done: true };
      }),
      sobject: vi.fn((name: string) => ({
        update: async (records: Array<Record<string, unknown>>) => target.update(name, records),
      })),
      limitInfo: undefined,
    });
    const orgs: Record<string, unknown> = {
      'src-org': connection((soql) => selectRows(rows, soql)),
      'tgt-org': connection((soql, options) =>
        // An archived task answers `queryAll` alone.
        target.query(soql).filter(({ Id: id }) => options?.scanAll || !archived.has(id)),
      ),
    };
    vi.mocked(getJsforceConnection).mockImplementation(
      async (orgId) => orgs[String(orgId)] as Awaited<ReturnType<typeof getJsforceConnection>>,
    );
    fetcher.fetchRecords.mockImplementation(async (_conn: unknown, name: string) =>
      (rows[name] ?? []).map((row) => ({ ...row })),
    );
    writer.insert.mockImplementation(async (name: string, records: Record<string, unknown>[]) =>
      target.insert(name, records),
    );
    writer.update.mockImplementation(async (name: string, records: Record<string, unknown>[]) =>
      target.update(name, records),
    );
    let id = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn() },
      orgRegistry: {},
      configStore: { get: vi.fn(), set: vi.fn() },
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      infraServices: {
        productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
      },
      nextId: () => String(++id),
    } as unknown as HandlerDeps;
  });

  /** The clone of `objects`, after its preview, and its result. */
  async function clone(objects = ALL, runs?: SeedRunCreations): Promise<CloneExecutionResult> {
    const handler = new SeedCloneHandler(deps);
    if (runs) handler.setRunCreations(runs);
    const payload = {
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
      objects: objects.map((objectApiName) => ({ objectApiName })),
      keepContactPoints: true,
    };
    const ask = (type: string, over: object = {}) =>
      handler.handle(
        inboundRequest({
          id: `msg-${type}`,
          type,
          timestamp: 1,
          payload: { ...payload, ...over },
        } as BaseMessage),
      );
    await ask('seed:clone:preview');
    await ask('seed:clone:execute', { previewId: 'msg-seed:clone:preview' });
    const response = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: CloneExecutionResult })
      .find(({ type }) => type === 'seed:clone:execute:response');
    if (!response) throw new Error('no result posted');
    return response.payload;
  }
  const tasksOf = (result: CloneExecutionResult) =>
    result.objectResults.find((o) => o.objectApiName === 'Task');

  it('keeps the tasks of the emails tied to nobody the target takes, when it refuses another of their call', async () => {
    rows = emailsOfTheirTasks(6);
    target.rule = REFUSES_THE_FIRST;
    const org = await served(target);
    onTestFinished(() => org.close());
    writer.insert.mockImplementation(async (name: string, records: Record<string, unknown>[]) =>
      org.insert(name, records),
    );

    const result = await clone();

    expect(tasksNamed(target)).toEqual(theirTasks(6));
    expect(target.deleted).toEqual([]);
    expect(
      result.objectResults.find(({ objectApiName }) => objectApiName === 'EmailMessage'),
    ).toMatchObject({ insertedCount: 5, failedCount: 1 });
  });

  const KIMS_OWN = 'Kim: In Progress, Called her back on Monday';
  const LEES_OWN = 'Lee: Completed, To: kim@example.com\nCC: lee@example.com';

  it('leaves each contact one task of the email, holding what the source’s holds', async () => {
    // The first contact's was deleted with what a person had typed on it, and
    // the second contact had the email twice.
    const result = await clone();

    expect(tasksHeld(target)).toEqual([KIMS_OWN, LEES_OWN]);
    expect(target.sent['Task'] ?? []).toEqual([]);
    expect(target.deleted).toEqual([]);
    expect(tasksOf(result)).toMatchObject({
      sourceCount: 2,
      insertedCount: 0,
      linkedCount: 2,
      writtenByThePlatform: 2,
    });
    const theirs = tasksOf(result)?.idMappings.find(({ sourceId }) => sourceId === TASK_OF_KIM);
    expect(target.tables['Task'].map((task) => task['Id'])).toContain(theirs?.targetId);
    expect(result.secondPass).toBeUndefined();
    expect(result.status).toBe('success');
  });

  it('are in what the removal of the clone deletes, each of its own', async () => {
    // Salesforce says the task an email names goes with the email, and nothing
    // of the others: left out of the removal, one could stay, named by nobody.
    const storage = await mkdtemp(join(tmpdir(), 'sf-seed-emails-'));
    onTestFinished(() => rm(storage, { recursive: true, force: true }));
    const runs = nodeSeedRunCreations(storage);

    await clone(ALL, runs);

    const kept = await runs.get('msg-seed:clone:execute');
    const tasks = kept?.created.find(({ objectApiName }) => objectApiName === 'Task');
    expect(new Set(tasks?.ids)).toEqual(new Set(target.tables['Task'].map(({ Id: id }) => id)));
    expect(tasks?.ids).toHaveLength(2);
  });

  it('leave what someone typed on one as it is, and name it, the target having archived it since', async () => {
    const asked = target.query.bind(target);
    let typed: FakeRow | undefined;
    vi.spyOn(target, 'query').mockImplementation((soql) => {
      const read = asked(soql).map((row) => ({ ...row }));
      // Once the copy has looked at the tasks, and before it writes to them.
      const task = target.tables['Task'].find(({ Id: id }) => read.some((row) => row['Id'] === id));
      if (!typed && task && / FROM Task /.test(soql)) {
        typed = Object.assign(task, {
          Description: 'Handled by phone',
          LastModifiedDate: '2099-01-01T00:00:00.000+0000',
          LastModifiedById: '005TGT000000002AAA',
        });
        archived.add(task['Id']);
      }
      return read;
    });

    const result = await clone();

    expect(typed).toMatchObject({ Description: 'Handled by phone' });
    // Its status, which the platform gave it and the source's does not have, stays with it.
    expect(result.valuesSetSince).toEqual(
      ['Description', 'Status'].map((field) => ({
        objectApiName: 'Task',
        field,
        count: 1,
        recordIds: [typed?.['Id']],
      })),
    );
  });

  it('says the picklist values the target does not list, which the update that gives theirs leaves out', async () => {
    // The task is the one Salesforce wrote, and the value is lost all the same.
    for (const task of rows['Task']) {
      task['Nature__c'] = task['Id'] === TASK_OF_KIM ? 'Visit' : 'Call';
    }

    const result = await clone();

    expect(target.tables['Task'].map((task) => task['Nature__c'] ?? null).sort()).toEqual([
      'Call',
      null,
    ]);
    expect(tasksOf(result)).toMatchObject({
      linkedCount: 2,
      picklistValuesChanged: [
        { field: 'Nature__c', reason: 'not-in-target', values: ['Visit'], rows: 1 },
      ],
    });
  });

  it('names what the target refused of them, and is partial', async () => {
    writer.update.mockImplementation(async (_name: string, records: Record<string, unknown>[]) =>
      records.map(({ Id: id }) => ({ id, success: false, errors: ['STRING_TOO_LONG: Status'] })),
    );

    const result = await clone();

    expect(tasksOf(result)?.linkedWithout).toContainEqual({
      field: 'Status',
      records: 1,
      why: 'refused',
      refusal: 'STRING_TOO_LONG: Status',
    });
    expect(result.status).toBe('partial');
  });

  it('writes the task first of an email it ties to nobody, and names it on the email', async () => {
    const result = await clone(ALL.filter((name) => name !== 'EmailMessageRelation'));

    expect(tasksHeld(target)).toEqual([KIMS_OWN, LEES_OWN]);
    expect(target.sent['EmailMessage'][0]['ActivityId']).toBe(target.tables['Task'][0]['Id']);
    expect(result.status).toBe('success');
  });

  it('writes the task first of an email copied without the addresses it went to, and names it on the email', async () => {
    rows = withoutItsRecipients();

    const result = await clone();

    expect(
      result.objectResults.find((o) => o.objectApiName === 'EmailMessageRelation'),
    ).toMatchObject({ failedCount: 0, emailRelationsWithoutAddress: 2 });
    expect(target.tied()).toEqual([]);
    expect(tasksHeld(target)).toEqual([KIMS_OWN, LEES_OWN]);
    expect(target.sent['EmailMessage'][0]['ActivityId']).toBe(target.tables['Task'][0]['Id']);
    expect(result.status).toBe('success');
  });

  it('writes without its task the email of a copy that leaves the tasks out, and says so', async () => {
    // Sent with the source's, the target took it, and nobody could delete the
    // email afterwards, nor its case.
    const result = await clone(['EmailMessage', 'Contact', 'Case']);

    expect(target.tables['EmailMessage']).toHaveLength(1);
    expect(target.sent['EmailMessage'][0]).not.toHaveProperty('ActivityId');
    expect(target.beyondDelete()).toEqual([]);
    expect(
      result.objectResults.find((o) => o.objectApiName === 'EmailMessage')?.lookupsLeftEmpty,
    ).toEqual([{ field: 'ActivityId', records: 1, why: 'notInTarget' }]);
    expect(result.status).toBe('success');
  });

  it('writes without its task the email whose task the target refused', async () => {
    writer.insert.mockImplementation(async (name: string, records: Record<string, unknown>[]) =>
      name === 'Task'
        ? records.map(() => ({ id: '', success: false, errors: ['INVALID_OPERATION: no'] }))
        : target.insert(name, records),
    );

    await clone(['EmailMessage', 'Contact', 'Case', 'Task']);

    expect(target.tables['EmailMessage']).toHaveLength(1);
    expect(target.beyondDelete()).toEqual([]);
  });

  it('writes without its task the email of a target that cannot be asked about it', async () => {
    const query = target.query.bind(target);
    vi.spyOn(target, 'query').mockImplementation((soql) => {
      if (/ FROM Task WHERE Id IN /.test(soql)) throw new Error('QUERY_TIMEOUT');
      return query(soql);
    });

    await clone(['EmailMessage', 'Contact', 'Case']);

    expect(target.tables['EmailMessage']).toHaveLength(1);
    expect(target.beyondDelete()).toEqual([]);
  });

  it('writes a task without the record it is about when the target does not hold it, where it was refused', async () => {
    const result = await clone(['Task', 'Contact']);

    expect(target.sent['Task'].map((task) => task['WhatId'] ?? null)).toEqual([null, null]);
    expect(target.sent['Task'].every((task) => typeof task['WhoId'] === 'string')).toBe(true);
    expect(tasksOf(result)).toMatchObject({
      insertedCount: 2,
      lookupsLeftEmpty: [{ field: 'WhatId', records: 2, why: 'notInTarget' }],
    });
  });

  it('says the email left without its task where its relations were refused', async () => {
    writer.insert.mockImplementation(async (name: string, records: Record<string, unknown>[]) =>
      name === 'EmailMessageRelation'
        ? records.map(() => ({ id: '', success: false, errors: ['INVALID_OPERATION: no'] }))
        : target.insert(name, records),
    );

    const result = await clone();

    expect(tasksHeld(target)).toEqual([KIMS_OWN, LEES_OWN]);
    expect(result.secondPass).toMatchObject({ owed: 1, filled: 0 });
    expect(result.status).toBe('partial');
  });

  describe('beside a record the target refused', () => {
    const ACCOUNT = '001SRC000000001AAA';
    const REFUSED = 'DUPLICATES_DETECTED: Use one of these records?';

    /** The target refuses every record of `object`, and may hold some under the source's ids. */
    function refuses(object: string, ...heldUnderTheSameId: FakeRow[]): void {
      (target.tables[object] ??= []).push(...heldUnderTheSameId);
      writer.insert.mockImplementation(async (name: string, records: Record<string, unknown>[]) =>
        name === object
          ? records.map(() => ({ id: '', success: false, errors: [REFUSED] }))
          : target.insert(name, records),
      );
    }

    it.each<[string, FakeRow[]]>([
      ['holds no contact of that id', []],
      ['holds a contact of its own of that id', [{ Id: KIM, LastName: 'Other' }]],
    ])(
      "gives the task of its email nothing of the source's id of a contact, where the target %s",
      async (_, held) => {
        // An update gave Salesforce's task the contact by its id in the source:
        // refused, or taken by a target that holds another under it.
        rows['Account'] = [{ Id: ACCOUNT, Name: 'Acme' }];
        const [email] = rows['EmailMessage'];
        delete email['ParentId'];
        email['RelatedToId'] = ACCOUNT;
        rows['Task'] = [{ ...rows['Task'][0], WhatId: ACCOUNT }];
        refuses('Contact', ...held);

        const result = await clone(['Task', 'EmailMessage', 'Contact', 'Account']);

        const [task] = target.tables['Task'];
        expect(target.tables['Task']).toHaveLength(1);
        expect(target.updated['Task']).toEqual([{ Id: task['Id'], ...TYPED }]);
        expect(tasksOf(result)).toMatchObject({
          linkedCount: 1,
          errors: [],
          lookupsLeftEmpty: [{ field: 'WhoId', records: 1, why: 'notWritten' }],
        });
        expect(tasksOf(result)?.linkedWithout).toBeUndefined();
      },
    );

    it("leaves the task of its email on the email's case where its own account was refused", async () => {
      rows['Account'] = [{ Id: ACCOUNT, Name: 'Acme' }];
      rows['Task'][0]['WhatId'] = ACCOUNT;
      refuses('Account', { Id: ACCOUNT, Name: 'Other' });

      const result = await clone([...ALL, 'Account']);

      expect(tasksHeld(target)).toEqual([KIMS_OWN, LEES_OWN]);
      expect(target.updated['Task']).toEqual([expect.not.objectContaining({ WhatId: ACCOUNT })]);
      expect(tasksOf(result)).toMatchObject({
        linkedCount: 2,
        lookupsLeftEmpty: [{ field: 'WhatId', records: 1, why: 'notWritten' }],
      });
    });

    it.each<[string, string[]]>([
      ['holds none of their ids', []],
      ['holds its own under their ids', [KIM, LEE]],
    ])(
      'has the email on a case name its task when its contacts were refused, where the target %s',
      async (_, held) => {
        // Taken for one to be tied to the target's own, the email went in
        // before its task and never named it, its relations left untied.
        refuses('Contact', ...held.map((Id) => ({ Id, LastName: 'Other' })));

        const result = await clone();

        expect(target.order).toEqual(['Case', 'Task', 'EmailMessage']);
        const [named] = target.tables['Task'];
        expect(target.sent['EmailMessage']).toEqual([
          expect.objectContaining({ ActivityId: named['Id'] }),
        ]);
        expect(target.tied()).toEqual([]);
        expect(result.secondPass).toBeUndefined();
      },
    );
  });
});
