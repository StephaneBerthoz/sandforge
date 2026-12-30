import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  nodeSyncRunCreations,
  SYNC_RUNS_DIR,
  type SyncRunCreations,
} from '../src/modules/sync/SyncRunCreations.js';
import { removalSaidOf, runUnderWayRefusal } from './mcpRunRemoval.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const HELD = fakeId('001', 1);
const MADE = fakeId('001', 2);
const GONE = fakeId('003', 3);

const DELETES = 'deletes the records the run created, into the recycle bin';
const GIVES = 'gives the records the run wrote over their values from before back';
const BRINGS = 'brings back from the recycle bin the records the run deleted';

describe('removalSaidOf', () => {
  let dir: string;
  let store: SyncRunCreations;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-run-removal-'));
    store = nodeSyncRunCreations(dir);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A run that wrote over, created and deleted what it is given. */
  async function run(did: { over?: string[]; created?: string[]; deleted?: string[] }) {
    const recorder = store.recorder({
      runId: 'sync-1',
      configId: 'config-1',
      configName: 'Accounts',
      sourceOrgId: '00D000000000001AAA',
      targetOrgId: '00D000000000002AAA',
    });
    if (did.over) {
      await recorder.writing?.('Account', did.over.length);
      recorder.overwriting?.('Account', 'sync-before-1', did.over);
      recorder.overwrote?.('Account', []);
    }
    if (did.created) recorder.note('Account', did.created);
    if (did.deleted) {
      recorder.toDelete?.('Contact', did.deleted);
      await recorder.deleting?.('Contact', did.deleted);
      recorder.deleteAnswered?.('Contact', []);
    }
    await recorder.end({ status: 'success' });
    return join(dir, SYNC_RUNS_DIR, 'sync-1.ndjson');
  }

  const said = (named: string): Promise<string> =>
    removalSaidOf({ module: 'sync', run: named }, dir);

  it('says that a run that only wrote over records has values given back, and none deleted', async () => {
    const file = await run({ over: [HELD] });

    expect(await said('sync-1')).toBe(`${GIVES}, and deletes none`);
    expect(await said(file)).toBe(`${GIVES}, and deletes none`);
  });

  it('says both of a run that did both, and the delete alone of one that only created', async () => {
    await run({ over: [HELD], created: [MADE] });
    expect(await said('sync-1')).toBe(`${GIVES} and ${DELETES}`);

    rmSync(join(dir, SYNC_RUNS_DIR), { recursive: true });
    await run({ created: [MADE] });
    expect(await said('sync-1')).toBe(DELETES);
  });

  it('says what it brings back from the recycle bin', async () => {
    await run({ over: [HELD], deleted: [GONE] });

    expect(await said('sync-1')).toBe(`${BRINGS} and ${GIVES}, and deletes none`);
  });

  it('says what is left for this removal, an earlier one having given the values back', async () => {
    await run({ over: [HELD], created: [MADE] });
    await store.updateRemoval('sync-1', () => ({ restoreLeft: [] }));

    expect(await said('sync-1')).toBe(DELETES);

    await store.updateRemoval('sync-1', () => ({
      restoreLeft: [],
      removalLeft: [],
      undo: {
        removedAt: '2026-10-14T09:00:00.000Z',
        deleted: 1,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      },
    }));
    expect(await said('sync-1')).toBe('has nothing left of the run to delete or to give back');
  });

  it('reads the summary a run printed, by the file it names or by what it lists', async () => {
    const runFile = await run({ over: [HELD] });
    const summary = join(dir, 'summary.json');
    writeFileSync(summary, JSON.stringify({ created: { runFile, objects: [] } }));
    expect(await said(summary)).toBe(`${GIVES}, and deletes none`);

    writeFileSync(
      summary,
      JSON.stringify({
        created: {
          objects: [],
          overwritten: [{ objectApiName: 'Account', backup: 'b', ids: [HELD] }],
        },
      }),
    );
    expect(await said(summary)).toBe(`${GIVES}, and deletes none`);
  });

  it('says both of a run no file here tells of, and the delete of a seed or a clone', async () => {
    const unread = join(dir, 'unread.json');
    writeFileSync(unread, 'not a run');

    for (const named of ['no-such-run', unread]) {
      expect(await said(named)).toBe(`${GIVES} and ${DELETES}`);
    }
    for (const module of ['seed', 'forge'] as const) {
      expect(await removalSaidOf({ module, run: 'any' }, dir)).toBe(DELETES);
    }
  });
});

describe('runUnderWayRefusal', () => {
  it('names the run, what stops it and what then takes it back', () => {
    const { code, message } = runUnderWayRefusal(
      { handle: 'run-7', meta: { tool: 'seed_run' } },
      '/runs/r1.ndjson',
    );

    expect(code).toBe('RUN_UNDER_WAY');
    expect(message).toContain('/runs/r1.ndjson is the run "run-7" of seed_run');
    expect(message).toContain('run_stop with run "run-7" stops it');
    expect(message).toContain('Refused: nothing was read or written.');
  });
});
