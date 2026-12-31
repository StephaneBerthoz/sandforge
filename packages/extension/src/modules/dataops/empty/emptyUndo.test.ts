import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MemoryEmptyOrg, SALES, emptySalesSpecs, fakeId } from '../../../test/memoryEmptyOrg.js';
import { RULE_WORDS, RULE_WORDS_SAID } from '../../../test/refusalSaid.js';
import {
  EmptyJournalStore,
  JOURNAL_FILE,
  newEmptyRunId,
  type EmptyJournal,
} from './emptyJournal.js';
import { NOT_UNDELETABLE_WORDS } from '../../../core/removal/recycleBin.js';
import { emptyPasses } from './emptyRun.js';
import { undoAddsOf, undoCallsOf, undoEmpty, undoWritesOf } from './emptyUndo.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const ORG = '00D000000000001AAA';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sandforge-empty-undo-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function journalOf(
  org: MemoryEmptyOrg,
  passes: Array<{ objectApiName: string; records?: number }>,
  toDraftAlong: Array<{ objectApiName: string; condition?: string }> = [],
): Promise<EmptyJournal> {
  const at = new Date(org.nowMs);
  return new EmptyJournalStore(root).begin(ORG, {
    runId: newEmptyRunId(at),
    orgName: 'dev',
    startedAt: at.toISOString(),
    readAt: at.toISOString(),
    previewId: 'ep-1',
    mode: 'objects',
    deleteMode: 'recycle',
    request: { mode: 'objects', objects: passes.map((pass) => pass.objectApiName) },
    passes,
    toDraftAlong,
    beforeParent: [],
  });
}

