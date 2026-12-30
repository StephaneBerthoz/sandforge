import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ForgeTargetAutomation, OrgCheckpoint, RewindResult } from '@sandforge/shared';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import {
  MEMORY_ORG_USER,
  type MemoryChild,
  type MemoryOrgRequest,
  type MemoryRow,
} from '../../test/memoryRemovalOrg.js';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import {
  openCheckpointStore,
  rewindDirOf,
  type CheckpointFolder,
  type OrgCheckpointStore,
} from './OrgCheckpointStore.js';
import {
  dataChangesOf,
  markDataChange,
  type DataChange,
  type DataChangeMark,
} from './dataChangeMarks.js';
import { previewCheckpoint } from './previewCheckpoint.js';
import { rewindOrg } from './rewindOrg.js';
import { takeCheckpoint, type TakeOrg } from './takeCheckpoint.js';
import {
  UndoStopped,
  undoCheckpoint,
  type UndoCheckpointDeps,
  type UndoCheckpointOutcome,
  type UndoCheckpointRequest,
} from './undoCheckpoint.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The undo of a rewind, as the panel and the command line ask for one, on the
 * memory org the bricks run on: a checkpoint taken of it, a colleague's work
 * since, the preview and the rewind that took it back, then the undo — its
 * guard and gates, the undo itself, and the checkpoint told it was undone.
 */

const ORG_ID = '00D000000000001AAA';
const AUTOMATED_PROCESS = '005000000000002AAA';
const COLLEAGUE = '005000000000003AAA';

const T0 = Date.parse('2026-10-22T14:05:12.731Z');

// This machine's clock pinned a minute after T0, going on: what the store
// and the handler date by it — an undo's fifteen days, a checkpoint's expiry —
// reads as the tests' org does, whatever day they run. Left to the real one,
// every undo these tests offer was refused fifteen days after they were written.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 + 60_000, shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
});

const LONG_AGO = Date.parse('2026-10-01T09:00:00.000Z');
const SINCE = T0 + 60_000;
const PREVIEWED = T0 + 120_000;
const REWOUND = T0 + 180_000;
const UNDONE = T0 + 600_000;

let clock = T0;

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const account = (n: number): string => id('001', n);
const contact = (n: number): string => id('003', n);
const task = (n: number): string => id('00T', n);

const STAMP_FIELDS = [
  { name: 'Id', label: 'Id', type: 'id', permissionable: false },
  { name: 'SystemModstamp', label: 'System Modstamp', type: 'datetime', permissionable: false },
  { name: 'CreatedDate', label: 'Created Date', type: 'datetime', permissionable: false },
  {
    name: 'CreatedById',
    label: 'Created By',
    type: 'reference',
    referenceTo: ['User'],
    permissionable: false,
  },
  {
    name: 'LastModifiedDate',
    label: 'Last Modified Date',
    type: 'datetime',
    permissionable: false,
  },
  {
    name: 'LastModifiedById',
    label: 'Last Modified By',
    type: 'reference',
    referenceTo: ['User'],
    permissionable: false,
  },
  { name: 'IsDeleted', label: 'Deleted', type: 'boolean', permissionable: false },
];

function writable(name: string, type = 'string', extra: Record<string, unknown> = {}) {
  return { name, label: name, type, createable: true, updateable: true, nillable: true, ...extra };
}

const FIELDS: Record<string, unknown[]> = {
  Account: [...STAMP_FIELDS, writable('Name')],
  Contact: [
    ...STAMP_FIELDS,
    writable('LastName'),
    writable('AccountId', 'reference', { referenceTo: ['Account'] }),
  ],
};

const CHILDREN: Record<string, MemoryChild[]> = {
  Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
};

/** What hangs from a contact in turn, of the orgs asked for it. */
const TASKS: { fields: unknown[]; children: MemoryChild[] } = {
  fields: [
    ...STAMP_FIELDS,
    writable('Description'),
    writable('WhoId', 'reference', { referenceTo: ['Contact'] }),
  ],
  children: [{ childSObject: 'Task', field: 'WhoId', cascadeDelete: true }],
};

/** The memory org as a take, a preview, a rewind and an undo read it, on a Developer Edition org. */
class UndoTestOrg extends MemoryRestoreOrg implements TakeOrg {
  limits = { Max: 15_000, Remaining: 14_000 };
  /** Its daily email limits, as `/limits` lists them: none unless told. */
  emailLimits: Record<string, { Max: number; Remaining: number }> = {};
  /** Whether each read of its clock moves it a second, as time passes during a rewind. */
  ticking = false;
  /** Told of each update, once it is made. */
  afterUpdate?: (objectApiName: string) => void;

  constructor(private readonly tasks = false) {
    super(tasks ? { ...CHILDREN, Contact: TASKS.children } : CHILDREN, { now: () => clock });
    clock = LONG_AGO;
    for (const [name, fields] of Object.entries(FIELDS)) this.changeSchema(name, fields);
    if (tasks) this.changeSchema('Task', TASKS.fields);
    this.add('Organization', {
      Id: ORG_ID,
      IsSandbox: false,
      OrganizationType: 'Developer Edition',
    });
    this.add('UserPermissionAccess', {
      Id: '0Up000000000001AAA',
      PermissionsViewAllData: true,
      PermissionsModifyAllData: true,
      PermissionsViewEncryptedData: false,
      PermissionsEmailSingle: true,
    });
    this.add('User', { Id: AUTOMATED_PROCESS, UserType: 'AutomatedProcess' });
    this.add('User', { Id: MEMORY_ORG_USER, Name: 'Ada Admin' });
    this.add('User', { Id: COLLEAGUE, Name: 'Grace Tester' });
  }

