import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import {
  forgeRunCreatedRecords,
  forgeRunRecordsLeft,
  idMapRows,
  type ForgeRunObjectRecords,
} from '@sandforge/shared';
import { ForgeRunJournal, type ForgeRunJournalDeps } from './ForgeRunJournal.js';
import type { RunRecords } from './ForgeRunRemoval.js';
import { memoryRunFile } from './ForgeRunStore.js';
import { HashedKeys, JournalPart } from './journalRecords.js';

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
    openRunFile: (filePath) => memoryRunFile(files.get(filePath) ?? ''),
  };
  return { deps, files };
}

/** The `n`-th source id of an object whose ids begin with `prefix`. */
const src = (prefix: string, n: number): string => `${prefix}S${String(n).padStart(11, '0')}AAA`;
/** The `n`-th target id of an object whose ids begin with `prefix`. */
const tgt = (prefix: string, n: number): string => `${prefix}T${String(n).padStart(11, '0')}AAA`;

const HEAD = {
  run: { journalId: 'j', targetOrgId: 'tgt-org', startedAt: '2026-10-14T08:00:00.000Z' },
};

/**
 * A journal of two parts, with what a journal can hold besides a record
 * created once: a source row linked to a record the run created, a record
 * named by two source rows, a row registered without its object, a row
 * registered again later in its part and in the next one.
 */
const LINES: unknown[] = [
  HEAD,
  { part: { n: 0, startedAt: '2026-10-14T08:00:00.000Z' } },
  ['c', src('001', 1), tgt('001', 1), 'Account'],
  ['c', src('001', 2), tgt('001', 2), 'Account'],
  ['c', src('003', 1), tgt('003', 1), 'Contact'],
  // Refused as a copy of the contact the run had just created, and linked to
  // it: that contact stays the run's, and its removal takes it.
  ['e', src('003', 9), tgt('003', 1), 'Contact'],
  // Linked to a contact the target held before the run: never the part's.
  ['e', src('003', 8), tgt('003', 80), 'Contact'],
  ['c', src('00T', 1), tgt('00T', 1), ''],
  ['c', src('001', 3), tgt('001', 3), 'Account'],
  ['c', src('001', 3), tgt('001', 4), 'Account'],
  // Two rows the target answered with one record.
  ['c', src('003', 4), tgt('003', 4), 'Contact'],
  ['c', src('003', 5), tgt('003', 4), 'Contact'],
  ['i', src('001', 7)],
  { at: { object: 'Account', lastId: src('001', 3), read: 3 } },
  ['o', 'Account', tgt('001', 1), src('001', 1), 'ParentId', src('001', 2), 0],
  { part: { n: 1, startedAt: '2026-10-14T09:00:00.000Z' } },
  ['c', src('001', 5), tgt('001', 5), 'Account'],
  ['c', src('001', 1), tgt('001', 11), 'Account'],
  ['e', src('001', 2), tgt('001', 2), 'Account'],
  ['c', src('003', 6), tgt('003', 6), 'Contact'],
];

/** The journal's text, with the line of a window that closed mid-write at its end. */
const TEXT = `${LINES.map((line) => JSON.stringify(line)).join('\n')}\n["c","001S0000`;

/** What records hand over, each object's pages together. */
async function collected(records: RunRecords): Promise<ForgeRunObjectRecords[]> {
  const out: ForgeRunObjectRecords[] = [];
  for (const { objectApiName, count } of records.objects) {
    const ids: string[] = [];
    for await (const page of records.pages(objectApiName)) ids.push(...page);
    expect(ids).toHaveLength(count);
    out.push({ objectApiName, ids });
  }
  return out;
}

/** What the journal's whole read says of part `part`, as the readers of its ids take it. */
async function readWhole(part: number) {
  const { deps, files } = memoryDisk();
  const journal = new ForgeRunJournal(deps);
  files.set(journal.pathOf('j'), TEXT);
  const ids = await journal.idsOf('j', part);
  if (!ids) throw new Error('no journal');
  return {
    idRemapTable: ids.table,
    idRemapExisting: ids.existing,
    idRemapCreated: ids.createdByObject,
  };
}

