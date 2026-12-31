import { describe, it, expect, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ForgeGraph } from '@sandforge/shared';
import { sayUnreadThrough } from '../../core/storage/unreadKept.js';
import { writtenBy1951 } from '../../test/writtenBy.js';
import { foundBeforeLine, leftAfterLine, stampsKeptLine } from './changedAtResume.js';
import { lastModifiedLine } from './changedWhileWriting.js';
import { changedAsItWroteLine } from './journalChanges.js';
import {
  ForgeRunJournal,
  nodeRunJournal,
  type ForgeRunJournalDeps,
  type ForgeRunResumeHead,
} from './ForgeRunJournal.js';
import { insertCallsIn } from './insertCallJournal.js';
import { memoryJournalKey } from './journalKey.js';
import { runPlanDirOf } from './sample/samplePlanStore.js';

/** A disk in memory: each file's text, by its path. */
function memoryDisk(): { deps: ForgeRunJournalDeps; files: Map<string, string> } {
  const files = new Map<string, string>();
  const deps: ForgeRunJournalDeps = {
    storagePath: '/storage',
    appendFile: async (filePath, content) => {
      files.set(filePath, (files.get(filePath) ?? '') + content);
    },
    readLines: (filePath) =>
      (async function* lines(): AsyncGenerator<string> {
        for (const line of (files.get(filePath) ?? '').split('\n')) yield line;
      })(),
    mkdir: async () => {},
    rm: async (filePath) => {
      files.delete(filePath);
    },
    listFiles: async (dirPath) =>
      [...files.keys()]
        .filter((filePath) => path.dirname(filePath) === dirPath)
        .map((filePath) => path.basename(filePath)),
    openRunFile: (filePath) => ({
      size: () => Buffer.byteLength(files.get(filePath) ?? ''),
      append: (text) => void files.set(filePath, (files.get(filePath) ?? '') + text),
      read: (offset, length) =>
        Buffer.from(files.get(filePath) ?? '').subarray(offset, offset + length),
      close: () => {},
      key: memoryJournalKey(),
    }),
  };
  return { deps, files };
}

const ACCOUNT_A = '001000000000001AAA';
const ACCOUNT_B = '001000000000002AAA';
const CONTACT_A = '003000000000001AAA';
const NEW_ACCOUNT_A = '001000000000101AAA';
const NEW_ACCOUNT_B = '001000000000102AAA';
const NEW_CONTACT_A = '003000000000101AAA';

const STARTED = new Date('2026-10-13T10:00:00.000Z');

/** A run's journal begun, and its first part writing two accounts and a contact. */
async function runThatWrote(journal: ForgeRunJournal, id: string, resume?: ForgeRunResumeHead) {
  await journal.begin(id, 'tgt-org', STARTED, resume);
  const store = journal.open(id);
  store.beginPart(STARTED);
  store.setMapping('created', ACCOUNT_A, NEW_ACCOUNT_A, 'Account');
  store.setMapping('created', ACCOUNT_B, NEW_ACCOUNT_B, 'Account');
  store.checkpoint('Account', { lastId: ACCOUNT_B, read: 2, done: true });
  store.setMapping('created', CONTACT_A, NEW_CONTACT_A, 'Contact');
  store.close();
}

