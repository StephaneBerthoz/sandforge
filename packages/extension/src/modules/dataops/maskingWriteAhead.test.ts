import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  utimesSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { ANOTHER_PID } from '../../test/otherProcesses.js';
import {
  MAX_CHECKPOINT_REFUSED,
  MaskingCheckpointStore,
  sentValuesDigest,
  valueDigest,
  type MaskingProgress,
  type MaskingWritingMark,
} from './MaskingCheckpointStore.js';
import { maskingLineOf } from './maskingLine.js';
import { MaskingsWaiting } from './maskingsWaiting.js';
import {
  MaskingJournals,
  maskingJournalFile,
  type MaskingJournalsDeps,
  type MaskingStanding,
} from './maskingWriteAhead.js';
import { BackupSetStore } from './slices/backupSet.js';

/** An id shaped as the org gives one, numbered. */
function idOf(n: number): string {
  return `003${String(n).padStart(12, '0')}`;
}

/** Rows `from` to `to` as an update sends them: the Id, and a masked address. */
function batchOf(from: number, to: number): Array<Record<string, unknown>> {
  return Array.from({ length: to - from + 1 }, (_, i) => ({
    Id: idOf(from + i),
    Email: `masked-${from + i}@example.invalid`,
  }));
}

const FINGERPRINT = 'a'.repeat(64);

/** What the test's runs are asked for: every contact. */
const ASKED = { line: maskingLineOf(['Contact']), objects: ['Contact'] };

/**
 * Which version keeps the notes of a test: this one, by the line of each
 * run, or an earlier one, which kept one of each per template, and no line.
 * What the second left on a machine reads as what the first keeps.
 */
const KEPT_BY = [
  { version: 'this version', asked: ASKED },
  { version: 'an earlier version', asked: undefined },
];

/** What the runs of the test under way are asked for, as the version that keeps their notes says it. */
let asked: typeof ASKED | undefined;

/** The end of the keys of the test's line, and what a store is asked for it. */
const lineKept = (): { end: string; line?: string } =>
  asked ? { end: `:${asked.line}`, line: asked.line } : { end: '' };

/** The key a run's note is under. */
const noteKey = (runId: string): string =>
  `anonymization:writing${asked ? '-line' : ''}:org-1:tpl-1:${runId}`;

/** What a run notes of itself in this version: its snapshot, which it held to, is on no disk here. */
const WITHOUT_SNAPSHOT = { fingerprint: FINGERPRINT, objects: ['Contact'], snapshot: true };

/** Run `runId`, as its note names it. */
const runOf = (runId: string, over: { carriesOn?: string } = {}) => ({
  runId,
  orgId: 'org-1',
  templateId: 'tpl-1',
  ...over,
  ...(asked ? { kept: { ...WITHOUT_SNAPSHOT, asked } } : {}),
});

/** This process, as the journals of a test name it. */
const SELF = { pid: 1717, startedAt: new Date(Date.now() - 60_000).toISOString() };

let folder: string;
let config: ConfigStore;
let checkpoints: MaskingCheckpointStore;
let said: string[];

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), 'sandforge-masking-journal-'));
  config = new ConfigStore(new InMemoryConfigStoreBackend());
  config.initialize();
  checkpoints = new MaskingCheckpointStore(config);
  said = [];
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** The journals of a handler over the test's folder, its backups in `backups/`. */
function journalsOf(over: Partial<MaskingJournalsDeps> = {}): MaskingJournals {
  return new MaskingJournals({
    backups: () => path.join(folder, 'backups'),
    checkpoints: () => checkpoints,
    log: (line) => said.push(line),
    snapshots: () => ({ taken: [], has: () => false }),
    setOpen: () => false,
    writtenByOthers: () => [],
    self: SELF,
    ...over,
  });
}

/** The journal file of the test's run, or of the run of another template. */
function journalFile(templateId = 'tpl-1'): string {
  return maskingJournalFile(
    path.join(folder, 'masking-journal'),
    'org-1',
    templateId,
    lineKept().line,
  );
}

/** Where Contact stands, as a run holds it: a live object, changed as the run goes. */
function contactProgress(over: Partial<MaskingProgress> = {}): MaskingProgress {
  return { objectApiName: 'Contact', done: false, refused: [], ...over };
}

/** Begin the journal of run `run-1`, standing as `progress` says. */
function begin(
  journals: MaskingJournals,
  progress: MaskingProgress,
  standing: Partial<MaskingStanding> = {},
) {
  return journals.begin(
    {
      runId: 'run-1',
      snapshot: false,
      orgId: 'org-1',
      templateId: 'tpl-1',
      fingerprint: FINGERPRINT,
      ...(asked ? { asked } : {}),
    },
    () => ({ objects: [progress], ...standing }),
    { namesGiven: () => 'AAAA' },
  );
}

describe.each(KEPT_BY)(
  'the journal a masking run writes ahead of each call, kept by $version',
  (by) => {
    beforeEach(() => {
      asked = by.asked;
    });

    it('writes its head as it begins, its owner’s alone, beside the backups’ folder', () => {
      const journal = begin(journalsOf(), contactProgress());

      expect(journal).toBeDefined();
      const [head] = readFileSync(journalFile(), 'utf8').trim().split('\n');
      expect(JSON.parse(head)).toMatchObject({
        kind: 'head',
        runId: 'run-1',
        orgId: 'org-1',
        templateId: 'tpl-1',
        fingerprint: FINGERPRINT,
        writer: { pid: SELF.pid, hostStartedAt: SELF.startedAt },
        objects: [{ objectApiName: 'Contact', done: false, refused: [] }],
        namesGiven: 'AAAA',
      });
      expect(readdirSync(folder).sort()).toEqual(['masking-journal']);
      if (process.platform !== 'win32') {
        expect(statSync(journalFile()).mode & 0o777).toBe(0o600);
        expect(statSync(path.dirname(journalFile())).mode & 0o777).toBe(0o700);
      }
    });

    it('keeps no value: the rows a call sends go in as their Id, their fields and a digest', () => {
      const progress = contactProgress();
      const journal = begin(journalsOf(), progress);
      const batch = batchOf(1, 3);

      journal?.sent(progress, batch);

      const text = readFileSync(journalFile(), 'utf8');
      expect(text).not.toContain('masked-1@example.invalid');
      const sent = JSON.parse(text.trim().split('\n')[1]) as Record<string, unknown>;
      expect(sent).toEqual({
        kind: 'sent',
        object: 'Contact',
        rows: batch.map((row) => ({
          id: row.Id,
          fields: ['Email'],
          digest: sentValuesDigest(row, ['Email']),
          each: valueDigest(row.Email),
        })),
        afterId: idOf(3),
      });
    });

    it('holds one page of calls: the head written again in place of the file before each page', () => {
      const progress = contactProgress();
      const journal = begin(journalsOf(), progress);
      journal?.sent(progress, batchOf(1, 2));
      progress.afterId = idOf(2);
      journal?.answered(progress, batchOf(1, 2), []);

      journal?.page();

      const lines = readFileSync(journalFile(), 'utf8').trim().split('\n');
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0])).toMatchObject({ kind: 'head', objects: [{ afterId: idOf(2) }] });
    });

    it('goes once the run ends and what it left is kept or forgotten', () => {
      const journal = begin(journalsOf(), contactProgress());

      journal?.end();

      expect(readdirSync(path.join(folder, 'masking-journal'))).toEqual([]);
    });

    it('writes none where the host keeps no backups on its disk', () => {
      expect(begin(journalsOf({ backups: () => undefined }), contactProgress())).toBeUndefined();
      expect(readdirSync(folder)).toEqual([]);
    });

    it('gives the journal up when a write fails, takes away what it wrote, and says so', () => {
      const progress = contactProgress();
      const journal = begin(journalsOf(), progress);
      rmSync(path.join(folder, 'masking-journal'), { recursive: true, force: true });
      // A folder where the file would be made again: the next write fails.
      writeFileSync(path.join(folder, 'masking-journal'), '');

      journal?.sent(progress, batchOf(1, 2));
      journal?.sent(progress, batchOf(3, 4));

      expect(journal?.broken).toBe(true);
      expect(said.filter((line) => line.includes('could not be written'))).toHaveLength(1);
      expect(said[0]).toMatch(
        /^\[WARN\] dataops:anonymize run-1: its journal could not be written/,
      );
    });
  },
);

