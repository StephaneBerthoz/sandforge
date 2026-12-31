import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  EMPTY_ORG_ID,
  MemoryEmptyOrg,
  SALES,
  emptySalesSpecs,
} from '../../../test/memoryEmptyOrg.js';
import { storageWrittenDirOf } from '../../forge/storageWritten.js';
import { callsOutIn } from '../../sync/callsOut.js';
import { JOBS_SETTLED_FOLDER } from '../../sync/settledJobs.js';
import { runEmptyAct, previewEmptyAct, undoEmptyAct, type EmptyActContext } from './emptyAct.js';
import { EmptyJournalStore } from './emptyJournal.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/**
 * The undo of an emptying whose last delete got no answer: its process was
 * killed during the call, or the connection broke, and the org goes on with
 * it. Undone meanwhile, the emptying ended as undone on records the org had
 * yet to delete, and no later undo looked for them.
 */

const CONTACTS = [SALES.contact1, SALES.contact2, SALES.contactAlone];

let root: string;
/** This machine's clock and the org's. */
let clock: number;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sandforge-empty-underway-'));
  clock = Date.parse('2026-11-12T10:00:00.000Z');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A process of its own over the org: what another one held went with it. */
function processOf(org: MemoryEmptyOrg, extra: Partial<EmptyActContext> = {}): EmptyActContext {
  return {
    org,
    orgId: 'org-1',
    orgName: 'dev',
    username: 'admin@example.invalid',
    registered: { orgType: 'Sandbox' },
    store: new EmptyJournalStore(root),
    lock: () => ({ lock: { organizationId: 'org-1', release: () => undefined } }) as never,
    automation: {
      readAutomation: async (objects) => ({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      }),
      readLimits: async () => ({}),
      readDeliverability: async () => ({ reading: { unread: 'not read in a test' }, requests: 0 }),
      muteOrg: async () => {
        throw new Error('no mute in this test');
      },
    },
    askGuard: async () => ({ decision: 'allowed' }),
    now: () => new Date(clock),
    operationId: 'op-1',
    tool: 'cli',
    ...extra,
  };
}

function contactsOrg(): MemoryEmptyOrg {
  return new MemoryEmptyOrg(emptySalesSpecs(), { now: () => clock });
}

/** Empty an object, as confirmed by a dry run of it. */
async function emptyObject(
  org: MemoryEmptyOrg,
  objectApiName: string,
  extra: Partial<EmptyActContext> = {},
): ReturnType<typeof runEmptyAct> {
  const context = processOf(org, extra);
  const preview = await previewEmptyAct(context, {
    request: { mode: 'objects', objects: [objectApiName] },
    deleteMode: 'recycle',
    accord: {},
  });
  if (!preview.previewed) throw new Error(preview.refusal.message);
  return runEmptyAct(context, { confirmed: preview.kept, accord: {} });
}

const emptyContacts = (
  org: MemoryEmptyOrg,
  extra: Partial<EmptyActContext> = {},
): ReturnType<typeof runEmptyAct> => emptyObject(org, 'Contact', extra);

/** Empty the contacts in a process killed once its delete is out: the org has the call, and has yet to run it. */
async function killedDuringItsDelete(org: MemoryEmptyOrg): Promise<string> {
  const sent = new Promise<void>((out) => {
    vi.spyOn(org, 'destroy').mockImplementationOnce(() => {
      out();
      return new Promise(() => undefined);
    });
  });
  void emptyContacts(org);
  await sent;
  const [run] = await new EmptyJournalStore(root).runsOf(EMPTY_ORG_ID);
  return run.runId;
}