  override async describeGlobal(): Promise<unknown> {
    this.requests++;
    return {
      sobjects: [...Object.keys(FIELDS), ...(this.tasks ? ['Task'] : [])].map((name) => ({
        name,
        label: name,
        queryable: true,
        createable: true,
        updateable: true,
        deletable: true,
        layoutable: true,
      })),
    };
  }

  override async request(request: MemoryOrgRequest): Promise<unknown> {
    if (request.method === 'GET' && request.url.endsWith('/limits')) {
      this.requests++;
      return { DailyApiRequests: this.limits, ...this.emailLimits };
    }
    return super.request(request);
  }

  override async serverTime(): Promise<string> {
    if (this.ticking) clock += 1_000;
    return super.serverTime();
  }

  override async update(
    objectApiName: string,
    records: Array<Record<string, unknown>>,
  ): Promise<unknown> {
    const answer = await super.update(objectApiName, records);
    this.afterUpdate?.(objectApiName);
    return answer;
  }
}

/** Everything the memory org answered: its REST requests, a composite one, and its SOAP calls. */
function spent(org: MemoryRestoreOrg): number {
  return org.requests + org.soapCalls;
}

/** What the org holds of what a test compares, live and in the recycle bin: no stamp. */
function stateOf(org: MemoryRestoreOrg): Record<string, unknown> {
  const pick = (row: MemoryRow): Record<string, unknown> => ({
    Id: row.Id,
    Name: row.Name ?? null,
    LastName: row.LastName ?? null,
    AccountId: row.AccountId ?? null,
  });
  const sorted = (rows: MemoryRow[]): unknown[] =>
    rows.map(pick).sort((a, b) => String(a.Id).localeCompare(String(b.Id)));
  return {
    live: { Account: sorted(org.all('Account')), Contact: sorted(org.all('Contact')) },
    bin: { Account: sorted(org.inBin('Account')), Contact: sorted(org.inBin('Contact')) },
  };
}

interface Rewound {
  org: UndoTestOrg;
  store: OrgCheckpointStore;
  folder: CheckpointFolder;
  /** The checkpoint, as the rewind left it: its last rewind named. */
  checkpoint: OrgCheckpoint;
  rewind: RewindResult;
  /** The org as the colleague left it, before the rewind: what the undo returns it to. */
  beforeRewind: Record<string, unknown>;
}

const dirs: string[] = [];

beforeEach(() => {
  clock = T0;
});

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.mocked(getJsforceConnection).mockReset();
});

const named = {
  orgName: 'DEV-ED',
  registered: { orgType: 'Developer' as const },
  username: 'tester@example.com',
};

/**
 * A checkpoint of Account and Contact taken at T0; then a colleague renames
 * an account, creates one with a contact under it, and deletes another —
 * then empties it from the recycle bin when `emptied`; when `carried`, moves
 * a contact of the checkpoint under an account made since, then deletes that
 * account, the contact with it; then the preview and the rewind that take it
 * all back, making the emptied account and its contact again, and bringing
 * the account made since back for a moment to bring the contact back. Its
 * owner stopped comparing the fields of `stopped` once it was taken. Of
 * `objects` alone, what hangs from what it deletes outside them accepted to go.
 * With `tasks`, one hangs from the contact made since.
 */
async function rewound(
  emptied = false,
  carried = false,
  stopped: string[] = [],
  objects = ['Account', 'Contact'],
  tasks = false,
): Promise<Rewound> {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-undo-'));
  dirs.push(dir);
  const opened = openCheckpointStore({ root: join(dir, 'store'), locksDir: join(dir, 'locks') });
  if ('refusal' in opened) throw new Error(`no store: ${opened.refusal.reason}`);
  const store = opened.store;
  const org = new UndoTestOrg(tasks);
  clock = LONG_AGO;
  org.add('Account', { Id: account(1), Name: 'Account one' });
  org.add('Account', { Id: account(2), Name: 'Account two' });
  org.add('Contact', { Id: contact(1), LastName: 'One', AccountId: account(2) });
  if (carried) org.add('Contact', { Id: contact(2), LastName: 'Two', AccountId: account(1) });
  clock = T0;
  vi.mocked(getJsforceConnection).mockResolvedValue({
    query: (soql: string, options?: { scanAll?: boolean }) => org.query(soql, options),
    queryMore: (nextRecordsUrl: string) => org.queryMore(nextRecordsUrl),
    describe: (objectApiName: string) => org.describe(objectApiName),
  } as never);
  const take = await takeCheckpoint(
    {
      org,
      store,
      handler: {
        log: () => undefined,
        orgManager: { getOrg: () => ({ orgType: 'Developer' }) } as never,
        orgRegistry: {} as never,
      },
      now: () => new Date(T0),
    },
    {
      orgId: 'org-1',
      alias: 'DEV-ED',
      instanceUrl: 'https://example.my.salesforce.com',
      mode: 'picked',
      objects,
      name: 'Before UAT',
      ...named,
    },
  );
  if (!take.taken) throw new Error(`refused: ${take.refusal.message}`);
  if (stopped.length > 0) {
    take.checkpoint.ignoredFields = stopped;
    await store.write(take.checkpoint);
  }
  const folder = store.folderOf(ORG_ID, take.checkpoint.checkpointId);

  clock = SINCE;
  org.edit('Account', account(1), { Name: 'Renamed' }, COLLEAGUE);
  org.add('Account', { Id: account(3), Name: 'New one', LastModifiedById: COLLEAGUE });
  org.add('Contact', {
    Id: contact(3),
    LastName: 'New',
    AccountId: account(3),
    LastModifiedById: COLLEAGUE,
  });
  if (tasks) org.add('Task', { Id: task(1), Description: 'New', WhoId: contact(3) });
  org.trash('Account', account(2), COLLEAGUE);
  if (emptied) org.empty(account(2));
  if (carried) {
    org.add('Account', { Id: account(4), Name: 'Carrier', LastModifiedById: COLLEAGUE });
    org.edit('Contact', contact(2), { AccountId: account(4) }, COLLEAGUE);
    clock = SINCE + 30_000;
    org.trash('Account', account(4), COLLEAGUE);
  }
  const beforeRewind = stateOf(org);

  clock = PREVIEWED;
  const preview = await previewCheckpoint(
    { org, store },
    { checkpoint: take.checkpoint, folder, ...named },
  );
  if (!preview.previewed) throw new Error(preview.refusal.message);
  clock = REWOUND;
  org.ticking = true;
  const outcome = await rewindOrg(
    { org, undelete: (ids) => org.undelete(ids), store },
    {
      checkpoint: take.checkpoint,
      folder,
      ...named,
      previewId: preview.diff.previewId,
      acceptAutomation: false,
      acceptNoUndo: false,
      acceptRecreate: emptied,
      acceptOutside: !objects.includes('Contact'),
      acceptUnseen: false,
    },
  );
  org.ticking = false;
  if (!outcome.rewound) throw new Error(`refused: ${outcome.refusal.message}`);
  expect(outcome.result.status).toBe('success');
  const read = await store.read(take.checkpoint.checkpointId);
  if (!read?.checkpoint) throw new Error('the checkpoint is gone');
  return { org, store, folder, checkpoint: read.checkpoint, rewind: outcome.result, beforeRewind };
}

