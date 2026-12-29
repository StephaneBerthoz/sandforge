/**
 * The removal of a Sync run that went on writing after the last record it
 * created: an update of another object whose roll-up, or flow, has the target
 * date anew what it created is the run's doing, told by its file and by its
 * `--json` summary alike. What was changed by hand while it was not writing
 * is not.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as path from 'node:path';
import { syncWriterCalls } from '../src/modules/sync/BulkDataWriter.js';
import {
  SyncRunCreations,
  readRunFile,
  type SyncRunKept,
} from '../src/modules/sync/SyncRunCreations.js';
import { removeSyncRun } from '../src/modules/sync/SyncRunRemoval.js';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import { parseArgs } from './sandforge-sync.js';
import { bothRecorders, memoryCreations } from './syncRecorders.js';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const COLLEAGUE = fakeId('005', 77);
const ACCOUNTS = [1, 2, 3].map((n) => fakeId('001', n));
const STARTED = Date.parse('2026-03-02T09:00:00.000Z');
const at = (second: number): string => new Date(STARTED + second * 1000).toISOString();

/** Accounts created, then their contacts updated for ten minutes, three minutes later. */
async function wrote(
  accounts: readonly string[] = ACCOUNTS,
): Promise<{ file: SyncRunKept; summary: SyncRunKept; text: string }> {
  const files = new Map<string, string>();
  const store = new SyncRunCreations({
    storagePath: path.join(path.sep, 'storage'),
    readFile: async (name) => files.get(name) ?? '',
    writeFile: async (name, content) => void files.set(name, content),
    appendFile: async (name, content) => void files.set(name, (files.get(name) ?? '') + content),
    rename: async () => undefined,
    mkdir: async () => undefined,
    rm: async () => undefined,
    listFiles: async () => [],
  });
  const inMemory = memoryCreations('run-1');
  const inFile = store.recorder({
    runId: 'run-1',
    configId: 'cfg-1',
    configName: '',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
  });
  const recorder = bothRecorders(inMemory, inFile);
  const calls = syncWriterCalls(recorder);
  vi.setSystemTime(STARTED + 1_000);
  void calls.sending('Account', 'insert', accounts.length);
  vi.setSystemTime(STARTED + 5_000);
  calls.answered(
    'Account',
    'insert',
    accounts.map((id) => ({ success: true, id, created: true, errors: [] })),
  );
  recorder.noteUnanswered?.('Account', accounts);
  vi.setSystemTime(STARTED + 180_000);
  void calls.sending('Contact', 'update', 2);
  vi.setSystemTime(STARTED + 780_000);
  const updated = { success: true, errors: [] };
  calls.answered('Contact', 'update', [updated, updated]);
  await inFile.end({ status: 'success' });

  const text = [...files.values()][0];
  const file = readRunFile(text);
  if (!file) throw new Error('the run left no file');
  const { runId, configId, configName, sourceOrgId, targetOrgId } = file;
  return {
    file,
    text,
    // As `runOfSummary` reads the summary it prints.
    summary: {
      runId,
      configId,
      configName,
      sourceOrgId,
      targetOrgId,
      startedAt: file.startedAt,
      end: { at: at(781), status: 'success' },
      created: inMemory.created(),
      lastWrittenAt: inMemory.lastWrittenAt(),
      firstWrittenAt: inMemory.firstWrittenAt(),
      lastWriteAt: inMemory.lastWriteAt(),
      pauses: inMemory.pauses(),
    },
  };
}

/** The target as the run left it. */
function target(accounts: readonly string[] = ACCOUNTS): MemoryRemovalOrg {
  const org = new MemoryRemovalOrg({}, { now: () => Date.now() });
  const by = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
  for (const Id of accounts) org.add('Account', { Id, ...by }, at(5));
  org.add('User', { Id: COLLEAGUE, UserType: 'Standard', Name: 'Colleague' });
  return org;
}

const remove = async (run: SyncRunKept, org: MemoryRemovalOrg) => {
  const { result } = await removeSyncRun({
    run,
    org,
    includeChanged: false,
    runUserId: MEMORY_ORG_USER,
    store: { updateRemoval: async () => undefined },
  });
  return result.objects;
};

describe('the removal of a run that wrote on after it created its last record', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: STARTED });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['file', 'summary'] as const)(
    'takes what the target dated anew as it updated another object, by its %s',
    async (from) => {
      const run = (await wrote())[from];
      const org = target();
      // The roll-up of the contacts updated, during the long call.
      org.touch('Account', ACCOUNTS[0], at(400));
      org.touch('Account', ACCOUNTS[1], at(779));
      vi.setSystemTime(STARTED + 3_600_000);

      expect(await remove(run, org)).toEqual([
        expect.objectContaining({ objectApiName: 'Account', deleted: 3, keptChanged: 0 }),
      ]);
    },
  );

  it.each(['file', 'summary'] as const)(
    'keeps what was changed by hand while it wrote nothing, by its %s',
    async (from) => {
      const run = (await wrote())[from];
      const org = target();
      org.touch('Account', ACCOUNTS[0], at(90));
      vi.setSystemTime(STARTED + 3_600_000);

      expect(run.pauses).toEqual([{ from: at(5), to: at(180) }]);
      expect(await remove(run, org)).toEqual([
        expect.objectContaining({ objectApiName: 'Account', deleted: 2, keptChanged: 1 }),
      ]);
    },
  );

  it.each([
    ['file', 'as it updated the other object', 200],
    ['summary', 'as it updated the other object', 200],
    ['file', 'before it did', 30],
    ['summary', 'before it did', 30],
  ] as const)(
    'keeps every account a colleague went through, by its %s, %s',
    async (from, _, first) => {
      const accounts = Array.from({ length: 30 }, (_id, n) => fakeId('001', n + 1));
      const run = (await wrote(accounts))[from];
      const org = target(accounts);
      accounts.forEach((id, n) => {
        vi.setSystemTime(STARTED + (first + 4 * n) * 1_000);
        org.edit('Account', id, { Rating: 'Hot' }, COLLEAGUE);
      });
      vi.setSystemTime(STARTED + 3_600_000);

      expect(await remove(run, org)).toEqual([
        expect.objectContaining({ objectApiName: 'Account', deleted: 0, keptChanged: 30 }),
      ]);
    },
  );

  it('keeps, by a summary that does not say when it paused, what is dated after its last creation', async () => {
    const { summary } = await wrote();
    const org = target();
    org.touch('Account', ACCOUNTS[0], at(779));
    vi.setSystemTime(STARTED + 3_600_000);

    const before = { ...summary };
    delete before.pauses;
    expect(await remove(before, org)).toEqual([
      expect.objectContaining({ objectApiName: 'Account', deleted: 2, keptChanged: 1 }),
    ]);
  });

  it('takes a file whose lines do not say an update answered for one paused during it', async () => {
    const { text } = await wrote();
    const run = readRunFile(text.replace(',"answered":true', ''));

    expect(run?.pauses).toEqual([
      { from: at(5), to: at(180) },
      { from: at(180), to: at(780) },
    ]);
  });

  it('says in --help that a change by hand of the user it wrote as is deleted with the rest', () => {
    const out: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exited');
    });

    expect(() => parseArgs(['node', 'sandforge-sync.ts', '--help'])).toThrow('exited');
    vi.restoreAllMocks();

    expect(out.join('').replace(/\s+/g, ' ')).toContain(
      'A record changed by hand as the run was writing, signed in as the user it writes as, ' +
        'cannot be told from what the run wrote: it is deleted, or gets its values back, with ' +
        'the rest, and nothing counts it.',
    );
  });
});