describe('JournalPart', () => {
  it.each([0, 1])(
    'hands a removal of part %i the records the journal read whole gives it, in the same order',
    async (part) => {
      const whole = await readWhole(part);
      const paged = JournalPart.read(memoryRunFile(TEXT), part);
      if (!paged) throw new Error('not read');

      const records = paged.runRecords(undefined, 2);
      expect(await collected(records)).toEqual(forgeRunCreatedRecords(whole));
    },
  );

  it('tells the records it hands over, and no other', async () => {
    const paged = JournalPart.read(memoryRunFile(TEXT), 0);
    const records = paged?.runRecords();
    if (!records) throw new Error('not read');
    const handed = (await collected(records)).flatMap(({ ids }) => ids);
    for (const id of handed) expect(records.has(id.slice(0, 15))).toBe(true);
    // The part's own contact, though a row of it is linked to that contact.
    expect(records.has(tgt('003', 1).slice(0, 15))).toBe(true);
    // Held before the run, a record of another part, one named without its
    // object, one never written.
    for (const id of [tgt('003', 80), tgt('001', 5), tgt('00T', 1), tgt('001', 99)]) {
      expect(records.has(id.slice(0, 15))).toBe(false);
    }
  });

  // Run for real on a whole org, the target refused the second of ten pairs
  // of accounts as a copy of the first, which the run had written, and the
  // second row was linked to it. Read as a record the target held, each first
  // account was left out of the removal, which said success and left ten.
  it('hands a removal the records the part created that a row of it is linked to, and only what the target held before stays', async () => {
    const text = [
      HEAD,
      { part: { n: 0, startedAt: '2026-11-14T04:58:00.000Z' } },
      ['c', src('001', 1), tgt('001', 1), 'Account'],
      ['e', src('001', 2), tgt('001', 1), 'Account'],
      ['c', src('001', 3), tgt('001', 3), 'Account'],
      ['e', src('001', 4), tgt('001', 3), 'Account'],
      // A copy of an account the target held before the run.
      ['e', src('001', 5), tgt('001', 90), 'Account'],
      // A record a job wrote that no row was matched to, then a row refused
      // as its copy and linked to it: the job's, so the run's.
      ['n', 'Contact', [tgt('003', 7)]],
      ['e', src('003', 7), tgt('003', 7), 'Contact'],
    ]
      .map((line) => JSON.stringify(line))
      .join('\n');
    const records = JournalPart.read(memoryRunFile(`${text}\n`), 0)?.runRecords();
    if (!records) throw new Error('not read');

    expect(await collected(records)).toEqual([
      { objectApiName: 'Contact', ids: [tgt('003', 7)] },
      { objectApiName: 'Account', ids: [tgt('001', 3), tgt('001', 1)] },
    ]);
    expect(records.has(tgt('001', 90).slice(0, 15))).toBe(false);
  });

  it('hands over only what the removals of the part left, as the history entry takes it', async () => {
    const whole = await readWhole(0);
    const left = [tgt('001', 2), tgt('003', 4)];
    const keys = new HashedKeys();
    for (const id of left) keys.add(id.slice(0, 15));
    const records = JournalPart.read(memoryRunFile(TEXT), 0)?.runRecords(keys);
    if (!records) throw new Error('not read');

    expect(await collected(records)).toEqual(forgeRunRecordsLeft({ ...whole, removalLeft: left }));
    expect(records.has(tgt('001', 11).slice(0, 15))).toBe(false);
  });

  it.each([0, 1])(
    'gives the Id map of part %i the journal read whole gives, row for row',
    async (part) => {
      const whole = await readWhole(part);
      const paged = JournalPart.read(memoryRunFile(TEXT), part);
      expect([...(paged?.idMapRows() ?? [])]).toEqual(idMapRows(whole));
    },
  );

  it('hands over with their object the records a job of the part wrote that no row was matched to, each once', async () => {
    const text = [
      ...LINES.slice(0, 3),
      ['n', 'Account', [tgt('001', 50), tgt('001', 51), tgt('001', 1), 'not an id']],
      ['n', 'Lead', [tgt('00Q', 1)]],
      ['n', 'Account', [tgt('001', 50)]],
      ...LINES.slice(3),
      // A record a job of the next part wrote is that part's.
      ['n', 'Account', [tgt('001', 60)]],
    ]
      .map((line) => JSON.stringify(line))
      .join('\n');
    const records = JournalPart.read(memoryRunFile(`${text}\n`), 0)?.runRecords(undefined, 2);
    if (!records) throw new Error('not read');

    const handed = await collected(records);
    const accounts = handed.find((object) => object.objectApiName === 'Account')?.ids ?? [];
    expect(accounts.filter((id) => id === tgt('001', 50))).toHaveLength(1);
    expect(accounts).toContain(tgt('001', 51));
    expect(accounts.filter((id) => id === tgt('001', 1))).toHaveLength(1);
    expect(accounts).not.toContain(tgt('001', 60));
    expect(handed.find((object) => object.objectApiName === 'Lead')?.ids).toEqual([tgt('00Q', 1)]);
    expect(records.has(tgt('001', 51).slice(0, 15))).toBe(true);
    expect(records.has(tgt('001', 60).slice(0, 15))).toBe(false);

    // What the removals left of them, and no more, once some were taken.
    const keys = new HashedKeys();
    keys.add(tgt('001', 51).slice(0, 15));
    const left = JournalPart.read(memoryRunFile(`${text}\n`), 0)?.runRecords(keys);
    if (!left) throw new Error('not read');
    expect(await collected(left)).toEqual([{ objectApiName: 'Account', ids: [tgt('001', 51)] }]);
  });

  it('hands over every record a job of 10 000 rows alike wrote, which one line of the journal names', async () => {
    const ids = Array.from({ length: 10_000 }, (_, n) => tgt('500', n));
    const text = [...LINES.slice(0, 3), ['n', 'Case', ids]]
      .map((line) => `${JSON.stringify(line)}\n`)
      .join('');
    const records = JournalPart.read(memoryRunFile(text), 0)?.runRecords();
    if (!records) throw new Error('not read');

    expect(records.objects).toContainEqual({ objectApiName: 'Case', count: 10_000 });
    expect((await collected(records))[0]).toEqual({ objectApiName: 'Case', ids });
  });

  it('reads no journal of 1.50, whose records are in lines of a page each, and no file that is not a journal', () => {
    const fifty = `${JSON.stringify(HEAD)}\n${JSON.stringify({ object: 'Account', created: [[src('001', 1), tgt('001', 1)]] })}\n`;
    expect(JournalPart.read(memoryRunFile(fifty), 0)).toBeUndefined();
    expect(JournalPart.read(memoryRunFile('not a journal\n'), 0)).toBeUndefined();
  });
});