/** The undo of `r`'s rewind, ten minutes after its checkpoint was taken unless the clock is later. */
async function undone(
  r: Rewound,
  options: { deps?: Partial<UndoCheckpointDeps>; request?: Partial<UndoCheckpointRequest> } = {},
): Promise<UndoCheckpointOutcome> {
  clock = Math.max(clock, UNDONE);
  r.org.ticking = true;
  const read = await r.store.read(r.checkpoint.checkpointId);
  if (!read?.checkpoint) throw new Error('the checkpoint is gone');
  try {
    return await undoCheckpoint(
      { org: r.org, undelete: (ids) => r.org.undelete(ids), store: r.store, ...options.deps },
      {
        checkpoint: read.checkpoint,
        folder: r.folder,
        ...named,
        rewindId: r.rewind.rewindId,
        acceptAutomation: false,
        ...options.request,
      },
    );
  } finally {
    r.org.ticking = false;
  }
}

function resultOf(outcome: UndoCheckpointOutcome): RewindResult {
  if (!outcome.undone) throw new Error(`refused: ${outcome.refusal.message}`);
  return outcome.result;
}

/** The checkpoint's last rewind, as its file says it now. */
async function lastRewindOf(r: Rewound) {
  return (await r.store.read(r.checkpoint.checkpointId))?.checkpoint?.lastRewind;
}

/** What the org was sent to write, from now on. */
function writesOf(org: UndoTestOrg): () => { updates: number; deletes: number; undeletes: number } {
  const before = { updates: org.updates.length, deletes: org.deletes.length, soap: org.soapCalls };
  return () => ({
    updates: org.updates.length - before.updates,
    deletes: org.deletes.length - before.deletes,
    undeletes: org.soapCalls - before.soap,
  });
}

/** A read of the org's automation that sends nothing, finding what `found` says. */
function automationOf(
  found: Partial<ForgeTargetAutomation> = {},
  asked: string[][] = [],
): (objects: readonly string[]) => Promise<ForgeTargetAutomation> {
  return (objects) => {
    asked.push([...objects].sort());
    return Promise.resolve({
      objectsRead: [...objects],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 0,
      requests: 3,
      ...found,
    });
  };
}