describe.each(KEPT_BY)('a journal no process writes any more, adopted, kept by $version', (by) => {
  beforeEach(() => {
    asked = by.asked;
  });

  it('makes the rows of the call no answer came after unconfirmed, and reads on past them', () => {
    const progress = contactProgress();
    const first = begin(journalsOf(), progress);
    first?.sent(progress, batchOf(1, 200));
    progress.afterId = idOf(200);
    first?.answered(progress, batchOf(1, 200), []);
    const lost = batchOf(201, 400);
    first?.sent(progress, lost);
    // Killed here: the answer never came, and the run never ended.

    const kept = journalsOf().adopted('org-1', 'tpl-1');

    const checkpoint = kept.load('org-1', 'tpl-1', FINGERPRINT);
    expect(checkpoint).toMatchObject({ id: 'run-1', namesGiven: 'AAAA' });
    expect(checkpoint?.objects).toEqual([
      {
        objectApiName: 'Contact',
        done: false,
        afterId: idOf(400),
        refused: [],
        unconfirmed: lost.map((row) => ({
          id: row.Id,
          fields: ['Email'],
          digest: sentValuesDigest(row, ['Email']),
          each: valueDigest(row.Email),
        })),
      },
    ]);
    expect(readdirSync(path.join(folder, 'masking-journal'))).toEqual([]);
    expect(said.at(-1)).toBe(
      '[INFO] dataops:anonymize: masking run run-1 of tpl-1 on org-1 stopped without ending: ' +
        'where it got is kept from its journal, and a resume carries it on.',
    );
  });

  it('says how many records its run had still to mask, less those answered since, where the maskings that wait are listed', () => {
    const progress = contactProgress();
    /** As the run counts them: every contact not answered masked. */
    const standing = { left: 1000 };
    const journal = begin(journalsOf(), progress, standing);
    journal?.sent(progress, batchOf(1, 200));
    progress.afterId = idOf(200);
    journal?.answered(progress, batchOf(1, 200), []);
    standing.left = 800;
    // Its head written again before the page the process is killed in.
    journal?.page();
    journal?.sent(progress, batchOf(201, 400));
    progress.afterId = idOf(400);
    journal?.answered(progress, batchOf(201, 400), []);
    journal?.sent(progress, batchOf(401, 600));

    const journals = journalsOf();
    const [listed] = new MaskingsWaiting({
      checkpoints: () => checkpoints,
      journals,
      sets: () => new BackupSetStore(config),
      templateOf: () => undefined,
      writtenByOthers: () => [],
      isKept: () => false,
    }).saidOn('org-1');

    expect(listed).toMatchObject({ id: 'run-1', left: 600 });
    expect(journals.adopted('org-1', 'tpl-1').load('org-1', 'tpl-1', FINGERPRINT)?.left).toBe(600);
  });

  it('is of the template its org is opened on again, when that template is listed, with when it stopped', () => {
    const progress = contactProgress();
    begin(journalsOf(), progress)?.sent(progress, batchOf(1, 200));

    const found = (orgId: string, listed: string[]) => journalsOf().stoppedShortOn(orgId, listed);
    expect(found('org-1', ['tpl-9'])).toBeUndefined();
    expect(found('org-2', ['tpl-1'])).toBeUndefined();
    const stopped = found('org-1', ['tpl-9', 'tpl-1']);
    expect(stopped).toEqual({ orgId: 'org-1', templateId: 'tpl-1', at: expect.any(String) });
    expect(found('org-1', ['tpl-1'])).toEqual(stopped);
  });

  it('says whether its run kept the values first, so its resume holds to its snapshot, and nothing of one that did not say', () => {
    const run = (runId: string, templateId: string) =>
      ({
        runId,
        orgId: 'org-1',
        templateId,
        fingerprint: FINGERPRINT,
        ...(asked ? { asked } : {}),
      }) as const;
    const killed = (journaled: Parameters<MaskingJournals['begin']>[0]): void => {
      const progress = contactProgress();
      journalsOf()
        .begin(journaled, () => ({ objects: [progress] }), { namesGiven: () => 'AAAA' })
        ?.sent(progress, batchOf(1, 200));
    };
    killed({ ...run('run-1', 'tpl-1'), snapshot: true });
    killed({ ...run('run-2', 'tpl-2'), snapshot: false });
    // The journal of a version that did not say it.
    killed({ ...run('run-3', 'tpl-3'), snapshot: true });
    const before = journalFile('tpl-3');
    writeFileSync(before, readFileSync(before, 'utf8').replace('"snapshot":true,', ''));

    const load = (templateId: string) =>
      journalsOf().adopted('org-1', templateId).load('org-1', templateId, FINGERPRINT);
    expect(load('tpl-1')).toMatchObject({ id: 'run-1', snapshot: true });
    expect(load('tpl-2')).toMatchObject({ id: 'run-2', snapshot: false });
    expect(load('tpl-3')).toMatchObject({ id: 'run-3' });
    expect(load('tpl-3')).not.toHaveProperty('snapshot');
  });

  it('says beside where its objects stand when the run began, and what it read created since', () => {
    const meanwhile = { since: '2026-11-04T12:00:00.000Z', records: 1, ids: [idOf(150)] };
    const progress = contactProgress({ meanwhile });
    begin(journalsOf(), progress)?.sent(progress, batchOf(1, 200));

    const adopted = journalsOf().adopted('org-1', 'tpl-1').load('org-1', 'tpl-1', FINGERPRINT);

    expect(adopted?.objects[0]).toMatchObject({ afterId: idOf(200), meanwhile });
  });

  it('says beside where its objects stand the rows the run left as its snapshot holds no copy of them', () => {
    const left = { records: 1, ids: [idOf(150)] };
    const progress = contactProgress({ notInSnapshot: left });
    begin(journalsOf(), progress)?.sent(progress, batchOf(1, 200));

    const adopted = journalsOf().adopted('org-1', 'tpl-1').load('org-1', 'tpl-1', FINGERPRINT);

    expect(adopted?.objects[0]).toMatchObject({ afterId: idOf(200), notInSnapshot: left });
  });

  it('says beside where its objects stand the rows the run masked but for a field, the last of its run too', () => {
    const kept = {
      records: 1,
      fields: [
        {
          field: 'Passport__c',
          method: 'mask' as const,
          by: 'rule' as const,
          kept: 1,
          methods: [],
          ids: [idOf(2)],
        },
      ],
    };
    const progress = contactProgress();
    const first = begin(journalsOf(), progress);
    first?.sent(progress, batchOf(1, 200), ({ Id }) => (Id === idOf(2) ? ['Passport__c'] : []));

    // Killed in the call that goes without the field: read back, the row says it.
    const sent = journalsOf().adopted('org-1', 'tpl-1').load('org-1', 'tpl-1', FINGERPRINT);
    const [one, two] = sent?.objects[0].unconfirmed ?? [];
    expect(one).not.toHaveProperty('keeps');
    expect(two).toMatchObject({ id: idOf(2), keeps: ['Passport__c'] });

    // Killed once every row was answered, before the run said it: a resume does.
    const second = begin(journalsOf(), progress);
    second?.sent(progress, batchOf(1, 200));
    Object.assign(progress, { afterId: idOf(200), done: true, keepsAValue: kept });
    second?.answered(progress, batchOf(1, 200), []);
    const ended = journalsOf().adopted('org-1', 'tpl-1').load('org-1', 'tpl-1', FINGERPRINT);
    expect(ended?.objects).toEqual([
      { objectApiName: 'Contact', done: true, afterId: idOf(200), refused: [], keepsAValue: kept },
    ]);
  });

  it('keeps where a call tried again the rows the org refused, and holds them unconfirmed', () => {
    const progress = contactProgress({
      done: true,
      afterId: idOf(900),
      refused: [idOf(5), idOf(9)],
    });
    const first = begin(journalsOf(), progress);
    first?.sent(progress, [
      { Id: idOf(5), Email: 'x@example.invalid' },
      { Id: idOf(9), Email: 'y@example.invalid' },
    ]);

    journalsOf().adopted('org-1', 'tpl-1');

    const [contact] = checkpoints.load('org-1', 'tpl-1', FINGERPRINT)?.objects ?? [];
    expect(contact.afterId).toBe(idOf(900));
    expect(contact.refused).toEqual([]);
    expect(contact.unconfirmed?.map((row) => row.id)).toEqual([idOf(5), idOf(9)]);
  });

  it('takes an answer as where its object stands: what the org took is no longer refused', () => {
    const progress = contactProgress({
      done: true,
      afterId: idOf(900),
      refused: [idOf(5), idOf(9)],
    });
    const first = begin(journalsOf(), progress);
    const retried = [
      { Id: idOf(5), Email: 'x@example.invalid' },
      { Id: idOf(9), Email: 'y@example.invalid' },
    ];
    first?.sent(progress, retried);
    // The org took the first and refused the second again; the run takes
    // the first out of its own list only once the page is written.
    first?.answered(progress, retried, [idOf(9)]);

    journalsOf().adopted('org-1', 'tpl-1');

    expect(checkpoints.load('org-1', 'tpl-1', FINGERPRINT)?.objects).toEqual([
      { objectApiName: 'Contact', done: true, afterId: idOf(900), refused: [idOf(9)] },
    ]);
  });

  it('passes over a last line the process was killed writing', () => {
    const progress = contactProgress();
    const first = begin(journalsOf(), progress);
    first?.sent(progress, batchOf(1, 2));
    progress.afterId = idOf(2);
    first?.answered(progress, batchOf(1, 2), []);
    writeFileSync(journalFile(), `${readFileSync(journalFile(), 'utf8')}{"kind":"sent","obj`);

    journalsOf().adopted('org-1', 'tpl-1');

    expect(checkpoints.load('org-1', 'tpl-1', FINGERPRINT)?.objects).toEqual([
      { objectApiName: 'Contact', done: false, afterId: idOf(2), refused: [] },
    ]);
  });

  it('reads the journal for a dry run and leaves it on the disk, read once by it, for the resume to adopt', () => {
    const progress = contactProgress();
    begin(journalsOf(), progress)?.sent(progress, batchOf(1, 2));
    const written = readFileSync(journalFile(), 'utf8');
    // What a dry run changes in its store, it holds in memory.
    const inMemory = new ConfigStore(new InMemoryConfigStoreBackend());
    inMemory.initialize();
    const dry = journalsOf({
      checkpoints: () => new MaskingCheckpointStore(inMemory),
      readOnly: () => true,
    });

    for (let reading = 0; reading < 2; reading++) {
      const { checkpoints: read, refusal } = dry.reading('org-1', 'tpl-1');
      expect(refusal).toBeUndefined();
      expect(read.load('org-1', 'tpl-1', FINGERPRINT)?.objects[0].afterId).toBe(idOf(2));
    }

    expect(said).toHaveLength(1);
    expect(readFileSync(journalFile(), 'utf8')).toBe(written);
    expect(checkpoints.load('org-1', 'tpl-1', FINGERPRINT)).toBeUndefined();
    journalsOf().adopted('org-1', 'tpl-1');
    expect(checkpoints.load('org-1', 'tpl-1', FINGERPRINT)?.objects[0].afterId).toBe(idOf(2));
    expect(existsSync(journalFile())).toBe(false);
  });

  it('reads ahead where a run killed stopped into the checkpoints it is given alone, and leaves the run it writes', () => {
    const journals = journalsOf();
    const progress = contactProgress();
    begin(journals, progress)?.sent(progress, batchOf(1, 2));
    const held = new MaskingCheckpointStore(new ConfigStore(new InMemoryConfigStoreBackend()));

    journals.readAhead(held).adopted('org-1', 'tpl-1');
    expect(held.stopped('org-1', 'tpl-1')).toBeUndefined();

    journalsOf().readAhead(held).adopted('org-1', 'tpl-1');
    expect(held.stopped('org-1', 'tpl-1')).toBeDefined();
    expect(checkpoints.stopped('org-1', 'tpl-1')).toBeUndefined();
    expect(existsSync(journalFile())).toBe(true);
    expect(said).toEqual([]);
  });

  it('leaves the journal of a run this handler writes, and adopts one another handler of the process left', () => {
    const journals = journalsOf();
    const progress = contactProgress();
    const journal = begin(journals, progress);
    journal?.sent(progress, batchOf(1, 2));

    journals.adopted('org-1', 'tpl-1');
    expect(checkpoints.load('org-1', 'tpl-1', FINGERPRINT)).toBeUndefined();

    journalsOf().adopted('org-1', 'tpl-1');
    expect(checkpoints.load('org-1', 'tpl-1', FINGERPRINT)).toBeDefined();
  });

  it('leaves a journal another process alive writes, and adopts it once that process is gone', () => {
    const progress = contactProgress();
    const other = journalsOf({ self: { pid: ANOTHER_PID, startedAt: SELF.startedAt } });
    begin(other, progress)?.sent(progress, batchOf(1, 2));
    let alive = true;
    const reader = journalsOf({ checks: { isAlive: () => alive } });

    reader.adopted('org-1', 'tpl-1');
    expect(checkpoints.load('org-1', 'tpl-1', FINGERPRINT)).toBeUndefined();
    expect(said.at(-1)).toBe(
      '[INFO] dataops:anonymize: masking run run-1 of tpl-1 on org-1 is still written by ' +
        `process ${ANOTHER_PID}, alive: where it stopped is read from its journal once that process is ` +
        'gone, or after a day without a write.',
    );
    // Nor is it written over by a run of this process.
    expect(begin(reader, contactProgress())).toBeUndefined();
    expect(said.at(-1)).toMatch(/another process is masking org-1 with tpl-1/);

    alive = false;
    reader.adopted('org-1', 'tpl-1');
    expect(checkpoints.load('org-1', 'tpl-1', FINGERPRINT)).toBeDefined();
  });

  it('leaves the checkpoint kept before as it is when the run sent nothing, and goes', () => {
    checkpoints.save({
      id: 'run-0',
      orgId: 'org-1',
      templateId: 'tpl-1',
      fingerprint: FINGERPRINT,
      ...(asked ? { asked } : {}),
      savedAt: '2026-12-01T10:00:00.000Z',
      objects: [contactProgress({ afterId: idOf(40) })],
    });
    begin(journalsOf(), contactProgress());

    journalsOf().adopted('org-1', 'tpl-1');

    expect(checkpoints.load('org-1', 'tpl-1', FINGERPRINT)?.id).toBe('run-0');
    expect(readdirSync(path.join(folder, 'masking-journal'))).toEqual([]);
  });

  it('forgets where the run before stopped once its last call answered and nothing is left', () => {
    checkpoints.save({
      id: 'run-0',
      orgId: 'org-1',
      templateId: 'tpl-1',
      fingerprint: FINGERPRINT,
      ...(asked ? { asked } : {}),
      savedAt: '2026-12-01T10:00:00.000Z',
      objects: [contactProgress({ afterId: idOf(40) })],
    });
    const progress = contactProgress({ afterId: idOf(40) });
    const first = begin(journalsOf(), progress);
    first?.sent(progress, batchOf(41, 42));
    Object.assign(progress, { afterId: idOf(42), done: true });
    first?.answered(progress, batchOf(41, 42), []);

    journalsOf().adopted('org-1', 'tpl-1');

    expect(checkpoints.load('org-1', 'tpl-1', FINGERPRINT)).toBeUndefined();
  });

  /** Send rows `from` to `to` in calls of 200, every row refused by the org, as a page does. */
  function refuseEach(
    journal: ReturnType<typeof begin>,
    progress: MaskingProgress,
    from: number,
    to: number,
  ): void {
    for (let n = from; n <= to; n += 200) {
      const batch = batchOf(n, Math.min(n + 199, to));
      const ids = batch.map((row) => String(row.Id));
      journal?.sent(progress, batch);
      progress.refused.push(...ids);
      progress.afterId = ids.at(-1);
      journal?.answered(progress, batch, ids);
    }
  }

  it('resumes nothing past what a checkpoint keeps of refused rows, forgets where an earlier run stopped, and says so', () => {
    checkpoints.save({
      id: 'run-0',
      orgId: 'org-1',
      templateId: 'tpl-1',
      fingerprint: FINGERPRINT,
      ...(asked ? { asked } : {}),
      savedAt: '2026-12-01T10:00:00.000Z',
      objects: [contactProgress({ afterId: idOf(40) })],
    });
    const progress = contactProgress();
    refuseEach(begin(journalsOf(), progress), progress, 1, 2200);

    journalsOf().adopted('org-1', 'tpl-1');

    expect(checkpoints.load('org-1', 'tpl-1', FINGERPRINT)).toBeUndefined();
    expect(said.at(-1)).toBe(
      '[WARN] dataops:anonymize: masking run run-1 stopped without ending, the org having ' +
        'refused more than 2000 of its records, more than a resume carries on: only a full ' +
        'run masks them, and where an earlier run stopped is forgotten.',
    );
  });

  it('writes no more Ids once the org refused more than a checkpoint keeps: a head that says so, and nothing after it', () => {
    const progress = contactProgress();
    const first = begin(journalsOf(), progress);
    refuseEach(first, progress, 1, 2200);
    first?.page();
    first?.sent(progress, batchOf(6000, 6199));
    first?.answered(progress, batchOf(6000, 6199), []);

    const text = readFileSync(journalFile(), 'utf8');
    expect(text.trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(text)).toMatchObject({ kind: 'head', sent: true, beyond: 2200, objects: [] });
    expect(text).not.toMatch(/003\d{12}/);
    expect(text.length).toBeLessThan(1_000);
  });

  it('counts the rows a resume tries again only once a call of it refused them again', () => {
    // Where the run it resumes stopped: 2,000 refused, 200 of its call in
    // flight, which the resume reads back and finds holding their values.
    const left = Array.from({ length: MAX_CHECKPOINT_REFUSED }, (_, i) => idOf(i + 1));
    const progress = contactProgress({
      afterId: idOf(2200),
      refused: [...left],
      unconfirmed: batchOf(2001, 2200).map((row) => ({
        id: String(row.Id),
        fields: ['Email'],
        digest: sentValuesDigest(row, ['Email']),
        each: valueDigest(row.Email),
      })),
    });
    const first = begin(journalsOf(), progress);
    delete progress.unconfirmed;
    progress.refused.push(...batchOf(2001, 2200).map((row) => String(row.Id)));
    // Tried again, taken by the org: 2,200 waited, none refused for good.
    for (let n = 1; n <= 2200; n += 200) {
      first?.page();
      const batch = batchOf(n, n + 199);
      first?.sent(progress, batch);
      first?.answered(progress, batch, []);
      const tried = new Set(batch.map((row) => String(row.Id)));
      progress.refused = progress.refused.filter((id) => !tried.has(id));
    }

    expect(JSON.parse(readFileSync(journalFile(), 'utf8').split('\n')[0])).not.toHaveProperty(
      'beyond',
    );
    journalsOf().adopted('org-1', 'tpl-1');
    expect(checkpoints.load('org-1', 'tpl-1', FINGERPRINT)?.objects).toEqual([
      { objectApiName: 'Contact', done: false, afterId: idOf(2200), refused: [] },
    ]);
  });

  it('counts the rows a resume tries again once the org refused them again, and says the bound passed with one more', () => {
    const left = Array.from({ length: MAX_CHECKPOINT_REFUSED }, (_, i) => idOf(i + 1));
    const progress = contactProgress({ afterId: idOf(2000), refused: [...left] });
    const first = begin(journalsOf(), progress);
    // Tried again, every one refused again: 2,000 refused for good, the bound.
    for (let n = 1; n <= 2000; n += 200) {
      first?.page();
      const batch = batchOf(n, n + 199);
      first?.sent(progress, batch);
      first?.answered(
        progress,
        batch,
        batch.map((row) => String(row.Id)),
      );
    }
    first?.page();
    expect(JSON.parse(readFileSync(journalFile(), 'utf8').split('\n')[0])).not.toHaveProperty(
      'beyond',
    );

    // One more refused by a page: past the bound.
    const batch = batchOf(2001, 2001);
    first?.sent(progress, batch);
    progress.refused.push(idOf(2001));
    progress.afterId = idOf(2001);
    first?.answered(progress, batch, [idOf(2001)]);

    expect(JSON.parse(readFileSync(journalFile(), 'utf8'))).toMatchObject({
      sent: true,
      beyond: 2001,
      objects: [],
    });
  });

  it('leaves where an earlier run stopped as it is for a head said past the bound before any call', () => {
    checkpoints.save({
      id: 'run-0',
      orgId: 'org-1',
      templateId: 'tpl-1',
      fingerprint: FINGERPRINT,
      ...(asked ? { asked } : {}),
      savedAt: '2026-12-01T10:00:00.000Z',
      objects: [contactProgress({ afterId: idOf(40) })],
    });
    begin(journalsOf(), contactProgress());
    const [head] = readFileSync(journalFile(), 'utf8').split('\n');
    writeFileSync(
      journalFile(),
      `${JSON.stringify({ ...JSON.parse(head), beyond: 2001, objects: [] })}\n`,
    );

    journalsOf().adopted('org-1', 'tpl-1');

    expect(checkpoints.load('org-1', 'tpl-1', FINGERPRINT)?.id).toBe('run-0');
    expect(readdirSync(path.join(folder, 'masking-journal'))).toEqual([]);
  });

  it('takes a head written again after calls for a run that sent them: its objects stand where the calls left them', () => {
    const progress = contactProgress();
    const first = begin(journalsOf(), progress);
    first?.sent(progress, batchOf(1, 200));
    progress.afterId = idOf(200);
    first?.answered(progress, batchOf(1, 200), []);
    // A page with nothing to mask: its head, and no call after it.
    progress.afterId = idOf(2200);
    first?.page();

    journalsOf().adopted('org-1', 'tpl-1');

    expect(checkpoints.load('org-1', 'tpl-1', FINGERPRINT)?.objects).toEqual([
      { objectApiName: 'Contact', done: false, afterId: idOf(2200), refused: [] },
    ]);
  });

  it('keeps the field history of what an answer said masked, still to delete', () => {
    const progress = contactProgress();
    const first = begin(journalsOf(), progress, {
      history: { purge: true, pending: [{ objectApiName: 'Contact', ids: [idOf(1)] }] },
    });
    first?.sent(progress, batchOf(2, 4));
    progress.refused.push(idOf(3));
    progress.afterId = idOf(4);
    first?.answered(progress, batchOf(2, 4), [idOf(3)]);

    journalsOf().adopted('org-1', 'tpl-1');

    expect(checkpoints.load('org-1', 'tpl-1', FINGERPRINT)?.history).toEqual({
      purge: true,
      pending: [{ objectApiName: 'Contact', ids: [idOf(1), idOf(2), idOf(4)] }],
    });
  });

  it('keeps the journal when the checkpoint cannot be saved, for the next reading', () => {
    const progress = contactProgress();
    begin(journalsOf(), progress)?.sent(progress, batchOf(1, 2));
    const failing = Object.assign(new MaskingCheckpointStore(config), {
      save: () => {
        throw new Error('disk full');
      },
    });

    journalsOf({ checkpoints: () => failing }).adopted('org-1', 'tpl-1');

    expect(readdirSync(path.join(folder, 'masking-journal'))).toHaveLength(1);
    expect(said.at(-1)).toMatch(/where masking run run-1 stopped was not kept: disk full/);
  });

  it('leaves as it is a file that does not read as a journal, and says so', () => {
    begin(journalsOf(), contactProgress());
    writeFileSync(journalFile(), 'not a journal\n');

    journalsOf().adopted('org-1', 'tpl-1');

    expect(readFileSync(journalFile(), 'utf8')).toBe('not a journal\n');
    expect(said.at(-1)).toMatch(/does not read as the journal of a masking run/);
  });
});

