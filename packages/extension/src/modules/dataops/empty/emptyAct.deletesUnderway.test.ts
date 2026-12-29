import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  EMPTY_ORG_ID,
  MemoryEmptyOrg,
  SALES,
  emptySalesSpecs,
} from '../../../test/memoryEmptyOrg.js';
import { callsOutIn } from '../../sync/callsOut.js';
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

/** Empty the contacts, as confirmed by a dry run of them. */
async function emptyContacts(
  org: MemoryEmptyOrg,
  extra: Partial<EmptyActContext> = {},
): ReturnType<typeof runEmptyAct> {
  const context = processOf(org, extra);
  const preview = await previewEmptyAct(context, {
    request: { mode: 'objects', objects: ['Contact'] },
    deleteMode: 'recycle',
    accord: {},
  });
  if (!preview.previewed) throw new Error(preview.refusal.message);
  return runEmptyAct(context, { confirmed: preview.kept, accord: {} });
}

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
      },
    ]);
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
