import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MemoryEmptyOrg, SALES, emptySalesSpecs } from '../../../test/memoryEmptyOrg.js';
import { MEMORY_ORG_USER, orgStamp } from '../../../test/memoryRemovalOrg.js';
import { EmptyJournalStore, newEmptyRunId, type EmptyJournal } from './emptyJournal.js';
import { emptyPasses, emptyStatusOf, madeBeforeCondition } from './emptyRun.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const ORG = '00D000000000001AAA';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sandforge-empty-run-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A run's journal on `org`'s clock, of `passes`, as a preview would have confirmed them. */
async function journalOf(
  org: MemoryEmptyOrg,
  passes: EmptyJournal['head']['passes'],
  deleteMode: 'recycle' | 'hard' = 'recycle',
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
    deleteMode,
    request: { mode: 'objects', objects: passes.map((pass) => pass.objectApiName) },
    passes,
    toDraftAlong,
    beforeParent: [],
  });
}

describe('emptyPasses', () => {
  it('sets no order back to Draft when the disk will not keep the status it had', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs());
    const journal = await journalOf(org, [{ objectApiName: 'Order', records: 2 }]);
    vi.spyOn(journal, 'drafting').mockRejectedValue(new Error('ENOSPC'));

    const outcome = await emptyPasses({
      org: { deletion: org, ids: org },
      journal,
      resumed: false,
    });

    expect(outcome.status).toBe('failure');
    expect(outcome.notices.map(({ message }) => message).join()).toContain(
      'could not be written (ENOSPC)',
    );
    expect(org.memory.updates).toEqual([]);
    expect(org.live('Order')).toHaveLength(2);
  });

  it('reads each pass at its turn, writes its ids and every answer to the journal', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs());
    const journal = await journalOf(
      org,
      [
        { objectApiName: 'Case', records: 1 },
        { objectApiName: 'Account', records: 2 },
        { objectApiName: 'Contact', records: 3, sent: 1 },
      ],
      'recycle',
      [{ objectApiName: 'Order', condition: 'AccountId != null' }],
    );
    const outcome = await emptyPasses({
      org: { deletion: org, ids: org },
      journal,
      resumed: false,
    });

    expect(outcome.status).toBe('success');
    expect(outcome.passes.map((pass) => [pass.objectApiName, pass.planned, pass.deleted])).toEqual([
      ['Case', 1, 1],
      ['Account', 2, 2],
      ['Contact', 1, 1],
    ]);
    const kinds: string[] = [];
    for await (const line of journal.lines()) {
      kinds.push(line.kind === 'settled' && line.call?.ids ? 'call' : line.kind);
    }
    expect(kinds).toEqual([
      'head',
      'attempt',
      // The status of the activated order, before it is set back to Draft;
      // the call that does, before it goes, and its answer.
      'settled',
      'settled',
      'settled',
      // Each pass: its ids, the records of its call before it goes, its answer.
      'spooled',
      'call',
      'settled',
      'spooled',
      'call',
      'settled',
      'spooled',
      'call',
      'settled',
    ]);
  });

  it('ends with what it deleted, object by object, when the org refuses every call after its first pass, and is taken up', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs());
    const journal = await journalOf(org, [
      { objectApiName: 'Case', records: 1 },
      { objectApiName: 'Contact', records: 3 },
    ]);
    const query = org.query.bind(org);
    org.query = async (soql, options) => {
      if (org.live('Case').length === 0) throw new Error('TotalRequests Limit exceeded.');
      return query(soql, options);
    };

    const outcome = await emptyPasses({
      org: { deletion: org, ids: org },
      journal,
      resumed: false,
    });

    expect(outcome).toMatchObject({ status: 'cancelled', deletedAny: true });
    expect(outcome.passes).toMatchObject([
      { objectApiName: 'Case', deleted: 1 },
      { objectApiName: 'Contact', deleted: 0, notReached: 3 },
    ]);
    expect(outcome.notices).toMatchObject([
      {
        code: 'EMPTY_PASS_UNREAD',
        params: { object: 'Contact', reason: 'TotalRequests Limit exceeded.' },
      },
    ]);
    expect(org.live('Contact')).toHaveLength(3);
    await journal.ended(outcome.status, outcome.passes, new Date());
    expect(await journal.state()).toMatchObject({ open: true, deletedAny: true });

    org.query = query;
    const again = await emptyPasses({ org: { deletion: org, ids: org }, journal, resumed: true });

    expect(again.passes[1]).toMatchObject({ objectApiName: 'Contact', deleted: 3 });
    expect(org.live('Contact')).toHaveLength(0);
  });

  it('keeps at its second try the account of a contact left as someone changed it', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs());
    const journal = await journalOf(
      org,
      [
        { objectApiName: 'Account', records: 2 },
        { objectApiName: 'Contact', records: 3 },
      ],
      'recycle',
      [{ objectApiName: 'Order', condition: 'AccountId != null' }],
    );
    const destroy = org.destroy.bind(org);
    let accounts = 0;
    org.destroy = async (objectApiName, ids) => {
      // The first turn of the account ends on a refusal, as an activated order gives one.
      const refusal =
        objectApiName === 'Account' && ++accounts === 1
          ? { id: SALES.account1, statusCode: 'DELETE_FAILED' }
          : { id: SALES.contact1, statusCode: 'CHANGED_SINCE_SENT' };
      const sent = ids.filter((id) => id !== refusal.id);
      const answers = (await destroy(objectApiName, sent)) as unknown[];
      return ids.map((id) =>
        id === refusal.id
          ? { success: false, errors: [{ ...refusal, message: 'left', changedAt: org.nowMs }] }
          : answers[sent.indexOf(id)],
      );
    };

    const outcome = await emptyPasses({
      org: { deletion: org, ids: org },
      journal,
      resumed: false,
      wait: async () => undefined,
    });

    expect(org.live('Contact')).toEqual([SALES.contact1]);
    expect(org.live('Account')).toContain(SALES.account1);
    expect(outcome.passes[0].reasons.join()).toContain('Contact records that stay hang from them');
  });

  it('leaves, of an emptying for good, the contact someone changed while a lock held it, and takes one its own user changed', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs(), { hardDelete: true });
    const journal = await journalOf(org, [{ objectApiName: 'Contact', records: 3 }], 'hard');
    const locked = 'UNABLE_TO_LOCK_ROW:unable to obtain exclusive access to this record:--';
    vi.spyOn(org, 'bulkHardDestroy').mockImplementationOnce(async (_object, ids) => {
      org.sent.push({ via: 'hardDelete', objectApiName: 'Contact', ids: [...ids] });
      return { kind: 'answered', rows: ids.map(() => ({ success: false, error: locked })) };
    });
    const asTheOrg = org.query.bind(org);
    org.query = async (soql, options) => {
      const page = await asTheOrg(soql, options);
      if (!soql.includes('LastModifiedById')) return page;
      const at = new Date(org.nowMs + 5_000).toISOString();
      const by = [SALES.contact1, SALES.contact2, SALES.contactAlone].map((id, index) => ({
        Id: id,
        LastModifiedDate: at,
        LastModifiedById: index === 0 ? '005000000000002AAA' : MEMORY_ORG_USER,
      }));
      return { ...page, totalSize: by.length, records: by };
    };

    const outcome = await emptyPasses({
      org: { deletion: org, ids: org },
      journal,
      resumed: false,
      wait: async () => undefined,
    });

    expect(org.live('Contact')).toEqual([SALES.contact1]);
    expect(outcome.passes[0]).toMatchObject({ deleted: 2, refused: 1 });
    expect(outcome.passes[0].reasons.join()).toContain('CHANGED_SINCE_SENT');
    expect(org.sent.map(({ via }) => via)).toEqual(['hardDelete', 'hardDelete']);
  });

  describe('a record someone changes once the run read the org', () => {
    const COLLEAGUE = '005000000000002AAA';
    const passes = [
      { objectApiName: 'Case', records: 1 },
      { objectApiName: 'Contact', records: 3 },
      { objectApiName: 'Account', records: 2 },
    ];
    /** An org whose `by` changes the contact as the first delete goes, a second after the run read it. */
    const changedOnTheWay = (org: MemoryEmptyOrg, by: string): void => {
      org.advance(1_000);
      org.beforeDelete = (_via, objectApiName) => {
        if (objectApiName !== 'Case') return;
        org.advance(1_000);
        org.memory.edit('Contact', SALES.contact1, { Title: 'Kept' }, by);
      };
    };

    it('stays, with the account it hangs from, and the run says so', async () => {
      const org = new MemoryEmptyOrg(emptySalesSpecs());
      const journal = await journalOf(org, passes, 'recycle', [
        { objectApiName: 'Order', condition: 'AccountId != null' },
      ]);
      changedOnTheWay(org, COLLEAGUE);

      const outcome = await emptyPasses({
        org: { deletion: org, ids: org },
        journal,
        resumed: false,
      });

      expect(org.live('Contact')).toEqual([SALES.contact1]);
      expect(org.live('Account')).toEqual([SALES.account1]);
      expect(outcome.status).toBe('partial');
      expect(outcome.passes[1]).toMatchObject({ deleted: 2, refused: 1 });
      expect(outcome.passes[1].reasons.join()).toContain('Someone changed this record');
      expect(outcome.passes[2]).toMatchObject({ deleted: 1, refused: 1 });
      // Never named in the journal: no undo waits for it.
      const named: string[] = [];
      for await (const line of journal.lines()) {
        if (line.kind === 'settled') named.push(...(line.call?.ids ?? []));
      }
      expect(named).not.toContain(SALES.contact1);
    });

    it.each([
      [
        'stays, an account, though the delete of its contacts dates it anew as the run’s user',
        true,
      ],
      ['goes, an account, when only the delete of its contacts dated it anew', false],
    ])('%s', async (_, changed) => {
      const org = new MemoryEmptyOrg(emptySalesSpecs());
      org.memory.datesAbove.set('Contact', ['AccountId']);
      const journal = await journalOf(org, passes, 'recycle', [
        { objectApiName: 'Order', condition: 'AccountId != null' },
      ]);
      org.advance(1_000);
      if (changed) org.memory.edit('Account', SALES.account1, { Name: 'Kept' }, COLLEAGUE);
      /** The user each account was last changed by as the accounts' delete is to go. */
      let dated: unknown[] = [];
      org.beforeDelete = (_via, objectApiName) => {
        org.advance(1_000);
        if (objectApiName !== 'Account') return;
        dated = org.memory.all('Account').map(({ LastModifiedById }) => LastModifiedById);
      };

      const outcome = await emptyPasses({
        org: { deletion: org, ids: org },
        journal,
        resumed: false,
      });

      expect(dated[0]).toBe(MEMORY_ORG_USER);
      expect(org.live('Contact')).toEqual([]);
      expect(org.live('Account')).toEqual(changed ? [SALES.account1] : []);
      expect(outcome.passes[2]).toMatchObject(
        changed ? { deleted: 1, refused: 1 } : { deleted: 2, refused: 0 },
      );
      expect(outcome.passes[2].reasons.join()).toContain(
        changed ? 'Someone changed this record' : '',
      );
    });

    it('goes when its own user changed it: that is also how the run’s deletes date it', async () => {
      const org = new MemoryEmptyOrg(emptySalesSpecs());
      const journal = await journalOf(org, passes.slice(0, 2));
      changedOnTheWay(org, MEMORY_ORG_USER);

      await emptyPasses({ org: { deletion: org, ids: org }, journal, resumed: false });

      expect(org.live('Contact')).toEqual([]);
    });

    it('stays out of a job that deletes for good', async () => {
      const org = new MemoryEmptyOrg(emptySalesSpecs(), { hardDelete: true });
      const journal = await journalOf(org, passes.slice(0, 2), 'hard');
      changedOnTheWay(org, COLLEAGUE);

      const outcome = await emptyPasses({
        org: { deletion: org, ids: org },
        journal,
        resumed: false,
      });

      expect(org.live('Contact')).toEqual([SALES.contact1]);
      expect(outcome.passes[1]).toMatchObject({ deleted: 2, refused: 1 });
    });

    it('goes when it was changed before the run read the org, as the people at work accepted to go had', async () => {
      const org = new MemoryEmptyOrg(emptySalesSpecs());
      const journal = await journalOf(org, passes.slice(0, 2));
      org.advance(5_000);
      org.memory.edit('Contact', SALES.contact1, { Title: 'Accepted' }, COLLEAGUE);
      org.advance(5_000);

      await emptyPasses({
        org: { deletion: org, ids: org },
        journal,
        resumed: false,
        readAt: new Date(org.nowMs).toISOString(),
      });

      expect(org.live('Contact')).toEqual([]);
    });
  });

  it('counts its progress against what each pass read, never past it, where the preview said a pass sent fewer', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs());
    const journal = await journalOf(
      org,
      [
        { objectApiName: 'Case', records: 1 },
        { objectApiName: 'Account', records: 2 },
        // Said to send nothing of its own: it reads the contact under no account.
        { objectApiName: 'Contact', records: 3, sent: 0 },
      ],
      'recycle',
      [{ objectApiName: 'Order', condition: 'AccountId != null' }],
    );
    const steps: string[] = [];

    await emptyPasses({
      org: { deletion: org, ids: org },
      journal,
      resumed: false,
      onProgress: ({ step }) => steps.push(step),
    });

    const counts = steps.map((step) => {
      const read = /: ([\d,]+) of about ([\d,]+) settled$/.exec(step);
      if (!read) throw new Error(`Not a step: ${step}`);
      return [read[1], read[2]].map((n) => Number(n.replace(/,/g, '')));
    });
    for (const [done, of] of counts) expect(done).toBeLessThanOrEqual(of);
    expect(steps.at(-1)).toBe('Contact: 4 of about 4 settled');
  });

  it('leaves an account its activated order refuses, when the orders going along are not set back to Draft', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs());
    const journal = await journalOf(org, [
      { objectApiName: 'Case', records: 1 },
      { objectApiName: 'Account', records: 2 },
    ]);
    const outcome = await emptyPasses({
      org: { deletion: org, ids: org },
      journal,
      resumed: false,
    });

    expect(outcome.status).toBe('partial');
    expect(org.live('Account')).toEqual([SALES.account1]);
    expect(outcome.passes[1].reasons.join(' ')).toContain('active orders');
  });

  it('never reads the standard price book, nor what was made after the preview', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs());
    const journal = await journalOf(org, [{ objectApiName: 'Pricebook2', records: 1 }]);
    org.advance(2_000);
    org.addNow('Pricebook2', { Id: '01s000000000009AAA', IsStandard: false });
    const query = vi.spyOn(org, 'query');
    // The order of the custom book names it: blocked, refused.
    await emptyPasses({ org: { deletion: org, ids: org }, journal, resumed: false });

    expect(query.mock.calls[0][0]).toMatch(
      /^SELECT Id FROM Pricebook2 WHERE \(\(IsStandard = false\) AND \(CreatedDate < 2026-11-12T10:00:00Z\)\)$/,
    );
    expect(org.live('Pricebook2')).toContain(SALES.standardBook);
    expect(org.live('Pricebook2')).toContain('01s000000000009AAA');
  });

  describe('an object whose records have no creation date', () => {
    /** The live contact at `at`, changed now by someone. */
    const changeNow = (org: MemoryEmptyOrg, at: number): string => {
      const row = org.memory.all('Contact')[at];
      row.SystemModstamp = orgStamp(org.nowMs);
      return row.Id;
    };

    it('is read by the stamp of its last change, what was made or changed since left and counted', async () => {
      const org = new MemoryEmptyOrg(emptySalesSpecs());
      org.memory.missingFields.set('Contact', new Set(['CreatedDate']));
      const journal = await journalOf(org, [
        { objectApiName: 'Contact', records: 3, datedBy: 'SystemModstamp' },
      ]);
      org.advance(2_000);
      const changed = changeNow(org, 0);
      org.addNow('Contact', { Id: '003000000000009AAA' });
      const query = vi.spyOn(org, 'query');

      const outcome = await emptyPasses({
        org: { deletion: org, ids: org },
        journal,
        resumed: false,
      });

      expect(query.mock.calls[0][0]).toBe(
        'SELECT Id FROM Contact WHERE (SystemModstamp < 2026-11-12T10:00:00Z)',
      );
      expect(outcome.status).toBe('success');
      expect(outcome.passes[0]).toMatchObject({
        planned: 2,
        deleted: 2,
        madeSince: 2,
        datedBy: 'SystemModstamp',
      });
      expect(org.live('Contact').sort()).toEqual([changed, '003000000000009AAA'].sort());
      expect(outcome.notices.map(({ message }) => message)).toEqual([]);
    });

    it('is read before the first delete: a record the run itself changes on its way still goes, and is not counted as changed by someone', async () => {
      const org = new MemoryEmptyOrg(emptySalesSpecs());
      org.memory.missingFields.set('Contact', new Set(['CreatedDate']));
      const journal = await journalOf(org, [
        { objectApiName: 'Case', records: 1 },
        { objectApiName: 'Contact', records: 3, datedBy: 'SystemModstamp' },
      ]);
      org.advance(2_000);
      org.beforeDelete = (_via, objectApiName) => {
        if (objectApiName === 'Case') changeNow(org, 0);
      };

      const outcome = await emptyPasses({
        org: { deletion: org, ids: org },
        journal,
        resumed: false,
      });

      expect(outcome.status).toBe('success');
      expect(org.live('Contact')).toEqual([]);
      expect(outcome.passes[1].madeSince).toBeUndefined();
    });

    it('says again, taken up, how many its first read left', async () => {
      const org = new MemoryEmptyOrg(emptySalesSpecs());
      org.memory.missingFields.set('Contact', new Set(['CreatedDate']));
      const journal = await journalOf(org, [
        { objectApiName: 'Case', records: 1 },
        { objectApiName: 'Contact', records: 3, datedBy: 'SystemModstamp' },
      ]);
      org.advance(2_000);
      changeNow(org, 0);
      const stop = new AbortController();
      org.beforeDelete = () => stop.abort();
      const first = await emptyPasses({
        org: { deletion: org, ids: org },
        journal,
        resumed: false,
        signal: stop.signal,
      });
      expect(first.status).toBe('cancelled');
      await journal.ended('cancelled', first.passes, new Date());
      // Changed between the two: its id was read, and it was confirmed.
      org.beforeDelete = undefined;
      changeNow(org, 1);

      const second = await emptyPasses({
        org: { deletion: org, ids: org },
        journal,
        resumed: true,
      });

      expect(second.passes[1]).toMatchObject({ deleted: 2, madeSince: 1 });
      expect(org.live('Contact')).toHaveLength(1);
    });

    it('is read by the column it has when the journal of an earlier version names none, never whole', async () => {
      const org = new MemoryEmptyOrg(emptySalesSpecs());
      org.memory.missingFields.set('Contact', new Set(['CreatedDate', 'SystemModstamp']));
      const journal = await journalOf(org, [{ objectApiName: 'Contact', records: 3 }]);
      org.advance(2_000);
      org.addNow('Contact', { Id: '003000000000009AAA' });

      const outcome = await emptyPasses({
        org: { deletion: org, ids: org },
        journal,
        resumed: false,
      });

      expect(outcome.passes[0]).toMatchObject({
        deleted: 3,
        madeSince: 1,
        datedBy: 'LastModifiedDate',
      });
      expect(org.live('Contact')).toEqual(['003000000000009AAA']);
    });

    it('is left, and why said in words of ours, when nothing dates it', async () => {
      const org = new MemoryEmptyOrg(emptySalesSpecs());
      org.memory.missingFields.set(
        'Contact',
        new Set(['CreatedDate', 'SystemModstamp', 'LastModifiedDate']),
      );
      const journal = await journalOf(org, [
        { objectApiName: 'Case', records: 1 },
        { objectApiName: 'Contact', records: 3 },
      ]);

      const outcome = await emptyPasses({
        org: { deletion: org, ids: org },
        journal,
        resumed: false,
      });

      expect(outcome.status).toBe('partial');
      expect(outcome.passes[1]).toMatchObject({ deleted: 0, refused: 3 });
      expect(outcome.passes[1].reasons.join()).toMatch(/dates its records.*none was deleted$/);
      expect(org.live('Contact')).toHaveLength(3);
    });

    it('is not read by another column for a refusal that only quotes the statement', async () => {
      const org = new MemoryEmptyOrg(emptySalesSpecs());
      const journal = await journalOf(org, [{ objectApiName: 'Contact', records: 3 }]);
      vi.spyOn(org, 'query').mockRejectedValue(
        new Error('QUERY_TIMEOUT: Contact WHERE CreatedDate < 2026-11-12T10:00:00Z'),
      );

      await expect(
        emptyPasses({ org: { deletion: org, ids: org }, journal, resumed: false }),
      ).rejects.toThrow('QUERY_TIMEOUT');
      expect(org.live('Contact')).toHaveLength(3);
    });
  });

  it('stops before deleting a record of a pass that reads more than the preview counted', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs());
    const journal = await journalOf(org, [
      { objectApiName: 'Case', records: 1 },
      { objectApiName: 'Contact', records: 2 },
    ]);
    const outcome = await emptyPasses({
      org: { deletion: org, ids: org },
      journal,
      resumed: false,
    });

    expect(outcome.changed?.code).toBe('ORG_CHANGED');
    expect(outcome.changed?.message).toContain('Contact now holds 3 records to delete');
    expect(outcome.status).toBe('partial');
    expect(org.live('Contact')).toHaveLength(3);
  });

  it('stops when the journal cannot be written, so that its Undo misses nothing', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs());
    const journal = await journalOf(org, [
      { objectApiName: 'Contact', records: 3 },
      { objectApiName: 'Opportunity', records: 2 },
    ]);
    vi.spyOn(journal, 'settled').mockRejectedValue(new Error('ENOSPC: no space left on device'));
    const outcome = await emptyPasses({
      org: { deletion: org, ids: org },
      journal,
      resumed: false,
    });

    expect(outcome.notices.map(({ message }) => message).join(' ')).toContain('ENOSPC');
    expect(org.live('Opportunity')).toHaveLength(2);
  });

  it('refuses to take up a pass whose ids are no longer as they were written, and says the emptying set out to act on them', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs());
    const journal = await journalOf(org, [
      { objectApiName: 'Contact', records: 3 },
      { objectApiName: 'Opportunity', records: 2 },
    ]);
    const stop = new AbortController();
    org.beforeDelete = (_via, objectApiName) => {
      if (objectApiName === 'Opportunity') stop.abort();
    };
    await emptyPasses({
      org: { deletion: org, ids: org },
      journal,
      resumed: false,
      signal: stop.signal,
    });
    await journal.ended('cancelled', [], new Date());
    org.beforeDelete = undefined;
    writeFileSync(join(journal.idsDirOf(1, 'Opportunity'), 'Opportunity.ids'), 'not an id\n');

    await expect(
      emptyPasses({ org: { deletion: org, ids: org }, journal, resumed: true }),
    ).rejects.toThrow(
      'The Opportunity records an emptying sets out to act on are not as they were written.',
    );
  });

  it('takes up a stopped run without sending again what the journal names settled', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs());
    const journal = await journalOf(org, [
      { objectApiName: 'Contact', records: 3 },
      { objectApiName: 'Opportunity', records: 2 },
    ]);
    const stop = new AbortController();
    org.beforeDelete = (_via, objectApiName) => {
      if (objectApiName === 'Opportunity') stop.abort();
    };
    const first = await emptyPasses({
      org: { deletion: org, ids: org },
      journal,
      resumed: false,
      signal: stop.signal,
    });
    expect(first.status).toBe('cancelled');
    expect(org.live('Contact')).toEqual([]);
    await journal.ended('cancelled', first.passes, new Date());

    org.beforeDelete = undefined;
    const sentBefore = org.sent.length;
    const second = await emptyPasses({ org: { deletion: org, ids: org }, journal, resumed: true });

    expect(second.status).toBe('success');
    expect(org.live('Opportunity')).toEqual([]);
    const resent = org.sent.slice(sentBefore).flatMap((sent) => sent.ids);
    expect(resent.filter((id) => id.startsWith('003'))).toEqual([]);
  });
});

