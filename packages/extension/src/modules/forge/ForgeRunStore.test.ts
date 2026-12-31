import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ForgeJournalRefusedError } from './forgeAborted.js';
import { callsInFlight } from './ForgeInFlight.js';
import { checkpointKey, ForgeRunStore, memoryRunFile, nodeRunFile } from './ForgeRunStore.js';
import { relationFilledOf } from './journalRecords.js';
import { tellOneMoreSend } from '../../core/engine/sameSentTwice.js';
import { CallsOut, callsOutIn } from '../sync/callsOut.js';

/** The `n`-th source id of an object whose ids begin with `prefix`. */
const src = (prefix: string, n: number): string => `${prefix}S${String(n).padStart(14, '0')}`;
/** The `n`-th target id of an object whose ids begin with `prefix`. */
const tgt = (prefix: string, n: number): string => `${prefix}T${String(n).padStart(14, '0')}`;

const at = new Date('2026-10-14T08:00:00.000Z');

/** A store on a fresh journal, its part begun. */
function freshStore(): { store: ForgeRunStore; file: ReturnType<typeof memoryRunFile> } {
  const file = memoryRunFile('{"run":{"journalId":"j","targetOrgId":"t","startedAt":"x"}}\n');
  const store = ForgeRunStore.open(file);
  store.beginPart(at);
  return { store, file };
}

