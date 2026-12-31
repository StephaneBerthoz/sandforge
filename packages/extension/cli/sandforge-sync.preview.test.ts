import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { SyncConfig, SyncExecutionResult } from '@sandforge/shared';
import type { SyncOrchestratorDeps } from '../src/modules/sync/SyncOrchestrator.js';
import { MEMORY_ORG_USER } from '../src/test/memoryRemovalOrg.js';
import { MemoryRestoreOrg } from '../src/test/memoryRestoreOrg.js';
import { SYNC_RUNS_DIR } from '../src/modules/sync/SyncRunCreations.js';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));
/** What the target runs as a removal writes, as it reads it: nothing. */
const automationRead = vi.fn(async (..._args: unknown[]) => ({
  objectsRead: [],
  objects: [],
  unread: [],
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({ read: automationRead })),
}));

/** What each run handed the engine, and what the engine does with it. */
const engine = vi.hoisted(() => ({
  run: undefined as
    | undefined
    | ((deps: SyncOrchestratorDeps, config: SyncConfig) => Promise<SyncExecutionResult>),
}));
vi.mock('../src/modules/sync/SyncOrchestrator.js', () => ({
  SyncOrchestrator: vi.fn(function (this: unknown, deps: SyncOrchestratorDeps) {
    return {
      execute: (config: SyncConfig) => {
        if (!engine.run) throw new Error('no engine run set');
        return engine.run(deps, config);
      },
    };
  }),
}));

import { makeConn } from './sfSession.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { PREVIEW_GIVEN_BACK_UNREAD } from './removal/previewRemoval.js';
import { previewUnreadOf } from '../src/modules/forge/removalWrites.js';
import { main, parseRemoveArgs } from './sandforge-sync.js';

/*
 * `sandforge sync --remove … --preview`: what a removal of a Sync run would
 * give back, bring back and delete, said with nothing written. Sync's was the
 * one removal of the four with no preview, and the one that writes the most.
 */

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = '00D000000000002AAA';
/** The account the run wrote over: in the target before it, found by its key. */
const HELD = fakeId('001', 7);
/** The account the run created: none held its key. */
const MADE = fakeId('001', 8);
/** Contacts of the target a run deletes, as the source had. */
const CONTACTS = [fakeId('003', 1), fakeId('003', 2)];

/** Of one object, what a removal leaves for the next one, and what its preview says of it. */
type Waiting = { objectApiName: string; underway?: number; retryAt?: string };

const argv = (...args: string[]): string[] => ['node', 'sandforge-sync.ts', ...args];
const journal = (): string => process.env['SANDFORGE_JOURNAL_DIR'] ?? '';
const runsDir = (): string => join(journal(), SYNC_RUNS_DIR);
const backupsDir = (): string => join(journal(), 'backups');