describe('madeBeforeCondition and emptyStatusOf', () => {
  it('leaves out what was made in the second of the preview, and after it', () => {
    expect(madeBeforeCondition('2026-11-12T10:00:00.731Z')).toBe(
      'CreatedDate < 2026-11-12T10:00:00Z',
    );
    expect(madeBeforeCondition('2026-11-12T10:00:00.731Z', 'SystemModstamp')).toBe(
      'SystemModstamp < 2026-11-12T10:00:00Z',
    );
    expect(() => madeBeforeCondition('yesterday')).toThrow(RangeError);
  });

  it('says partial when some records stay, failure when none went, cancelled when stopped', () => {
    const pass = {
      objectApiName: 'Account',
      planned: 2,
      deleted: 0,
      gone: 0,
      refused: 0,
      reasons: [],
    };
    expect(emptyStatusOf([{ ...pass, deleted: 2 }], false, undefined)).toBe('success');
    expect(emptyStatusOf([{ ...pass, deleted: 1, refused: 1 }], false, undefined)).toBe('partial');
    expect(emptyStatusOf([{ ...pass, refused: 2 }], false, undefined)).toBe('failure');
    expect(emptyStatusOf([{ ...pass, deleted: 1, notReached: 1 }], true, undefined)).toBe(
      'cancelled',
    );
    expect(emptyStatusOf([pass], true, 'FEATURENOTENABLED')).toBe('failure');
  });
});