describe('ForgeRunStore', () => {
  it('says, to a part that takes the run up, which records the parts before it created, and of which object', () => {
    const { store, file } = freshStore();
    expect(store.createdBefore.size).toBe(0);
    store.setMapping('created', src('001', 1), tgt('001', 1), 'Account');
    store.setMapping('existing', src('01t', 1), tgt('01t', 1), 'Product2');
    store.createdUnattributed('Case', [tgt('500', 1)]);
    store.flush();

    const again = ForgeRunStore.open(memoryRunFile(file.text()));
    again.beginPart(at);
    again.setMapping('created', src('001', 2_000), tgt('001', 2_000), 'Account');
    expect([...again.createdBefore]).toEqual(['Account', 'Case']);
    expect(again.createdEarlier(tgt('001', 1))).toBe('Account');
    // Its own, one the target held, and one it knows nothing of.
    expect(again.createdEarlier(tgt('001', 2_000))).toBeUndefined();
    expect(again.createdEarlier(tgt('01t', 1))).toBeUndefined();
    expect(again.createdEarlier(tgt('001', 9_000))).toBeUndefined();
  });

  it('says to a part that takes the run up when the first of them began', () => {
    const { store, file } = freshStore();
    expect(store.firstBegan).toBe('2026-10-14T08:00:00.000Z');
    store.flush();

    const again = ForgeRunStore.open(memoryRunFile(file.text()));
    again.beginPart(new Date('2026-10-15T08:00:00.000Z'));
    expect(again.firstBegan).toBe('2026-10-14T08:00:00.000Z');
  });

  it('keeps at once how a write found the records before it, which says nothing of what the run wrote', () => {
    const { store, file } = freshStore();
    store.setMapping('created', src('001', 1), tgt('001', 1), 'Account');
    const line = `["m","1",[["${tgt('001', 1)}","2026-10-14T08:00:00.000Z","005000000000001AAA"]]]`;
    store.keepStamps(line);

    expect(file.text()).toContain(`${line}\n`);
    const again = ForgeRunStore.open(memoryRunFile(file.text()));
    expect(again.mappedSize).toBe(1);
  });

  it('owes no more a lookup someone set since its record was made, and says it is theirs', () => {
    const { store, file } = freshStore();
    store.leftAsSet(tgt('003', 1), 'ReportsToId');
    expect(store.wasPatched(tgt('003', 1), 'ReportsToId')).toBe(true);
    store.flush();

    expect(file.text()).toContain(`["p","${tgt('003', 1)}","ReportsToId","theirs"]\n`);
    const again = ForgeRunStore.open(memoryRunFile(file.text()));
    again.beginPart(at);
    expect(again.wasPatched(tgt('003', 1), 'ReportsToId')).toBe(true);
    // Another lookup of it, and another record, are not.
    expect(again.wasPatched(tgt('003', 1), 'AccountId')).toBe(false);
    expect(again.wasPatched(tgt('003', 2), 'ReportsToId')).toBe(false);
  });

  it('notes its insert calls while they are out, several of an object at once, for a rewind of the org', () => {
    const orgId = '00D000000000001AAA';
    const { store } = freshStore();
    const rows = [1, 2].map((n) => ({ sourceId: src('001', n), fingerprint: String(n) }));
    store.sent('Account', ['Name'], rows);
    expect(callsOutIn(orgId)).toEqual([]);

    store.noteCalls(new CallsOut({ orgId, runId: 'j', by: 'clone' }));
    const out = () =>
      callsOutIn(orgId)
        .map(({ by, doing, rows: sent, job }) => ({ by, doing, sent, job }))
        .sort((a, b) => a.sent - b.sent);
    const first = store.sent('Account', ['Name'], rows);
    const second = store.sent('Account', ['Name'], rows.slice(1), at, 'Key__c');
    store.jobOpened(first, '750000000000001AAA');
    expect(out()).toEqual([
      { by: 'clone', doing: 'update', sent: 1, job: undefined },
      { by: 'clone', doing: 'insert', sent: 2, job: '750000000000001AAA' },
    ]);

    store.answered(first);
    expect(out()).toEqual([{ by: 'clone', doing: 'update', sent: 1, job: undefined }]);
    store.answered(second);
    expect(out()).toEqual([]);
  });

  it('dates the note of a call by the send it goes on with, which a rewind of the org then waits for', async () => {
    const orgId = '00D000000000001AAA';
    const { store } = freshStore();
    store.noteCalls(new CallsOut({ orgId, runId: 'j', by: 'clone' }));
    const call = store.sent('Account', ['Name'], [], at);
    const noted = store.sent('Account', ['Name'], [{ sourceId: src('001', 1), fingerprint: '1' }]);
    const [{ at: first }] = callsOutIn(orgId);
    await store.through(noted, async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      await tellOneMoreSend();
    });
    const [{ at: last }] = callsOutIn(orgId);
    expect(Date.parse(last)).toBeGreaterThan(Date.parse(first));
    // One of no record is noted nowhere, and goes all the same.
    expect(await store.through(call, async () => 'answer')).toBe('answer');
    store.answered(noted);
    expect(callsOutIn(orgId)).toEqual([]);
  });

  it('keeps the target’s clock as the part begins and as it ends, beside what it wrote', async () => {
    const { store, file } = freshStore();
    const read = vi.fn(async () => ({ at: '2026-10-14T08:00:01.000Z', ahead: 3_600_000 }));
    store.orgClock(read);

    // Before its first call goes, which may be the last the run hears of.
    store.setMapping('existing', src('01t', 1), tgt('01t', 1), 'Product2');
    expect(read).toHaveBeenCalledTimes(1);
    store.sent('Account', [], [], at);
    expect(read).toHaveBeenCalledTimes(1);
    store.setMapping('created', src('001', 1), tgt('001', 1), 'Account');
    await store.settleClock();
    store.flush();

    expect(file.text().split('["q","2026-10-14T08:00:01.000Z",3600000]\n')).toHaveLength(3);
    // The part that takes the run up reads past them.
    const again = ForgeRunStore.open(memoryRunFile(file.text()));
    again.beginPart(at);
    expect(again.mappedSize).toBe(2);
    expect([...again.createdBefore]).toEqual(['Account']);
  });

  it.each<[string, (store: ForgeRunStore) => void]>([
    ['fills in a lookup', (store) => store.patched(tgt('001', 1), 'ParentId')],
    ['gives a record its status', (store) => store.gaveStatus('Order', tgt('801', 1))],
    [
      'gives statuses back',
      (store) => store.sendingStatuses('Order', [{ id: tgt('801', 1), status: 'Activated' }]),
    ],
    [
      'updates records',
      (store) => void store.updating('Contact', [{ Id: tgt('003', 1), ReportsToId: null }]),
    ],
    ['publishes an article', (store) => store.publishing('Knowledge__kav', tgt('ka0', 1))],
  ])('keeps the target’s clock of a part that only %s', async (_what, write) => {
    const { store, file } = freshStore();
    store.orgClock(async () => ({ at: '2026-10-14T08:00:01.000Z', ahead: 1 }));

    write(store);
    await store.settleClock();
    store.flush();

    expect(file.text()).toContain('["q","2026-10-14T08:00:01.000Z",1]');
  });

  describe('what the run wrote', () => {
    it('reads back what each source id maps onto, its kind and its object', () => {
      const { store } = freshStore();
      store.setMapping('created', src('001', 1), tgt('001', 1), 'Account');
      store.setMapping('existing', src('001', 2), tgt('001', 2), 'Account');
      store.setMapping('updated', src('003', 1), tgt('003', 1), 'Contact');
      store.setMapping('existing', src('01s', 1), tgt('01s', 1));

      expect(store.mapping(src('001', 1))).toEqual({
        kind: 'created',
        sourceId: src('001', 1),
        targetId: tgt('001', 1),
        objectApiName: 'Account',
        earlier: false,
      });
      expect(store.mapping(src('01s', 1))).toEqual({
        kind: 'existing',
        sourceId: src('01s', 1),
        targetId: tgt('01s', 1),
        earlier: false,
      });
      expect(store.targetOf(src('003', 1))).toBe(tgt('003', 1));
      expect(store.targetOf(src('001', 9))).toBeUndefined();
      expect(store.mappedSize).toBe(4);
      expect(store.countsByObject()).toEqual([
        { objectApiName: 'Account', created: 1, linked: 1 },
        { objectApiName: 'Contact', created: 0, linked: 0, updated: 1 },
      ]);
    });

    it('takes the last registration of an id as its word, and counts it once', () => {
      const { store } = freshStore();
      store.setMapping('created', src('001', 1), tgt('001', 1), 'Account');
      store.setMapping('existing', src('001', 1), tgt('001', 7), 'Account');

      expect(store.mapping(src('001', 1))?.kind).toBe('existing');
      expect(store.targetOf(src('001', 1))).toBe(tgt('001', 7));
      expect(store.mappedSize).toBe(1);
      expect(store.countsByObject()).toEqual([{ objectApiName: 'Account', created: 0, linked: 1 }]);
      expect([...store.mappings()].map(({ sourceId, kind }) => [sourceId, kind])).toEqual([
        [src('001', 1), 'existing'],
      ]);
    });

    it('finds each of thousands of ids, its line read back once the cache has let it go', () => {
      const { store } = freshStore();
      for (let n = 0; n < 50_000; n++) {
        store.setMapping('created', src('001', n), tgt('001', n), 'Account');
      }
      expect(store.mappedSize).toBe(50_000);
      for (const n of [0, 1, 777, 25_000, 49_999]) {
        expect(store.targetOf(src('001', n))).toBe(tgt('001', n));
      }
      expect(store.targetOf(src('001', 50_000))).toBeUndefined();
      expect(store.targetOf(src('003', 5))).toBeUndefined();
    });

    it('gives every mapping back in the order of its last registration', () => {
      const { store } = freshStore();
      store.setMapping('created', src('001', 1), tgt('001', 1), 'Account');
      store.setMapping('created', src('003', 1), tgt('003', 1), 'Contact');
      store.setMapping('created', src('001', 2), tgt('001', 2), 'Account');
      expect([...store.mappings()].map(({ sourceId }) => sourceId)).toEqual([
        src('001', 1),
        src('003', 1),
        src('001', 2),
      ]);
    });
  });

  describe('a journal opened again, as a run that resumes it opens it', () => {
    /** The journal of a part that wrote two accounts, read a page, and owed. */
    function firstPart(): string {
      const { store, file } = freshStore();
      store.setMapping('created', src('001', 1), tgt('001', 1), 'Account');
      store.setMapping('created', src('001', 2), tgt('001', 2), 'Account');
      store.checkpoint('Account', { lastId: src('001', 2), read: 2 });
      // A page written and not yet checkpointed when the part stopped.
      store.setMapping('created', src('001', 3), tgt('001', 3), 'Account');
      store.owe({
        objectApiName: 'Account',
        newId: tgt('001', 1),
        sourceId: src('001', 1),
        fieldName: 'ParentId',
        sourceRefId: src('001', 5),
      });
      store.oweStatus('Contract', tgt('800', 1), 'Activated');
      store.noteRead(src('001', 4));
      store.close();
      return file.text();
    }

    it('says what an earlier part wrote: found, linked to, none of this part own', () => {
      const store = ForgeRunStore.open(memoryRunFile(firstPart()));
      expect(store.resumes).toBe(true);
      store.beginPart(at);

      expect(store.mapping(src('001', 1))).toEqual(
        expect.objectContaining({ kind: 'created', earlier: true }),
      );
      expect(store.earlierMapped).toBe(3);
      expect(store.countsByObject()).toEqual([]);
      expect(store.earlierRecordsOf('Account')).toBe(3);
      // The page written after the last checkpoint: its rows are read again.
      expect(store.earlierRecordsOf('Account', true)).toBe(1);
      expect(store.checkpoints()).toEqual(
        new Map([['Account', { lastId: src('001', 2), read: 2 }]]),
      );
      expect(store.owed).toBe(1);
      expect(store.statusesOwed()).toEqual(
        new Map([
          [
            'Contract',
            {
              count: 1,
              samples: [{ objectApiName: 'Contract', id: tgt('800', 1), status: 'Activated' }],
            },
          ],
        ]),
      );
      expect(store.wasRead(src('001', 4))).toBe(true);
      expect(store.partCount).toBe(2);

      store.setMapping('created', src('001', 6), tgt('001', 6), 'Account');
      expect(store.mapping(src('001', 6))?.earlier).toBe(false);
      expect(store.countsByObject()).toEqual([{ objectApiName: 'Account', created: 1, linked: 0 }]);
    });

    it('keeps an object read to its end as done', () => {
      const { store, file } = freshStore();
      store.checkpoint('Account', { lastId: src('001', 9), read: 10, done: true });
      store.close();
      expect(ForgeRunStore.open(memoryRunFile(file.text())).checkpoints().get('Account')).toEqual({
        lastId: src('001', 9),
        read: 10,
        done: true,
      });
    });

    it('keeps where a pass that reads an object again stands apart from where the object stands', () => {
      const { store, file } = freshStore();
      store.setMapping('created', src('02s', 1), tgt('02s', 1), 'EmailMessage');
      store.checkpoint('EmailMessage', { lastId: src('02s', 9), read: 10, done: true });
      // The page of the pass written after the object's last checkpoint.
      store.setMapping('created', src('02s', 2), tgt('02s', 2), 'EmailMessage');
      store.checkpoint('EmailMessage', { lastId: src('02s', 4), read: 3 }, 'afterTask');
      store.close();

      const read = ForgeRunStore.open(memoryRunFile(file.text()));
      expect(read.checkpoints()).toEqual(
        new Map([
          ['EmailMessage', { lastId: src('02s', 9), read: 10, done: true }],
          [checkpointKey('EmailMessage', 'afterTask'), { lastId: src('02s', 4), read: 3 }],
        ]),
      );
      expect(checkpointKey('EmailMessage', 'afterTask')).toBe('EmailMessage/afterTask');
      // The pass's checkpoint says nothing of the object's own read: the
      // record mapped after the object's last checkpoint is still past it.
      expect(read.earlierRecordsOf('EmailMessage', true)).toBe(1);
      // On the line, the object's name stays an API name, the pass beside it.
      expect(file.text()).toContain(
        `{"at":{"object":"EmailMessage","pass":"afterTask","lastId":"${src('02s', 4)}","read":3}}`,
      );
    });

    it('keeps with where a read stood the rows it lost, and reads none from a line that names none', () => {
      const file = memoryRunFile();
      const store = ForgeRunStore.open(file);
      const lost = { rows: 2, codes: ['FIELD_CUSTOM_VALIDATION_EXCEPTION'] };
      store.checkpoint('Account', { lastId: src('001', 9), read: 10, lost, done: true });
      const read = (text: string) =>
        ForgeRunStore.open(memoryRunFile(text)).checkpoints().get('Account');

      expect(read(file.text())).toEqual({ lastId: src('001', 9), read: 10, lost, done: true });
      // A journal cut by hand, or kept by a version that names none.
      for (const other of ['"many"', '{"rows":0,"codes":[]}', '{"rows":-1}', 'null']) {
        expect(read(file.text().replace(JSON.stringify(lost), other))).toEqual({
          lastId: src('001', 9),
          read: 10,
          done: true,
        });
      }
      // Codes alone: a line that holds a sentence gives none of it.
      expect(
        read(file.text().replace('"FIELD_CUSTOM_VALIDATION_EXCEPTION"', '"No: some value",7')),
      ).toMatchObject({ lost: { rows: 2, codes: [] } });
    });

    it('refuses a pass whose name is not one, and reads no checkpoint of such a line', () => {
      const { store, file } = freshStore();
      expect(() =>
        store.checkpoint('EmailMessage', { lastId: src('02s', 1), read: 1 }, 'a/b'),
      ).toThrow(/Not the name of a pass/);
      store.close();
      const forged = `${file.text()}{"at":{"object":"EmailMessage","pass":"x/y","lastId":"${src('02s', 1)}","read":1}}
`;
      expect(ForgeRunStore.open(memoryRunFile(forged)).checkpoints()).toEqual(new Map());
    });

    it('leaves out a line a closed window cut short, and reads the others', () => {
      const text = `${firstPart()}["c","${src('001', 8)}","001T0`;
      const store = ForgeRunStore.open(memoryRunFile(text));
      expect(store.earlierMapped).toBe(3);
      expect(store.targetOf(src('001', 8))).toBeUndefined();
    });
  });

  describe('the ids read', () => {
    it('keeps an id read only when the run did not map it, once the page is through', () => {
      const { store, file } = freshStore();
      store.noteRead(src('001', 1));
      store.noteRead(src('001', 2));
      // Held: asked, it is read all the same.
      expect(store.wasRead(src('001', 2))).toBe(true);
      store.setMapping('created', src('001', 1), tgt('001', 1), 'Account');
      store.settleReads();
      store.flush();

      expect(store.wasRead(src('001', 1))).toBe(true);
      expect(store.wasRead(src('001', 2))).toBe(true);
      expect(store.wasRead(src('001', 3))).toBe(false);
      expect(store.targetOf(src('001', 2))).toBeUndefined();
      const readLines = file
        .text()
        .split('\n')
        .filter((line) => line.startsWith('["i"'));
      expect(readLines).toEqual([`["i","${src('001', 2)}"]`]);
    });

    it('maps an id read once it is written', () => {
      const { store } = freshStore();
      store.noteRead(src('001', 1));
      store.settleReads();
      store.setMapping('created', src('001', 1), tgt('001', 1), 'Account');
      expect(store.targetOf(src('001', 1))).toBe(tgt('001', 1));
      expect(store.mappedSize).toBe(1);
    });
  });

  describe('what is owed', () => {
    it('gives the lookups owed back a page at a time, in the order owed, each with its kind', () => {
      const { store } = freshStore();
      for (let n = 0; n < 5; n++) {
        store.owe(
          {
            objectApiName: 'Account',
            newId: tgt('001', n),
            sourceId: src('001', n),
            fieldName: 'ParentId',
            sourceRefId: src('001', n + 1),
            ...(n === 4 ? { insertOnly: true as const } : {}),
          },
          n === 3,
        );
      }
      const pages = [...store.owedPages(2)];
      expect(pages.map((page) => page.length)).toEqual([2, 2, 1]);
      expect(pages[1][1]).toEqual({
        update: {
          objectApiName: 'Account',
          newId: tgt('001', 3),
          sourceId: src('001', 3),
          fieldName: 'ParentId',
          sourceRefId: src('001', 4),
        },
        toRowWrittenBefore: true,
      });
      expect(pages[2][0].update.insertOnly).toBe(true);
    });

    it('gives back, to every part, what a lookup held of old in a record the target held before', () => {
      const file = memoryRunFile();
      const store = ForgeRunStore.open(file);
      store.beginPart(new Date());
      const owed = [tgt('001', 9), null, undefined].map((found, n) => ({
        objectApiName: 'Account',
        newId: tgt('001', n),
        sourceId: src('001', n),
        fieldName: 'ParentId',
        sourceRefId: src('001', n + 1),
        ...(found === undefined ? {} : { found }),
      }));
      for (const update of owed) store.owe(update);

      expect([...store.owedPages(5)].flat().map(({ update }) => update)).toStrictEqual(owed);
      store.flush();
      const next = ForgeRunStore.open(memoryRunFile(file.text()));
      next.beginPart(new Date());
      expect(next.owedLeftByEarlierParts()).toStrictEqual(owed);
    });

    it('gives the statuses owed back in the order owed, and counts each object with a few samples', () => {
      const { store } = freshStore();
      for (let n = 0; n < 5; n++) store.oweStatus('Order', tgt('801', n), 'Activated');
      store.oweStatus('Contract', tgt('800', 0), 'Activated');
      expect([...store.statusLines()].map(({ id }) => id)).toEqual([
        ...Array.from({ length: 5 }, (_, n) => tgt('801', n)),
        tgt('800', 0),
      ]);
      const owed = store.statusesOwed();
      expect(owed.get('Order')?.count).toBe(5);
      expect(owed.get('Order')?.samples).toHaveLength(3);
      expect(owed.get('Contract')?.count).toBe(1);
    });
  });

  it('keeps which rows did not go in, and under what, for the part that takes the run up', () => {
    const file = memoryRunFile();
    const first = ForgeRunStore.open(file);
    first.beginPart(new Date('2026-10-14T08:00:00.000Z'));
    expect([...first.rowsNotIn()]).toEqual([]);
    first.rowNotIn('802000000000004AAA', '801000000000002AAA');
    first.close();

    const second = ForgeRunStore.open(memoryRunFile(file.text()));
    second.beginPart(new Date('2026-10-14T09:00:00.000Z'));
    second.rowNotIn('802000000000006AAA', '801000000000002AAA');
    expect([...second.rowsNotIn()]).toEqual([
      ['802000000000004AAA', '801000000000002AAA'],
      ['802000000000006AAA', '801000000000002AAA'],
    ]);
    // Neither read nor mapped by it: a part that reads the row again writes it.
    expect(second.mapping('802000000000004AAA')).toBeUndefined();
    expect(second.wasRead('802000000000004AAA')).toBe(false);
  });

  it('takes no relation it filled for a row that did not go in', () => {
    const file = memoryRunFile();
    const first = ForgeRunStore.open(file);
    first.beginPart(new Date('2026-10-14T08:00:00.000Z'));
    first.filled(
      [{ id: '07k000000000001AAA', fields: ['Roles'] }],
      new Date('2026-10-14T08:01:00.000Z'),
    );
    first.rowNotIn('802000000000004AAA', '801000000000002AAA');
    first.close();

    const second = ForgeRunStore.open(memoryRunFile(file.text()));
    expect([...second.rowsNotIn()]).toEqual([['802000000000004AAA', '801000000000002AAA']]);
    expect(relationFilledOf(file.text().split('\n')[1])).toEqual({
      relation: { id: '07k000000000001AAA', fields: ['Roles'] },
      sentAt: '2026-10-14T08:01:00.000Z',
    });
  });

  describe('how the target holds a record owed a status', () => {
    it('is a draft until a part says otherwise, and what was said last is kept for the parts after', () => {
      const { store, file } = freshStore();
      for (let n = 0; n < 4; n++) store.oweStatus('Order', tgt('801', n), 'Activated');
      expect(store.owesDraftsAlone).toBe(true);
      store.noteHeldAs('Order', tgt('801', 1), 'unknown');
      store.noteHeldAs('Order', tgt('801', 2), 'unknown');
      store.noteHeldAs('Order', tgt('801', 2), 'past');
      store.noteHeldAs('Order', tgt('801', 3), 'past');
      store.noteHeldAs('Order', tgt('801', 3), 'draft');
      const each = (of: ForgeRunStore) => [0, 1, 2, 3].map((n) => of.heldAs(tgt('801', n)));
      expect(each(store)).toEqual(['draft', 'unknown', 'past', 'draft']);
      store.close();

      const again = ForgeRunStore.open(memoryRunFile(file.text()));
      again.beginPart(at);
      expect(again.owesDraftsAlone).toBe(false);
      expect(each(again)).toEqual(['draft', 'unknown', 'past', 'draft']);
      // Said of a status owed, never given back: each is owed still.
      expect(again.statusesOwed().get('Order')?.count).toBe(4);
    });

    it('is not learned from a line that names no way of holding it', () => {
      const store = ForgeRunStore.open(
        memoryRunFile(`["k","Order","${tgt('801', 1)}","elsewhere"]\n["k","Order"]\n`),
      );
      expect(store.heldAs(tgt('801', 1))).toBe('draft');
      expect(store.owesDraftsAlone).toBe(true);
    });

    it('is owed by the part that wrote its line, or by one before it', () => {
      const { store, file } = freshStore();
      store.oweStatus('Order', tgt('801', 1), 'Activated');
      expect([...store.statusLines()].map(({ earlier }) => earlier)).toEqual([false]);
      store.close();

      const again = ForgeRunStore.open(memoryRunFile(file.text()));
      again.beginPart(at);
      again.oweStatus('Order', tgt('801', 2), 'Activated');
      expect([...again.statusLines()].map(({ earlier }) => earlier)).toEqual([true, false]);
    });
  });

  describe('what was done once', () => {
    it('knows each lookup filled in and each status given back, in this part and in the parts before it', () => {
      const { store, file } = freshStore();
      for (let n = 0; n < 3_000; n++) store.patched(tgt('001', n), 'ParentId');
      store.patched(tgt('001', 0), 'Key_Contact__c');
      store.oweStatus('Order', tgt('801', 1), 'Activated');
      store.oweStatus('Order', tgt('801', 2), 'Activated');
      store.gaveStatus('Order', tgt('801', 1));
      expect(store.wasPatched(tgt('001', 2_999), 'ParentId')).toBe(true);
      expect(store.wasPatched(tgt('001', 3_000), 'ParentId')).toBe(false);
      expect(store.wasPatched(tgt('001', 1), 'Key_Contact__c')).toBe(false);
      expect(store.statusGiven(tgt('801', 1))).toBe(true);
      expect(store.statusGiven(tgt('801', 2))).toBe(false);
      store.close();

      const again = ForgeRunStore.open(memoryRunFile(file.text()));
      again.beginPart(at);
      expect(again.wasPatched(tgt('001', 0), 'ParentId')).toBe(true);
      expect(again.wasPatched(tgt('001', 0), 'Key_Contact__c')).toBe(true);
      expect(again.wasPatched(tgt('001', 1), 'Key_Contact__c')).toBe(false);
      expect(again.statusGiven(tgt('801', 1))).toBe(true);
      // Only the status not given back is still owed.
      expect(again.statusesOwed()).toEqual(
        new Map([
          [
            'Order',
            {
              count: 1,
              samples: [{ objectApiName: 'Order', id: tgt('801', 2), status: 'Activated' }],
            },
          ],
        ]),
      );
      again.gaveStatus('Order', tgt('801', 2));
      expect(again.statusesOwed()).toEqual(new Map());
    });

    it('owes no more a status its record was never taken from, the target having refused the draft, in this part and in those after it', () => {
      const { store, file } = freshStore();
      store.oweStatus('Order', tgt('801', 1), 'Activated');
      store.noteHeldAs('Order', tgt('801', 1), 'unknown');
      store.keptStatus('Order', tgt('801', 1));
      store.close();

      const again = ForgeRunStore.open(memoryRunFile(file.text()));
      for (const one of [store, again]) {
        expect(one.statusGiven(tgt('801', 1))).toBe(true);
        expect(one.statusesOwed()).toEqual(new Map());
      }
      // Its line is not that of a status given back, which says the run wrote to the record.
      expect(file.text()).toContain(`["g","Order","${tgt('801', 1)}","kept"]`);
    });

    it('counts the rows this part linked to a record the run created, in any part, apart from those linked to what the target held', () => {
      // Told apart by their first fifteen characters, as a removal tells records.
      const { store, file } = freshStore();
      store.setMapping('created', src('001', 1), tgt('001', 1_000), 'Account');
      // Refused as a copy of the account the run had just written.
      store.setMapping('existing', src('001', 2), tgt('001', 1_000), 'Account');
      store.setMapping('existing', src('001', 3), tgt('001', 1_000), 'Account');
      // Refused as a copy of an account the target held.
      store.setMapping('existing', src('001', 4), tgt('001', 90_000), 'Account');
      // A record a job wrote under no row, then a row refused as its copy.
      store.createdUnattributed('Contact', [tgt('003', 7_000)]);
      store.setMapping('existing', src('003', 7), tgt('003', 7_000), 'Contact');
      // Linked to a contact the platform wrote with the run's account: said apart.
      store.setMapping('existing', src('003', 8), tgt('001', 1_000), 'Contact');
      store.withTheirRecord(src('003', 8));
      expect(store.linkedToCreatedCount()).toBe(3);
      store.close();

      // A part that takes the run up counts its own rows linked to a record
      // the run created in any part, as its lines say them (`createdTarget`):
      // counted only when this part created it, a row linked to the first
      // part's account was said already in the target. The rows earlier
      // parts linked are theirs.
      const again = ForgeRunStore.open(memoryRunFile(file.text()));
      again.beginPart(at);
      again.setMapping('existing', src('001', 5), tgt('001', 1_000), 'Account');
      again.setMapping('existing', src('001', 6), tgt('001', 90_000), 'Account');
      again.setMapping('existing', src('003', 9), tgt('003', 7_000), 'Contact');
      expect(again.createdTarget(tgt('001', 1_000))).toBe(true);
      expect(again.linkedToCreatedCount()).toBe(2);
      expect(freshStore().store.linkedToCreatedCount()).toBe(0);
    });

    it('tells a record the run created, in any part, from one it linked to or wrote over, by the first fifteen characters of its id', () => {
      // Told apart by their first fifteen characters, as the org names a record.
      const rec = (n: number): string => `001T${String(n).padStart(11, '0')}AAA`;
      const { store, file } = freshStore();
      store.setMapping('created', src('001', 1), rec(1), 'Account');
      store.setMapping('existing', src('001', 2), rec(2), 'Account');
      store.setMapping('updated', src('001', 3), rec(3), 'Account');
      // Created, then said linked to another: its first record is no longer the run's word.
      store.setMapping('created', src('001', 4), rec(4), 'Account');
      store.setMapping('existing', src('001', 4), rec(5), 'Account');
      store.createdUnattributed('Account', [rec(6)]);

      expect(store.createdTarget(rec(1))).toBe(true);
      expect(store.createdTarget(rec(1).slice(0, 15))).toBe(true);
      expect(store.createdTarget(rec(2))).toBe(false);
      expect(store.createdTarget(rec(3))).toBe(false);
      expect(store.createdTarget(rec(4))).toBe(false);
      expect(store.createdTarget(rec(6))).toBe(true);
      expect(store.createdTarget(rec(7))).toBe(false);
      store.close();

      // A part that takes the run up knows what the earlier ones created.
      const again = ForgeRunStore.open(memoryRunFile(file.text()));
      again.beginPart(at);
      expect(again.createdTarget(rec(1))).toBe(true);
      expect(again.createdTarget(rec(6))).toBe(true);
      expect(again.createdTarget(rec(2))).toBe(false);
    });

    it("marks each record the platform wrote with one the run created once a part, and gives back this part's, in the order marked", () => {
      const { store, file } = freshStore();
      store.withTheirRecord(src('003', 1));
      store.withTheirRecord(src('00T', 2));
      store.withTheirRecord(src('003', 1));
      expect(store.withTheirRecordCount).toBe(2);
      expect([...store.withTheirRecordIds()]).toEqual([src('003', 1), src('00T', 2)]);
      // None of them a mapping, or an id read.
      expect(store.mapping(src('003', 1))).toBeUndefined();
      expect(store.wasRead(src('003', 1))).toBe(false);
      store.close();

      // A part that takes the run up marks those it meets, one an earlier
      // part marked too: it counts them among the records it linked to.
      const again = ForgeRunStore.open(memoryRunFile(file.text()));
      again.beginPart(at);
      again.withTheirRecord(src('003', 1));
      again.withTheirRecord(src('003', 3));
      again.withTheirRecord(src('003', 1));
      expect(again.withTheirRecordCount).toBe(2);
      expect([...again.withTheirRecordIds()]).toEqual([src('003', 1), src('003', 3)]);
    });

    it('says whether this part marked a record the platform wrote, not whether an earlier part did', () => {
      const { store, file } = freshStore();
      expect(store.markedWithTheirRecord(src('003', 1))).toBe(false);
      store.withTheirRecord(src('003', 1));
      expect(store.markedWithTheirRecord(src('003', 1))).toBe(true);
      expect(store.markedWithTheirRecord(src('003', 2))).toBe(false);
      store.close();

      const again = ForgeRunStore.open(memoryRunFile(file.text()));
      again.beginPart(at);
      // The earlier part's mark, which this part has not met.
      expect(again.markedWithTheirRecord(src('003', 1))).toBe(false);
      again.withTheirRecord(src('003', 2));
      expect(again.markedWithTheirRecord(src('003', 1))).toBe(false);
      expect(again.markedWithTheirRecord(src('003', 2))).toBe(true);
      again.withTheirRecord(src('003', 1));
      expect(again.markedWithTheirRecord(src('003', 1))).toBe(true);
    });

    it('counts a status given back twice once', () => {
      const { store } = freshStore();
      store.oweStatus('Order', tgt('801', 1), 'Activated');
      store.oweStatus('Order', tgt('801', 2), 'Activated');
      store.gaveStatus('Order', tgt('801', 1));
      store.gaveStatus('Order', tgt('801', 1));
      expect(store.statusesOwed().get('Order')?.count).toBe(1);
    });
  });

  describe('the file', () => {
    it('holds its lines until the calls under way are through, and every line once flushed', async () => {
      const { store, file } = freshStore();
      store.setMapping('created', src('001', 1), tgt('001', 1), 'Account');
      expect(file.text()).not.toContain(src('001', 1));
      await Promise.resolve();
      expect(file.text()).toContain(`["c","${src('001', 1)}","${tgt('001', 1)}","Account"]`);
    });

    it('writes the line of an insert call at once, before the call goes, and its answer with what it created', () => {
      const { store, file } = freshStore();
      const callId = store.sent(
        'Contact',
        ['LastName'],
        [{ sourceId: src('003', 1), fingerprint: 'abcdefg1234567' }],
        at,
      );
      // On disk before the run awaits the call: a process killed meanwhile leaves it.
      expect(file.text().trim().split('\n').at(-1)).toBe(
        `["x","${callId}","Contact","${at.toISOString()}",["LastName"],[["${src('003', 1)}","abcdefg1234567"]],[]]`,
      );
      store.setMapping('created', src('003', 1), tgt('003', 1), 'Contact');
      store.answered(callId);
      store.flush();
      expect(file.text().trim().split('\n').slice(-2)).toEqual([
        `["c","${src('003', 1)}","${tgt('003', 1)}","Contact"]`,
        `["a","${callId}"]`,
      ]);
      // Neither line is a record the run mapped.
      expect([...store.mappings()].map((mapping) => mapping.sourceId)).toEqual([src('003', 1)]);
    });

    it('keeps with an insert call the lookups each of its rows goes in without, by its place in the call', () => {
      const { store, file } = freshStore();
      store.sent(
        'Contact',
        ['LastName'],
        [
          { sourceId: src('003', 1), fingerprint: 'abcdefg1234567' },
          {
            sourceId: src('003', 2),
            fingerprint: 'hijklmn1234567',
            owes: [
              { field: 'ReportsToId', sourceRefId: src('003', 1) },
              { field: 'MasterRecordId', sourceRefId: src('003', 1), insertOnly: true },
            ],
          },
        ],
        at,
      );
      const line = JSON.parse(file.text().trim().split('\n').at(-1) ?? '') as unknown[];
      expect(line[6]).toEqual([
        [1, 'ReportsToId', src('003', 1), 0],
        [1, 'MasterRecordId', src('003', 1), 1],
      ]);
    });

    it('tells a row found after a stop whose call said what it owed from one of a journal of 1.61', () => {
      const file = memoryRunFile(
        [
          JSON.stringify({ run: { journalId: 'j', targetOrgId: 'org', startedAt: at } }),
          JSON.stringify({ part: { n: 0, startedAt: at } }),
          JSON.stringify(['c', src('003', 1), tgt('003', 1), 'Contact', 'found']),
          JSON.stringify(['c', src('003', 2), tgt('003', 2), 'Contact', 'found-owed']),
          JSON.stringify(['c', src('003', 3), tgt('003', 3), 'Contact']),
        ].join('\n') + '\n',
      );
      const store = ForgeRunStore.open(file);
      expect([1, 2, 3].map((n) => store.wasFoundAfterStop(src('003', n)))).toEqual([
        true,
        true,
        false,
      ]);
      expect([1, 2, 3].map((n) => store.owesUntold(src('003', n)))).toEqual([true, false, false]);
      expect(store.foundSinceTheStop).toEqual({ rows: 2, untold: 1 });
    });

    it('says whether a part was handed the records of a run it retried', () => {
      const { store, file } = freshStore();
      store.setMapping('created', src('001', 1), tgt('001', 1), 'Account');
      store.flush();
      expect(ForgeRunStore.open(file).handedRecordsOver).toBe(false);
      store.setMapping('existing', src('001', 2), tgt('001', 2));
      store.flush();
      expect(ForgeRunStore.open(file).handedRecordsOver).toBe(true);
    });

    it('writes the job a call went as at once, and the records a job wrote that no row was matched to, none of them a mapping', () => {
      const { store, file } = freshStore();
      store.setMapping('updated', src('001', 9), tgt('001', 9), 'Account');
      const callId = store.sent(
        'Account',
        ['Name'],
        [{ sourceId: src('001', 1), fingerprint: 'abcdefg1234567' }],
        at,
      );
      store.jobOpened(callId, '750000000000001AAA');
      // On disk before the job is closed: a process killed meanwhile leaves it.
      expect(file.text().trim().split('\n').at(-1)).toBe(`["j","${callId}","750000000000001AAA"]`);
      store.createdUnattributed('Account', [tgt('001', 2), tgt('001', 3)]);
      store.createdUnattributed('Account', []);
      store.answered(callId);
      store.flush();
      expect(file.text().trim().split('\n').slice(-2)).toEqual([
        `["n","Account",["${tgt('001', 2)}","${tgt('001', 3)}"]]`,
        `["a","${callId}"]`,
      ]);
      // Opened again, the store reads neither line as a record the run mapped.
      const reopened = ForgeRunStore.open(file);
      expect([...reopened.mappings()].map((mapping) => mapping.sourceId)).toEqual([src('001', 9)]);
      expect(reopened.mapping('Account')).toBeUndefined();
    });

    it('starts each part with a line of its own', () => {
      const { file } = freshStore();
      expect(file.text().split('\n')[1]).toBe(
        '{"part":{"n":0,"startedAt":"2026-10-14T08:00:00.000Z"}}',
      );
    });

    it('throws before a call whose line the disk refuses, which no line on the disk says was sent, and tells the run once', () => {
      const kept = memoryRunFile();
      let full = false;
      const store = ForgeRunStore.open({
        ...kept,
        append: (added) => {
          if (full) throw new Error('ENOSPC: no space left on device');
          kept.append(added);
        },
      });
      store.beginPart(at);
      const told = vi.fn();
      store.onRefused(told);
      full = true;
      const before = kept.text();

      expect(() => store.sent('Account', ['Name'], [], at)).toThrow(ForgeJournalRefusedError);
      expect(() => store.sent('Account', ['Name'], [], at)).toThrow(/ENOSPC/);
      expect(told).toHaveBeenCalledOnce();
      expect(kept.text()).toBe(before);

      // The room back as the file is let go, the calls that never went are closed.
      full = false;
      store.close();
      expect(store.unwritten).toBeUndefined();
      expect(callsInFlight(kept)).toBe(0);
    });

    it('names what it mapped on no line the disk took, until the disk takes them as the file is let go', () => {
      for (const roomAtTheEnd of [false, true]) {
        const kept = memoryRunFile();
        let room = Number.POSITIVE_INFINITY;
        const store = ForgeRunStore.open({
          ...kept,
          append: (text) => {
            const bytes = Buffer.from(text);
            kept.append(bytes.subarray(0, room));
            const over = bytes.length > room;
            room = Math.max(0, room - bytes.length);
            if (over) throw new Error('ENOSPC: no space left on device');
          },
        });
        store.beginPart(at);
        store.setMapping('created', src('001', 1), tgt('001', 1), 'Account');
        store.flush();
        expect(store.unkept()).toEqual([]);
        // Room for the line of the second record, and the start of the third's.
        room = JSON.stringify(['c', src('001', 2), tgt('001', 2), 'Account']).length + 10;
        store.setMapping('created', src('001', 2), tgt('001', 2), 'Account');
        store.setMapping('created', src('001', 3), tgt('001', 3), 'Account');
        store.setMapping('existing', src('001', 4), tgt('001', 4), 'Account');
        const unkept = [
          { kind: 'created', sourceId: src('001', 3), targetId: tgt('001', 3) },
          { kind: 'existing', sourceId: src('001', 4), targetId: tgt('001', 4) },
        ].map((mapping) => ({ ...mapping, objectApiName: 'Account', earlier: false }));
        expect(store.unkept()).toEqual(unkept);

        if (roomAtTheEnd) room = Number.POSITIVE_INFINITY;
        store.close();
        expect(store.unkept()).toEqual(roomAtTheEnd ? [] : unkept);
      }
    });

    it('starts a part on a line of its own in a journal whose last line was cut', () => {
      const cut = memoryRunFile('{"run":{}}\n["c","001S0');
      const store = ForgeRunStore.open(cut);
      store.beginPart(at);

      expect(cut.text().split('\n').slice(1, 3)).toEqual([
        '["c","001S0',
        `{"part":{"n":0,"startedAt":"${at.toISOString()}"}}`,
      ]);
      expect(ForgeRunStore.open(memoryRunFile(cut.text())).partCount).toBe(1);
    });

    describe('on disk', () => {
      const dirs: string[] = [];
      afterEach(() => {
        for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
      });

      it('adds to the file it opens, and reads back what it wrote there', () => {
        const dir = mkdtempSync(join(tmpdir(), 'forge-store-'));
        dirs.push(dir);
        const path = join(dir, 'run.ndjson');
        const first = ForgeRunStore.open(nodeRunFile(path));
        first.beginPart(at);
        first.setMapping('created', src('001', 1), tgt('001', 1), 'Account');
        first.close();

        const second = ForgeRunStore.open(nodeRunFile(path));
        second.beginPart(at);
        second.setMapping('created', src('001', 2), tgt('001', 2), 'Account');
        expect(second.targetOf(src('001', 1))).toBe(tgt('001', 1));
        expect(second.targetOf(src('001', 2))).toBe(tgt('001', 2));
        second.close();

        const lines = readFileSync(path, 'utf8').trim().split('\n');
        expect(lines.filter((line) => line.startsWith('{"part"'))).toHaveLength(2);
        expect(lines.filter((line) => line.startsWith('["c"'))).toHaveLength(2);
      });

      // Windows keeps no POSIX modes: its user profile holds the files apart.
      it.skipIf(process.platform === 'win32')(
        'creates the file its owner’s alone: it names the records the run wrote',
        () => {
          const dir = mkdtempSync(join(tmpdir(), 'forge-store-'));
          dirs.push(dir);
          const path = join(dir, 'run.ndjson');
          const store = ForgeRunStore.open(nodeRunFile(path));
          store.beginPart(at);
          store.setMapping('created', src('001', 1), tgt('001', 1), 'Account');
          store.close();

          expect(statSync(path).mode & 0o777).toBe(0o600);
        },
      );
    });
  });

  describe('the plan of a sample the run writes', () => {
    const SHA = 'a'.repeat(64);

    it('names the plan in the journal at once, and a part that takes the run up reads it back', () => {
      const { store, file } = freshStore();
      expect(store.samplePlan).toBeUndefined();
      store.nameSamplePlan({ dir: '/runs/j.sample', sha256: SHA });
      // Written before the first write, not held to the next turn.
      expect(file.text()).toContain(`{"sample":{"dir":"/runs/j.sample","sha256":"${SHA}"}}`);

      const taken = ForgeRunStore.open(memoryRunFile(file.text()));
      taken.beginPart(at);
      expect(taken.samplePlan).toEqual({ dir: '/runs/j.sample', sha256: SHA });
    });

    it('reads no plan from a line that does not name one, and refuses to name one without its SHA-256', () => {
      const lines = [
        '{"run":{"journalId":"j"}}',
        '{"sample":{"dir":"/runs/j.sample","sha256":"not-a-sha"}}',
        '{"sample":{"dir":"","sha256":"' + SHA + '"}}',
        '{"sample":"/runs/j.sample"}',
      ];
      const store = ForgeRunStore.open(memoryRunFile(`${lines.join('\n')}\n`));
      expect(store.samplePlan).toBeUndefined();
      expect(() => store.nameSamplePlan({ dir: '/runs/j.sample', sha256: 'abc' })).toThrow(
        /SHA-256/,
      );
    });

    it('is not taken for a part, a checkpoint or a run that resumes', () => {
      const { store, file } = freshStore();
      store.nameSamplePlan({ dir: '/runs/j.sample', sha256: SHA });
      const taken = ForgeRunStore.open(memoryRunFile(file.text()));
      expect(taken.partCount).toBe(1);
      expect(taken.checkpoints().size).toBe(0);
      expect(taken.resumes).toBe(false);
    });
  });

  describe('the rows a run is about to write', () => {
    it('are named in the journal at once, a thousand a line, and read back by the part that takes the run up', () => {
      const { store, file } = freshStore();
      const cases = Array.from({ length: 1_001 }, (_, n) => src('500', n).slice(0, 18));
      expect(store.rowsOwedBefore()).toEqual([]);
      store.owesRows('Case', cases);
      store.owesRows('Task', ['00TS00000000001AAA']);

      const lines = file.text().split('\n');
      expect(lines.filter((line) => line.startsWith('{"due":'))).toHaveLength(3);
      // Its own are no earlier part's.
      expect(store.rowsOwedBefore()).toEqual([]);
      expect(ForgeRunStore.open(memoryRunFile(file.text())).rowsOwedBefore()).toEqual([
        { objectApiName: 'Case', sourceIds: cases },
        { objectApiName: 'Task', sourceIds: ['00TS00000000001AAA'] },
      ]);
    });

    it('are none of a line that does not read as such', () => {
      const lines = [
        '{"run":{"journalId":"j"}}',
        '{"due":null}',
        '{"due":{"object":"Case"}}',
        '{"due":{"object":"Case WHERE","ids":["500S00000000001AAA"]}}',
        `{"due":{"object":"Case","ids":["x' OR 1"]}}`,
        '{"due":{"object":"Case","ids":[42]}}',
      ];
      const store = ForgeRunStore.open(memoryRunFile(`${lines.join('\n')}\n`));
      expect(store.rowsOwedBefore()).toEqual([]);
    });
  });

  describe('the roots of a clone from records', () => {
    const SHA = 'b'.repeat(64);
    const roots = {
      objectApiName: 'Account',
      ids: ['001S00000000001AAA', '001S00000000002AAA'],
      sha256: SHA,
      readAt: '2026-11-14T10:00:00.000Z',
      query: { where: "Industry = 'Energy'", limit: 50 },
    };

    it('names them in the journal at once, and a part that takes the run up reads them back, the last named', () => {
      const { store, file } = freshStore();
      expect(store.roots).toBeUndefined();
      store.nameRoots(roots);
      expect(file.text()).toContain('{"roots":{"objectApiName":"Account"');
      store.nameRoots({ ...roots, ids: [roots.ids[0]] });

      const taken = ForgeRunStore.open(memoryRunFile(file.text()));
      expect(taken.roots).toEqual({ ...roots, ids: [roots.ids[0]] });
      expect(taken.partCount).toBe(1);
      expect(taken.resumes).toBe(false);
    });

    it('reads none from a line that does not read as roots, and refuses to name what is not', () => {
      const lines = [
        '{"run":{"journalId":"j"}}',
        `{"roots":{"objectApiName":"Account","ids":["x' OR 1"],"sha256":"${SHA}","readAt":"2026-11-14"}}`,
        `{"roots":{"objectApiName":"Account","ids":[],"sha256":"abc","readAt":"2026-11-14"}}`,
        '{"roots":"Account"}',
      ];
      const store = ForgeRunStore.open(memoryRunFile(`${lines.join('\n')}\n`));
      expect(store.roots).toBeUndefined();
      expect(() => store.nameRoots({ ...roots, sha256: 'abc' })).toThrow(/roots/);
    });
  });
});