const GRAPH: ForgeGraph = {
  nodes: [],
  edges: [],
  totalRecords: 0,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/** What a run was started with, as the extension keeps it to take the run up. */
const STARTED_WITH: NonNullable<ForgeRunResumeHead['startedWith']> = {
  graph: GRAPH,
  config: {
    inputMode: 'soql',
    soqlQuery: 'SELECT Id FROM Account',
    depth: 'direct',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    anonymizePII: false,
    skipEmpty: true,
    batchSize: 'auto',
  },
};

const RESUME: ForgeRunResumeHead = {
  sourceOrgId: 'src-org',
  fingerprint: 'a'.repeat(64),
  startedWith: STARTED_WITH,
};

describe("a run's journal", () => {
  it('offers what a run that never ended created for removal, children before their parents', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await runThatWrote(journal, 'run-1');

    const left = await journal.leftOver();
    expect(left.map((read) => ForgeRunJournal.planOf(read))).toEqual([
      {
        forgeId: 'run-1',
        targetOrgId: 'tgt-org',
        timestamp: '2026-10-13T10:00:00.000Z',
        duration: 0,
        status: 'partial',
        objects: [
          { objectApiName: 'Contact', ids: [NEW_CONTACT_A] },
          { objectApiName: 'Account', ids: [NEW_ACCOUNT_B, NEW_ACCOUNT_A] },
        ],
        linked: 0,
      },
    ]);
    expect(left[0]?.parts).toBe(1);
    expect(left[0]?.lastEnd).toBeUndefined();
  });

  it('offers with them the records a Bulk API job of the run wrote that no row was matched to, as the command line removes them', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await runThatWrote(journal, 'run-1');
    const store = journal.open('run-1');
    // One with the run's accounts, one of an object no row of the run wrote,
    // and one a mapping names, which the plan holds once.
    store.createdUnattributed('Account', ['001000000000901AAA']);
    store.createdUnattributed('Ticket__c', ['a02000000000901AAA', NEW_ACCOUNT_A]);
    store.close();

    const [left] = await journal.leftOver();
    if (!left) throw new Error('the journal was not left over');

    // Left out, a removal of the run from the list of runs left them in the target.
    expect(ForgeRunJournal.planOf(left)?.objects).toEqual([
      { objectApiName: 'Ticket__c', ids: ['a02000000000901AAA'] },
      { objectApiName: 'Contact', ids: [NEW_CONTACT_A] },
      { objectApiName: 'Account', ids: [NEW_ACCOUNT_B, NEW_ACCOUNT_A, '001000000000901AAA'] },
    ]);
  });

  it('offers a run that wrote only records no row was matched to', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await journal.begin('jobs-only', 'tgt-org', STARTED);
    const store = journal.open('jobs-only');
    store.beginPart(STARTED);
    store.createdUnattributed('Ticket__c', ['a02000000000901AAA']);
    store.close();

    const [left] = await journal.leftOver();
    if (!left) throw new Error('the journal was not left over');

    expect(ForgeRunJournal.planOf(left)?.objects).toEqual([
      { objectApiName: 'Ticket__c', ids: ['a02000000000901AAA'] },
    ]);
  });

  it('reads a journal whose checkpoints name a pass as one whose checkpoints do not, and resumes each read where it stood', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await runThatWrote(journal, 'plain');
    await journal.begin('with-pass', 'tgt-org', STARTED);
    const store = journal.open('with-pass');
    store.beginPart(STARTED);
    store.setMapping('created', ACCOUNT_A, NEW_ACCOUNT_A, 'Account');
    store.setMapping('created', ACCOUNT_B, NEW_ACCOUNT_B, 'Account');
    store.checkpoint('Account', { lastId: ACCOUNT_B, read: 2, done: true });
    // A second read of the object after its turn, stopped part way.
    store.checkpoint('Account', { lastId: ACCOUNT_A, read: 1 }, 'afterTask');
    store.setMapping('created', CONTACT_A, NEW_CONTACT_A, 'Contact');
    store.close();

    const [plain, withPass] = await Promise.all([journal.read('plain'), journal.read('with-pass')]);
    if (!plain || !withPass) throw new Error('a journal did not read');
    expect(withPass.created).toEqual(plain.created);
    expect(ForgeRunJournal.planOf(withPass)?.objects).toEqual(
      ForgeRunJournal.planOf(plain)?.objects,
    );
    expect(ForgeRunJournal.planOf(withPass)?.objects).toHaveLength(2);
    expect(journal.open('with-pass').checkpoints()).toEqual(
      new Map([
        ['Account', { lastId: ACCOUNT_B, read: 2, done: true }],
        ['Account/afterTask', { lastId: ACCOUNT_A, read: 1 }],
      ]),
    );
  });

  it('leaves nothing over once the run ended or was kept, nor for a run under way', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await runThatWrote(journal, 'ended');
    await journal.end('ended');
    await runThatWrote(journal, 'kept');
    await journal.stop('kept', 'cancelled', 'forge-kept');
    await runThatWrote(journal, 'running');

    expect(await journal.leftOver(new Set(['running']))).toEqual([]);
    expect(await journal.read('ended')).toBeUndefined();
    expect((await journal.read('kept'))?.lastEnd).toMatchObject({
      status: 'cancelled',
      forgeId: 'forge-kept',
    });
  });

  it('says what the run was started with, and what the last of its parts created', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await runThatWrote(journal, 'resumable', RESUME);
    await journal.stop('resumable', 'cancelled', 'forge-first');
    // A second part, resuming the first, writes one more account and stops.
    const store = journal.open('resumable');
    expect(store.mapping(ACCOUNT_A)?.earlier).toBe(true);
    store.beginPart(STARTED);
    store.setMapping('created', '001000000000003AAA', '001000000000103AAA', 'Account');
    store.close();

    const read = await journal.read('resumable');
    expect(read?.resume).toEqual(RESUME);
    expect(read?.parts).toBe(2);
    expect(read?.lastEnd).toBeUndefined();
    expect(read?.created).toEqual([{ objectApiName: 'Account', ids: ['001000000000103AAA'] }]);
  });

  it('says the roots a clone from records named, and none for any other run', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await journal.begin('from-records', 'tgt-org', STARTED, RESUME);
    const store = journal.open('from-records');
    store.beginPart(STARTED);
    const roots = {
      objectApiName: 'Account',
      ids: [ACCOUNT_A, ACCOUNT_B],
      sha256: 'c'.repeat(64),
      readAt: STARTED.toISOString(),
      query: { where: "Industry = 'Energy'" },
    };
    store.nameRoots(roots);
    store.setMapping('created', ACCOUNT_A, NEW_ACCOUNT_A, 'Account');
    store.close();

    const read = await journal.read('from-records');
    expect(read?.roots).toEqual(roots);
    expect(read?.created).toEqual([{ objectApiName: 'Account', ids: [NEW_ACCOUNT_A] }]);

    await runThatWrote(journal, 'plain', RESUME);
    expect((await journal.read('plain'))?.roots).toBeUndefined();
  });

  it('says beside the journal how its last part ended, until a part resuming it begins', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await runThatWrote(journal, 'run', RESUME);
    expect(await journal.lastEnd('run')).toBeUndefined();
    await journal.stop('run', 'cancelled', 'forge-first');
    expect(await journal.lastEnd('run')).toMatchObject({
      status: 'cancelled',
      forgeId: 'forge-first',
      at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });

    await journal.resuming('run');
    expect(await journal.lastEnd('run')).toBeUndefined();
    const store = journal.open('run');
    store.beginPart(STARTED);
    store.close();
    // The part resuming it found left over, with how the part before ended.
    const [read] = await journal.leftOver();
    expect(read?.endBefore).toMatchObject({ status: 'cancelled', forgeId: 'forge-first' });
    expect(read?.created).toEqual([]);

    await journal.stop('run', 'failure', 'forge-second');
    expect(await journal.leftOver()).toEqual([]);
    await journal.end('run');
    expect(await journal.lastEnd('run')).toBeUndefined();
    expect(await journal.read('run')).toBeUndefined();
  });

  it('says what a part wrote to the records of the parts before it, and how its writes found and left them', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await runThatWrote(journal, 'run', RESUME);
    await journal.stop('run', 'cancelled', 'forge-first');
    await journal.resuming('run');
    const user = '005000000000001AAA';
    const [from, to] = ['2026-10-13T10:01:00.000Z', '2026-10-13T10:02:00.000Z'];
    const store = journal.open('run');
    store.beginPart(STARTED);
    store.keepStamps(stampsKeptLine(user));
    store.keepStamps(foundBeforeLine(1, [{ id: NEW_ACCOUNT_A, at: from, by: user }], new Date()));
    store.keepStamps(leftAfterLine(1, [{ id: NEW_ACCOUNT_A, at: to }]));
    store.patched(NEW_CONTACT_A, 'AccountId');
    store.gaveStatus('Order', '801000000000001AAA');
    store.noteHeldAs('Order', '801000000000002AAA', 'unknown');
    store.close();

    expect(await journal.saidOfEarlierParts('run', 1)).toEqual({
      wrote: [NEW_CONTACT_A, '801000000000001AAA', '801000000000002AAA'],
      stamped: [{ id: NEW_ACCOUNT_A, from, by: user, to }],
    });
    expect(await journal.saidOfEarlierParts('run', 0)).toEqual({ wrote: [] });
    expect(await journal.saidOfEarlierParts('another', 1)).toEqual({ wrote: [] });
  });

  it('names the run each ended part of the journal was kept as, and none of a journal that is gone', async () => {
    const { deps, files } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await runThatWrote(journal, 'run', RESUME);
    await journal.stop('run', 'cancelled', 'forge-first');
    await journal.resuming('run');
    const store = journal.open('run');
    store.beginPart(STARTED);
    store.setMapping('created', '001000000000003AAA', '001000000000103AAA', 'Account');
    store.close();
    // The part under way has no end yet: it names no run.
    expect(await journal.partsOf('run')).toEqual(['forge-first']);

    await journal.stop('run', 'interrupted', 'run-1');
    // A line a closed window cut short is passed over.
    files.set(journal.pathOf('run'), `${files.get(journal.pathOf('run'))}{"end":{"stat`);
    expect(await journal.partsOf('run')).toEqual(['forge-first', 'run-1']);

    await journal.end('run');
    expect(await journal.partsOf('run')).toEqual([]);
  });

  it('gives what the last part created and linked to by source id, as a history entry keeps it', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await journal.begin('remap', 'tgt-org', STARTED);
    const store = journal.open('remap');
    store.beginPart(STARTED);
    store.setMapping('created', ACCOUNT_A, NEW_ACCOUNT_A, 'Account');
    store.setMapping('existing', ACCOUNT_B, NEW_ACCOUNT_B, 'Account');
    store.close();
    const read = await journal.read('remap');
    expect(read?.remap).toEqual({
      table: { [ACCOUNT_A]: NEW_ACCOUNT_A, [ACCOUNT_B]: NEW_ACCOUNT_B },
      createdByObject: [{ objectApiName: 'Account', sourceIds: [ACCOUNT_A] }],
      linked: [ACCOUNT_B],
    });
    expect(read?.created).toEqual([{ objectApiName: 'Account', ids: [NEW_ACCOUNT_A] }]);
  });

  it('says which of the records linked to the platform wrote with one the run created, as its parts marked them', async () => {
    // Read as linked to alone, the contacts the platform wrote with a whole-
    // org clone's person accounts were said to stay: "10 record(s) the target
    // already held, which the run linked to or wrote over, stay".
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await journal.begin('persons', 'tgt-org', STARTED);
    const store = journal.open('persons');
    store.beginPart(STARTED);
    store.setMapping('created', ACCOUNT_A, NEW_ACCOUNT_A, 'Account');
    store.setMapping('existing', CONTACT_A, NEW_CONTACT_A, 'Contact');
    store.setMapping('existing', ACCOUNT_B, NEW_ACCOUNT_B, 'Account');
    store.withTheirRecord(CONTACT_A);
    // An email's task: the run's to delete all the same.
    const [task, theirs] = ['00TSRC000000001AAA', '00TTGT000000001AAA'];
    store.setMapping('created', task, theirs, 'Task');
    store.withTheirRecord(task);
    store.close();

    const read = await journal.read('persons');
    expect(read?.remap.linked).toEqual([CONTACT_A, ACCOUNT_B]);
    expect(read?.remap.withTheirRecord).toEqual([CONTACT_A, task]);
    expect(read?.created).toContainEqual({ objectApiName: 'Task', ids: [theirs] });
    // A journal that marked none says none.
    await runThatWrote(journal, 'plain');
    expect((await journal.read('plain'))?.remap).not.toHaveProperty('withTheirRecord');
  });

  it('counts per object the rows each part linked to what the platform wrote with a record of the run, as the part counted them', async () => {
    // An entry read from the journal of a part a closed window stopped said
    // them with the records the target held: the journal kept no count.
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await journal.begin('platform', 'tgt-org', STARTED, RESUME);
    const store = journal.open('platform');
    store.beginPart(STARTED);
    store.writtenByThePlatform('Contact', 2);
    store.writtenByThePlatform('AccountContactRelation', 1);
    store.writtenByThePlatform('Contact', 1);
    store.writtenByThePlatform('Contact', 0);
    store.beginPart(STARTED);
    store.writtenByThePlatform('Contact', 4);
    store.close();
    const filePath = journal.pathOf('platform');

    expect((await journal.read('platform'))?.writtenByThePlatform).toEqual([
      { objectApiName: 'Contact', rows: 4 },
    ]);
    expect((await journal.readAt(filePath, 0))?.writtenByThePlatform).toEqual([
      { objectApiName: 'Contact', rows: 3 },
      { objectApiName: 'AccountContactRelation', rows: 1 },
    ]);
    expect((await journal.readAt(filePath, 'all'))?.writtenByThePlatform).toEqual([
      { objectApiName: 'Contact', rows: 7 },
      { objectApiName: 'AccountContactRelation', rows: 1 },
    ]);
    // A journal that counted none says none.
    await runThatWrote(journal, 'plain');
    expect(await journal.read('plain')).not.toHaveProperty('writtenByThePlatform');
  });

  it('reads the records a Bulk API job of the parts read wrote that no row was matched to, never one a mapping names', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await journal.begin('jobs', 'tgt-org', STARTED, RESUME);
    const first = journal.open('jobs');
    first.beginPart(STARTED);
    first.setMapping('created', ACCOUNT_A, NEW_ACCOUNT_A, 'Account');
    // A job's record no row was matched to, and one a mapping names.
    first.createdUnattributed('Account', ['001000000000901AAA', NEW_ACCOUNT_A]);
    first.close();
    await journal.stop('jobs', 'cancelled', 'forge-first');
    await journal.resumingAt(journal.pathOf('jobs'));
    const store = journal.openAt(journal.pathOf('jobs'));
    store.beginPart(STARTED);
    store.createdUnattributed('Contact', ['003000000000902AAA']);
    store.close();
    const file = journal.pathOf('jobs');

    expect((await journal.readAt(file, 'all'))?.unattributed).toEqual([
      { objectApiName: 'Account', ids: ['001000000000901AAA'] },
      { objectApiName: 'Contact', ids: ['003000000000902AAA'] },
    ]);
    expect((await journal.readAt(file, 0))?.unattributed).toEqual([
      { objectApiName: 'Account', ids: ['001000000000901AAA'] },
    ]);
    expect((await journal.readAt(file))?.unattributed).toEqual([
      { objectApiName: 'Contact', ids: ['003000000000902AAA'] },
    ]);
    // The ids of a part name those of its jobs, but one a row of a later part was matched to.
    expect((await journal.idsOf('jobs', 0))?.unattributed).toEqual([
      { objectApiName: 'Account', ids: ['001000000000901AAA'] },
    ]);
    const matched = journal.openAt(file);
    matched.setMapping('created', ACCOUNT_B, '001000000000901AAA', 'Account');
    matched.close();
    expect(await journal.idsOf('jobs', 0)).not.toHaveProperty('unattributed');
    // A journal no job wrote to says none.
    await runThatWrote(journal, 'rest', RESUME);
    expect(await journal.readAt(journal.pathOf('rest'))).not.toHaveProperty('unattributed');
  });

  it('reads the relations of contacts the target held whose empty fields the parts read filled, part by part', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await journal.begin('filled', 'tgt-org', STARTED, RESUME);
    const first = journal.open('filled');
    first.beginPart(STARTED);
    first.setMapping('created', ACCOUNT_A, NEW_ACCOUNT_A, 'Account');
    const [one, two] = [
      { id: '07k000000000001AAA', fields: ['Roles', 'StartDate'] },
      {
        id: '07k000000000002AAA',
        fields: ['Roles'],
        found: { at: '2026-10-14T07:00:00.000+0000', by: '005000000000001AAA' },
      },
    ];
    first.filled([one], new Date('2026-10-14T08:02:00.000Z'));
    first.close();
    await journal.stop('filled', 'cancelled', 'forge-first');
    await journal.resumingAt(journal.pathOf('filled'));
    const store = journal.openAt(journal.pathOf('filled'));
    store.beginPart(STARTED);
    store.filled([two], new Date('2026-10-14T09:03:00.000Z'));
    store.close();
    const file = journal.pathOf('filled');

    expect((await journal.readAt(file, 'all'))?.relationsFilled).toEqual([one, two]);
    expect(await journal.readAt(file, 0)).toMatchObject({
      relationsFilled: [one],
      relationsFilledAt: '2026-10-14T08:02:00.000Z',
    });
    expect(await journal.readAt(file)).toMatchObject({
      relationsFilled: [two],
      relationsFilledAt: '2026-10-14T09:03:00.000Z',
    });
    expect(await journal.relationsFilledOf('filled', 0)).toEqual([one]);
    expect(await journal.relationsFilledOf('filled', 1)).toEqual([two]);
    expect(await journal.relationsFilledOf('gone', 0)).toBeUndefined();
    // They are no record of the run, and a journal that filled none says none.
    expect((await journal.readAt(file, 'all'))?.remap.linked).toEqual([]);
    await runThatWrote(journal, 'plain', RESUME);
    expect(await journal.readAt(journal.pathOf('plain'))).not.toHaveProperty('relationsFilled');
  });

  it('leaves out of them what the target refused, in the part it refused it', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await journal.begin('refused', 'tgt-org', STARTED, RESUME);
    const relation = (n: number, ...fields: string[]) => ({
      id: `07k${String(n).padStart(12, '0')}AAA`,
      fields,
    });
    const file = journal.pathOf('refused');
    const first = journal.open('refused');
    first.beginPart(STARTED);
    first.filled([relation(1, 'Roles', 'StartDate'), relation(2, 'Roles'), relation(3, 'Roles')]);
    first.notFilled([relation(1, 'Roles'), relation(2, 'Roles')]);
    first.close();
    const filled = [relation(1, 'StartDate'), relation(3, 'Roles')];
    expect((await journal.readAt(file))?.relationsFilled).toEqual(filled);
    expect(await journal.relationsFilledOf('refused', 0)).toEqual(filled);

    // Taken up, the target takes the second, and refuses the third nothing it had taken.
    await journal.stop('refused', 'cancelled', 'forge-first');
    await journal.resumingAt(file);
    const store = journal.openAt(file);
    store.beginPart(STARTED);
    store.filled([relation(2, 'Roles'), relation(3, 'StartDate')]);
    store.notFilled([relation(3, 'StartDate')]);
    store.close();
    expect((await journal.readAt(file, 'all'))?.relationsFilled).toEqual([
      ...filled,
      relation(2, 'Roles'),
    ]);
    expect(await journal.relationsFilledOf('refused', 1)).toEqual([relation(2, 'Roles')]);

    // One whose every update the target refused filled none.
    await journal.begin('none', 'tgt-org', STARTED, RESUME);
    const none = journal.open('none');
    none.beginPart(STARTED);
    none.filled([relation(1, 'Roles')]);
    none.notFilled([relation(1, 'Roles')]);
    none.close();
    const read = await journal.readAt(journal.pathOf('none'));
    expect(read).not.toHaveProperty('relationsFilled');
    expect(read).not.toHaveProperty('relationsFilledAt');
  });

  it('reads when the target dated the relations a part gave without a field it refused, the last line of each page', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await journal.begin('short', 'tgt-org', STARTED, RESUME);
    const by = '005000000000001AAA';
    const [first, last] = ['2026-10-14T08:02:00.000Z', '2026-10-14T08:02:05.000Z'];
    const store = journal.open('short');
    store.beginPart(STARTED);
    store.givenShort({ first, last: first, by });
    store.givenShort({ first, last, by });
    store.close();
    const file = journal.pathOf('short');

    expect((await journal.readAt(file))?.relationsGivenShort).toEqual({ first, last, by });
    // They are no record of the run.
    expect((await journal.readAt(file, 'all'))?.remap.linked).toEqual([]);
    // The part that takes it up says its own alone, and one that gave none says none.
    await journal.stop('short', 'cancelled', 'forge-first');
    await journal.resumingAt(file);
    const later = journal.openAt(file);
    later.beginPart(STARTED);
    later.close();
    expect(await journal.readAt(file)).not.toHaveProperty('relationsGivenShort');
    expect((await journal.readAt(file, 0))?.relationsGivenShort).toEqual({ first, last, by });
  });

  // Run for real on a whole org, the target refused the second of a pair of
  // accounts as a copy of the first, which the run had just written, and the
  // second row was linked to it: the record stayed the run's.
  it("plans the removal of a record the run created that a row is linked to, and of a job's record a row is linked to", async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await journal.begin('pairs', 'tgt-org', STARTED, RESUME);
    const store = journal.open('pairs');
    store.beginPart(STARTED);
    const held = '001000000000990AAA';
    const ofTheJob = '003000000000903AAA';
    store.setMapping('created', ACCOUNT_A, NEW_ACCOUNT_A, 'Account');
    store.setMapping('existing', ACCOUNT_B, NEW_ACCOUNT_A, 'Account');
    store.setMapping('existing', '001000000000003AAA', held, 'Account');
    store.createdUnattributed('Contact', [ofTheJob]);
    store.setMapping('existing', CONTACT_A, ofTheJob, 'Contact');
    store.close();

    const read = await journal.readAt(journal.pathOf('pairs'));
    if (!read) throw new Error('not read');
    expect(read.created).toEqual([{ objectApiName: 'Account', ids: [NEW_ACCOUNT_A] }]);
    expect(read.unattributed).toEqual([{ objectApiName: 'Contact', ids: [ofTheJob] }]);
    expect(ForgeRunJournal.planOf(read)?.objects).toEqual([
      { objectApiName: 'Contact', ids: [ofTheJob] },
      { objectApiName: 'Account', ids: [NEW_ACCOUNT_A] },
    ]);
  });

  it('reads every part of a journal, or one of them, by its file', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await runThatWrote(journal, 'two', RESUME);
    await journal.stop('two', 'cancelled', 'forge-first');
    await journal.resumingAt(journal.pathOf('two'));
    const store = journal.openAt(journal.pathOf('two'));
    store.beginPart(STARTED);
    store.setMapping('created', '001000000000003AAA', '001000000000103AAA', 'Account');
    store.close();
    const file = journal.pathOf('two');

    const all = await journal.readAt(file, 'all');
    // Every part's, in the order a removal takes them: the last written first.
    expect(all?.created).toEqual([
      { objectApiName: 'Contact', ids: [NEW_CONTACT_A] },
      { objectApiName: 'Account', ids: ['001000000000103AAA', NEW_ACCOUNT_B, NEW_ACCOUNT_A] },
    ]);
    const first = await journal.readAt(file, 0);
    expect(first?.remap.createdByObject).toEqual([
      { objectApiName: 'Account', sourceIds: [ACCOUNT_A, ACCOUNT_B] },
      { objectApiName: 'Contact', sourceIds: [CONTACT_A] },
    ]);
    expect((await journal.readAt(file, 1))?.remap.createdByObject).toEqual([
      { objectApiName: 'Account', sourceIds: ['001000000000003AAA'] },
    ]);
    expect((await journal.headAt(file))?.resume).toEqual(RESUME);
    expect(await journal.lastEndAt(file)).toBeUndefined();
  });

  it('keeps what a clone of the command line began with, its lookups without a name among them', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    const lookup = { sourceObject: 'Account', targetObject: 'FeedItem', relationshipName: '' };
    const begun: ForgeRunResumeHead = {
      ...RESUME,
      recordId: ACCOUNT_A,
      startedWith: {
        ...STARTED_WITH,
        graph: { ...GRAPH, edges: [{ ...lookup, type: 'lookup' }] },
      },
    };
    await runThatWrote(journal, 'command', begun);

    expect((await journal.head('command'))?.resume).toEqual(begun);
  });

  it('keeps every object a clone of a few tables left out, past the most the page may name', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    const excludedObjects = Array.from({ length: 900 }, (_, nth) => `Custom_${nth}__c`);
    const begun: ForgeRunResumeHead = {
      ...RESUME,
      startedWith: {
        ...STARTED_WITH,
        config: { ...STARTED_WITH.config, excludedObjects },
      },
    };
    await runThatWrote(journal, 'tables', begun);

    const head = await journal.head('tables');
    expect(head?.setupUnread).toBeUndefined();
    expect(head?.resume).toEqual(begun);
  });

  it('keeps every choice of a line and its file, past the most the page may send', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    const many = Array.from({ length: 260 }, (_, nth) => nth);
    const user = (nth: number): string => `005${String(nth).padStart(12, '0')}AAA`;
    const begun: ForgeRunResumeHead = {
      ...RESUME,
      startedWith: {
        ...STARTED_WITH,
        config: {
          ...STARTED_WITH.config,
          fieldExclusions: { Contact: many.map((nth) => `Left_${nth}__c`) },
          fieldMappings: {
            Contact: Object.fromEntries(many.map((nth) => [`Old_${nth}__c`, `New_${nth}__c`])),
          },
          ownerMappings: Object.fromEntries(many.map((nth) => [user(nth), user(nth + 1_000)])),
          objectSoqlFilters: Object.fromEntries(
            many.map((nth) => [`Custom_${nth}__c`, 'Id != null']),
          ),
          maxRecordsPerObject: 2_000_000,
        },
      },
    };
    await runThatWrote(journal, 'choices', begun);

    const head = await journal.head('choices');
    expect(head?.setupUnread).toBeUndefined();
    expect(head?.resume).toEqual(begun);
  });

  it('reads what 1.95.1 says a clone of a real org began with: 200 objects, 103 of 1 205 lookups without a name', async () => {
    const head = await nodeRunJournal(os.tmpdir(), { readOnly: true }).headAt(
      writtenBy1951('stoppedClone'),
    );

    const { graph, config } = head?.resume?.startedWith ?? {};
    expect(graph?.nodes).toHaveLength(200);
    expect(graph?.edges).toHaveLength(1_205);
    expect(graph?.edges.filter((edge) => edge.relationshipName === '')).toHaveLength(103);
    expect(config).toMatchObject({ anonymizePII: true, anonymizationMode: 'everything' });
  });

  it('keeps a journal whose setup no longer reads removable, and not resumable', async () => {
    const { deps, files } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await runThatWrote(journal, 'odd', RESUME);
    const file = path.join('/storage', 'forge-runs', 'odd.ndjson');
    files.set(file, (files.get(file) ?? '').replace('"fingerprint":"aaaa', '"fingerprint":"zz'));

    const [read] = await journal.leftOver();
    expect(read?.resume).toBeUndefined();
    expect(read?.created).toHaveLength(2);
  });

  it('says the rows a run was to write and no part of it did, and none of a journal that names none', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await runThatWrote(journal, 'plain');
    await journal.begin('due', 'tgt-org', STARTED);
    const deals = [1, 2].map((n) => `006S0000000000${n}AAA`);
    const store = journal.open('due');
    store.beginPart(STARTED);
    store.owesRows('Account', [ACCOUNT_A, ACCOUNT_B]);
    store.owesRows('Opportunity', deals);
    store.setMapping('created', ACCOUNT_A, NEW_ACCOUNT_A, 'Account');
    store.beginPart(STARTED);
    store.setMapping('existing', ACCOUNT_B, NEW_ACCOUNT_B, 'Account');
    store.close();

    const rowsLeft = [{ objectApiName: 'Opportunity', sourceIds: deals }];
    // Read of its last part alone, what the first wrote is left no more either.
    expect((await journal.read('due'))?.rowsLeft).toEqual(rowsLeft);
    expect((await journal.idsOf('due', 0))?.rowsLeft).toEqual(rowsLeft);
    expect(await journal.read('plain')).not.toHaveProperty('rowsLeft');
    expect(await journal.idsOf('plain', 0)).not.toHaveProperty('rowsLeft');
  });

  it('gives the ids of a part as its summary would hold them: every part mapped, what this part created apart', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await runThatWrote(journal, 'run-ids');
    // A second part links to what the first wrote, and creates a contact of its own.
    const store = journal.open('run-ids');
    store.beginPart(STARTED);
    store.setMapping('created', '003000000000002AAA', '003000000000102AAA', 'Contact');
    store.close();

    expect(await journal.idsOf('run-ids', 1)).toEqual({
      table: {
        [ACCOUNT_A]: NEW_ACCOUNT_A,
        [ACCOUNT_B]: NEW_ACCOUNT_B,
        [CONTACT_A]: NEW_CONTACT_A,
        '003000000000002AAA': '003000000000102AAA',
      },
      createdByObject: [{ objectApiName: 'Contact', sourceIds: ['003000000000002AAA'] }],
      existing: [ACCOUNT_A, ACCOUNT_B, CONTACT_A],
    });
    expect(await journal.idsOf('run-gone', 0)).toBeUndefined();
  });

  it('keeps beside the journal what removals of a part left, and drops it with the journal', async () => {
    const { deps, files } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await runThatWrote(journal, 'run-left');
    expect(await journal.leftOf('run-left', 0)).toBeUndefined();

    await journal.keepLeft('run-left', 0, [NEW_CONTACT_A, 'not an id', NEW_ACCOUNT_B]);
    expect(await journal.leftOf('run-left', 0)).toEqual([NEW_CONTACT_A, NEW_ACCOUNT_B]);
    await journal.keepLeft('run-left', 0, [NEW_ACCOUNT_B]);
    expect(await journal.leftOf('run-left', 0)).toEqual([NEW_ACCOUNT_B]);

    await journal.end('run-left');
    expect([...files.keys()]).toEqual([]);
  });

  it('hands a removal the records of a part a page at a time, keeps what it left the same way, and hands over that alone next', async () => {
    const { deps } = memoryDisk();
    const renamed: string[] = [];
    const journal = new ForgeRunJournal({
      ...deps,
      rename: async (from, to) => {
        renamed.push(path.basename(to));
        await deps.appendFile(to, '');
        const text: string[] = [];
        for await (const line of deps.readLines(from)) if (line) text.push(line);
        await deps.rm(to);
        await deps.appendFile(to, text.length > 0 ? `${text.join('\n')}\n` : '');
        await deps.rm(from);
      },
    });
    await runThatWrote(journal, 'run-pages');

    const opened = await journal.recordsOf('run-pages', 0);
    if (!opened) throw new Error('not read');
    expect(opened.records.objects).toEqual([
      { objectApiName: 'Contact', count: 1 },
      { objectApiName: 'Account', count: 2 },
    ]);
    opened.close();

    const counts = await journal.keepLeftPages(
      'run-pages',
      0,
      (async function* left() {
        yield { objectApiName: 'Account', ids: [NEW_ACCOUNT_B] };
      })(),
    );
    expect(counts).toEqual([{ objectApiName: 'Account', count: 1 }]);
    expect(renamed).toEqual(['run-pages.part0.left']);
    expect(await journal.leftOf('run-pages', 0)).toEqual([NEW_ACCOUNT_B]);

    const next = await journal.recordsOf('run-pages', 0);
    const ids: string[] = [];
    for await (const page of next?.records.pages('Account') ?? []) ids.push(...page);
    expect(next?.records.objects).toEqual([{ objectApiName: 'Account', count: 1 }]);
    expect(ids).toEqual([NEW_ACCOUNT_B]);
    next?.close();
  });

  it('hands a removal every record a part created, whatever its removals took, once asked for them all again', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await runThatWrote(journal, 'run-again');
    // Its removal found them all gone, and left none.
    await journal.keepLeft('run-again', 0, []);
    const left = await journal.recordsOf('run-again', 0);
    expect(left?.records.objects).toEqual([]);
    left?.close();

    const all = await journal.recordsOf('run-again', 0, true);

    expect(all?.records.objects).toEqual([
      { objectApiName: 'Contact', count: 1 },
      { objectApiName: 'Account', count: 2 },
    ]);
    all?.close();
  });

  it('keeps beside the journal what removals of a part stamped, over what earlier ones did, and drops it with the journal', async () => {
    const { deps, files } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await runThatWrote(journal, 'run-stamps');
    expect(await journal.stampsOf('run-stamps', 0)).toEqual({});

    await journal.keepStamps('run-stamps', 0, {
      [NEW_ACCOUNT_A]: '2026-10-14T10:00:00.000+0000',
      [NEW_CONTACT_A]: '2026-10-14T10:00:01.000+0000',
    });
    await journal.keepStamps('run-stamps', 0, { [NEW_ACCOUNT_A]: '2026-10-14T11:00:00.000+0000' });
    expect(await journal.stampsOf('run-stamps', 0)).toEqual({
      [NEW_ACCOUNT_A]: '2026-10-14T11:00:00.000+0000',
      [NEW_CONTACT_A]: '2026-10-14T10:00:01.000+0000',
    });

    await journal.end('run-stamps');
    expect([...files.keys()]).toEqual([]);
  });

  it('says a line beside a journal that names no record, and keeps it as a later removal writes the file again', async () => {
    const said: string[] = [];
    sayUnreadThrough((line) => void said.push(line));
    try {
      const { deps, files } = memoryDisk();
      const journal = new ForgeRunJournal(deps);
      await runThatWrote(journal, 'run-unread');
      await journal.keepLeft('run-unread', 0, [NEW_ACCOUNT_A, NEW_ACCOUNT_B]);
      await journal.keepStamps('run-unread', 0, { [NEW_ACCOUNT_A]: '2026-10-14T10:00:00.000Z' });
      const later = '{"merged":"one"}';
      const [left = '', stamps = ''] = ['.left', '.stamps'].map((end) =>
        [...files.keys()].find((name) => name.endsWith(end)),
      );
      for (const file of [left, stamps]) files.set(file, `${later}\n${files.get(file)}`);

      expect(await journal.leftOf('run-unread', 0)).toEqual([NEW_ACCOUNT_A, NEW_ACCOUNT_B]);
      expect(await journal.stampsOf('run-unread', 0)).toEqual({
        [NEW_ACCOUNT_A]: '2026-10-14T10:00:00.000Z',
      });
      expect(said).toEqual(
        [left, stamps].map(
          (file) =>
            `A line of ${file} is kept, and does not read: it names no record. It is left out.`,
        ),
      );

      await journal.keepLeftPages(
        'run-unread',
        0,
        (async function* pages() {
          yield { objectApiName: 'Account', ids: [NEW_ACCOUNT_B] };
        })(),
      );
      await journal.keepStamps('run-unread', 0, { [NEW_ACCOUNT_B]: '2026-10-14T11:00:00.000Z' });
      expect(files.get(left)).toBe(`${later}\n${NEW_ACCOUNT_B}\n`);
      expect(files.get(stamps)?.split('\n')).toHaveLength(4);
      expect(files.get(stamps)).toContain(later);
      await journal.keepLeft('run-unread', 0, []);
      expect(files.get(left)).toBe(`${later}\n`);
    } finally {
      sayUnreadThrough();
    }
  });

  it('lists the journals that ended, says which are there, and forgets one by its file', async () => {
    const { deps, files } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await runThatWrote(journal, 'run-ended');
    await runThatWrote(journal, 'run-going');
    await journal.stop('run-ended', 'success', 'forge-1');

    expect(await journal.endedFiles()).toEqual(['run-ended.ndjson']);
    expect(await journal.present(['run-ended', 'run-going', 'run-gone'])).toEqual(
      new Set(['run-ended', 'run-going']),
    );

    await journal.forgetFile('run-ended.ndjson');
    expect([...files.keys()].map((file) => path.basename(file))).toEqual(['run-going.ndjson']);
  });

  it('keeps its journals on disk, under the storage it is given, until the run ends', async () => {
    const storage = await mkdtemp(path.join(os.tmpdir(), 'forge-journal-'));
    try {
      const journal = nodeRunJournal(storage);
      expect(await journal.leftOver()).toEqual([]);
      await runThatWrote(journal, 'on-disk');
      // Another window, reading the same storage, finds it.
      const read = await nodeRunJournal(storage).leftOver();
      expect(read.map((found) => [found.journalId, found.created.length])).toEqual([
        ['on-disk', 2],
      ]);
      await journal.end('on-disk');
      expect(await journal.leftOver()).toEqual([]);
    } finally {
      await rm(storage, { recursive: true, force: true });
    }
  });

  it('keeps the key of a call it was stopped during beside the journal, leaves it to a preview, and takes it away with either', async () => {
    const storage = await mkdtemp(path.join(os.tmpdir(), 'forge-journal-'));
    const dir = path.join(storage, 'forge-runs');
    const leads = [1, 2].map((n) => ({ LastName: 'Marked', Email: `m${n}@example.com.invalid` }));
    /** What the call created, in one save. */
    const CreatedDate = new Date().toISOString();
    const org = {
      userId: async () => '005000000000001AAA',
      serverTime: async () => new Date().toISOString(),
      queryPages: () =>
        (async function* page() {
          yield leads.map((lead, i) => ({ Id: `00Q00000000090${i}AAA`, CreatedDate, ...lead }));
        })(),
      fieldsOf: async () => [{ name: 'LastName', type: 'string' }],
    };
    try {
      const journal = nodeRunJournal(storage);
      for (const id of ['stopped', 'other']) {
        await journal.begin(id, 'tgt-org', new Date());
        const store = journal.open(id);
        store.beginPart(new Date());
        insertCallsIn(store).sending(
          'Lead',
          leads.map((payload, i) => ({ sourceId: `00Q00000000000${i}AAA`, payload })),
        );
        store.close();
      }
      expect((await readdir(dir)).sort()).toEqual([
        'other.key.json',
        'other.ndjson',
        'stopped.key.json',
        'stopped.ndjson',
      ]);

      // Looked for as a preview looks, which writes nothing: the row is found, the key there still.
      const stopped = path.join(dir, 'stopped.ndjson');
      const seen = await journal.addingInMemory(stopped).reconcileAt(stopped, org);
      expect(seen.found).toEqual([{ objectApiName: 'Lead', rows: 2 }]);
      expect(await readdir(dir)).toContain('stopped.key.json');

      // Looked for as a resume looks: found, its call closed, the key of no use.
      expect((await journal.reconcileAt(stopped, org)).found).toEqual(seen.found);
      expect((await readdir(dir)).sort()).toEqual([
        'other.key.json',
        'other.ndjson',
        'stopped.ndjson',
      ]);

      await journal.forgetFile('other.ndjson');
      await journal.end('stopped');
      expect(await readdir(dir)).toEqual([]);
    } finally {
      await rm(storage, { recursive: true, force: true });
    }
  });

  // The journals name the records each run wrote and the org it wrote them
  // to: made with the umask's modes, a journal was every local user's to read.
  // Windows keeps no POSIX modes: its user profile holds the files apart.
  it.skipIf(process.platform === 'win32')(
    'keeps the folder of its journals and every file of a run its owner’s alone, the removals’ among them',
    async () => {
      const storage = await mkdtemp(path.join(os.tmpdir(), 'forge-journal-'));
      try {
        const journal = nodeRunJournal(storage);
        await runThatWrote(journal, 'private');
        await journal.keepCheckpoint('private', {
          state: 'taken',
          checkpointId: 'cp-1',
          name: 'Before Forge run',
          takenAt: '2026-10-13T09:59:00.000Z',
          expiresAt: null,
          objects: ['Account'],
          records: 2,
          bytes: 2_048,
          requests: 3,
          added: [],
          notHeld: [],
        });
        await journal.stop('private', 'success', 'forge-1');
        await journal.keepLeft('private', 0, [NEW_ACCOUNT_A]);
        await journal.keepLeftPages(
          'private',
          1,
          (async function* pages() {
            yield { objectApiName: 'Account', ids: [NEW_ACCOUNT_B] };
          })(),
        );
        await journal.keepStamps('private', 0, { [NEW_CONTACT_A]: '2026-10-13T10:05:00.000Z' });

        const dir = path.join(storage, 'forge-runs');
        const names = (await readdir(dir)).sort();
        expect(names).toEqual([
          'private.checkpoint.json',
          'private.end.json',
          'private.ndjson',
          'private.part0.left',
          'private.part0.stamps',
          'private.part1.left',
        ]);
        expect((await stat(dir)).mode & 0o777).toBe(0o700);
        for (const name of names) {
          expect([name, (await stat(path.join(dir, name))).mode & 0o777]).toEqual([name, 0o600]);
        }
      } finally {
        await rm(storage, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'closes to others, as a run begins, the folder of journals an earlier version left open, with the journals it holds',
    async () => {
      const storage = await mkdtemp(path.join(os.tmpdir(), 'forge-journal-'));
      try {
        const dir = path.join(storage, 'forge-runs');
        await mkdir(dir);
        await chmod(dir, 0o755);
        await writeFile(path.join(dir, 'before.ndjson'), '{}\n', { mode: 0o644 });

        await runThatWrote(nodeRunJournal(storage), 'after');

        // The folder shut, a journal it holds is no one else's to read, whatever its own mode.
        expect((await stat(dir)).mode & 0o777).toBe(0o700);
        expect((await stat(path.join(dir, 'after.ndjson'))).mode & 0o777).toBe(0o600);
      } finally {
        await rm(storage, { recursive: true, force: true });
      }
    },
  );

  it('takes the plan of a sample a run wrote, beside its journal, with the journal, and no other run’s', async () => {
    // The plan holds the ids of a production's records: kept once its journal
    // goes, it stayed on the machine with nothing left to say whose they were.
    const storage = await mkdtemp(path.join(os.tmpdir(), 'forge-journal-'));
    try {
      const journal = nodeRunJournal(storage);
      expect(journal.storagePath).toBe(storage);
      await runThatWrote(journal, 'sampled');
      await runThatWrote(journal, 'other');
      const planOf = (journalId: string): string => runPlanDirOf(storage, journalId);
      for (const id of ['sampled', 'other']) {
        await mkdir(planOf(id), { recursive: true });
        await writeFile(path.join(planOf(id), 'sample.json'), '{}');
      }

      await journal.end('sampled');

      await expect(stat(planOf('sampled'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect((await stat(path.join(planOf('other'), 'sample.json'))).isFile()).toBe(true);
      // A journal that never had a plan ends as before.
      await journal.forget('other');
      await expect(stat(planOf('other'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(storage, { recursive: true, force: true });
    }
  });

  it('keeps the whole lines of a journal whose last line was cut, and none of a file that is not one', async () => {
    const { deps, files } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await journal.begin('cut', 'tgt-org', STARTED);
    const store = journal.open('cut');
    store.beginPart(STARTED);
    store.setMapping('created', ACCOUNT_A, NEW_ACCOUNT_A, 'Account');
    store.close();
    const cut = path.join('/storage', 'forge-runs', 'cut.ndjson');
    files.set(cut, `${files.get(cut) ?? ''}["c","${ACCOUNT_B}","001`);
    // An id that is no id is never offered for a delete.
    files.set(
      path.join('/storage', 'forge-runs', 'forged.ndjson'),
      '{"run":{"journalId":"forged","targetOrgId":"t","startedAt":"x"}}\n' +
        `["c","${ACCOUNT_A}","x' OR Id != '","Account"]\n`,
    );
    files.set(path.join('/storage', 'forge-runs', 'other.ndjson'), 'not a journal\n');

    const left = await journal.leftOver();

    expect(left.map((read) => [read.journalId, read.created])).toEqual([
      ['cut', [{ objectApiName: 'Account', ids: [NEW_ACCOUNT_A] }]],
      ['forged', []],
    ]);
  });

  it('reads the journal a run of 1.50 left, a page to a line', async () => {
    const { deps, files } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    files.set(
      path.join('/storage', 'forge-runs', 'old.ndjson'),
      '{"run":{"journalId":"old","targetOrgId":"tgt-org","startedAt":"2026-10-13T10:00:00.000Z"}}\n' +
        `{"object":"Account","created":[["${ACCOUNT_A}","${NEW_ACCOUNT_A}"]]}\n`,
    );
    const [read] = await journal.leftOver();
    expect(read?.resume).toBeUndefined();
    expect(read?.created).toEqual([{ objectApiName: 'Account', ids: [NEW_ACCOUNT_A] }]);
  });

  it('names the first record its run created, the last, and the last it wrote to since, with its last time', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await runThatWrote(journal, 'run-1');
    const store = journal.open('run-1');
    store.sent('Contact', [], [], new Date('2026-10-13T10:05:00.000Z'));
    // The second pass fills in a lookup of the first account.
    store.patched(NEW_ACCOUNT_A, 'ParentId');
    store.close();

    expect(journal.writeBoundsAt(journal.pathOf('run-1'))).toEqual({
      first: { objectApiName: 'Account', id: NEW_ACCOUNT_A, since: STARTED.toISOString() },
      lastCreated: { objectApiName: 'Contact', id: NEW_CONTACT_A, since: STARTED.toISOString() },
      lastUpdated: [{ objectApiName: 'Account', id: NEW_ACCOUNT_A }],
      lastAt: '2026-10-13T10:05:00.000Z',
      stoppedAt: '2026-10-13T10:05:00.000Z',
      calls: { at: '2026-10-13T10:05:00.000Z', lastAt: '2026-10-13T10:05:00.000Z' },
      // Of each object, the first object first, and the last one.
      ofEach: {
        first: [
          expect.objectContaining({ id: NEW_ACCOUNT_A }),
          expect.objectContaining({ id: NEW_CONTACT_A }),
        ],
        last: [
          expect.objectContaining({ id: NEW_CONTACT_A }),
          expect.objectContaining({ id: NEW_ACCOUNT_B }),
        ],
      },
    });
  });

  it('goes as far as the articles it published: the last one taken, and those sent since that no answer came of', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await journal.begin('articles', 'tgt-org', STARTED);
    const store = journal.open('articles');
    const article = (n: number): string => `ka000000000000${n}AAA`;
    store.beginPart(STARTED);
    store.sent('Knowledge__kav', [], [], new Date('2026-10-13T10:01:00.000Z'));
    store.publishing('Knowledge__kav', article(1), new Date('2026-10-13T10:02:00.000Z'));
    store.gaveStatus('Knowledge__kav', article(1));
    store.publishing('Knowledge__kav', article(2), new Date('2026-10-13T10:03:00.000Z'));
    store.notPublished('Knowledge__kav', article(2));
    // The answer lost, then the run killed as it sent the next.
    store.publishing('Knowledge__kav', article(3), new Date('2026-10-13T10:04:00.000Z'));
    store.publishing('Knowledge__kav', article(4), new Date('2026-10-13T10:30:00.000Z'));
    store.close();

    expect(journal.writeBoundsAt(journal.pathOf('articles'))).toEqual({
      lastUpdated: [{ objectApiName: 'Knowledge__kav', id: article(1) }],
      publishing: [
        { objectApiName: 'Knowledge__kav', id: article(3) },
        { objectApiName: 'Knowledge__kav', id: article(4) },
      ],
      lastAt: '2026-10-13T10:30:00.000Z',
      stoppedAt: '2026-10-13T10:30:00.000Z',
      calls: { at: '2026-10-13T10:01:00.000Z', lastAt: '2026-10-13T10:30:00.000Z' },
    });
  });

  it('names of a part the articles it sent to be published itself, not those of the part that took the run up', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await journal.begin('published', 'tgt-org', STARTED);
    const store = journal.open('published');
    const article = (n: number) => ({
      objectApiName: 'Knowledge__kav',
      id: `ka000000000000${n}AAA`,
    });
    store.beginPart(STARTED);
    store.publishing('Knowledge__kav', article(1).id, new Date('2026-10-13T10:02:00.000Z'));
    store.beginPart(new Date('2026-10-13T11:00:00.000Z'));
    store.publishing('Knowledge__kav', article(2).id, new Date('2026-10-13T11:02:00.000Z'));
    store.close();
    const file = journal.pathOf('published');

    expect(journal.writeBoundsAt(file, 0)).toMatchObject({
      publishing: [article(1)],
      stoppedAt: '2026-10-13T10:02:00.000Z',
    });
    expect(journal.writeBoundsAt(file, 1)).toMatchObject({
      publishing: [article(2)],
      stoppedAt: '2026-10-13T11:02:00.000Z',
    });
  });

  it('says of the last record it created that it was found once the run had stopped, and of which objects such records are', async () => {
    const { deps, files } = memoryDisk();
    const file = path.join('/storage', 'forge-runs', 'killed.ndjson');
    files.set(
      file,
      [
        `{"run":{"journalId":"killed","targetOrgId":"tgt-org","startedAt":"${STARTED.toISOString()}"}}`,
        `["c","${ACCOUNT_A}","${NEW_ACCOUNT_A}","Account"]`,
        `["c","${CONTACT_A}","${NEW_CONTACT_A}","Contact","found"]`,
        '',
      ].join('\n'),
    );

    expect(new ForgeRunJournal(deps).writeBoundsAt(file)).toMatchObject({
      first: { objectApiName: 'Account', id: NEW_ACCOUNT_A },
      lastCreated: { objectApiName: 'Contact', id: NEW_CONTACT_A, found: true },
      foundOf: ['Contact'],
    });
  });

  it('says when a run, or its part, stopped writing: its end, or its last call, never the end a window gave it since', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await journal.begin('stopped', 'tgt-org', STARTED);
      let store = journal.open('stopped');
      store.beginPart(new Date('2026-10-13T10:00:00.000Z'));
      store.sent('Account', [], [], new Date('2026-10-13T10:01:00.000Z'));
      store.close();
      vi.setSystemTime(new Date('2026-10-13T10:01:30.000Z'));
      await journal.stop('stopped', 'cancelled', 'run-0');
      store = journal.open('stopped');
      store.beginPart(new Date('2026-10-13T11:00:00.000Z'));
      store.sent('Contact', [], [], new Date('2026-10-13T11:02:00.000Z'));
      store.close();
      // Found the next day, by the window opened then.
      vi.setSystemTime(new Date('2026-10-14T08:00:00.000Z'));
      await journal.stop('stopped', 'interrupted', 'run-1');
    } finally {
      vi.useRealTimers();
    }
    const file = journal.pathOf('stopped');

    expect(journal.writeBoundsAt(file).stoppedAt).toBe('2026-10-13T11:02:00.000Z');
    expect(journal.writeBoundsAt(file, 0).stoppedAt).toBe('2026-10-13T10:01:30.000Z');
    expect(journal.writeBoundsAt(file, 1).stoppedAt).toBe('2026-10-13T11:02:00.000Z');
  });

  it('says how far the target’s clock stood ahead as the run wrote, which dates none of its writes', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await runThatWrote(journal, 'clocked');
    const file = journal.pathOf('clocked');
    const before = journal.writeBoundsAt(file);
    expect(before).not.toHaveProperty('clock');

    const store = journal.open('clocked');
    const readings = [
      { at: '2026-10-14T10:00:00.000Z', ahead: 3_600_000 },
      { at: '2026-10-14T10:20:00.000Z', ahead: 0 },
    ];
    store.orgClock(async () => readings.shift());
    store.sent('Contact', [], [], new Date('2026-10-13T10:05:00.000Z'));
    await store.settleClock();
    store.close();

    expect(journal.writeBoundsAt(file)).toMatchObject({
      lastAt: '2026-10-13T10:05:00.000Z',
      stoppedAt: '2026-10-13T10:05:00.000Z',
      clock: [
        { at: '2026-10-14T10:00:00.000Z', ahead: 3_600_000 },
        { at: '2026-10-14T10:20:00.000Z', ahead: 0 },
      ],
    });
  });

  it('says when the calls of a run went, or those of one of its parts, and the objects of those without an answer', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await journal.begin('calls', 'tgt-org', STARTED);
    const store = journal.open('calls');
    store.beginPart(new Date('2026-10-13T10:00:00.000Z'));
    const answered = store.sent('Account', [], [], new Date('2026-10-13T10:01:00.000Z'));
    store.answered(answered);
    store.sent('Case', [], [], new Date('2026-10-13T10:02:00.000Z'));
    store.beginPart(new Date('2026-10-13T11:00:00.000Z'));
    store.sent('Contact', [], [], new Date('2026-10-13T11:01:00.000Z'));
    store.sent('Case', [], [], new Date('2026-10-13T11:02:00.000Z'));
    store.close();
    const file = journal.pathOf('calls');

    expect(journal.writeBoundsAt(file).calls).toEqual({
      at: '2026-10-13T10:01:00.000Z',
      lastAt: '2026-10-13T11:02:00.000Z',
    });
    expect(journal.writeBoundsAt(file, 0).calls).toEqual({
      at: '2026-10-13T10:01:00.000Z',
      lastAt: '2026-10-13T10:02:00.000Z',
    });
    expect(journal.writeBoundsAt(file, 1).calls).toEqual({
      at: '2026-10-13T11:01:00.000Z',
      lastAt: '2026-10-13T11:02:00.000Z',
    });
    expect(journal.calledObjectsAt(file)).toEqual(['Case', 'Contact']);
    // None of these calls carried a row the journal names no record of.
    expect(journal.openCallsAt(file)).toEqual([]);
  });

  describe('dated as the target dated its writes', () => {
    /** The target: when it created each record it still holds, by id. */
    const holding = (created: Record<string, string>) => {
      const asked: string[] = [];
      return {
        asked,
        query: async <T>(soql: string) => {
          asked.push(soql);
          const id = /WHERE Id = '(\w+)'$/.exec(soql)?.[1] ?? '';
          const at = created[id];
          return {
            totalSize: at ? 1 : 0,
            done: true,
            records: (at ? [{ CreatedDate: at }] : []) as T[],
          };
        },
      };
    };
    /** The target: the fields it answers of each record it still holds, by id. */
    const holdingFields = (rows: Record<string, Record<string, string>>) => ({
      query: async <T>(soql: string) => {
        const [, fields = '', id = ''] =
          /^SELECT ([\w, ]+) FROM \w+ WHERE Id = '(\w+)'$/.exec(soql) ?? [];
        const row = rows[id];
        const records = row
          ? [Object.fromEntries(fields.split(', ').map((field) => [field, row[field] ?? null]))]
          : [];
        return { totalSize: records.length, done: true, records: records as T[] };
      },
    });
    const LATER_CONTACT = '003000000000102AAA';

    /** The run of `runThatWrote`, taken up by a second part that created one more contact. */
    async function takenUp(journal: ForgeRunJournal): Promise<void> {
      await runThatWrote(journal, 'run-3');
      const store = journal.open('run-3');
      store.beginPart(new Date('2026-10-13T11:00:00.000Z'));
      store.setMapping('created', '003000000000002AAA', LATER_CONTACT, 'Contact');
      store.close();
    }

    it('from when it created its first record to when it created its last', async () => {
      const journal = new ForgeRunJournal(memoryDisk().deps);
      await takenUp(journal);
      const target = holding({
        [NEW_ACCOUNT_A]: '2026-10-13T10:00:02.000+0000',
        [NEW_CONTACT_A]: '2026-10-13T10:00:09.000+0000',
        [LATER_CONTACT]: '2026-10-13T11:00:03.000+0000',
      });

      expect(await journal.writtenBetween('run-3', target as never)).toEqual({
        first: '2026-10-13T10:00:02.000Z',
        last: '2026-10-13T11:00:03.000Z',
      });
    });

    it('of a part, to the last record that part created once the later part was removed', async () => {
      const journal = new ForgeRunJournal(memoryDisk().deps);
      await takenUp(journal);
      // The second part's contact is gone: its part was removed first.
      const target = holding({
        [NEW_ACCOUNT_A]: '2026-10-13T10:00:02.000+0000',
        [NEW_CONTACT_A]: '2026-10-13T10:00:09.000+0000',
      });

      expect(await journal.writtenBetween('run-3', target as never)).toBeUndefined();
      expect(await journal.writtenBetween('run-3', target as never, 0)).toEqual({
        first: '2026-10-13T10:00:02.000Z',
        last: '2026-10-13T10:00:09.000Z',
      });
    });

    it('of a part, never until what a later part of the run wrote', async () => {
      const journal = new ForgeRunJournal(memoryDisk().deps);
      await takenUp(journal);
      const store = journal.open('run-3');
      // The second part fills in a lookup the first part's account owed.
      store.patched(NEW_ACCOUNT_A, 'ParentId');
      store.close();
      const target = holdingFields({
        [NEW_ACCOUNT_A]: {
          CreatedDate: '2026-10-13T10:00:02.000+0000',
          LastModifiedDate: '2026-10-13T11:00:05.000+0000',
        },
        [NEW_CONTACT_A]: { CreatedDate: '2026-10-13T10:00:09.000+0000' },
        [LATER_CONTACT]: { CreatedDate: '2026-10-13T11:00:03.000+0000' },
      });

      expect(await journal.writtenBetween('run-3', target as never, 0)).toEqual({
        first: '2026-10-13T10:00:02.000Z',
        last: '2026-10-13T10:00:09.000Z',
      });
      expect(await journal.writtenBetween('run-3', target as never, 1)).toEqual({
        first: '2026-10-13T11:00:03.000Z',
        last: '2026-10-13T11:00:05.000Z',
      });
    });

    it('with who last modified the records of each part taken, as it ended', async () => {
      const journal = new ForgeRunJournal(memoryDisk().deps);
      await runThatWrote(journal, 'run-3');
      const counted = (objectApiName: string) => [
        {
          objectApiName,
          records: 4,
          by: [{ userId: '005000000000002AAA', records: 4, soon: 3 }],
        },
      ];
      const store = journal.open('run-3');
      store.keepStamps(lastModifiedLine(counted('Account')));
      store.beginPart(new Date('2026-10-13T11:00:00.000Z'));
      store.setMapping('created', '003000000000002AAA', LATER_CONTACT, 'Contact');
      store.keepStamps(lastModifiedLine(counted('Contact')));
      store.close();
      const target = holding({
        [NEW_ACCOUNT_A]: '2026-10-13T10:00:02.000+0000',
        [NEW_CONTACT_A]: '2026-10-13T10:00:09.000+0000',
        [LATER_CONTACT]: '2026-10-13T11:00:03.000+0000',
      });

      const [whole, first, second] = await Promise.all([
        journal.writtenBetween('run-3', target as never),
        journal.writtenBetween('run-3', target as never, 0),
        journal.writtenBetween('run-3', target as never, 1),
      ]);

      expect(whole?.lastModified).toEqual([...counted('Account'), ...counted('Contact')]);
      expect(first?.lastModified).toEqual(counted('Account'));
      expect(second?.lastModified).toEqual(counted('Contact'));
    });

    it('with the records someone changed as each part taken wrote', async () => {
      const journal = new ForgeRunJournal(memoryDisk().deps);
      await runThatWrote(journal, 'run-3');
      const store = journal.open('run-3');
      store.keepStamps(changedAsItWroteLine([NEW_ACCOUNT_A]));
      store.beginPart(new Date('2026-10-13T11:00:00.000Z'));
      store.setMapping('created', '003000000000002AAA', LATER_CONTACT, 'Contact');
      store.keepStamps(changedAsItWroteLine([LATER_CONTACT]));
      store.close();
      const target = holding({
        [NEW_ACCOUNT_A]: '2026-10-13T10:00:02.000+0000',
        [NEW_CONTACT_A]: '2026-10-13T10:00:09.000+0000',
        [LATER_CONTACT]: '2026-10-13T11:00:03.000+0000',
      });

      const told = async (...of: [part?: number, scope?: 'part']) =>
        (await journal.writtenBetween('run-3', target as never, ...of))?.changedAsItWrote;

      expect(await told()).toEqual([NEW_ACCOUNT_A, LATER_CONTACT]);
      expect(await told(0)).toEqual([NEW_ACCOUNT_A]);
      expect(await told(1)).toEqual([LATER_CONTACT]);
      expect(await told(1, 'part')).toBeUndefined();
    });

    it("of a part alone, as a verification counts what its user created, from the part's first record to its last", async () => {
      const journal = new ForgeRunJournal(memoryDisk().deps);
      await takenUp(journal);
      const target = holding({
        [NEW_ACCOUNT_A]: '2026-10-13T10:00:02.000+0000',
        [NEW_CONTACT_A]: '2026-10-13T10:00:09.000+0000',
        [LATER_CONTACT]: '2026-10-13T11:00:03.000+0000',
      });

      expect(await journal.writtenBetween('run-3', target as never, 0, 'part')).toEqual({
        first: '2026-10-13T10:00:02.000Z',
        last: '2026-10-13T10:00:09.000Z',
      });
      expect(await journal.writtenBetween('run-3', target as never, 1, 'part')).toEqual({
        first: '2026-10-13T11:00:03.000Z',
        last: '2026-10-13T11:00:03.000Z',
      });
    });

    it('by its system stamp, a record whose creation date the run copied from its source', async () => {
      // The feed items a clone wrote last kept their source's dates: its
      // window ended before it began, and the sweep of the run, cut short and
      // taken up, removed by its journal, was refused for want of one.
      const journal = new ForgeRunJournal(memoryDisk().deps);
      await takenUp(journal);
      const rows: Record<string, Record<string, string>> = {
        [NEW_ACCOUNT_A]: { CreatedDate: '2026-10-13T10:00:02.000+0000' },
        [NEW_CONTACT_A]: { CreatedDate: '2026-10-13T10:00:09.000+0000' },
        [LATER_CONTACT]: {
          CreatedDate: '2026-08-12T14:00:00.000+0000',
          SystemModstamp: '2026-10-13T11:00:03.000+0000',
        },
      };
      const target = holdingFields(rows);

      expect(await journal.writtenBetween('run-3', target as never)).toEqual({
        first: '2026-10-13T10:00:02.000Z',
        last: '2026-10-13T11:00:03.000Z',
      });
    });

    it('by their system stamps, when every record it created keeps the dates the run copied from its source', async () => {
      // Both orgs let the run's user set audit fields: the first record was
      // created, by its date, years before the run. The window began and
      // ended there, and the removal kept every record as changed since.
      const journal = new ForgeRunJournal(memoryDisk().deps);
      await takenUp(journal);
      const target = holdingFields({
        [NEW_ACCOUNT_A]: {
          CreatedDate: '2019-03-04T09:00:00.000+0000',
          SystemModstamp: '2026-10-13T10:00:02.000+0000',
        },
        [NEW_CONTACT_A]: {
          CreatedDate: '2020-01-05T09:00:00.000+0000',
          SystemModstamp: '2026-10-13T10:00:09.000+0000',
        },
        [LATER_CONTACT]: {
          CreatedDate: '2021-06-07T09:00:00.000+0000',
          SystemModstamp: '2026-10-13T11:00:03.000+0000',
        },
      });

      expect(await journal.writtenBetween('run-3', target as never)).toEqual({
        first: '2026-10-13T10:00:02.000Z',
        last: '2026-10-13T11:00:03.000Z',
      });
      // A verification counts what the user created in the part's own span.
      expect(await journal.writtenBetween('run-3', target as never, 1, 'part')).toEqual({
        first: '2026-10-13T11:00:03.000Z',
        last: '2026-10-13T11:00:03.000Z',
      });
    });

    it('of a part, from the first record that part created once the earlier part was removed', async () => {
      const journal = new ForgeRunJournal(memoryDisk().deps);
      await takenUp(journal);
      const target = holding({ [LATER_CONTACT]: '2026-10-13T11:00:03.000+0000' });

      expect(await journal.writtenBetween('run-3', target as never, 1)).toEqual({
        first: '2026-10-13T11:00:03.000Z',
        last: '2026-10-13T11:00:03.000Z',
      });
    });
  });

  describe('what it names of the run beside its records', () => {
    const USER = '005000000000001AAA';
    const TAKEN = {
      state: 'taken' as const,
      checkpointId: 'cp-1',
      name: 'Before Forge run 2026-10-13 10:00 UTC',
      takenAt: '2026-10-13T09:59:00.000Z',
      expiresAt: null,
      objects: ['Account', 'Contact'],
      records: 38,
      bytes: 2_200_000,
      requests: 68,
      // With the codes a page says them by, which the journal keeps.
      added: [
        {
          objectApiName: 'Task',
          code: 'createdByAutomation' as const,
          reason: 'A flow creates them as contacts go in.',
          creators: [
            {
              kind: 'flow' as const,
              name: 'Contact follow-up',
              objectApiName: 'Contact',
              write: 'insert' as const,
            },
          ],
          moreCreators: 2,
        },
      ],
      notHeld: [
        {
          objectApiName: 'FeedItem',
          code: 'unreadable' as const,
          reason: 'Left out. A rewind leaves its records as they are.',
          detail: 'QUERY_TIMEOUT',
        },
      ],
    };

    it('keeps the user the run writes as in its head, read back from the head and the journal', async () => {
      const journal = new ForgeRunJournal(memoryDisk().deps);
      await journal.begin('run-1', 'tgt-org', STARTED, RESUME, USER);

      expect((await journal.head('run-1'))?.runUserId).toBe(USER);
      expect((await journal.read('run-1'))?.runUserId).toBe(USER);
    });

    it('names no user of a journal kept before heads named one, nor anything that is no id', async () => {
      const { deps, files } = memoryDisk();
      const journal = new ForgeRunJournal(deps);
      await journal.begin('run-1', 'tgt-org', STARTED, RESUME);
      await journal.begin('run-2', 'tgt-org', STARTED, RESUME, 'not an id');
      const before = journal.pathOf('run-3');
      files.set(
        before,
        `${JSON.stringify({
          run: {
            journalId: 'run-3',
            targetOrgId: 'tgt-org',
            startedAt: STARTED.toISOString(),
            runUserId: "' OR Id != null",
          },
        })}\n`,
      );

      for (const id of ['run-1', 'run-2', 'run-3']) {
        expect(await journal.head(id)).not.toHaveProperty('runUserId');
        expect(await journal.read(id)).not.toHaveProperty('runUserId');
      }
    });

    it('keeps the checkpoint taken first beside the journal, read back with it, gone with it', async () => {
      const { deps, files } = memoryDisk();
      const journal = new ForgeRunJournal(deps);
      await runThatWrote(journal, 'run-1', RESUME);
      const before = files.get(journal.pathOf('run-1'));

      await journal.keepCheckpoint('run-1', TAKEN);

      // Not a line of the journal: the store of a run under way dates what it
      // reads back by the offsets it counted.
      expect(files.get(journal.pathOf('run-1'))).toBe(before);
      expect((await journal.read('run-1'))?.checkpoint).toEqual(TAKEN);
      const [left] = await journal.leftOver();
      expect(left?.checkpoint).toEqual(TAKEN);

      await journal.end('run-1');
      expect([...files.keys()]).toEqual([]);
    });

    it('reads a journal whose checkpoint does not read as one with no checkpoint', async () => {
      const { deps, files } = memoryDisk();
      const journal = new ForgeRunJournal(deps);
      await runThatWrote(journal, 'run-1', RESUME);
      files.set(journal.pathOf('run-1').replace('.ndjson', '.checkpoint.json'), 'not json\n');

      const read = await journal.read('run-1');

      expect(read?.created.length).toBeGreaterThan(0);
      expect(read).not.toHaveProperty('checkpoint');
    });
  });

  it('keeps a journal whose window closed during its first insert call, with no record it names', async () => {
    const { deps } = memoryDisk();
    const journal = new ForgeRunJournal(deps);
    await journal.begin('run-2', 'tgt-org', STARTED, RESUME);
    const store = journal.open('run-2');
    store.beginPart(STARTED);
    store.sent('Contact', ['LastName'], [{ sourceId: CONTACT_A, fingerprint: 'abcdefg1234567' }]);
    store.close();

    expect(journal.callsInFlight('run-2')).toBe(1);
    const [read] = await journal.leftOver();
    expect(read?.created).toEqual([]);
  });
});