describe('undoCheckpoint, on the memory org', () => {
  it('takes the rewind back: the org as the colleague left it before the rewind, the checkpoint’s last rewind marked undone, and every request it sent counted', async () => {
    const r = await rewound();
    const asked = spent(r.org);

    const result = resultOf(await undone(r));

    expect(stateOf(r.org)).toEqual(r.beforeRewind);
    expect(result).toMatchObject({
      checkpointId: r.checkpoint.checkpointId,
      rewindId: r.rewind.rewindId,
      status: 'success',
      residual: [],
      passes: 1,
    });
    // An undo's own result says no undo of its own.
    expect(result.undo).toBeUndefined();
    // What the rewind deleted comes back parents first: the contact created
    // since under an account created since went with the account, and comes
    // back with it, counted brought back after it.
    expect(
      result.undeleted.map(({ objectApiName, undeleted }) => [objectApiName, undeleted]),
    ).toEqual([
      ['Account', 1],
      ['Contact', 1],
    ]);
    expect(result.cameBackAlong).toEqual([{ objectApiName: 'Contact', count: 1 }]);
    expect(result.apiRequests.used).toBe(spent(r.org) - asked);
    expect(result.apiRequests.leftToday).toBe(14_000 - result.apiRequests.used);
    const last = await lastRewindOf(r);
    expect(last).toMatchObject({ rewindId: r.rewind.rewindId, undoneAt: expect.any(String) });
    // The list offers it no more.
    expect((await r.store.list()).map((entry) => entry.undo)).toEqual([undefined]);
  });

  it('names apart what it deleted of what the rewind made again, the bin no longer giving it back, and says so as it runs', async () => {
    const r = await rewound(true);
    expect(
      r.rewind.recreated?.map(({ objectApiName, created }) => [objectApiName, created]),
    ).toEqual([
      ['Account', 1],
      ['Contact', 1],
    ]);
    const steps: string[] = [];

    const result = resultOf(
      await undone(r, { deps: { onProgress: ({ step }) => steps.push(step) } }),
    );

    expect(result.status).toBe('success');
    expect(stateOf(r.org).live).toEqual((r.beforeRewind as { live: unknown }).live);
    expect(result.remade).toEqual([
      { objectApiName: 'Account', count: 1 },
      { objectApiName: 'Contact', count: 1 },
    ]);
    expect(steps.filter((step) => step.startsWith('Sending back'))).not.toEqual([]);
    for (const step of steps.filter((each) => each.startsWith('Sending back'))) {
      expect(step).toMatch(
        /^Sending back to the recycle bin what the rewind brought back, and deleting again what it made again: /,
      );
    }
  });

  it('says what it sent back to the recycle bin on its own that had gone there with an account the rewind brought back for a moment, which stays there', async () => {
    const r = await rewound(false, true);
    expect(r.rewind.carriers).toEqual([{ objectApiName: 'Account', count: 1 }]);

    const result = resultOf(await undone(r));

    expect(result.status).toBe('success');
    expect(result.carriedAlone).toEqual([{ objectApiName: 'Contact', count: 1 }]);
    expect(stateOf(r.org).live).toEqual((r.beforeRewind as { live: unknown }).live);
    // Back in the bin on its own, under the account the checkpoint gave it.
    expect(r.org.inBin('Contact').find((row) => row.Id === contact(2))?.AccountId).toBe(account(1));
  });

  it('names a record a colleague changed again during the undo, by that colleague, and is unstable', async () => {
    const r = await rewound();
    r.org.afterUpdate = (objectApiName) => {
      if (objectApiName !== 'Account') return;
      r.org.afterUpdate = undefined;
      r.org.edit('Account', account(1), { Name: 'Changed during the undo' }, COLLEAGUE);
    };

    const result = resultOf(await undone(r));

    expect(result.status).toBe('unstable');
    expect(result.residual).toEqual([
      {
        objectApiName: 'Account',
        reason: 'changedDuringRewind',
        by: COLLEAGUE,
        byName: 'Grace Tester',
        count: 1,
        ids: [account(1)],
      },
    ]);
    expect((await lastRewindOf(r))?.undoneAt).toBeDefined();
  });

  it('names a record the undo’s own user changed again on save as kept by the automation, and is partial', async () => {
    const r = await rewound();
    r.org.afterUpdate = (objectApiName) => {
      if (objectApiName !== 'Account') return;
      r.org.afterUpdate = undefined;
      r.org.edit('Account', account(1), { Name: 'Set again on save' }, AUTOMATED_PROCESS);
    };

    const result = resultOf(await undone(r));

    expect(result.status).toBe('partial');
    expect(result.residual).toEqual([
      { objectApiName: 'Account', reason: 'automation', count: 1, ids: [account(1)] },
    ]);
  });
});

describe('undoCheckpoint: refused in part by the org', () => {
  const RULE = { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'Name is locked' };

  it('stays offered while a rule of the org refuses a record, and the next undo takes back the rest once it is lifted', async () => {
    const r = await rewound();
    r.org.refuseUpdate.set(account(1), RULE);

    const outcome = await undone(r);

    expect(resultOf(outcome).status).toBe('partial');
    expect(outcome.undone && outcome.notes.join(' ')).toContain('undo again');
    expect((await lastRewindOf(r))?.undoneAt).toBeUndefined();
    expect((await r.store.list())[0]?.undo?.rewindId).toBe(r.rewind.rewindId);

    r.org.refuseUpdate.clear();
    const rest = await undone(r);

    expect(resultOf(rest).status).toBe('success');
    expect(stateOf(r.org)).toEqual(r.beforeRewind);
    expect((await r.store.list()).map((entry) => entry.undo)).toEqual([undefined]);
  });

  it('is through when all it left is what a colleague changed since the rewind', async () => {
    const r = await rewound();
    // This machine's clock keeps the step it had with the org's as the rewind ended.
    const ahead = clock - Date.now();
    clock += 120_000;
    r.org.edit('Account', account(1), { Name: 'Changed since the rewind' }, COLLEAGUE);
    vi.setSystemTime(Math.max(clock, UNDONE) - ahead);

    const outcome = await undone(r);

    expect(resultOf(outcome).status).toBe('partial');
    expect(resultOf(outcome).restored).toEqual([
      expect.objectContaining({ objectApiName: 'Account', keptChanged: 1 }),
    ]);
    expect(r.org.all('Account').find((row) => row.Id === account(1))?.Name).toBe(
      'Changed since the rewind',
    );
    expect((await lastRewindOf(r))?.undoneAt).toBeDefined();
  });

  it('names among what differs the account it kept for a contact added under it since the rewind', async () => {
    const r = await rewound();
    clock += 120_000;
    r.org.add('Contact', { Id: contact(9), LastName: 'Added', AccountId: account(2) }, COLLEAGUE);

    const result = resultOf(await undone(r));

    expect(result.status).toBe('partial');
    expect(result.deleted.find(({ objectApiName }) => objectApiName === 'Account')).toMatchObject({
      keptDependents: 1,
      heldBy: ['Contact'],
    });
    expect(result.residual).toEqual([
      {
        objectApiName: 'Account',
        reason: 'kept',
        count: 1,
        ids: [account(2)],
        message:
          'Kept: records changed or added since the rewind hang from them (Contact), and Undo ' +
          'deletes none of those.',
      },
    ]);
  });
});