describe('what an emptying, and its undo, leave noted for a rewind of the org', () => {
  const noted = (): Array<Record<string, unknown>> =>
    callsOutIn(EMPTY_ORG_ID).map(({ by, doing, objectApiName, rows }) => ({
      by,
      doing,
      objectApiName,
      rows,
    }));

  it('is the delete an emptying was killed during, and nothing of one that went through', async () => {
    const org = contactsOrg();
    await killedDuringItsDelete(org);
    const call = { by: 'empty', doing: 'delete', objectApiName: 'Contact', rows: 3 };
    expect(noted()).toEqual([call]);

    // Another emptying, over the records the org had yet to delete.
    rmSync(root, { recursive: true, force: true });
    const run = await emptyContacts(org);

    expect(run.ran && run.result.status).toBe('success');
    expect(noted()).toEqual([call]);
  });

  it('is the undelete its undo was killed during, dated by when it went', async () => {
    const org = contactsOrg();
    const run = await emptyContacts(org);
    if (!run.ran) throw new Error(run.refusal.message);
    expect(noted()).toEqual([]);
    clock += 60_000;
    const sent = new Promise<void>((out) => {
      vi.spyOn(org, 'undelete').mockImplementationOnce(() => {
        out();
        return new Promise(() => undefined);
      });
    });

    void undoEmptyAct(processOf(org), { runId: run.result.runId, accord: {} });
    await sent;

    expect(callsOutIn(EMPTY_ORG_ID)).toEqual([
      {
        by: 'emptyUndo',
        doing: 'undelete',
        objectApiName: 'Contact',
        rows: 3,
        at: new Date(clock).toISOString(),
        sent: CONTACTS.map((id) => ({ id, fields: [], digest: '' })),
      },
    ]);
  });

  /** The method of the org the next call of goes out in a process killed meanwhile, once `start` is under way. */
  const killedDuring = async (
    org: MemoryEmptyOrg,
    method: 'undelete' | 'update',
    start: () => unknown,
  ): Promise<void> => {
    const sent = new Promise<void>((out) => {
      vi.spyOn(org, method).mockImplementationOnce(() => {
        out();
        return new Promise(() => undefined);
      });
    });
    void start();
    await sent;
  };
  const undo = (org: MemoryEmptyOrg, runId: string): ReturnType<typeof undoEmptyAct> =>
    undoEmptyAct(processOf(org), { runId, accord: {} });

  it('is nothing of an undo that was killed once the next one found what its call brought back', async () => {
    const org = contactsOrg();
    const run = await emptyContacts(org);
    if (!run.ran) throw new Error(run.refusal.message);
    const { runId } = run.result;
    await killedDuring(org, 'undelete', () => undo(org, runId));
    // The org goes on with the call, which nothing answers any more.
    await org.memory.undelete(CONTACTS);

    const second = await undo(org, runId);

    expect(second.ran && second.result.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', undeleted: 0, alreadyBack: 3 }),
    ]);
    expect(noted()).toEqual([]);
  });

  it('stays the call the undo was killed during while the next one brings its records back itself', async () => {
    const org = contactsOrg();
    const run = await emptyContacts(org);
    if (!run.ran) throw new Error(run.refusal.message);
    const { runId } = run.result;
    await killedDuring(org, 'undelete', () => undo(org, runId));

    const second = await undo(org, runId);

    expect(second.ran && second.result.status).toBe('success');
    // Nothing says the org is through with it: it may still run.
    expect(noted()).toEqual([
      { by: 'emptyUndo', doing: 'undelete', objectApiName: 'Contact', rows: 3 },
    ]);
  });

  it('is nothing of an undo killed as it gave a status back once the next one finds it given', async () => {
    const org = contactsOrg();
    const run = await emptyObject(org, 'Order');
    if (!run.ran) throw new Error(run.refusal.message);
    const { runId } = run.result;
    await killedDuring(org, 'update', () => undo(org, runId));
    expect(noted()).toEqual([
      { by: 'emptyUndo', doing: 'update', objectApiName: 'Order', rows: 1 },
    ]);
    await org.memory.update('Order', [{ Id: SALES.activatedOrder, Status: 'Activated' }]);

    const second = await undo(org, runId);

    expect(second.ran && second.result.status).toBe('success');
    expect(noted()).toEqual([]);
  });

  it('is nothing of an emptying that was killed once a resume of it found its records gone', async () => {
    const org = contactsOrg();
    const runId = await killedDuringItsDelete(org);
    await org.memory.destroy('Contact', CONTACTS);

    const resumed = await runEmptyAct(processOf(org), { resumeRunId: runId, accord: {} });

    expect(resumed.ran && resumed.result.passes).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', deleted: 0, gone: 3 }),
    ]);
    expect(noted()).toEqual([]);
  });

  it('is nothing of an emptying killed as it set an order back to Draft once a resume of it finds it there', async () => {
    const org = contactsOrg();
    await killedDuring(org, 'update', () => emptyObject(org, 'Order'));
    expect(noted()).toEqual([{ by: 'empty', doing: 'update', objectApiName: 'Order', rows: 1 }]);
    await org.memory.update('Order', [{ Id: SALES.activatedOrder, Status: 'Draft' }]);
    const [{ runId }] = await new EmptyJournalStore(root).runsOf(EMPTY_ORG_ID);

    const resumed = await runEmptyAct(processOf(org), { resumeRunId: runId, accord: {} });

    expect(resumed.ran && resumed.result.status).toBe('success');
    expect(noted()).toEqual([]);
  });

  it('stays the delete an emptying was killed during when its resume deletes the records itself', async () => {
    const org = contactsOrg();
    const runId = await killedDuringItsDelete(org);

    const resumed = await runEmptyAct(processOf(org), { resumeRunId: runId, accord: {} });

    expect(resumed.ran && resumed.result.status).toBe('success');
    expect(noted()).toEqual([{ by: 'empty', doing: 'delete', objectApiName: 'Contact', rows: 3 }]);
  });
});