describe('sandforge-sync --remove --preview', () => {
  let stdout: string;
  let stderr: string;
  let target: MemoryRestoreOrg;
  /** What the target says it is: a Developer Edition unless a test makes it production. */
  let edition: string;

  beforeEach(() => {
    rmSync(runsDir(), { recursive: true, force: true });
    rmSync(backupsDir(), { recursive: true, force: true });
    target = new MemoryRestoreOrg();
    vi.mocked(removalOrg).mockReturnValue(target);
    edition = 'Developer Edition';
    automationRead.mockClear();
    vi.mocked(makeConn).mockReturnValue({
      query: vi.fn(async (soql: string) => {
        if (soql.startsWith('SELECT Id, IsSandbox')) {
          return { records: [{ Id: ORG_ID, IsSandbox: false }], totalSize: 1, done: true };
        }
        if (soql.startsWith('SELECT OrganizationType')) {
          return { records: [{ OrganizationType: edition }], totalSize: 1, done: true };
        }
        if (
          soql.startsWith(
            'SELECT Id, Ext__c, Name, LastModifiedDate, LastModifiedById FROM Account WHERE Ext__c IN',
          )
        ) {
          return {
            records: soql.includes("'K-1'") ? [{ Id: HELD, Ext__c: 'K-1', Name: 'Before' }] : [],
            totalSize: 1,
            done: true,
          };
        }
        return { records: [{ Id: ORG_ID }], totalSize: 1, done: true };
      }),
      queryMore: vi.fn(),
      sobject: vi.fn(() => ({
        describe: async () => ({
          name: 'Account',
          fields: [
            { name: 'Name', type: 'string', createable: true, queryable: true },
            { name: 'Ext__c', type: 'string', createable: true, queryable: true },
          ],
        }),
        // K-1 is the record the target held, written over; K-2 is created.
        upsert: async (batch: Array<Record<string, unknown>>) =>
          batch.map((row) =>
            row.Ext__c === 'K-1'
              ? { id: HELD, success: true, created: false }
              : { id: MADE, success: true, created: true },
          ),
      })),
      soap: { undelete: (ids: string[]) => target.undelete(ids) },
    } as unknown as Connection);
    stdout = '';
    stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
    engine.run = undefined;
  });

  /**
   * A run that wrote over one account and created another, or none when
   * `made` says so, the target as it left it.
   */
  async function runThatWroteOver(made = true): Promise<string> {
    engine.run = async (deps, config) => {
      const result = await deps.dataSync.sync(config.objects[0], [
        { Id: fakeId('001', 90), Ext__c: 'K-1', Name: 'After' },
        ...(made ? [{ Id: fakeId('001', 91), Ext__c: 'K-2', Name: 'Made' }] : []),
      ]);
      return {
        configId: config.id,
        operationId: 'op-1',
        status: 'success',
        objectResults: [result],
        totalProcessed: made ? 2 : 1,
        totalSuccess: made ? 2 : 1,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 10,
        timestamp: new Date().toISOString(),
      };
    };
    await main(argv('--source', 'SRC', '--target', 'TGT', '--object', 'Account:Ext__c', '--json'));
    const [name] = readdirSync(runsDir()).filter((file) => file.endsWith('.ndjson'));
    // As the run left the target, written a minute ago.
    const at = new Date(Date.now() - 60_000).toISOString();
    target.add('Account', { Id: HELD, Name: 'After', Ext__c: 'K-1' }, at);
    if (made) target.add('Account', { Id: MADE, Name: 'Made', Ext__c: 'K-2' }, at);
    stdout = '';
    stderr = '';
    return name.replace(/\.ndjson$/, '');
  }

  it('speaks of no delete, in the preview, its heading and the removal, of a run that only wrote over records', async () => {
    const runId = await runThatWroteOver();
    // The same run, had its source held the first account alone.
    const file = join(runsDir(), `${runId}.ndjson`);
    const kept = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => !line.includes(MADE) && !line.includes(MADE.slice(0, 15)));
    writeFileSync(file, kept.join('\n'));

    await main(argv('--remove', runId, '--target', 'TGT', '--preview'));

    expect(stdout).toContain('Account: 1 of 1 to give back their values from before the run');
    expect(stdout).toContain(
      'what TGT runs as the removal gives back the values from before the run\n',
    );
    expect(stdout).toContain("what the target's automation does as values are given back");
    expect(stdout).not.toMatch(/as the records are deleted|deletes the records|refuses to delete/);

    stdout = '';
    await main(argv('--remove', runId, '--target', 'TGT'));

    expect(stdout).toContain('as the removal gives back the values from before the run\n');
    expect(stdout).not.toContain('deletes the records');
    expect(target.all('Account')).toContainEqual(expect.objectContaining({ Id: MADE }));
  });

  it('says what the removal would give back and delete, writes nothing, and the removal then does as said', async () => {
    const runId = await runThatWroteOver();

    await main(argv('--remove', runId, '--target', 'TGT', '--preview', '--json'));

    const answer = JSON.parse(stdout) as {
      tool: string;
      action: string;
      preview: {
        planned: number;
        objects: Array<{ objectApiName: string; toDelete: number }>;
        giveBack: { objects: Array<{ objectApiName: string; upTo: number }>; notKept: number };
      };
      refusals: string[];
      notes: string[];
    };
    expect(answer).toMatchObject({ tool: 'sandforge-sync', action: 'remove-preview' });
    expect(answer.preview.planned).toBe(1);
    expect(answer.preview.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Account', toDelete: 1 }),
    ]);
    expect(answer.preview.giveBack).toMatchObject({
      objects: [{ objectApiName: 'Account', upTo: 1 }],
      notKept: 0,
    });
    expect(answer.refusals).toEqual([]);
    // What it does not read is said: its counts to give back are the most.
    expect(answer.notes).toEqual([
      expect.stringContaining(`a masking left stopped is looked for in ${backupsDir()} alone: `),
      PREVIEW_GIVEN_BACK_UNREAD,
      previewUnreadOf({ bringsBack: false, givesBack: true, deletes: true }),
    ]);
    expect(stderr).toContain(
      'as the removal gives back the values from before the run and deletes records\n',
    );
    // Nothing was written: the target as the run left it, no mark beside the run's file.
    expect(target.all('Account')).toEqual([
      expect.objectContaining({ Id: HELD, Name: 'After' }),
      expect.objectContaining({ Id: MADE, Name: 'Made' }),
    ]);
    expect(target.updates).toEqual([]);
    expect(existsSync(join(runsDir(), `${runId}.removal.json`))).toBe(false);
    // What fires as it writes is read as the removal reads it: undeletes too.
    expect(automationRead).toHaveBeenLastCalledWith('TGT', ['Account'], { undeletes: true });

    stdout = '';
    await main(argv('--remove', runId, '--target', 'TGT', '--json'));

    const removed = JSON.parse(stdout) as {
      result: {
        planned: number;
        objects: Array<{ objectApiName: string; deleted: number }>;
        restored: Array<{ objectApiName: string; restored: number }>;
      };
    };
    // What the preview said, the removal did.
    expect(removed.result.planned).toBe(answer.preview.planned);
    expect(removed.result.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Account', deleted: 1 }),
    ]);
    expect(removed.result.restored).toEqual([
      expect.objectContaining({ objectApiName: 'Account', restored: 1 }),
    ]);
    expect(target.all('Account')).toEqual([expect.objectContaining({ Id: HELD, Name: 'Before' })]);
  });

  it('names the later run that wrote its records again, before it deletes and in its preview', async () => {
    const first = await runThatWroteOver();
    await runThatWroteOver();
    const second = readdirSync(runsDir())
      .filter((file) => file.endsWith('.ndjson'))
      .map((file) => file.replace(/\.ndjson$/, ''))
      .find((id) => id !== first);
    expect(second).toBeDefined();
    const named = `2 record(s) of the run were written again by a later run, `;

    await main(argv('--remove', first, '--target', 'TGT', '--preview', '--json'));

    const { notes } = JSON.parse(stdout) as { notes: string[] };
    expect(notes).toContainEqual(expect.stringContaining(named));
    expect(notes).toContainEqual(expect.stringContaining(`(${second}, started `));
    expect(notes).toContainEqual(expect.stringContaining('with --include-changed'));

    stdout = '';
    await main(argv('--remove', first, '--target', 'TGT')).catch(() => undefined);

    expect(stdout).toContain(named);
    expect(stdout.indexOf(named)).toBeLessThan(stdout.indexOf('done in'));

    // The later run has none after it.
    stdout = '';
    await main(argv('--remove', second ?? '', '--target', 'TGT', '--preview', '--json'));
    expect(stdout).not.toContain('written again by a later run');
  });

  it('leaves out of what it would give back what the org may still be writing over, as the removal then leaves it', async () => {
    const runId = await runThatWroteOver();
    // As the run left its file when the answer of that call never came back.
    const file = join(runsDir(), `${runId}.ndjson`);
    const lines = readFileSync(file, 'utf8').split('\n');
    const unanswered = lines.filter((line) => !line.startsWith('{"overwrote":'));
    expect(unanswered).toHaveLength(lines.length - 1);
    writeFileSync(file, unanswered.join('\n'));

    await main(argv('--remove', runId, '--target', 'TGT', '--preview', '--json'));

    const answer = JSON.parse(stdout) as {
      preview: { giveBack: { objects: Waiting[]; notKept: number } };
      notes: string[];
    };
    // The account waits for the call, and is counted: left out, the JSON said
    // there was nothing to give back, on exit 0.
    expect(answer.preview.giveBack.objects).toEqual([
      {
        objectApiName: 'Account',
        upTo: 1,
        toGiveBack: 0,
        changedSince: 0,
        keptChanged: 0,
        changedBy: {},
        alreadyGone: 0,
        unread: 0,
        reasons: [],
        underway: 1,
        retryAt: expect.any(String),
      },
    ]);
    expect(answer.preview.giveBack.notKept).toBe(0);
    expect(answer.notes[0]).toMatch(
      /^1 Account record\(s\) the run was writing over as it stopped would not be given back now, and stay for the next removal: their update got no answer: .*ask again from /,
    );
    expect(process.exitCode).toBe(3);

    stdout = '';
    await expect(main(argv('--remove', runId, '--target', 'TGT', '--json'))).rejects.toThrow(
      'exit 3',
    );

    const { result } = JSON.parse(stdout) as {
      result: { status: string; restored: Waiting[] };
    };
    expect(result.status).toBe('partial');
    expect(result.restored).toEqual([
      expect.objectContaining({ objectApiName: 'Account', restored: 0, underway: 1 }),
    ]);
    expect(
      Math.abs(
        Date.parse(result.restored[0].retryAt ?? '') -
          Date.parse(answer.preview.giveBack.objects[0].retryAt ?? ''),
      ),
    ).toBeLessThan(5_000);
    expect(target.all('Account')).toEqual([expect.objectContaining({ Id: HELD, Name: 'After' })]);
  });

  it('ends on 0, nothing left to do, once the backup of what a killed run wrote over was restored', async () => {
    const runId = await cutInItsUpsert('killed', ['K-1']);
    // As `sandforge backup --restore` of the run's backup leaves the account.
    target.edit('Account', HELD, { Name: 'Before' }, fakeId('005', 77));
    target.touch('Account', HELD, new Date(Date.now() - 5 * 60_000).toISOString());

    await main(argv('--remove', runId, '--target', 'TGT', '--json'));

    const { result } = JSON.parse(stdout) as { result: { status: string; restored: unknown[] } };
    expect(result.status).toBe('success');
    expect(result.restored).toEqual([
      expect.objectContaining({ objectApiName: 'Account', restored: 1, keptChanged: 0 }),
    ]);
    expect(target.updates).toEqual([]);
    // Undone whole: the next has nothing to do.
    stdout = '';
    await main(argv('--remove', runId, '--target', 'TGT', '--json'));
    expect(JSON.parse(stdout).result).toMatchObject({ status: 'success', planned: 0 });
  });

  it('ends on 3 for a record it wrote over that someone changed since, as the removal ends, and on 0 with --include-changed', async () => {
    const runId = await runThatWroteOver();
    target.edit('Account', HELD, { Name: 'Theirs' }, fakeId('005', 77));

    await main(argv('--remove', runId, '--target', 'TGT', '--preview'));

    expect(process.exitCode).toBe(3);
    // Its last line, once done.
    expect(stdout.trimEnd().split('\n').at(-1)).toBe(
      'a removal now would end partial, exit 3: 1 record(s) would keep what the run wrote ' +
        '(Account: 1)',
    );
    process.exitCode = undefined;

    await main(argv('--remove', runId, '--target', 'TGT', '--preview', '--include-changed'));
    expect(process.exitCode).toBeUndefined();

    stdout = '';
    await expect(main(argv('--remove', runId, '--target', 'TGT', '--json'))).rejects.toThrow(
      'exit 3',
    );
    expect(JSON.parse(stdout).result.status).toBe('partial');
  });

  it('ends on 3 for a record it wrote over whose values from before are no longer kept, as the removal ends, its last line saying why', async () => {
    const runId = await runThatWroteOver();
    // As a backup past its retention leaves it: its values are nowhere.
    rmSync(backupsDir(), { recursive: true, force: true });

    await main(argv('--remove', runId, '--target', 'TGT', '--preview', '--json'));

    const { preview, refusals } = JSON.parse(stdout) as {
      preview: { planned: number; giveBack: unknown };
      refusals: string[];
    };
    expect(preview).toMatchObject({ planned: 1, giveBack: { objects: [], notKept: 1 } });
    expect(refusals).toEqual([]);
    expect(process.exitCode).toBe(3);
    expect(stderr.trimEnd().split('\n').at(-1)).toBe(
      'a removal now would end partial, exit 3: 1 record(s) would keep what the run wrote, their ' +
        'values from before no longer kept',
    );

    stdout = '';
    await expect(main(argv('--remove', runId, '--target', 'TGT', '--json'))).rejects.toThrow(
      'exit 3',
    );
    const { result } = JSON.parse(stdout) as { result: { status: string; restored: unknown[] } };
    expect(result.status).toBe('partial');
    expect(result.restored).toEqual([
      expect.objectContaining({ objectApiName: 'Account', restored: 0, notKept: 1 }),
    ]);
    expect(target.all('Account')).toEqual([expect.objectContaining({ Id: HELD, Name: 'After' })]);
  });

  it('says of a run that only wrote over records, none of whose values from before is still kept, that they would stay, not that there is nothing to do', async () => {
    const runId = await runThatWroteOver(false);
    rmSync(backupsDir(), { recursive: true, force: true });

    await main(argv('--remove', runId, '--target', 'TGT', '--preview'));

    expect(process.exitCode).toBe(3);
    expect(stdout).toContain(
      '  values from before no longer kept: 1 record(s) the run wrote over keep its values; ' +
        `looked for in ${backupsDir()}\n`,
    );
    expect(stdout).not.toContain('The run created nothing');
    // It would write nothing: nothing is said to fire, and no line is given to run it.
    expect(automationRead).not.toHaveBeenCalled();
    expect(stdout).not.toContain('the same command without --preview');
    expect(stdout.trimEnd().split('\n').at(-1)).toBe(
      'a removal now would end in failure, exit 3: 1 record(s) would keep what the run wrote, ' +
        'their values from before no longer kept',
    );

    stdout = '';
    await expect(main(argv('--remove', runId, '--target', 'TGT', '--json'))).rejects.toThrow(
      'exit 3',
    );
    expect(JSON.parse(stdout).result.status).toBe('failure');
    expect(automationRead).not.toHaveBeenCalled();
  });

  it('ends on 3 when the store of the values from before cannot be read, none of them given back, as the removal ends', async () => {
    const runId = await runThatWroteOver();
    // Where the folder was, a file: the store is refused, its values unread.
    rmSync(backupsDir(), { recursive: true, force: true });
    writeFileSync(backupsDir(), 'not a folder');

    await main(argv('--remove', runId, '--target', 'TGT', '--preview'));

    expect(stdout).toContain(
      '  Account: 0 of 1 to give back their values from before the run; 1 left, not read\n',
    );
    expect(process.exitCode).toBe(3);
    expect(stdout.trimEnd().split('\n').at(-1)).toBe(
      'a removal now would end partial, exit 3: 1 record(s) would keep what the run wrote ' +
        '(Account: 1)',
    );

    stdout = '';
    await expect(main(argv('--remove', runId, '--target', 'TGT', '--json'))).rejects.toThrow(
      'exit 3',
    );
    expect(JSON.parse(stdout).result.status).toBe('partial');
    expect(stderr).toContain(
      'The values from before the run of 1 record(s) it wrote over could not be read here',
    );
    expect(target.all('Account')).toEqual([expect.objectContaining({ Id: HELD, Name: 'After' })]);
  });

  it('says of such a run that a production org would refuse its removal, exit 1', async () => {
    const runId = await runThatWroteOver(false);
    rmSync(backupsDir(), { recursive: true, force: true });
    edition = 'Enterprise Edition';

    await main(argv('--remove', runId, '--target', 'TGT', '--preview', '--json'));

    expect((JSON.parse(stdout) as { refusalCodes: string[] }).refusalCodes).toEqual([
      'PRODUCTION_TARGET',
    ]);
    expect(process.exitCode).toBe(1);
  });

  /** The run above, killed as it deleted two contacts: the org never answered that call. */
  async function killedAsItDeleted(): Promise<string> {
    const runId = await runThatWroteOver();
    for (const id of CONTACTS) target.add('Contact', { Id: id, LastName: 'Deleted' });
    const deleting = { object: 'Contact', ids: CONTACTS, at: new Date().toISOString() };
    appendFileSync(join(runsDir(), `${runId}.ndjson`), `${JSON.stringify({ deleting })}\n`);
    return runId;
  }

  it('ends on 3 while the org may still be deleting what the run had it delete, counted per object, as the removal ends', async () => {
    const runId = await killedAsItDeleted();

    await main(argv('--remove', runId, '--target', 'TGT', '--preview', '--json'));

    const { preview, refusals } = JSON.parse(stdout) as {
      preview: { bringBack: Waiting[] };
      refusals: string[];
    };
    expect(preview.bringBack).toEqual([
      { objectApiName: 'Contact', upTo: 2, underway: 2, retryAt: expect.any(String) },
    ]);
    expect(refusals).toEqual([]);
    expect(process.exitCode).toBe(3);

    stdout = '';
    await main(argv('--remove', runId, '--target', 'TGT', '--preview'));
    expect(stdout).toContain(
      '  Contact: up to 2 the run deleted to bring back from the bin; 2 the org may still be ' +
        'deleting, left for the next removal to bring back\n',
    );

    stdout = '';
    await expect(main(argv('--remove', runId, '--target', 'TGT', '--json'))).rejects.toThrow(
      'exit 3',
    );
    expect(JSON.parse(stdout).result.undeleted).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', undeleted: 0, underway: 2 }),
    ]);
  });

  it('counts as coming back what that call has put in the recycle bin already, as the removal brings it back', async () => {
    const runId = await killedAsItDeleted();
    const binReads = vi.spyOn(target, 'queryDeleted');
    /** What the preview says of the contacts, and of the call that deletes them. */
    const previewed = async () => {
      stdout = '';
      await main(argv('--remove', runId, '--target', 'TGT', '--preview', '--json'));
      const { preview, notes } = JSON.parse(stdout) as {
        preview: { bringBack: Waiting[] };
        notes: string[];
      };
      return {
        bringBack: preview.bringBack,
        said: notes.filter((note) => note.includes('the run was deleting as it stopped')),
      };
    };

    target.trash('Contact', CONTACTS[0]);
    const one = await previewed();
    expect(one.bringBack).toEqual([
      { objectApiName: 'Contact', upTo: 2, underway: 1, retryAt: expect.any(String) },
    ]);
    expect(one.said).toEqual([expect.stringMatching(/^1 Contact record\(s\)/)]);
    expect(process.exitCode).toBe(3);
    expect(binReads).toHaveBeenCalledTimes(1);

    target.trash('Contact', CONTACTS[1]);
    process.exitCode = undefined;
    const both = await previewed();
    expect(both.bringBack).toEqual([{ objectApiName: 'Contact', upTo: 2 }]);
    expect(both.said).toEqual([]);
    expect(process.exitCode).toBeUndefined();
  });

  it('ends on 1 rather than 3 when the removal would be refused as well', async () => {
    const runId = await killedAsItDeleted();
    edition = 'Enterprise Edition';

    await main(argv('--remove', runId, '--target', 'TGT', '--preview', '--json'));

    expect(process.exitCode).toBe(1);
  });

  it('leaves the call out once what it deleted is back, though ten minutes have not gone by', async () => {
    const runId = await killedAsItDeleted();
    for (const id of CONTACTS) target.trash('Contact', id);
    // Someone changed the account the run made: a removal leaves it, and has
    // something to do again.
    target.edit('Account', MADE, { Name: 'Theirs' }, fakeId('005', 77));
    target.touch('Account', MADE, new Date(Date.now() + 60_000).toISOString());
    await expect(main(argv('--remove', runId, '--target', 'TGT', '--json'))).rejects.toThrow(
      'exit 3',
    );
    expect(target.all('Contact')).toHaveLength(2);

    stdout = '';
    await main(argv('--remove', runId, '--target', 'TGT', '--preview', '--json'));

    const { preview, notes } = JSON.parse(stdout) as {
      preview: { planned: number; bringBack?: unknown };
      notes: string[];
    };
    expect(preview.planned).toBe(1);
    expect(preview).not.toHaveProperty('bringBack');
    expect(notes.join('\n')).not.toContain('the run was deleting as it stopped');
    // For the account changed since alone, which the removal keeps again.
    expect(process.exitCode).toBe(3);
    expect(stderr).toContain(
      'a removal now would end in failure, exit 3: 1 record(s) would stay (Account: 1 kept, ' +
        'changed since the run)',
    );
  });

  it('counts to give back what an update of the run that got no answer wrote once the run had ended, and says so', async () => {
    const runId = await runThatWroteOver();
    // The run is half an hour old, and the org was five minutes over its call.
    const file = join(runsDir(), `${runId}.ndjson`);
    const ago = (minutes: number, from = Date.now()): string =>
      new Date(from - minutes * 60_000).toISOString();
    const lines = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => !line.startsWith('{"overwrote":'));
    writeFileSync(
      file,
      lines
        .join('\n')
        .replace(
          /"(\d{4}-\d\d-\d\dT[\d:.]+Z)"/g,
          (_, at: string) => `"${ago(30, Date.parse(at))}"`,
        ),
    );
    target.touch('Account', MADE, ago(30));
    target.edit('Account', HELD, { Name: 'After' }, MEMORY_ORG_USER);
    target.touch('Account', HELD, ago(25));

    await main(argv('--remove', runId, '--target', 'TGT', '--preview', '--json'));

    const { preview, notes } = JSON.parse(stdout) as {
      preview: { giveBack: { objects: unknown[] } };
      notes: string[];
    };
    expect(preview.giveBack.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Account', upTo: 1, toGiveBack: 1, keptChanged: 0 }),
    ]);
    expect(notes).toContainEqual(
      expect.stringMatching(/^1 Account record\(s\) the run's user last changed after an update/),
    );
    expect(process.exitCode).toBeUndefined();
  });

  /**
   * A run cut short during an upsert of `keys`, `minutes` ago: killed, its file
   * then naming the call and no more, or its connection cut, the run going on
   * to its end. The org had taken the call.
   */
  async function cutInItsUpsert(
    how: 'killed' | 'broke',
    keys: readonly string[],
    minutes = 30,
  ): Promise<string> {
    engine.run = async (deps, config) => {
      const result = await deps.dataSync.sync(
        config.objects[0],
        keys.map((key, n) => ({ Id: fakeId('001', 90 + n), Ext__c: key, Name: 'After' })),
      );
      return {
        configId: config.id,
        operationId: 'op-1',
        status: 'success',
        objectResults: [result],
        totalProcessed: keys.length,
        totalSuccess: keys.length,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 10,
        timestamp: new Date().toISOString(),
      };
    };
    await main(argv('--source', 'SRC', '--target', 'TGT', '--object', 'Account:Ext__c', '--json'));
    const [name] = readdirSync(runsDir()).filter((file) => file.endsWith('.ndjson'));
    const file = join(runsDir(), name);
    const ago = (at: string): string => new Date(Date.parse(at) - minutes * 60_000).toISOString();
    const lines = readFileSync(file, 'utf8').split('\n');
    const sent = lines.findIndex((line) => line.startsWith('{"sending":'));
    const { at } = (JSON.parse(lines[sent]) as { sending: { at: string } }).sending;
    const brokeAt = new Date(Date.parse(at) + 1_000).toISOString();
    const after =
      how === 'killed'
        ? []
        : [
            JSON.stringify({ overwriteBroke: { object: 'Account', at: brokeAt } }),
            JSON.stringify({ broken: { object: 'Account', rows: keys.length, at, brokeAt } }),
            ...lines.filter((line) => line.startsWith('{"end":')),
          ];
    writeFileSync(
      file,
      `${[...lines.slice(0, sent + 1), ...after].join('\n')}\n`.replace(
        /"(\d{4}-\d\d-\d\dT[\d:.]+Z)"/g,
        (_, date: string) => `"${ago(date)}"`,
      ),
    );
    target.add('Account', { Id: HELD, Name: 'After', Ext__c: 'K-1' }, ago(at));
    stdout = '';
    stderr = '';
    return name.replace(/\.ndjson$/, '');
  }

  it.each(['killed', 'broke'] as const)(
    'ends on 0, and so does the removal, for a run cut short (%s) in an upsert of records the target held all of',
    async (how) => {
      const runId = await cutInItsUpsert(how, ['K-1']);

      await main(argv('--remove', runId, '--target', 'TGT', '--preview', '--json'));

      const answer = JSON.parse(stdout) as {
        preview: { giveBack: { objects: Waiting[] } };
        notes: string[];
      };
      expect(answer.preview.giveBack.objects).toEqual([
        expect.objectContaining({ objectApiName: 'Account', upTo: 1, toGiveBack: 1 }),
      ]);
      expect(answer).not.toHaveProperty('inFlightCall');
      expect(process.exitCode).toBeUndefined();

      stdout = '';
      await main(argv('--remove', runId, '--target', 'TGT', '--json'));

      const removed = JSON.parse(stdout) as { result: { status: string; restored: unknown[] } };
      expect(removed.result.status).toBe('success');
      expect(removed.result.restored).toEqual([
        expect.objectContaining({ objectApiName: 'Account', restored: 1 }),
      ]);
      expect(removed).not.toHaveProperty('inFlightCall');
      // Its one account is on the line of what it wrote over: nothing of the
      // call is out of its file.
      expect(stderr).not.toContain('are not in its file, and stay');
      expect(target.all('Account')).toEqual([
        expect.objectContaining({ Id: HELD, Name: 'Before' }),
      ]);
    },
  );

  it.each(['killed', 'broke'] as const)(
    'ends on 3, and so does the removal, for a run cut short (%s) in an upsert of a record deleted since, which the org may have made anew',
    async (how) => {
      // Deleted between the run's read and its call: the org made K-1 again,
      // under an Id no line of the file names.
      const runId = await cutInItsUpsert(how, ['K-1']);
      const [held] = target.all('Account');
      target.trash('Account', HELD);
      target.add('Account', { Id: MADE, Name: 'After', Ext__c: 'K-1' }, String(held.CreatedDate));
      const file = join(runsDir(), `${runId}.ndjson`);
      const before = readFileSync(file, 'utf8');
      const said = '1 of the records this call wrote over is gone: the org may have made it anew';

      await main(argv('--remove', runId, '--target', 'TGT', '--preview', '--json'));

      expect(process.exitCode).toBe(3);
      const answer = JSON.parse(stdout) as { inFlightCall: unknown; notes: string[] };
      expect(answer.inFlightCall).toMatchObject({ objectApiName: 'Account', rows: 1, gone: 1 });
      expect(answer.notes.join('\n')).toContain(said);
      expect(readFileSync(file, 'utf8')).toBe(before);

      stdout = '';
      process.exitCode = undefined;
      for (const again of [1, 2]) {
        stdout = '';
        stderr = '';
        await expect(
          main(argv('--remove', runId, '--target', 'TGT', '--json')),
          `removal ${again}`,
        ).rejects.toThrow('exit 3');
        const removed = JSON.parse(stdout) as { inFlightCall: unknown; result: unknown };
        expect(removed.inFlightCall).toMatchObject({ objectApiName: 'Account', gone: 1 });
        expect(removed.result).toMatchObject({ status: 'partial' });
        expect(stderr).toContain(said);
      }
      // What the call made is said, and left where it is.
      expect(target.all('Account')).toEqual([expect.objectContaining({ Id: MADE })]);
    },
  );

  it.each(['killed', 'broke'] as const)(
    'ends on 3, and so does the removal, for a run cut short (%s) in an upsert a row of which the target held none of',
    async (how) => {
      const runId = await cutInItsUpsert(how, ['K-1', 'K-2']);

      await main(argv('--remove', runId, '--target', 'TGT', '--preview', '--json'));
      expect(process.exitCode).toBe(3);

      stdout = '';
      process.exitCode = undefined;
      await expect(main(argv('--remove', runId, '--target', 'TGT', '--json'))).rejects.toThrow(
        'exit 3',
      );
      // The account the call may have created is named by no line of the file.
      expect(stdout).toContain('"inFlightCall"');
      expect(stderr).toContain('are not in its file, and stay');
    },
  );

  it('ends on 3 for an upsert of records the target held all of while the org may still run it, as the removal does', async () => {
    const runId = await cutInItsUpsert('killed', ['K-1'], 2);

    await main(argv('--remove', runId, '--target', 'TGT', '--preview', '--json'));
    expect(process.exitCode).toBe(3);

    stdout = '';
    process.exitCode = undefined;
    await expect(main(argv('--remove', runId, '--target', 'TGT', '--json'))).rejects.toThrow(
      'exit 3',
    );
    const { result } = JSON.parse(stdout) as { result: { restored: Waiting[] } };
    expect(result.restored).toEqual([
      expect.objectContaining({ objectApiName: 'Account', underway: 1 }),
    ]);
    expect(target.all('Account')).toEqual([expect.objectContaining({ Id: HELD, Name: 'After' })]);
  });

  it('says it on lines without --json, giving back before deleting', async () => {
    const runId = await runThatWroteOver();

    await main(argv('--remove', runId, '--target', 'TGT', '--preview'));

    expect(stdout).toContain(`sandforge sync --remove  ${runId}  --preview  of TGT`);
    expect(stdout).toContain('preview: what a removal would do; nothing was written');
    expect(stdout).toContain('  Account: 1 of 1 to give back their values from before the run\n');
    expect(stdout).toContain('  Account: 1 to delete of 1');
    expect(stdout.indexOf('to give back')).toBeLessThan(stdout.indexOf('to delete of'));
    // Its last line names what takes the run back: run as audit --left gives
    // it, the preview removed nothing and named no next step.
    const lines = stdout.trimEnd().split('\n');
    expect(lines.at(-1)).toMatch(/^done in \d+ms$/);
    expect(lines.at(-3)).toBe('the same command without --preview runs the removal of the run');
  });

  it('counts to delete an account only a record the removal gives back first names, and keeps it once a colleague changed that one', async () => {
    // The org refuses to delete an account another names as its main one.
    target = new MemoryRestoreOrg({
      Account: [{ childSObject: 'Account', field: 'Main__c', restrictedDelete: true }],
    });
    vi.mocked(removalOrg).mockReturnValue(target);
    const runId = await runThatWroteOver();
    target.edit('Account', HELD, { Main__c: MADE }, MEMORY_ORG_USER);
    target.touch('Account', HELD, new Date(Date.now() - 60_000).toISOString());
    const account = async () => {
      stdout = '';
      await main(argv('--remove', runId, '--target', 'TGT', '--preview', '--json'));
      return (JSON.parse(stdout) as { preview: { objects: unknown[] } }).preview.objects[0];
    };

    expect(await account()).toMatchObject({ toDelete: 1, keptDependents: 0 });

    target.edit('Account', HELD, { Name: 'Theirs' }, fakeId('005', 77));
    target.touch('Account', HELD, new Date(Date.now() + 60_000).toISOString());
    expect(await account()).toMatchObject({
      toDelete: 0,
      keptDependents: 1,
      heldBy: ['Account'],
    });
  });

  it('names no command that takes the run back in a production org, which refuses it', async () => {
    const runId = await runThatWroteOver();
    edition = 'Enterprise Edition';

    await main(argv('--remove', runId, '--target', 'TGT', '--preview'));

    expect(stdout).toContain('a removal would be refused (PRODUCTION_TARGET)');
    expect(stdout).not.toContain('without --preview');
  });

  it('reads a production org and says what a removal would be refused for, writing nothing', async () => {
    const runId = await runThatWroteOver();
    edition = 'Enterprise Edition';

    await main(argv('--remove', runId, '--target', 'TGT', '--preview', '--json'));

    const answer = JSON.parse(stdout) as { refusalCodes: string[]; refusals: string[] };
    expect(answer.refusalCodes).toEqual(['PRODUCTION_TARGET']);
    expect(process.exitCode).toBe(1);
    expect(answer.refusals[0]).toContain('TGT is a production org');
    expect(stderr).toContain('a removal would be refused (PRODUCTION_TARGET): TGT is a production');
    expect(target.all('Account')).toHaveLength(2);
  });

  it('gives a removal across a clock set back an elapsedMs of 0, never one below', async () => {
    // Under WSL the clock went back by 1.25 s every 31 s or so: a Sync
    // removal across one wrote a negative elapsedMs, which a reader refused.
    const runId = await runThatWroteOver();
    const real = Date.now.bind(Date);
    const started = real();
    let calls = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => (calls++ === 0 ? started : started - 5_000));

    await main(argv('--remove', runId, '--target', 'TGT', '--json'));

    expect((JSON.parse(stdout) as { elapsedMs: number }).elapsedMs).toBe(0);
  });

  it('refuses --dry-run, naming --preview, and --preview beside --sweep-list', () => {
    expect(() =>
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--dry-run')),
    ).toThrow('exit 2');
    expect(stderr).toContain('--preview says what the removal would do, and writes nothing');
    expect(() =>
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--preview', '--sweep-list')),
    ).toThrow('exit 2');
    expect(stderr).toContain('give --preview without it, or with --sweep');
    expect(parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--preview'))).toEqual(
      expect.objectContaining({ preview: true }),
    );
  });
});