describe('undoCheckpoint: what it refuses before it writes', () => {
  it('refuses a production org with the guard’s words, writing nothing', async () => {
    const r = await rewound();
    r.org.edit('Organization', ORG_ID, { OrganizationType: 'Enterprise Edition' });
    const before = stateOf(r.org);
    const writes = writesOf(r.org);

    const outcome = await undone(r);

    expect(outcome).toMatchObject({
      undone: false,
      refusal: {
        code: 'PRODUCTION',
        message: expect.stringContaining(
          'SandForge never takes a checkpoint of, or rewinds',
        ) as unknown,
      },
    });
    expect(stateOf(r.org)).toEqual(before);
    expect(writes()).toEqual({ updates: 0, deletes: 0, undeletes: 0 });
    expect((await lastRewindOf(r))?.undoneAt).toBeUndefined();
  });

  it('refuses while a take, a rewind or another undo of the org holds its lock, or a run writes to it', async () => {
    const r = await rewound();
    const before = stateOf(r.org);
    const held = r.store.lock(ORG_ID, 'rewind');
    if (!('lock' in held)) throw new Error('the org’s lock is held');
    try {
      expect(await undone(r)).toMatchObject({
        undone: false,
        refusal: {
          code: 'RUN_WRITING',
          message: expect.stringMatching(
            /^A rewind is writing to DEV-ED \(process \d+ on .+\): undo the rewind once it has ended\./,
          ) as unknown,
        },
      });
    } finally {
      held.lock.release();
    }
    expect(
      await undone(r, { deps: { runWriting: () => 'A Sync run is writing to DEV-ED.' } }),
    ).toEqual({
      undone: false,
      refusal: { code: 'RUN_WRITING', message: 'A Sync run is writing to DEV-ED.' },
    });
    expect(stateOf(r.org)).toEqual(before);
    // The lock is let go once refused.
    const after = r.store.lock(ORG_ID, 'take');
    expect('lock' in after).toBe(true);
    if ('lock' in after) after.lock.release();
  });

  it('refuses when the org runs automation as the undo writes, or cannot say what it runs, unless accepted', async () => {
    const r = await rewound();
    const before = stateOf(r.org);
    const asked: string[][] = [];
    const blind = automationOf(
      { unread: [{ part: 'flows', reason: 'Tooling API timed out' }] },
      asked,
    );

    const outcome = await undone(r, { deps: { readAutomation: blind } });

    expect(outcome).toMatchObject({
      undone: false,
      refusal: {
        code: 'AUTOMATION',
        message:
          'DEV-ED: what runs as the undo writes could not all be read, so automation may run. ' +
          'The emails it sends as the undo writes were not counted against its daily limits, as ' +
          "what sends them was not read (the org's flows: Tooling API timed out). Undo refused; " +
          'accept that it runs to undo the rewind all the same. No record was written.',
      },
    });
    // What it read is what the undo writes: what the rewind deleted, wrote over and brought
    // back. The contacts that go back to the bin with their account run nothing of their own.
    expect(asked).toEqual([['Account']]);
    expect(stateOf(r.org)).toEqual(before);
    expect((await lastRewindOf(r))?.undoneAt).toBeUndefined();

    const accepted = resultOf(
      await undone(r, { deps: { readAutomation: blind }, request: { acceptAutomation: true } }),
    );
    expect(accepted.status).toBe('success');
    expect(stateOf(r.org)).toEqual(r.beforeRewind);
  });

  it('says, refusing its automation unaccepted, that the emails of a package’s flow on what it gives back were not counted: an undo has no preview to have said it', async () => {
    const r = await rewound();
    const before = stateOf(r.org);
    // A flow a package runs after an account is saved: no user reads it.
    const packaged = automationOf({
      objects: [
        {
          objectApiName: 'Account',
          flows: [
            {
              apiName: 'survey_kit__Account_feedback',
              label: 'Account feedback',
              timing: 'afterSave',
              startsOn: 'update',
              condition: 'unreadable',
              permissions: [],
              messages: [],
            },
          ],
          triggers: [],
        },
      ],
    });

    const outcome = await undone(r, { deps: { readAutomation: packaged } });

    expect(outcome).toEqual({
      undone: false,
      refusal: {
        code: 'AUTOMATION',
        message:
          'DEV-ED: 1 flow(s), trigger(s) or rule(s) of Account run as the undo brings records ' +
          'back, gives them their values back or sends them back to the recycle bin. The ' +
          'emails it sends as the undo writes were not counted against its daily limits, as ' +
          'what sends them was not read (the definition of Account feedback (hidden by the ' +
          'package survey_kit) on Account). Undo refused; accept ' +
          'that it runs to undo the rewind all the same. No record was written.',
      },
    });
    expect(stateOf(r.org)).toEqual(before);
    const accepted = resultOf(
      await undone(r, { deps: { readAutomation: packaged }, request: { acceptAutomation: true } }),
    );
    expect(accepted.status).toBe('success');
  });

  it('refuses an undo whose writes would make the org send more emails than it has left today, whatever is accepted, and writes nothing (B11, H1)', async () => {
    const r = await rewound();
    const before = stateOf(r.org);
    // A flow that emails an account's owner as it is updated: the undo gives
    // the account the rewind renamed back its name from before.
    const sending = automationOf({
      objects: [
        {
          objectApiName: 'Account',
          flows: [
            {
              apiName: 'Account_changed',
              label: 'Account changed',
              timing: 'afterSave',
              startsOn: 'update',
              condition: 'read',
              permissions: [],
              messages: [{ kind: 'email', name: 'Tell owner', limit: 'SingleEmail' }],
            },
          ],
          triggers: [],
        },
      ],
    });
    r.org.emailLimits = { SingleEmail: { Max: 15, Remaining: 0 } };

    const outcome = await undone(r, {
      deps: { readAutomation: sending },
      request: { acceptAutomation: true },
    });

    expect(outcome).toMatchObject({
      undone: false,
      refusal: {
        code: 'EMAILS',
        message: expect.stringMatching(
          /^This undo would make DEV-ED send about 1 single email, 0 of 15 left today: .*then undo the rewind again\. No record was written\.$/,
        ) as unknown,
      },
    });
    expect(stateOf(r.org)).toEqual(before);
    expect((await lastRewindOf(r))?.undoneAt).toBeUndefined();
  });

  it('refuses an undo that would take more requests than the org has left today', async () => {
    const r = await rewound();
    const before = stateOf(r.org);
    r.org.limits = { Max: 15_000, Remaining: 8 };

    const outcome = await undone(r);

    expect(outcome).toMatchObject({
      undone: false,
      refusal: {
        code: 'API_BUDGET',
        message: expect.stringMatching(
          /^This undo takes about \d+ API requests; DEV-ED has 8 of its 15000 left today/,
        ) as unknown,
      },
    });
    expect(stateOf(r.org)).toEqual(before);
  });
});