describe.each(KEPT_BY)('what a resume reads before it carries a run on, kept by $version', (by) => {
  beforeEach(() => {
    asked = by.asked;
  });

  /** The note run `runId` leaves as it begins writing, by this process unless said. */
  function noted(runId: string, over: Partial<MaskingWritingMark> = {}): void {
    checkpoints.markWriting({
      runId,
      orgId: 'org-1',
      templateId: 'tpl-1',
      startedAt: '2026-12-13T10:00:00.000Z',
      writer: { pid: SELF.pid, hostStartedAt: SELF.startedAt },
      journal: 'kept',
      ...over,
      ...(asked ? { run: { ...WITHOUT_SNAPSHOT, ...over.run, asked } } : {}),
    });
  }

  it('reads no refusal when the journal is adopted and no run left its note', () => {
    const progress = contactProgress();
    const journals = journalsOf();
    const journal = begin(journals, progress);
    journals.firstWrite(runOf('run-1'), journal).before();
    journal?.sent(progress, batchOf(1, 2));
    expect(checkpoints.markOf('org-1', 'tpl-1', 'run-1')).toMatchObject({ runId: 'run-1' });

    const read = journalsOf().reading('org-1', 'tpl-1');

    expect(read.refusal).toBeUndefined();
    expect(read.checkpoints.load('org-1', 'tpl-1', FINGERPRINT)?.id).toBe('run-1');
    // The note of the run whose journal it adopted is taken back with it.
    expect(checkpoints.writingMarks('org-1', 'tpl-1').marks).toEqual([]);
  });

  it('takes back the note of a run whose journal says it sent no call, and leaves where the run before stopped', () => {
    checkpoints.save({
      id: 'run-0',
      orgId: 'org-1',
      templateId: 'tpl-1',
      fingerprint: FINGERPRINT,
      ...(asked ? { asked } : {}),
      savedAt: '2026-12-01T10:00:00.000Z',
      objects: [contactProgress({ afterId: idOf(40) })],
    });
    const journals = journalsOf();
    const journal = begin(journals, contactProgress());
    // Killed as its first call was about to go: noted, not sent.
    journals.firstWrite(runOf('run-1'), journal).before();

    const read = journalsOf().reading('org-1', 'tpl-1');

    expect(read.refusal).toBeUndefined();
    expect(read.checkpoints.load('org-1', 'tpl-1', FINGERPRINT)?.id).toBe('run-0');
    expect(checkpoints.writingMarks('org-1', 'tpl-1').marks).toEqual([]);
  });

  it('starts from where the journal it adopts stopped, the run after it having said nothing: what that one masked is masked again', () => {
    const progress = contactProgress();
    begin(journalsOf(), progress)?.sent(progress, batchOf(1, 2));
    noted('run-2', { journal: 'none' });

    const read = journalsOf().reading('org-1', 'tpl-1');

    expect(read.refusal).toBeUndefined();
    expect(read.checkpoints.load('org-1', 'tpl-1', FINGERPRINT)).toMatchObject({
      id: 'run-1',
      rebuilt: true,
      objects: [{ objectApiName: 'Contact', done: false, afterId: idOf(2) }],
    });
    expect(checkpoints.writingMarks('org-1', 'tpl-1').marks).toEqual([]);
    expect(checkpoints.lastSettled('org-1', 'tpl-1', lineKept().line)).toEqual({
      runId: 'run-1',
      superseded: ['run-2'],
    });
  });

  it('names a run whose note says nothing it could start from, no run before it having stopped', () => {
    noted('run-2', { journal: 'none' });

    expect(journalsOf().reading('org-1', 'tpl-1').refusal).toBe(
      'No resume carries on the last masking run of tpl-1 on org-1: run run-2 began writing at ' +
        '2026-12-13T10:00:00.000Z and stopped without saying where it got, keeping no journal, ' +
        'and a resume of where a run before it stopped would mask again what it masked. The ' +
        'resume masked nothing; Apply masks every record of its objects again.',
    );
    expect(checkpoints.writingMarks('org-1', 'tpl-1').marks).toMatchObject([{ runId: 'run-2' }]);
  });

  it('refuses for a note that does not read while its run noted, for the other programs of the machine, that it goes on', () => {
    config.set(noteKey('run-7'), { runId: 7 }, 'anonymizationCheckpoints');
    const others = [{ runId: 'run-7', startedAt: '2026-12-13T10:00:00.000Z', pid: ANOTHER_PID }];

    expect(journalsOf({ writtenByOthers: () => others }).reading('org-1', 'tpl-1').refusal).toBe(
      'No resume carries on the last masking run of tpl-1 on org-1 while it goes on: run run-7 ' +
        `began writing at 2026-12-13T10:00:00.000Z, in process ${ANOTHER_PID}, alive. Its end says where ` +
        'it stopped. The resume masked nothing.',
    );
    expect(config.has(noteKey('run-7'))).toBe(true);
  });

  it('leaves the place of a set of slices left open, whatever a run of whole objects left', () => {
    const set = {
      id: 'run-0',
      setId: 'set-1',
      orgId: 'org-1',
      templateId: 'tpl-1',
      fingerprint: FINGERPRINT,
      savedAt: '2026-12-01T10:00:00.000Z',
      objects: [contactProgress()],
    };
    checkpoints.save(set);
    noted('run-2', {
      run: { fingerprint: FINGERPRINT, objects: ['Contact'], snapshot: false },
    });

    expect(journalsOf({ setOpen: () => true }).reading('org-1', 'tpl-1').refusal).toMatch(
      /run run-2 began writing/,
    );
    expect(checkpoints.stopped('org-1', 'tpl-1')).toMatchObject({ setId: 'set-1' });
  });

  /** A run that masked two pages of 200, its note kept, and the lines of its journal. */
  function twoPages(): string[] {
    const progress = contactProgress();
    const journals = journalsOf();
    const journal = begin(journals, progress);
    journals.firstWrite(runOf('run-1'), journal).before();
    for (const [from, to] of [
      [1, 200],
      [201, 400],
    ]) {
      journal?.sent(progress, batchOf(from, to));
      progress.afterId = idOf(to);
      journal?.answered(progress, batchOf(from, to), []);
    }
    return readFileSync(journalFile(), 'utf8').split('\n');
  }

  it('starts from the last line that reads of a journal, and masks again what the lines after it said', () => {
    const lines = twoPages();
    lines[3] = lines[3].slice(0, 40);
    writeFileSync(journalFile(), lines.join('\n'));

    const read = journalsOf().reading('org-1', 'tpl-1');

    expect(read.refusal).toBeUndefined();
    expect(read.checkpoints.load('org-1', 'tpl-1', FINGERPRINT)).toMatchObject({
      id: 'run-1',
      rebuilt: true,
      objects: [{ objectApiName: 'Contact', done: false, afterId: idOf(200), refused: [] }],
    });
    expect(readdirSync(path.dirname(journalFile()))).toEqual([]);
    expect(checkpoints.writingMarks('org-1', 'tpl-1').marks).toEqual([]);
    expect(said.at(-1)).toMatch(/It is made again from what this machine holds of run run-1/);
  });

  /** The system refuses the journal, whole on the disk, until the function returned is called. */
  function shutJournal(by: 'mode' | 'place'): () => void {
    const file = journalFile();
    if (by === 'mode') {
      chmodSync(file, 0o000);
      return () => chmodSync(file, 0o600);
    }
    // On any system: something that opens as no file, in its place.
    renameSync(file, `${file}.aside`);
    mkdirSync(file);
    return () => {
      rmSync(file, { recursive: true });
      renameSync(`${file}.aside`, file);
    };
  }

  it.each(['mode', 'place'] as const)(
    'refuses while the system will not open the journal, leaves all the run left, and once it opens starts from where the run stopped (%s)',
    (by) => {
      // No mode shuts a file on Windows, nor to root.
      if (by === 'mode' && (process.platform === 'win32' || process.getuid?.() === 0)) return;
      const written = twoPages().join('\n');
      const open = shutJournal(by);
      const run = { fingerprint: FINGERPRINT, objects: ['Contact'], snapshot: false };
      noted('run-1', { run });

      const { refusal, left } = journalsOf().reading('org-1', 'tpl-1');

      expect(refusal).toContain(
        `No resume carries on the last masking run of tpl-1 on org-1 yet: its journal, ` +
          `${journalFile()}, could not be opened (`,
      );
      expect(refusal).toContain('and resume again');
      expect(left).toContain(journalFile());
      expect(existsSync(journalFile())).toBe(true);
      expect(checkpoints.markOf('org-1', 'tpl-1', 'run-1')).toMatchObject({ runId: 'run-1' });
      expect(checkpoints.stopped('org-1', 'tpl-1')).toBeUndefined();
      expect(checkpoints.lastSettled('org-1', 'tpl-1', lineKept().line)).toBeUndefined();

      open();
      expect(readFileSync(journalFile(), 'utf8')).toBe(written);
      const read = journalsOf().reading('org-1', 'tpl-1');
      expect(read).not.toHaveProperty('refusal');
      expect(read).not.toHaveProperty('left');
      const place = read.checkpoints.load('org-1', 'tpl-1', FINGERPRINT);
      expect(place).toMatchObject({ id: 'run-1', objects: [{ afterId: idOf(400) }] });
      expect(place).not.toHaveProperty('rebuilt');
    },
  );

  it('says a run goes on, by its note, while the system will not open the journal it writes', () => {
    twoPages();
    noted('run-1', {
      writer: { pid: ANOTHER_PID, hostStartedAt: SELF.startedAt },
      startedAt: new Date().toISOString(),
    });
    shutJournal('place');

    const { refusal, left } = journalsOf({ checks: { isAlive: () => true } }).reading(
      'org-1',
      'tpl-1',
    );

    expect(refusal).toMatch(
      new RegExp(`while it goes on: run run-1 began writing at \\S+, in process ${ANOTHER_PID}`),
    );
    expect(left).toBeUndefined();
  });

  it('starts from the first record of a journal of an earlier version, whose restores put records back without a word to it', () => {
    const lines = twoPages();
    const { restoresTold, ...head } = JSON.parse(lines[0]) as Record<string, unknown>;
    expect(restoresTold).toBe(true);
    writeFileSync(
      journalFile(),
      [JSON.stringify(head), ...lines.slice(1, 3), 'cut', ...lines.slice(4)].join('\n'),
    );

    const read = journalsOf().reading('org-1', 'tpl-1');

    expect(read.checkpoints.load('org-1', 'tpl-1', FINGERPRINT)?.objects).toEqual([
      { objectApiName: 'Contact', done: false, refused: [] },
    ]);
  });

  it('keeps in a dry run where the run stopped, and leaves its journal and its note on the disk', () => {
    const lines = twoPages();
    lines[3] = 'cut';
    writeFileSync(journalFile(), lines.join('\n'));

    const dry = journalsOf({ readOnly: () => true });

    expect(dry.reading('org-1', 'tpl-1').refusal).toBeUndefined();
    expect(dry.reading('org-1', 'tpl-1').refusal).toBeUndefined();
    expect(readFileSync(journalFile(), 'utf8')).toBe(lines.join('\n'));
  });

  it('refuses a journal that does not read while a process alive writes it', () => {
    const progress = contactProgress();
    const other = journalsOf({ self: { pid: ANOTHER_PID, startedAt: SELF.startedAt } });
    begin(other, progress)?.sent(progress, batchOf(1, 2));
    writeFileSync(journalFile(), `${readFileSync(journalFile(), 'utf8')}cut\n`);

    expect(journalsOf({ checks: { isAlive: () => true } }).reading('org-1', 'tpl-1').refusal).toBe(
      'No resume carries on the last masking run of tpl-1 on org-1 while it goes on: run run-1 ' +
        `is still written by process ${ANOTHER_PID}, alive. Its end says where it stopped, or its journal ` +
        'once that process is gone. The resume masked nothing.',
    );
    expect(existsSync(journalFile())).toBe(true);
  });

  it('refuses, naming the process, while a process alive writes the journal or noted that it writes', () => {
    const progress = contactProgress();
    const other = journalsOf({ self: { pid: ANOTHER_PID, startedAt: SELF.startedAt } });
    begin(other, progress)?.sent(progress, batchOf(1, 2));
    const reader = journalsOf({ checks: { isAlive: () => true }, apply: () => 'the line' });

    expect(reader.reading('org-1', 'tpl-1').refusal).toBe(
      'No resume carries on the last masking run of tpl-1 on org-1 while it goes on: run run-1 ' +
        `is still written by process ${ANOTHER_PID}, alive. Its end says where it stopped, or its journal ` +
        'once that process is gone. The resume masked nothing.',
    );

    rmSync(journalFile());
    noted('run-2', {
      writer: { pid: ANOTHER_PID, hostStartedAt: SELF.startedAt },
      startedAt: new Date().toISOString(),
    });
    expect(reader.reading('org-1', 'tpl-1').refusal).toMatch(
      new RegExp(
        '^No resume carries on the last masking run of tpl-1 on org-1 while it goes on: run run-2 ' +
          `began writing at \\S+, in process ${ANOTHER_PID}, alive\\. Its end says where it stopped\\. ` +
          'The resume masked nothing\\.$',
      ),
    );
  });

  it('refuses while a run of this handler writes the journal', () => {
    const journals = journalsOf();
    begin(journals, contactProgress());
    expect(journals.reading('org-1', 'tpl-1').refusal).toBe(
      'No resume carries on the last masking run of tpl-1 on org-1 while it goes on here: its ' +
        'end says where it stopped. The resume masked nothing.',
    );
  });

  it('refuses, naming the file and in the words of the line, a journal that does not read', () => {
    begin(journalsOf(), contactProgress());
    writeFileSync(journalFile(), 'not a journal\n');

    expect(
      journalsOf({ apply: () => 'the same line without --resume' }).reading('org-1', 'tpl-1')
        .refusal,
    ).toBe(
      `No resume carries on the last masking run of tpl-1 on org-1: its journal, ${journalFile()}, ` +
        'does not read (line 1 is not JSON), so where it stopped is not known. The resume ' +
        'masked nothing; the same line without --resume masks every record of its objects again.',
    );
  });

  it('refuses while where the run stopped could not be kept from its journal', () => {
    const progress = contactProgress();
    begin(journalsOf(), progress)?.sent(progress, batchOf(1, 2));
    const failing = Object.assign(new MaskingCheckpointStore(config), {
      save: () => {
        throw new Error('disk full');
      },
    });

    expect(journalsOf({ checkpoints: () => failing }).reading('org-1', 'tpl-1').refusal).toBe(
      'No resume carries on the last masking run of tpl-1 on org-1 yet: where run run-1 ' +
        'stopped, read from its journal, could not be kept (disk full). Its journal stays, and ' +
        'the next resume reads it again. The resume masked nothing.',
    );
  });

  it('refuses when the journal could not be adopted at all, rather than take it for none', () => {
    const progress = contactProgress();
    begin(journalsOf(), progress)?.sent(progress, batchOf(1, 2));
    const failing = Object.assign(new MaskingCheckpointStore(config), {
      markOf: () => {
        throw new Error('store unreadable');
      },
      writingMarks: () => {
        throw new Error('store unreadable');
      },
    });

    const read = journalsOf({ checkpoints: () => failing }).reading('org-1', 'tpl-1');

    expect(read.refusal).toBe(
      'No resume carries on the last masking run of tpl-1 on org-1: its journal was not read ' +
        '(store unreadable), so where it stopped is not known. The resume masked nothing; Apply ' +
        'masks every record of its objects again.',
    );
  });

  it('refuses when the note could not be read at all, on a host that keeps no journal', () => {
    const failing = Object.assign(new MaskingCheckpointStore(config), {
      markOf: () => {
        throw new Error('store unreadable');
      },
      writingMarks: () => {
        throw new Error('store unreadable');
      },
    });

    const read = journalsOf({ backups: () => undefined, checkpoints: () => failing }).reading(
      'org-1',
      'tpl-1',
    );

    expect(read.refusal).toBe(
      'No resume carries on the last masking run of tpl-1 on org-1: what this machine noted as ' +
        'a run of it began writing does not read (store unreadable), so where it stopped is not ' +
        'known. The resume masked nothing; Apply masks every record of its objects again.',
    );
  });

  it('refuses for a note that does not read, rather than take it for none', () => {
    config.set(noteKey('run-7'), { runId: 7 }, 'anonymizationCheckpoints');

    expect(journalsOf().reading('org-1', 'tpl-1').refusal).toBe(
      'No resume carries on the last masking run of tpl-1 on org-1: what this machine noted as ' +
        'a run of it began writing does not read, so where it stopped is not known. The resume ' +
        'masked nothing; Apply masks every record of its objects again.',
    );
  });

  it('gives up the last run that stopped: its checkpoint, its journal and the notes of the runs dead go', () => {
    const progress = contactProgress();
    begin(journalsOf(), progress)?.sent(progress, batchOf(1, 2));
    noted('run-1', { writer: { pid: ANOTHER_PID, hostStartedAt: SELF.startedAt } });
    const journals = journalsOf({ checks: { isAlive: () => false } });
    expect(journals.stopped('org-1', 'tpl-1')).toMatchObject({ stopped: { runId: 'run-1' } });

    expect(journals.giveUp('org-1', 'tpl-1')).toMatchObject({ stopped: { runId: 'run-1' } });
    expect(existsSync(journalFile())).toBe(false);
    expect(config.getKeysByPrefix('anonymization:checkpoint:')).toEqual([]);
    expect(config.getKeysByPrefix('anonymization:writing')).toEqual([]);
    expect(journals.reading('org-1', 'tpl-1').refusal).toBeUndefined();
    expect(journals.giveUp('org-1', 'tpl-1')).toEqual({});
  });

  it('gives up what was kept of a run and does not read, and leaves a run another process writes', () => {
    begin(journalsOf(), contactProgress());
    writeFileSync(journalFile(), 'not a journal\n');
    config.set(noteKey('run-7'), { runId: 7 }, 'anonymizationCheckpoints');
    const journals = journalsOf({ checks: { isAlive: () => true } });
    expect(journals.giveUp('org-1', 'tpl-1')).toEqual({ stopped: {} });
    expect(existsSync(journalFile())).toBe(false);
    expect(config.getKeysByPrefix('anonymization:writing')).toEqual([]);

    noted('run-8', {
      writer: { pid: ANOTHER_PID, hostStartedAt: SELF.startedAt },
      startedAt: new Date().toISOString(),
    });
    expect(journals.giveUp('org-1', 'tpl-1')).toEqual({ goesOn: 'run-8' });
    expect(config.getKeysByPrefix('anonymization:writing')).toHaveLength(1);
  });

  it('gives up a run whose place was made again from a damaged journal: nothing of it brings it back', () => {
    const lines = twoPages();
    lines[3] = lines[3].slice(0, 40);
    writeFileSync(journalFile(), lines.join('\n'));

    expect(journalsOf().giveUp('org-1', 'tpl-1')).toMatchObject({ stopped: { runId: 'run-1' } });

    expect(existsSync(journalFile())).toBe(false);
    expect(checkpoints.stopped('org-1', 'tpl-1')).toBeUndefined();
    expect(checkpoints.writingMarks('org-1', 'tpl-1').marks).toEqual([]);
    expect(journalsOf().stopped('org-1', 'tpl-1')).toEqual({});
  });

  it('says of a run whose journal is gone that it stopped after it was last known to run, never that it stopped as it began', () => {
    const startedAt = '2026-12-13T10:00:00.000Z';
    noted('run-1', { writer: { pid: ANOTHER_PID, hostStartedAt: SELF.startedAt } });
    const journals = journalsOf({ checks: { isAlive: () => false } });
    expect(journals.stopped('org-1', 'tpl-1')).toEqual({
      stopped: { runId: 'run-1', after: startedAt },
    });
  });

  it('says a place made again from the note of its run stopped after that note, not at it', () => {
    const run = { fingerprint: FINGERPRINT, objects: ['Contact'], snapshot: false };
    noted('run-1', { run, writer: { pid: ANOTHER_PID, hostStartedAt: SELF.startedAt } });
    const journals = journalsOf({ checks: { isAlive: () => false } });
    expect(journals.reading('org-1', 'tpl-1').refusal).toBeUndefined();
    expect(journals.stopped('org-1', 'tpl-1')).toEqual({
      stopped: { runId: 'run-1', after: '2026-12-13T10:00:00.000Z' },
    });
  });

  it('gives up the run whose journal the system will not open, named by its note, not the one that stopped before it', () => {
    // No mode shuts a file on Windows, nor to root.
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    checkpoints.save({
      id: 'run-0',
      orgId: 'org-1',
      templateId: 'tpl-1',
      fingerprint: FINGERPRINT,
      ...(asked ? { asked } : {}),
      savedAt: '2026-12-01T10:00:00.000Z',
      objects: [contactProgress({ afterId: idOf(40) })],
    });
    twoPages();
    shutJournal('mode');
    const journals = journalsOf();
    // Dated by its journal's last write, not by when its note says it began.
    const wroteAt = new Date('2099-01-01T10:20:00.000Z');
    utimesSync(journalFile(), wroteAt, wroteAt);
    expect(journals.stopped('org-1', 'tpl-1')).toEqual({
      stopped: { runId: 'run-1', at: wroteAt.toISOString() },
    });

    expect(journals.giveUp('org-1', 'tpl-1')).toMatchObject({ stopped: { runId: 'run-1' } });

    expect(existsSync(journalFile())).toBe(false);
    expect(journals.stopped('org-1', 'tpl-1')).toEqual({});
    expect(journals.reading('org-1', 'tpl-1')).not.toHaveProperty('left');
  });

  it('says what keeps a journal from going, and gives nothing up then', () => {
    twoPages();
    shutJournal('place');

    expect(() => journalsOf().giveUp('org-1', 'tpl-1')).toThrow(
      `Nothing was given up: the journal of the run, ${journalFile()}, could not be deleted (`,
    );
    expect(checkpoints.markOf('org-1', 'tpl-1', 'run-1')).toMatchObject({ runId: 'run-1' });

    // Of a run already refused for good, it is said in the log, and stops nothing.
    journalsOf().forget('org-1', 'tpl-1', 'run-1');
    expect(said.at(-1)).toContain('Nothing was given up');
  });

  it('gives up no run that another process still writes, its note not reading', () => {
    config.set(noteKey('run-7'), { runId: 7 }, 'anonymizationCheckpoints');
    const others = [{ runId: 'run-7', startedAt: '2026-12-13T10:00:00.000Z', pid: ANOTHER_PID }];
    const journals = journalsOf({ writtenByOthers: () => others });

    expect(journals.giveUp('org-1', 'tpl-1')).toEqual({ goesOn: 'run-7' });

    expect(config.has(noteKey('run-7'))).toBe(true);
  });

  it('starts from where a journal given up on an error stopped, short of where its run went on to', () => {
    const progress = contactProgress();
    const journals = journalsOf();
    const journal = begin(journals, progress);
    journals.firstWrite(runOf('run-1'), journal).before();
    journal?.sent(progress, batchOf(1, 2));
    journal?.answered(contactProgress({ afterId: idOf(2) }), batchOf(1, 2), []);
    const kept = readFileSync(journalFile(), 'utf8');
    // The next line cannot be written: the journal is given up, and the
    // system will not remove what is in its place.
    rmSync(journalFile());
    mkdirSync(journalFile());
    journal?.sent(progress, batchOf(3, 4));
    expect(journal?.broken).toBe(true);
    expect(checkpoints.markOf('org-1', 'tpl-1', 'run-1')).toMatchObject({ journal: 'none' });
    rmSync(journalFile(), { recursive: true });
    writeFileSync(journalFile(), kept);

    const read = journalsOf().reading('org-1', 'tpl-1');

    expect(read.refusal).toBeUndefined();
    expect(read.checkpoints.load('org-1', 'tpl-1', FINGERPRINT)).toMatchObject({
      id: 'run-1',
      rebuilt: true,
      objects: [{ objectApiName: 'Contact', done: false, afterId: idOf(2) }],
    });
    expect(existsSync(journalFile())).toBe(false);
  });

  /** Run `runId` of this test's template on its org, as the handler ends it: saved through its own store. */
  function settles(journals: MaskingJournals, runId: string, whole = false): void {
    const of = asked && { line: asked.line, fingerprint: FINGERPRINT };
    journals.settling(runId, whole, of).save({
      id: runId,
      orgId: 'org-1',
      templateId: 'tpl-1',
      fingerprint: FINGERPRINT,
      ...(asked ? { asked } : {}),
      savedAt: new Date().toISOString(),
      objects: [contactProgress({ done: true, refused: [idOf(9)] })],
    });
  }

  it('removes, never taking it for where the org stands, the journal its own run left as it said where it got', () => {
    const progress = contactProgress();
    const journals = journalsOf();
    begin(journals, progress)?.sent(progress, batchOf(1, 2));
    // The run ends and says where it got; its journal could not be removed.
    const kept = readFileSync(journalFile(), 'utf8');
    settles(journals, 'run-1');
    writeFileSync(journalFile(), kept);

    const read = journalsOf().reading('org-1', 'tpl-1');

    expect(read.refusal).toBeUndefined();
    expect(read.checkpoints.load('org-1', 'tpl-1', FINGERPRINT)?.objects[0]).toMatchObject({
      done: true,
      refused: [idOf(9)],
    });
    expect(readdirSync(path.dirname(journalFile()))).toEqual([]);
    expect(said.at(-1)).toBe(
      `[WARN] dataops:anonymize: ${journalFile()}, the journal of masking run run-1, is of a ` +
        'run that said where it got as it ended: it is not taken for where the org stands, and ' +
        'is deleted.',
    );
  });

  it('removes the journal of a run that died writing, once a whole run took its place', () => {
    const progress = contactProgress();
    const other = journalsOf({ self: { pid: ANOTHER_PID, startedAt: SELF.startedAt } });
    const journal = begin(other, progress);
    other.firstWrite(runOf('run-1'), journal).before();
    journal?.sent(progress, batchOf(1, 2));
    // Its process is gone; a whole run, on a host that keeps no journal, ends.
    const gone = journalsOf({ backups: () => undefined, checks: { isAlive: () => false } });
    settles(gone, 'run-2', true);

    const read = journalsOf({ checks: { isAlive: () => false } }).reading('org-1', 'tpl-1');

    expect(checkpoints.lastSettled('org-1', 'tpl-1', lineKept().line)).toEqual({
      runId: 'run-2',
      superseded: ['run-1'],
    });
    expect(read.refusal).toBeUndefined();
    expect(read.checkpoints.load('org-1', 'tpl-1', FINGERPRINT)?.id).toBe('run-2');
    expect(readdirSync(path.dirname(journalFile()))).toEqual([]);
  });

  it('starts from the journal of a run that was writing while another said where it got, whatever the clock said', () => {
    const progress = contactProgress();
    // Run 1 writes its journal in a process alive.
    let alive = true;
    const other = journalsOf({ self: { pid: ANOTHER_PID, startedAt: SELF.startedAt } });
    const journal = begin(other, progress);
    other.firstWrite(runOf('run-1'), journal).before();
    journal?.sent(progress, batchOf(1, 2));
    journal?.answered(contactProgress({ afterId: idOf(2) }), batchOf(1, 2), []);
    // Run 2, a whole run, begins, writes, and says where it got meanwhile.
    const here = journalsOf({ checks: { isAlive: () => alive } });
    expect(begin(here, contactProgress())).toBeUndefined();
    here.firstWrite(runOf('run-2'), undefined).before();
    settles(here, 'run-2', true);
    // Run 1 goes on, then its process is killed.
    journal?.sent(progress, batchOf(3, 4));
    alive = false;
    // Nor did run 2 take back the note of run 1, alive as it ended.
    expect(checkpoints.markOf('org-1', 'tpl-1', 'run-1')).toMatchObject({ runId: 'run-1' });

    const read = journalsOf({ checks: { isAlive: () => alive } }).reading('org-1', 'tpl-1');

    expect(read.refusal).toBeUndefined();
    expect(read.checkpoints.load('org-1', 'tpl-1', FINGERPRINT)).toMatchObject({
      id: 'run-1',
      rebuilt: true,
      objects: [{ objectApiName: 'Contact', done: false, afterId: idOf(4) }],
    });
    expect(checkpoints.lastSettled('org-1', 'tpl-1', lineKept().line)).toEqual({
      runId: 'run-1',
      superseded: ['run-2'],
    });
    expect(existsSync(journalFile())).toBe(false);
  });

  it('keeps the note of a run of the same handler that still writes, as a whole run ends', () => {
    const journals = journalsOf();
    journals.firstWrite(runOf('run-1'), undefined).before();

    settles(journals, 'run-2', true);

    expect(checkpoints.markOf('org-1', 'tpl-1', 'run-1')).toMatchObject({ runId: 'run-1' });
    expect(journals.reading('org-1', 'tpl-1').refusal).toBe(
      'No resume carries on the last masking run of tpl-1 on org-1 while it goes on here: its ' +
        'end says where it stopped. The resume masked nothing.',
    );
  });

  it('adopts a journal begun after the last run said where it got, the clock set back meanwhile', () => {
    const journals = journalsOf();
    settles(journals, 'run-0');
    const progress = contactProgress();
    begin(journals, progress)?.sent(progress, batchOf(1, 2));
    // The journal says it began a day before run 0 spoke.
    const lines = readFileSync(journalFile(), 'utf8').split('\n');
    const head = JSON.parse(lines[0]) as Record<string, unknown>;
    expect(head.since).toBe('run-0');
    head.startedAt = '2000-01-01T00:00:00.000Z';
    writeFileSync(journalFile(), [JSON.stringify(head), ...lines.slice(1)].join('\n'));

    const read = journalsOf().reading('org-1', 'tpl-1');

    expect(read.refusal).toBeUndefined();
    expect(read.checkpoints.load('org-1', 'tpl-1', FINGERPRINT)?.id).toBe('run-1');
  });

  it('starts from the first record of the journal’s run when the last run that said where it got does not read, and no note says its restores', () => {
    const progress = contactProgress();
    begin(journalsOf(), progress)?.sent(progress, batchOf(1, 2));
    config.set(
      `anonymization:settled:org-1:tpl-1${lineKept().end}`,
      { runId: 7 },
      'anonymizationCheckpoints',
    );

    const read = journalsOf().reading('org-1', 'tpl-1');

    expect(read.refusal).toBeUndefined();
    expect(read.checkpoints.load('org-1', 'tpl-1', FINGERPRINT)?.objects).toEqual([
      { objectApiName: 'Contact', done: false, refused: [] },
    ]);
    expect(checkpoints.lastSettled('org-1', 'tpl-1', lineKept().line)).toEqual({
      runId: 'run-1',
      superseded: [],
    });
    expect(existsSync(journalFile())).toBe(false);
  });

  it('starts from where the journal stopped of a run whose note does not read', () => {
    const progress = contactProgress();
    const journals = journalsOf();
    const journal = begin(journals, progress);
    journals.firstWrite(runOf('run-1'), journal).before();
    journal?.sent(progress, batchOf(1, 2));
    // The note under its key, as another version could have written it.
    const key = noteKey('run-1');
    config.set(key, { run: 'run-1', journal: 'none', v: 2 }, 'anonymizationCheckpoints');

    const read = journalsOf().reading('org-1', 'tpl-1');

    expect(read.refusal).toBeUndefined();
    expect(read.checkpoints.load('org-1', 'tpl-1', FINGERPRINT)).toMatchObject({
      id: 'run-1',
      rebuilt: true,
      objects: [{ objectApiName: 'Contact', afterId: idOf(2), unconfirmed: [{}, {}] }],
    });
    expect(existsSync(journalFile())).toBe(false);
    expect(config.has(key)).toBe(false);
  });

  it('takes, for a run of every record, the place of the runs already dead as it writes first, and of none alive', () => {
    noted('run-0', { journal: 'none' });
    noted('run-9', {
      writer: { pid: ANOTHER_PID, hostStartedAt: SELF.startedAt },
      startedAt: new Date().toISOString(),
    });
    const journals = journalsOf({ checks: { isAlive: (pid) => pid === ANOTHER_PID } });
    const progress = contactProgress();
    const journal = begin(journals, progress);
    journals.firstWrite(runOf('run-1'), journal).before();
    expect(checkpoints.markOf('org-1', 'tpl-1', 'run-1')).toMatchObject({ replaces: ['run-0'] });
    journal?.sent(progress, batchOf(1, 2));

    // Killed: its journal is adopted, and takes the place of the run already dead.
    const read = journalsOf({ checks: { isAlive: (pid) => pid === ANOTHER_PID } }).reading(
      'org-1',
      'tpl-1',
    );

    expect(read.checkpoints.load('org-1', 'tpl-1', FINGERPRINT)?.id).toBe('run-1');
    expect(checkpoints.writingMarks('org-1', 'tpl-1').marks.map((m) => m.runId)).toEqual(['run-9']);
  });

  it('takes the place of the runs already dead once a run of every record said where it got, read to its end or not', () => {
    noted('run-0', { journal: 'none' });
    const journals = journalsOf();
    journals.firstWrite(runOf('run-1'), undefined).before();

    settles(journals, 'run-1');

    expect(checkpoints.writingMarks('org-1', 'tpl-1').marks).toEqual([]);
    expect(checkpoints.lastSettled('org-1', 'tpl-1', lineKept().line)).toEqual({
      runId: 'run-1',
      superseded: ['run-0'],
    });
  });

  it('takes the place of no run for a resume, nor for a run whose journal says it sent no call', () => {
    noted('run-0', { journal: 'none' });
    const journals = journalsOf();
    journals.firstWrite(runOf('run-2', { carriesOn: 'run-1' }), undefined).before();
    expect(checkpoints.markOf('org-1', 'tpl-1', 'run-2')).not.toHaveProperty('replaces');

    const journal = begin(journals, contactProgress());
    journals.firstWrite(runOf('run-1'), journal).before();
    journalsOf().reading('org-1', 'tpl-1');

    expect(checkpoints.markOf('org-1', 'tpl-1', 'run-0')).toMatchObject({ runId: 'run-0' });
  });

  it('says of a run that stopped without a word that no journal of it says where, when it kept one', () => {
    noted('run-1', { journal: 'kept' });
    expect(journalsOf().reading('org-1', 'tpl-1').refusal).toBe(
      'No resume carries on the last masking run of tpl-1 on org-1: run run-1 began writing at ' +
        '2026-12-13T10:00:00.000Z and stopped without saying where it got, and no journal of it ' +
        'says where, and a resume of where a run before it stopped would mask again what it ' +
        'masked. The resume masked nothing; Apply masks every record of its objects again.',
    );
  });

  it('notes once, before the first write, whether the run keeps a journal', () => {
    const journals = journalsOf();
    const without = journals.firstWrite(runOf('run-1', { carriesOn: 'run-0' }), undefined);
    expect(checkpoints.writingMarks('org-1', 'tpl-1').marks).toEqual([]);

    without.before();
    const first = checkpoints.markOf('org-1', 'tpl-1', 'run-1');
    without.before();

    expect(first).toMatchObject({
      runId: 'run-1',
      carriesOn: 'run-0',
      writer: { pid: SELF.pid, hostStartedAt: SELF.startedAt },
      journal: 'none',
    });
    expect(checkpoints.markOf('org-1', 'tpl-1', 'run-1')).toEqual(first);
  });

  it('dates the note as the run goes on writing, so past a day it is held for alive, and for dead a day after its last write', () => {
    const hour = 60 * 60_000;
    const began = Date.parse(SELF.startedAt);
    const run = { runId: 'run-1', orgId: 'org-1', templateId: 'tpl-1' };
    vi.useFakeTimers({ now: began, toFake: ['Date'] });
    try {
      const writing = journalsOf({
        self: { pid: ANOTHER_PID, startedAt: SELF.startedAt },
      }).firstWrite(run, undefined);
      writing.before();
      const first = checkpoints.markOf('org-1', 'tpl-1', 'run-1');
      vi.setSystemTime(began + 10 * 60_000);
      writing.before();
      // Not at each write: one of every two hundred records would rewrite the store.
      expect(checkpoints.markOf('org-1', 'tpl-1', 'run-1')).toEqual(first);
      vi.setSystemTime(began + 23 * hour);
      writing.before();

      vi.setSystemTime(began + 30 * hour);
      const reader = journalsOf({ checks: { isAlive: () => true, bootedAt: () => began } });
      expect(reader.reading('org-1', 'tpl-1').refusal).toContain(
        `in process ${ANOTHER_PID}, alive`,
      );
      // Nor does a run of every record take its place while it writes.
      reader.firstWrite({ ...run, runId: 'run-2' }, undefined).before();
      expect(checkpoints.markOf('org-1', 'tpl-1', 'run-2')).not.toHaveProperty('replaces');

      vi.setSystemTime(began + 48 * hour);
      reader.firstWrite({ ...run, runId: 'run-3' }, undefined).before();
      expect(checkpoints.markOf('org-1', 'tpl-1', 'run-3')).toMatchObject({ replaces: ['run-1'] });
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes on writing when the note cannot be dated again, the first one kept', () => {
    const began = Date.parse(SELF.startedAt);
    vi.useFakeTimers({ now: began, toFake: ['Date'] });
    try {
      let full = false;
      const filling = Object.assign(new MaskingCheckpointStore(config), {
        markWriting: (mark: MaskingWritingMark) => {
          if (full) throw new Error('disk full');
          checkpoints.markWriting(mark);
        },
      });
      const write = journalsOf({ checkpoints: () => filling }).firstWrite(
        runOf('run-1'),
        undefined,
      );
      write.before();
      full = true;
      vi.setSystemTime(began + 2 * 60 * 60_000);

      expect(() => write.before()).not.toThrow();
      expect(checkpoints.markOf('org-1', 'tpl-1', 'run-1')).toMatchObject({ runId: 'run-1' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops the first write when the note cannot be kept, saying nothing was masked', () => {
    const failing = Object.assign(new MaskingCheckpointStore(config), {
      markWriting: () => {
        throw new Error('disk full');
      },
    });
    const write = journalsOf({ checkpoints: () => failing }).firstWrite(runOf('run-1'), undefined);

    expect(() => write.before()).toThrow(
      'Masking run run-1 wrote nothing: that it writes org-1 could not be noted before its ' +
        'first write (disk full), and without it a resume could carry on a run before it over ' +
        'what this one masks. Nothing was masked.',
    );
  });
});