describe('the undo of an emptying whose delete got no answer', () => {
  it('waits for the call the org may still be running, then brings back what it deleted', async () => {
    const org = contactsOrg();
    const runId = await killedDuringItsDelete(org);

    clock += 5_000;
    const early = await undoEmptyAct(processOf(org), { runId, accord: {} });
    // The org goes on with the call, which nothing answers any more.
    await org.memory.destroy('Contact', CONTACTS);

    expect(early).toEqual({
      ran: false,
      refusal: {
        code: 'RUN_WRITING',
        message: expect.stringContaining('3 Contact record(s): their delete got no answer'),
        retryAt: '2026-11-12T10:10:00Z',
      },
    });

    clock += 10 * 60_000;
    const undone = await undoEmptyAct(processOf(org), { runId, accord: {} });

    expect(undone.ran && undone.result.status).toBe('success');
    expect(org.live('Contact')).toEqual(CONTACTS);
  });

  it('names the job the org would not let be read, and goes at the word that it has ended', async () => {
    const JOB = '750000000000001AAA';
    const org = contactsOrg();
    const runId = await killedDuringItsDelete(org);
    const journal = await new EmptyJournalStore(root).open(EMPTY_ORG_ID, runId);
    await journal.call('Contact', { job: JOB });
    await org.memory.destroy('Contact', CONTACTS);
    const ingestJobs = {
      bulk2: {
        job: () => ({
          check: () => Promise.reject(new Error('INSUFFICIENT_ACCESS: not your job')),
        }),
      },
    } as unknown as NonNullable<EmptyActContext['org']['ingestJobs']>;
    Object.assign(org, { ingestJobs });
    // Priced to have ended long ago, but the org will not say so.
    clock += 24 * 60 * 60_000;

    const waits = await undoEmptyAct(processOf(org), { runId, accord: {} });

    expect(waits).toEqual({
      ran: false,
      refusal: {
        code: 'RUN_WRITING',
        message: expect.stringContaining(JOB),
        unreadJobs: [JOB],
      },
    });
    expect(org.live('Contact')).toEqual([]);

    const undone = await undoEmptyAct(processOf(org), {
      runId,
      accord: {},
      acceptUnreadJobs: [JOB],
    });
    rmSync(join(dirname(storageWrittenDirOf()), JOBS_SETTLED_FOLDER), {
      recursive: true,
      force: true,
    });

    expect(undone.ran && undone.result.status).toBe('success');
    expect(org.live('Contact')).toEqual(CONTACTS);
  });

  it('brings back what a call deleted before the connection broke, though the run then found it gone', async () => {
    const org = contactsOrg();
    vi.spyOn(org, 'destroy').mockImplementationOnce(async (objectApiName, ids) => {
      await org.memory.destroy(objectApiName, ids);
      throw new Error('socket hang up');
    });
    const run = await emptyContacts(org);
    if (!run.ran) throw new Error(run.refusal.message);
    expect(run.result.passes).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', deleted: 0, gone: 3 }),
    ]);
    expect(run.result.undo).toEqual({ offered: true });

    // Every record it named is told gone since: there is nothing to wait for.
    const undone = await undoEmptyAct(processOf(org), { runId: run.result.runId, accord: {} });

    expect(undone.ran && undone.result.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', planned: 3, undeleted: 3 }),
    ]);
    expect(org.live('Contact')).toEqual(CONTACTS);
  });

  it('brings back what the killed run deleted once a resume of it found it gone', async () => {
    const org = contactsOrg();
    const runId = await killedDuringItsDelete(org);
    await org.memory.destroy('Contact', CONTACTS);
    clock += 5_000;
    const resumed = await runEmptyAct(processOf(org), { resumeRunId: runId, accord: {} });
    expect(resumed.ran && resumed.result.status).toBe('success');
    expect(resumed.ran && resumed.result.undo).toEqual({ offered: true });

    const undone = await undoEmptyAct(processOf(org), { runId, accord: {} });

    expect(undone.ran && undone.result.status).toBe('success');
    expect(org.live('Contact')).toEqual(CONTACTS);
  });

  it('offers its undo to a run whose every delete broke, once the org cannot be running them: it may have deleted', async () => {
    const org = contactsOrg();
    vi.spyOn(org, 'destroy').mockRejectedValue(new Error('socket hang up'));
    const run = await emptyContacts(org);
    if (!run.ran) throw new Error(run.refusal.message);

    expect(run.result.status).toBe('failure');
    expect(run.result.undo).toEqual({ offered: true });
    expect(await undoEmptyAct(processOf(org), { runId: run.result.runId, accord: {} })).toEqual({
      ran: false,
      refusal: expect.objectContaining({ code: 'RUN_WRITING', retryAt: '2026-11-12T10:10:00Z' }),
    });
    // Another emptying would let its journal go, and with it what to bring back.
    const other = await emptyContacts(org);
    expect(!other.ran && other.refusal.code).toBe('OPEN_RUN');
  });

  it('asks for nothing of a run the org refused in its own words', async () => {
    const org = contactsOrg();
    const refused = Object.assign(new Error('session expired'), {
      errorCode: 'INVALID_SESSION_ID',
    });
    vi.spyOn(org, 'destroy').mockRejectedValue(refused);
    const run = await emptyContacts(org);

    expect(run.ran && run.result.status).toBe('failure');
    expect(run.ran && run.result.undo).toEqual({ offered: false, why: 'nothingDeleted' });
  });
});