describe('undoCheckpoint: stopped', () => {
  it('stopped before it writes, throws and leaves the rewind offered; stopped part way, leaves it offered too, and the next undo takes up the rest', async () => {
    const r = await rewound();
    const before = stateOf(r.org);
    const early = new AbortController();
    early.abort();
    await expect(undone(r, { deps: { signal: early.signal } })).rejects.toBeInstanceOf(UndoStopped);
    expect(stateOf(r.org)).toEqual(before);
    expect((await lastRewindOf(r))?.undoneAt).toBeUndefined();

    // Stopped once the undo wrote: after its first update.
    const midway = new AbortController();
    r.org.afterUpdate = () => {
      r.org.afterUpdate = undefined;
      midway.abort();
    };
    const part = resultOf(await undone(r, { deps: { signal: midway.signal } }));
    expect(part.status).toBe('cancelled');
    expect((await lastRewindOf(r))?.undoneAt).toBeUndefined();
    expect((await r.store.list())[0]?.undo?.rewindId).toBe(r.rewind.rewindId);

    const rest = resultOf(await undone(r));
    expect(rest.status).toBe('success');
    expect(stateOf(r.org)).toEqual(r.beforeRewind);
    expect((await lastRewindOf(r))?.undoneAt).toBeDefined();
  });
});

/*
 * An undo after a DataOps masking or erasure of the org: what the rewind
 * deleted sat in the recycle bin while it ran, and comes back as it was.
 */