describe('undoEmpty', () => {
  it('brings back the passes in the reverse of their order: a case after the account it names', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs(), {
      // Here the case comes back with its account: the org's answer either way.
      facts: { childDeletedAloneThenParentLimbo: false },
    });
    const journal = await journalOf(org, [
      { objectApiName: 'Case', records: 1 },
      { objectApiName: 'Contact', records: 3 },
    ]);
    await emptyPasses({ org: { deletion: org, ids: org }, journal, resumed: false });
    await journal.ended('success', [], new Date());
    const undelete = vi.spyOn(org, 'undelete');

    const outcome = await undoEmpty({ org, undelete: (ids) => org.undelete(ids), journal });

    expect(outcome.status).toBe('success');
    expect(undelete.mock.calls.map((call) => call[0][0].slice(0, 3))).toEqual(['003', '500']);
    expect(org.live('Case')).toEqual([SALES.caseOfAccount2]);
  });

  it('reads, after a stop of the process, the ids of the pass its journal left unanswered', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs());
    const journal = await journalOf(org, [{ objectApiName: 'Contact', records: 3 }]);
    // The answers of the deletes never reached the journal: the process stopped.
    vi.spyOn(journal, 'settled').mockResolvedValue();
    await emptyPasses({ org: { deletion: org, ids: org }, journal, resumed: false });
    expect(org.live('Contact')).toEqual([]);

    const outcome = await undoEmpty({ org, undelete: (ids) => org.undelete(ids), journal });

    expect(outcome.status).toBe('success');
    expect(org.live('Contact')).toHaveLength(3);
  });

  it('counts brought back what a parent it brought back later took back with it', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs());
    const journal = await journalOf(org, [
      { objectApiName: 'Account', records: 2 },
      { objectApiName: 'Contact', records: 3 },
    ]);
    // The account went with its contacts; the journal names one of those
    // contacts deleted too, as a pass that read it before its account went would.
    org.memory.trash('Account', SALES.account1);
    await journal.attempt(false, new Date());
    await journal.settled('Account', [SALES.account1], []);
    await journal.settled('Contact', [SALES.contact1], []);
    await journal.ended('success', [], new Date());

    const outcome = await undoEmpty({ org, undelete: (ids) => org.undelete(ids), journal });
    const contacts = outcome.objects.find((object) => object.objectApiName === 'Contact');

    // Sent first, the contact was answered not in the bin; its account then brought it back.
    expect(contacts).toMatchObject({ undeleted: 1, alreadyBack: 0, notInBin: 0 });
    expect(outcome.status).toBe('success');
    expect(org.live('Contact')).toContain(SALES.contact1);
  });

  it('counts brought back the contact of an account and the task of an email it brought back first, and apart what someone had brought back before', async () => {
    const [email, task] = [fakeId('02s', 1), fakeId('00T', 1)];
    const org = new MemoryEmptyOrg([
      ...emptySalesSpecs().filter(({ name }) => name !== 'Task' && name !== 'EmailMessage'),
      { name: 'EmailMessage', rows: [{ Id: email, ActivityId: task }] },
      { name: 'Task', rows: [{ Id: task }] },
    ]);
    // Taken back in the reverse of this order: the account and the email first.
    const journal = await journalOf(
      org,
      ['Task', 'Contact', 'EmailMessage', 'Account'].map((objectApiName) => ({ objectApiName })),
    );
    // The passes name what went with the account and the email as well, as
    // those that had read it before did.
    org.memory.trash('Contact', SALES.contactAlone);
    org.memory.trash('Account', SALES.account1);
    org.memory.trash('EmailMessage', email);
    await journal.attempt(false, new Date());
    await journal.settled('Contact', [SALES.contact1, SALES.contactAlone], []);
    await journal.settled('Task', [task], []);
    await journal.settled('EmailMessage', [email], []);
    await journal.settled('Account', [SALES.account1], []);
    await journal.ended('success', [], new Date());
    org.memory.untrash(SALES.contactAlone);
    org.advance(60_000);

    const outcome = await undoEmpty({ org, undelete: (ids) => org.undelete(ids), journal });

    const counts = outcome.objects.map(({ objectApiName, undeleted, alreadyBack }) => ({
      [objectApiName]: [undeleted, alreadyBack],
    }));
    expect(counts).toEqual([
      { Account: [1, 0] },
      { EmailMessage: [1, 0] },
      { Contact: [1, 1] },
      { Task: [1, 0] },
    ]);
    expect(outcome.status).toBe('success');
    expect(org.live('Task')).toEqual([task]);
  });

  it('counts brought back a relation its contact took back, and says of one Salesforce never restores on its own why it stays', async () => {
    const RELATION = 'AccountContactRelation';
    const [direct, other] = [1, 2].map((n) => fakeId('07k', n));
    const under = (
      field: string,
    ): { childSObject: string; field: string; cascadeDelete: true } => ({
      childSObject: RELATION,
      field,
      cascadeDelete: true,
    });
    const org = new MemoryEmptyOrg([
      { name: 'Account', children: [under('AccountId')], rows: [{ Id: SALES.account2 }] },
      {
        name: 'Contact',
        children: [under('ContactId')],
        rows: [{ Id: SALES.contact1 }],
      },
      {
        name: RELATION,
        rows: [
          { Id: direct, ContactId: SALES.contact1 },
          { Id: other, ContactId: SALES.contact1, AccountId: SALES.account2 },
        ],
      },
    ]);
    // Taken back in the reverse of this order: the relations sent first.
    const journal = await journalOf(org, [
      { objectApiName: 'Contact', records: 1 },
      { objectApiName: RELATION, records: 2 },
    ]);
    // The one to another account went first, on its own; the contact then took
    // the other along, and the passes name both, as they had read them.
    org.memory.trash(RELATION, other);
    org.memory.trash('Contact', SALES.contact1);
    await journal.attempt(false, new Date());
    await journal.settled(RELATION, [direct, other], []);
    await journal.settled('Contact', [SALES.contact1], []);
    await journal.ended('success', [], new Date());

    const outcome = await undoEmpty({ org, undelete: (ids) => org.undelete(ids), journal });

    expect(outcome.objects.find((o) => o.objectApiName === RELATION)).toMatchObject({
      undeleted: 1,
      alreadyBack: 0,
      notInBin: 0,
      refused: 1,
      reasons: [NOT_UNDELETABLE_WORDS],
    });
    expect(outcome.status).toBe('partial');
    expect(outcome.notices).toEqual([]);
    expect(org.live(RELATION)).toEqual([direct]);
  });

  it('deletes an event with its copies in invitees’ calendars, each row counted once, and brings them all back', async () => {
    const [event, ...copies] = [1, 2, 3].map((n) => fakeId('00U', n));
    // The org keeps to itself which event a copy is of: here, a column no statement names.
    const org = new MemoryEmptyOrg([
      {
        name: 'Event',
        children: [{ childSObject: 'Event', field: 'CopyOf', cascadeDelete: true }],
        rows: [
          { Id: event, IsChild: false },
          ...copies.map((Id) => ({ Id, IsChild: true, CopyOf: event })),
        ],
      },
    ]);
    const journal = await journalOf(org, [{ objectApiName: 'Event', records: 3 }]);

    const emptied = await emptyPasses({
      org: { deletion: org, ids: org },
      journal,
      resumed: false,
    });
    await journal.ended('success', [], new Date());

    expect(emptied.passes).toMatchObject([{ planned: 3, refused: 0 }]);
    expect(emptied.passes[0].deleted + emptied.passes[0].gone).toBe(3);
    expect(org.live('Event')).toEqual([]);

    const outcome = await undoEmpty({ org, undelete: (ids) => org.undelete(ids), journal });

    expect(outcome.status).toBe('success');
    expect(org.live('Event')).toHaveLength(3);
  });

  it('counts what it is about to bring back: what was deleted, and of an attempt that was killed, what it had read', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs());
    const journal = await journalOf(org, [
      { objectApiName: 'Contact', records: 3 },
      { objectApiName: 'Opportunity', records: 2 },
      { objectApiName: 'Account', records: 2 },
    ]);
    await journal.attempt(false, new Date());
    await journal.settled('Contact', [SALES.contact1], []);
    await journal.spooled({ objectApiName: 'Opportunity', place: 1, count: 2, sinceRead: true });
    // Killed here: the answers of its last deletes may be unwritten.
    expect(await undoAddsOf(journal)).toEqual([
      { objectApiName: 'Contact', records: 1 },
      { objectApiName: 'Opportunity', records: 2 },
    ]);

    await journal.ended('cancelled', [], new Date());
    expect(await undoAddsOf(journal)).toEqual([{ objectApiName: 'Contact', records: 1 }]);
  });

  it('stops between two calls and says what it did not reach', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs());
    const journal = await journalOf(org, [
      { objectApiName: 'Contact', records: 3 },
      { objectApiName: 'Opportunity', records: 2 },
    ]);
    await emptyPasses({ org: { deletion: org, ids: org }, journal, resumed: false });
    const stop = new AbortController();
    const outcome = await undoEmpty({
      org,
      undelete: async (ids) => {
        stop.abort();
        return org.undelete(ids);
      },
      journal,
      signal: stop.signal,
    });

    expect(outcome.status).toBe('cancelled');
    expect(outcome.objects.find((o) => o.objectApiName === 'Contact')?.notReached).toBe(3);
    expect(org.live('Opportunity')).toHaveLength(2);
  });

  it('says why the org kept a record in the bin in the words the author of its rule wrote', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs());
    const journal = await journalOf(org, [{ objectApiName: 'Contact', records: 3 }]);
    await emptyPasses({ org: { deletion: org, ids: org }, journal, resumed: false });
    const errors = [{ statusCode: 'UNDELETE_FAILED', message: RULE_WORDS_SAID }];

    const outcome = await undoEmpty({
      org,
      undelete: async (ids) => ids.map(() => ({ success: false, errors })),
      journal,
    });

    expect(outcome.objects[0]).toMatchObject({
      undeleted: 0,
      reasons: [`UNDELETE_FAILED: ${RULE_WORDS}`],
    });
  });

  it('counts a record no read finds, in the bin or out, as not in the bin', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs());
    const journal = await journalOf(org, [{ objectApiName: 'Contact', records: 3 }]);
    await emptyPasses({ org: { deletion: org, ids: org }, journal, resumed: false });
    org.memory.purge(SALES.contactAlone);

    const outcome = await undoEmpty({ org, undelete: (ids) => org.undelete(ids), journal });

    expect(outcome.status).toBe('partial');
    expect(outcome.objects[0]).toMatchObject({ undeleted: 2, notInBin: 1 });
    expect(outcome.objects[0].reasons[0]).toContain('nor in the org');
  });

  describe('of an activated order, set back to Draft so that it could go', () => {
    it('sends each of its calls through what notes it, the statuses it gives back among them', async () => {
      const { org, journal } = await emptied();
      const calls: string[] = [];

      await undoEmpty({
        org,
        undelete: (ids) => org.undelete(ids),
        journal,
        noted: (call, send) => {
          calls.push(`${call.doing} ${call.rows} ${call.objectApiName}`);
          return send();
        },
      });

      expect(calls).toEqual(['undelete 2 Order', 'update 1 Order']);
    });

    /** The orders emptied, the activated one set back to Draft first. */
    async function emptied(): Promise<{ org: MemoryEmptyOrg; journal: EmptyJournal }> {
      const org = new MemoryEmptyOrg(emptySalesSpecs());
      const journal = await journalOf(org, [{ objectApiName: 'Order', records: 2 }]);
      await emptyPasses({ org: { deletion: org, ids: org }, journal, resumed: false });
      await journal.ended('success', [], new Date());
      expect(org.live('Order')).toEqual([]);
      return { org, journal };
    }
    const statusOf = (org: MemoryEmptyOrg): unknown =>
      org.memory.all('Order').find((row) => row.Id === SALES.activatedOrder)?.Status;

    it('gives it the status it had, and says so', async () => {
      const { org, journal } = await emptied();
      // The bin read, the org read, the undelete; the status read, the clock, then given back.
      expect(await undoCallsOf(journal)).toBe(6);
      expect(await undoWritesOf(journal)).toEqual({
        objects: [{ objectApiName: 'Order', records: 2 }],
        steps: { bringBack: ['Order'], giveBack: ['Order'] },
        written: [{ objectApiName: 'Order', write: 'update', records: 1 }],
      });

      const outcome = await undoEmpty({ org, undelete: (ids) => org.undelete(ids), journal });

      expect(statusOf(org)).toBe('Activated');
      expect(outcome).toMatchObject({
        status: 'success',
        notices: [
          {
            code: 'UNDO_STATUSES_GIVEN_BACK',
            params: { object: 'Order', count: 1, formatted: 1 },
            message:
              'Order: 1 record(s) set back to Draft for the delete have the status they had ' +
              'before it again.',
          },
        ],
      });
    });

    it('holds the status it gives back to the date the order was read at', async () => {
      const { org, journal } = await emptied();
      const update = vi.spyOn(org, 'update');

      await undoEmpty({ org, undelete: (ids) => org.undelete(ids), journal });

      expect(update).toHaveBeenCalledExactlyOnceWith(
        'Order',
        [{ Id: SALES.activatedOrder, Status: 'Activated' }],
        { unmodifiedSince: expect.any(Number) },
      );
    });

    it('names the one the org will not take back, and is partial', async () => {
      const { org, journal } = await emptied();
      const message = 'an order must have at least one product';
      org.memory.refuseUpdate.set(SALES.activatedOrder, {
        statusCode: 'FAILED_ACTIVATION',
        message,
      });

      const outcome = await undoEmpty({ org, undelete: (ids) => org.undelete(ids), journal });

      expect(statusOf(org)).toBe('Draft');
      expect(outcome.status).toBe('partial');
      expect(outcome.notices.map(({ message }) => message)).toEqual([
        `Order ${SALES.activatedOrder}: Status set to Draft for the delete, and left there: the ` +
          `org refused Activated back — FAILED_ACTIVATION: ${message}`,
      ]);
    });

    it('leaves it to the undo run again once stopped, which says so', async () => {
      const { org, journal } = await emptied();
      const stop = new AbortController();
      const undelete = (ids: string[]): Promise<unknown> => {
        stop.abort();
        return org.undelete(ids);
      };

      const stopped = await undoEmpty({ org, undelete, journal, signal: stop.signal });
      expect(statusOf(org)).toBe('Draft');
      expect(stopped.notices.map(({ message }) => message).join()).toContain(
        'get their status back once this undo is through',
      );

      const again = await undoEmpty({ org, undelete: (ids) => org.undelete(ids), journal });
      expect(again.status).toBe('success');
      expect(statusOf(org)).toBe('Activated');
    });

    describe('emptied by a version that did not keep the status', () => {
      /** `journal` as a version that kept no status of the records it set back to Draft wrote it. */
      async function olderOf(journal: EmptyJournal): Promise<EmptyJournal> {
        const file = join(journal.dir, JOURNAL_FILE);
        const lines = readFileSync(file, 'utf8')
          .split('\n')
          .filter((line) => !line.includes('"drafted"'))
          .map((line) => line.replace(/,"keepsStatuses":true/, ''));
        writeFileSync(file, lines.join('\n'));
        return new EmptyJournalStore(root).open(ORG, journal.head.runId);
      }

      /** Accounts emptied with a case, the orders going along on the route given. */
      async function accountsEmptied(along: {
        objectApiName: string;
        condition?: string;
      }): Promise<{ org: MemoryEmptyOrg; journal: EmptyJournal }> {
        // The case comes back with its account here: what the orders do alone decides.
        const org = new MemoryEmptyOrg(emptySalesSpecs(), {
          facts: { childDeletedAloneThenParentLimbo: false },
        });
        const journal = await journalOf(
          org,
          [
            { objectApiName: 'Case', records: 1 },
            { objectApiName: 'Account', records: 2 },
          ],
          [along],
        );
        const run = await emptyPasses({
          org: { deletion: org, ids: org },
          journal,
          resumed: false,
        });
        await journal.ended(run.status, [], new Date());
        return { org, journal: await olderOf(journal) };
      }

      it('names the orders of its own pass that came back as Draft, and is partial', async () => {
        const { org, journal } = await emptied();
        const older = await olderOf(journal);
        // The bin read, the org read, the undelete; the order statuses, then the orders' read.
        expect(await undoCallsOf(older)).toBe(5);

        const outcome = await undoEmpty({
          org,
          undelete: (ids) => org.undelete(ids),
          journal: older,
        });

        expect(statusOf(org)).toBe('Draft');
        expect(outcome.status).toBe('partial');
        expect(outcome.notices.map(({ message }) => message)).toEqual([
          `Order: 2 record(s) came back as Draft: ${SALES.activatedOrder}, ${SALES.draftOrder}. ` +
            'The emptying was run by a version of SandForge that set records past Draft back ' +
            'to Draft for the delete without keeping the status each had: one that was ' +
            'activated before the emptying is to be activated again.',
        ]);
      });

      it('names the orders that went along with their account and came back as Draft', async () => {
        const { org, journal } = await accountsEmptied({
          objectApiName: 'Order',
          condition: 'AccountId != null',
        });
        expect(org.live('Order')).toEqual([]);

        const outcome = await undoEmpty({ org, undelete: (ids) => org.undelete(ids), journal });

        expect(statusOf(org)).toBe('Draft');
        expect(outcome.status).toBe('partial');
        expect(outcome.notices.map(({ message }) => message).join()).toContain(
          `Order: 2 record(s) came back as Draft: ${SALES.activatedOrder}, ${SALES.draftOrder}.`,
        );
      });

      it('is partial, and says so, when what went along can no longer be read', async () => {
        const { org, journal } = await accountsEmptied({
          objectApiName: 'Order',
          condition: 'AccountId != null',
        });
        rmSync(journal.idsDirOf(journal.head.passes.length, 'Order'), { recursive: true });

        const outcome = await undoEmpty({ org, undelete: (ids) => org.undelete(ids), journal });

        expect(org.live('Order')).toHaveLength(2);
        expect(outcome.status).toBe('partial');
        expect(outcome.notices.map(({ message }) => message).join()).toContain(
          'Order: whether the records brought back are in Draft could not be read',
        );
      });

      it('says nothing of orders, and succeeds, when the run set none back to Draft', async () => {
        // On a route the run read nothing of, no order was set back: the
        // activated one kept its account, the draft one went with the other.
        const { org, journal } = await accountsEmptied({ objectApiName: 'Order' });
        expect(org.live('Order')).toEqual([SALES.activatedOrder]);

        const outcome = await undoEmpty({ org, undelete: (ids) => org.undelete(ids), journal });

        expect(org.live('Order')).toHaveLength(2);
        expect(statusOf(org)).toBe('Activated');
        expect(outcome).toMatchObject({ status: 'success', notices: [] });
      });
    });
  });
});