describe('the undo of an emptying whose update to Draft got no answer', () => {
  const ORDER = { Id: SALES.activatedOrder, Status: 'Draft' };
  const statusOf = (org: MemoryEmptyOrg): unknown =>
    org.memory.all('Order').find((row) => row.Id === SALES.activatedOrder)?.Status;

  it('waits for it, says until when, then gives the order the status it had', async () => {
    const org = contactsOrg();
    const sent = new Promise<void>((out) => {
      vi.spyOn(org, 'update').mockImplementationOnce(() => {
        out();
        return new Promise(() => undefined);
      });
    });
    void emptyObject(org, 'Order');
    await sent;
    const [{ runId }] = await new EmptyJournalStore(root).runsOf(EMPTY_ORG_ID);

    clock += 5_000;
    const early = await undoEmptyAct(processOf(org), { runId, accord: {} });
    // The org goes on with the update, which nothing answers any more.
    await org.memory.update('Order', [ORDER]);

    expect(early).toEqual({
      ran: false,
      refusal: {
        code: 'RUN_WRITING',
        message: expect.stringContaining(
          'cut off as it set records to Draft, and the org may not be through: ' +
            '1 Order record(s): their update got no answer',
        ),
        retryAt: '2026-11-12T10:10:00Z',
      },
    });
    expect(!early.ran && early.refusal.message).toMatch(
      /they would be set to Draft after it\. Nothing was brought back\.$/,
    );

    clock += 10 * 60_000;
    const undone = await undoEmptyAct(processOf(org), { runId, accord: {} });

    expect(undone.ran && undone.result.status).toBe('success');
    expect(statusOf(org)).toBe('Activated');
  });

  it('is offered though nothing was deleted: the org may set the order to Draft after the run', async () => {
    const org = contactsOrg();
    vi.spyOn(org, 'update').mockRejectedValueOnce(new Error('socket hang up'));
    vi.spyOn(org, 'destroy').mockRejectedValue(
      Object.assign(new Error('session expired'), { errorCode: 'INVALID_SESSION_ID' }),
    );
    const run = await emptyObject(org, 'Order');
    if (!run.ran) throw new Error(run.refusal.message);
    expect(run.result.undo).toEqual({ offered: true });
    await org.memory.update('Order', [ORDER]);

    clock += 10 * 60_000;
    const undone = await undoEmptyAct(processOf(org), { runId: run.result.runId, accord: {} });

    expect(undone.ran && undone.result.status).toBe('success');
    expect(statusOf(org)).toBe('Activated');
  });

  it('waits for nothing once the org answered it, or refused it in its own words', async () => {
    const org = contactsOrg();
    vi.spyOn(org, 'destroy').mockImplementationOnce(async (...sent) => {
      await org.memory.destroy(...sent);
      throw new Error('socket hang up');
    });
    const run = await emptyObject(org, 'Order');
    if (!run.ran) throw new Error(run.refusal.message);

    const undone = await undoEmptyAct(processOf(org), { runId: run.result.runId, accord: {} });

    expect(undone.ran && undone.result.status).toBe('success');
    expect(statusOf(org)).toBe('Activated');
  });
});