describe('undoCheckpoint, after a masking or an erasure since the rewind', () => {
  const MASKED_AT = REWOUND + 60_000;

  /** What a DataOps run of the org kept as it ended, `at` on this machine's clock. */
  async function kept(r: Rewound, change: DataChange, at = MASKED_AT): Promise<void> {
    await markDataChange(ORG_ID, change, { root: r.store.root, now: new Date(at) });
  }

  it('is refused before its first write, naming the fields it would bring back and none it does not write, with the way to accept it', async () => {
    const r = await rewound();
    // The rewind deleted an account and its contact made since, and gave an account its name back.
    await kept(r, { kind: 'masked', fields: ['Contact.LastName', 'Account.Name', 'Lead.Email'] });
    const before = stateOf(r.org);
    const writes = writesOf(r.org);

    const outcome = await undone(r);

    if (outcome.undone) throw new Error('undone');
    expect(outcome.refusal).toEqual({
      code: 'REWIND_PREDATES_ERASURE',
      message:
        'DataOps masked Account.Name, Contact.LastName in DEV-ED on 2026-10-22 14:09 UTC, after ' +
        'this rewind: its undo would bring back values from before the masking. Undo refused; ' +
        'accept it in the Undo box of the Checkpoint panel, or give --accept-unmask to ' +
        'sandforge checkpoint undo, to undo the rewind all the same. No record was written.',
      reasons: [
        {
          code: 'maskedSince',
          names: ['Account.Name', 'Contact.LastName'],
          at: new Date(MASKED_AT).toISOString(),
        },
      ],
    });
    expect(outcome.alsoRefused).toBeUndefined();
    expect(writes()).toEqual({ updates: 0, deletes: 0, undeletes: 0 });
    expect(stateOf(r.org)).toEqual(before);
    expect((await lastRewindOf(r))?.undoneAt).toBeUndefined();
  });

  it('names a field its owner stopped comparing too: the recycle bin gives it back with the record, compared or not', async () => {
    const r = await rewound(false, false, ['Contact.LastName']);
    await kept(r, { kind: 'masked', fields: ['Contact.LastName'] });

    const outcome = await undone(r);

    if (outcome.undone) throw new Error('undone');
    expect(outcome.refusal.code).toBe('REWIND_PREDATES_ERASURE');
    expect(outcome.refusal.message).toContain('DataOps masked Contact.LastName in DEV-ED');
  });

  /** The rewind to a checkpoint of accounts alone, one deleted with the contact made under it. */
  const accountsAlone = (): Promise<Rewound> => rewound(false, false, [], ['Account']);

  it('names a field of an object outside the checkpoint whose records went with those the rewind deleted: they come back with them', async () => {
    const r = await accountsAlone();
    expect(r.org.inBin('Contact').map((row) => row.LastName)).toContain('New');
    await kept(r, { kind: 'masked', fields: ['Contact.LastName'] });
    const before = stateOf(r.org);

    const outcome = await undone(r);

    if (outcome.undone) throw new Error('undone');
    expect(outcome.refusal.code).toBe('REWIND_PREDATES_ERASURE');
    expect(outcome.refusal.message).toMatch(
      /^DataOps masked Contact\.LastName in DEV-ED on .*, after this rewind: its undo would bring back /,
    );
    expect(stateOf(r.org)).toEqual(before);

    resultOf(await undone(r, { request: { acceptUnmask: true } }));
    expect(r.org.all('Contact').map((row) => row.LastName)).toContain('New');
  });

  it('names it after a rewind whose journal names none, written before it did, as the recycle bin holds it, and an object of which it holds none not at all', async () => {
    const r = await accountsAlone();
    await kept(r, { kind: 'masked', fields: ['Contact.LastName', 'Task.Description'] });
    const journal = join(rewindDirOf(r.folder, r.rewind.rewindId), 'journal.ndjson');
    writeFileSync(journal, readFileSync(journal, 'utf8').replace(/,"outside":\[[^\]]*\]/g, ''));

    const outcome = await undone(r);

    if (outcome.undone) throw new Error('undone');
    expect(outcome.refusal.message).toMatch(
      /^DataOps masked Contact\.LastName in .* its undo would bring back /,
    );
    expect(outcome.refusal.message).not.toContain('Task');
    resultOf(await undone(r, { request: { acceptUnmask: true } }));
  });

  /** As {@link accountsAlone}, a task under that contact: two levels under the account. */
  const withTask = (): Promise<Rewound> => rewound(false, false, [], ['Account'], true);
  const TASK = 'Task.Description';

  it('names a field of an object deeper than its journal, whose records the recycle bin holds since the rewind: they come back with the contact', async () => {
    const r = await withTask();
    expect(r.org.inBin('Task').map((row) => row.Description)).toEqual(['New']);
    await kept(r, { kind: 'masked', fields: [TASK] });

    const outcome = await undone(r);

    if (outcome.undone) throw new Error('undone');
    expect(outcome.refusal.message).toMatch(
      /^DataOps masked Task\.Description in DEV-ED on .*, after this rewind: its undo would bring back /,
    );
    expect(outcome.refusal.message).not.toContain('may bring back');
    resultOf(await undone(r, { request: { acceptUnmask: true } }));
    expect(r.org.all('Task').map((row) => row.Description)).toEqual(['New']);
  });

  it('asks nothing of an object deeper than its journal when the recycle bin holds none of it from the rewind: what its owner deleted on their own stays there', async () => {
    const r = await withTask();
    r.org.purge(task(1));
    clock = REWOUND + 30_000;
    r.org.add('Task', { Id: task(2), Description: 'Alone', WhoId: contact(1) });
    r.org.trash('Task', task(2), COLLEAGUE);
    await kept(r, { kind: 'masked', fields: [TASK] });

    resultOf(await undone(r));

    expect(r.org.all('Contact').map((row) => row.LastName)).toContain('New');
    expect(r.org.inBin('Task').map((row) => row.Description)).toEqual(['Alone']);
  });

  it('says it may still, of an object the org would not answer for', async () => {
    const r = await withTask();
    await kept(r, { kind: 'masked', fields: [TASK] });
    const queryDeleted = r.org.queryDeleted.bind(r.org);
    r.org.queryDeleted = async (soql) => {
      if (/ FROM Task /.test(soql)) throw new Error('INVALID_FIELD: No such column');
      return queryDeleted(soql);
    };

    const outcome = await undone(r);

    if (outcome.undone) throw new Error('undone');
    expect(outcome.refusal.message).toContain(
      `DataOps masked ${TASK} in DEV-ED on 2026-10-22 14:09 UTC, after this rewind: its undo may ` +
        'bring back values from before the masking, on records outside the checkpoint deleted ' +
        'with those the rewind deleted. Undo refused;',
    );
    resultOf(await undone(r, { request: { acceptUnmask: true } }));
  });

  it('counts again a masking of an object deeper than its journal, given back by its own restore, whose masked values it brings back', async () => {
    const r = await withTask();
    const masking = {
      fields: [TASK, 'Lead.Email'],
      run: 'run-1',
      rows: { Task: '1-a1', Lead: '1-a1' },
    };
    await kept(r, { kind: 'masked', ...masking }, PREVIEWED);
    await kept(r, { kind: 'restored', ...masking }, MASKED_AT);

    resultOf(await undone(r));

    await expect(dataChangesOf(r.folder, r.store.root)).resolves.toMatchObject([
      { kind: 'masked', fields: [TASK] },
    ]);
  });

  it('names, of what ended after the list accepted, only the objects the recycle bin holds', async () => {
    const r = await withTask();
    r.org.purge(task(1));
    await kept(r, { kind: 'masked', fields: ['Contact.LastName'] });
    await kept(r, { kind: 'masked', fields: ['Contact.Email', TASK] }, MASKED_AT + 60_000);

    const outcome = await undone(r, {
      request: { acceptUnmask: true, maskedShownAt: new Date(MASKED_AT).toISOString() },
    });

    if (outcome.undone) throw new Error('undone');
    expect(outcome.refusal.message).toMatch(
      /^DataOps masked Contact\.Email in DEV-ED on .*, after the list you accepted was read: /,
    );
    expect(outcome.refusal.reasons).toMatchObject([
      { code: 'maskedSince', names: ['Contact.Email'], afterList: true },
    ]);
  });

  it('goes through once the masking is accepted, which an erasure’s acceptance is not', async () => {
    const r = await rewound();
    await kept(r, { kind: 'masked', fields: ['Contact.LastName'] });

    const other = await undone(r, { request: { acceptErased: true } });
    expect(other.undone).toBe(false);

    resultOf(await undone(r, { request: { acceptUnmask: true } }));
    expect(stateOf(r.org)).toEqual(r.beforeRewind);
  });

  it('is refused for what ended after the list that was accepted, naming that alone, and goes through on the new one', async () => {
    const r = await rewound();
    const LATER = MASKED_AT + 60_000;
    const shownAt = (at: number): string => new Date(at).toISOString();
    await kept(r, { kind: 'masked', fields: ['Contact.LastName'] });
    await kept(r, { kind: 'erased', objects: ['Contact'] });
    const listed = {
      acceptUnmask: true,
      maskedShownAt: shownAt(MASKED_AT),
      acceptErased: true,
      erasedShownAt: shownAt(MASKED_AT),
    };
    await kept(r, { kind: 'masked', fields: ['Account.Name'] }, LATER);
    const before = stateOf(r.org);

    const outcome = await undone(r, { request: listed });

    if (outcome.undone) throw new Error('undone');
    expect(outcome.refusal.code).toBe('REWIND_PREDATES_ERASURE');
    expect(outcome.refusal.message).toMatch(
      /^DataOps masked Account\.Name in DEV-ED on .*, after the list you accepted was read: /,
    );
    expect(outcome.refusal.message).not.toContain('Contact.LastName');
    expect(outcome.refusal.message).not.toContain('--accept-unmask');
    expect(outcome.refusal.message).not.toContain('erased');
    expect(outcome.refusal.reasons).toEqual([
      { code: 'maskedSince', names: ['Account.Name'], at: shownAt(LATER), afterList: true },
    ]);
    expect(stateOf(r.org)).toEqual(before);

    await kept(r, { kind: 'erased', objects: ['Lead'] }, LATER);
    const both = await undone(r, { request: { ...listed, maskedShownAt: shownAt(LATER) } });
    if (both.undone) throw new Error('undone');
    // The erasure of the contacts was accepted: what is new is that of the leads.
    expect(both.refusal.message).toContain("DataOps erased a person's records from DEV-ED (Lead)");
    expect(both.refusal.message).not.toContain('masked');

    resultOf(
      await undone(r, {
        request: { ...listed, maskedShownAt: shownAt(LATER), erasedShownAt: shownAt(LATER) },
      }),
    );
    expect(stateOf(r.org)).toEqual(r.beforeRewind);
  });

  it('is refused after an erasure, whatever objects it found the person in: the recycle bin was not looked at', async () => {
    const r = await rewound();
    await kept(r, { kind: 'erased', objects: ['Lead'] });

    const outcome = await undone(r, { request: { acceptUnmask: true } });

    if (outcome.undone) throw new Error('undone');
    expect(outcome.refusal.code).toBe('REWIND_PREDATES_ERASURE');
    expect(outcome.refusal.message).toBe(
      "DataOps erased a person's records from DEV-ED (Lead) on 2026-10-22 14:09 UTC, after this " +
        'rewind: its undo may bring them back from the recycle bin or give them their values ' +
        'back. Undo refused; accept it in the Undo box of the Checkpoint panel, or give ' +
        '--accept-erased to sandforge checkpoint undo, to undo the rewind all the same. No ' +
        'record was written.',
    );
    resultOf(await undone(r, { request: { acceptErased: true } }));
  });

  it('says both at once, with both options, and what else its gate refuses it for', async () => {
    const r = await rewound();
    await kept(r, { kind: 'masked', fields: ['Contact.LastName'] });
    await kept(r, { kind: 'erased', objects: ['Contact'] });

    const outcome = await undone(r, {
      deps: { readAutomation: automationOf({ unread: [{ part: 'flows', reason: 'no answer' }] }) },
    });

    if (outcome.undone) throw new Error('undone');
    expect(outcome.refusal.message).toContain(
      'or give --accept-unmask and --accept-erased to sandforge checkpoint undo',
    );
    expect(outcome.alsoRefused?.map((refusal) => refusal.code)).toEqual(['AUTOMATION']);
  });

  it.each([
    [
      'that ended before the rewind began: its undo gives masked values',
      PREVIEWED,
      'Contact.LastName',
    ],
    ['of an object it writes nothing of', MASKED_AT, 'Lead.Email'],
  ])('goes through as before after a masking %s', async (_, at, field) => {
    const r = await rewound();
    await kept(r, { kind: 'masked', fields: [field] }, at);

    resultOf(await undone(r));
    expect(stateOf(r.org)).toEqual(r.beforeRewind);
  });

  it('is held by a masking of accounts since for their fields alone, contacts masked before the rewind left out', async () => {
    const r = await rewound();
    await kept(r, { kind: 'masked', fields: ['Contact.LastName'] }, PREVIEWED);
    await kept(r, { kind: 'masked', fields: ['Account.Name'] });

    const outcome = await undone(r);

    if (outcome.undone) throw new Error('undone');
    expect(outcome.refusal.message).toContain('DataOps masked Account.Name in DEV-ED');
    expect(outcome.refusal.message).not.toContain('Contact');
  });

  it('counts a masking again that held as the rewind ran, given back since, before it writes the masked values back, and not when it is refused', async () => {
    const r = await rewound();
    const masking = {
      fields: ['Contact.LastName', 'Account.Name', 'Lead.Email'],
      run: 'run-1',
      rows: { Contact: '3-a1', Account: '3-a1', Lead: '1-a1' },
    };
    await kept(r, { kind: 'masked', ...masking }, PREVIEWED);
    await kept(r, { kind: 'restored', ...masking }, MASKED_AT);
    const marks = (): Promise<DataChangeMark[]> => dataChangesOf(r.folder, r.store.root);
    const unread = { unread: [{ part: 'flows' as const, reason: 'no answer' }] };
    const refused = await undone(r, { deps: { readAutomation: automationOf(unread) } });
    expect(refused.undone).toBe(false);
    await expect(marks()).resolves.toEqual([]);

    let atFirstWrite: DataChangeMark[] = [];
    const undelete = async (ids: readonly string[]): ReturnType<typeof r.org.undelete> => {
      if (atFirstWrite.length === 0) atFirstWrite = await marks();
      return r.org.undelete([...ids]);
    };
    resultOf(await undone(r, { deps: { undelete } }));

    expect(stateOf(r.org)).toEqual(r.beforeRewind);
    // The leads it writes nothing of are left out.
    const counted = [{ kind: 'masked', fields: ['Contact.LastName', 'Account.Name'] }];
    expect(atFirstWrite).toMatchObject(counted);
    await expect(marks()).resolves.toMatchObject(counted);
  });

  it('goes through as before once the masking’s own restore put every record back', async () => {
    const r = await rewound();
    const masking = { fields: ['Contact.LastName'], run: 'run-1', rows: { Contact: '3-a1' } };
    await kept(r, { kind: 'masked', ...masking });
    await kept(r, { kind: 'restored', ...masking }, MASKED_AT + 60_000);

    resultOf(await undone(r));
    expect(stateOf(r.org)).toEqual(r.beforeRewind);
  });
});
