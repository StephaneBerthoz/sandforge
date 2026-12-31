import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import type { ForgeRemovalPlan } from '@sandforge/shared';

import {
  ForgeRemovalPlanStore,
  REMOVAL_PLANS_FILE,
  REMOVAL_PLANS_HARD_MAX_BYTES,
  REMOVAL_PLANS_MAX_BYTES,
  SWEEP_MADE_FILE,
  SWEEP_MADE_PER_OBJECT,
  SWEEP_MADE_RUNS_KEPT,
} from './ForgeRemovalPlanStore.js';

const STORAGE = path.normalize('/storage');
const FILE = path.join(STORAGE, REMOVAL_PLANS_FILE);

/** A fake record id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** A disk in memory, with the writes it was asked for. */
function memoryDisk() {
  const files = new Map<string, string>();
  const writes: string[] = [];
  return {
    files,
    writes,
    deps: {
      storagePath: STORAGE,
      readFile: async (filePath: string) => {
        const content = files.get(filePath);
        if (content === undefined) {
          throw Object.assign(new Error(`ENOENT: ${filePath}`), { code: 'ENOENT' });
        }
        return content;
      },
      writeFile: async (filePath: string, content: string) => {
        writes.push(filePath);
        files.set(filePath, content);
      },
      rename: async (from: string, to: string) => {
        const content = files.get(from);
        if (content === undefined) throw new Error(`ENOENT: ${from}`);
        files.delete(from);
        files.set(to, content);
      },
      mkdir: async () => undefined,
      listFiles: async (dirPath: string) =>
        [...files.keys()]
          .filter((filePath) => path.dirname(filePath) === dirPath)
          .map((filePath) => path.basename(filePath)),
    },
  };
}

/** A run's plan: `count` accounts it created. */
function plan(forgeId: string, count = 2, overrides: Partial<ForgeRemovalPlan> = {}) {
  return {
    forgeId,
    targetOrgId: 'org-target',
    timestamp: '2026-09-20T10:05:00.000Z',
    duration: 1_000,
    status: 'success',
    objects: [
      { objectApiName: 'Account', ids: Array.from({ length: count }, (_, n) => id('001', n + 1)) },
    ],
    linked: 0,
    ...overrides,
  } satisfies ForgeRemovalPlan;
}

describe('ForgeRemovalPlanStore', () => {
  it('keeps with a plan who last modified the records as the run ended, and the plan without what does not read of it', async () => {
    const disk = memoryDisk();
    const store = new ForgeRemovalPlanStore(disk.deps);
    const dates = { first: '2026-09-20T10:00:00.000Z', last: '2026-09-20T10:05:00.000Z' };
    const lastModified = [
      {
        objectApiName: 'Account',
        records: 2,
        by: [{ userId: '005000000000002AAA', records: 2, soon: 2 }],
      },
    ];
    await store.put(plan('forge-1', 2, { writtenBetween: { ...dates, lastModified } }));

    const [kept] = await new ForgeRemovalPlanStore(disk.deps).list();
    expect(kept.writtenBetween).toEqual({ ...dates, lastModified });

    disk.files.set(FILE, (disk.files.get(FILE) ?? '').replace('"records":2,"by"', '"by"'));
    const [damaged] = await new ForgeRemovalPlanStore(disk.deps).list();
    expect(damaged.objects).toHaveLength(1);
    expect(damaged.writtenBetween).toEqual(dates);
  });

  it('keeps with a plan the records someone changed as the run wrote, dated or not, and the plan without those that do not read', async () => {
    const disk = memoryDisk();
    const store = new ForgeRemovalPlanStore(disk.deps);
    const dates = { first: '2026-09-20T10:00:00.000Z', last: '2026-09-20T10:05:00.000Z' };
    const changedAsItWrote = [id('001', 2)];
    await store.put(plan('forge-1', 2, { writtenBetween: { ...dates, changedAsItWrote } }));
    await store.put(plan('forge-2', 2, { changedAsItWrote }));

    const read = async () => new ForgeRemovalPlanStore(disk.deps).list();
    const said = (plans: Awaited<ReturnType<typeof read>>) =>
      Object.fromEntries(
        plans.map((kept) => [
          kept.forgeId,
          kept.writtenBetween?.changedAsItWrote ?? kept.changedAsItWrote,
        ]),
      );
    expect(said(await read())).toEqual({
      'forge-1': changedAsItWrote,
      'forge-2': changedAsItWrote,
    });

    const damaged = (disk.files.get(FILE) ?? '').replaceAll(
      /"changedAsItWrote":\[[^\]]*\]/g,
      '"changedAsItWrote":["x"]',
    );
    disk.files.set(FILE, damaged);
    const plans = await read();
    expect(plans.map(({ objects }) => objects)).toHaveLength(2);
    expect(said(plans)).toEqual({ 'forge-1': undefined, 'forge-2': undefined });
  });

  it('keeps with the plan of a run killed during a call when it had stopped, and what that call wrote', async () => {
    const disk = memoryDisk();
    const writtenBetween = {
      first: '2026-09-20T10:00:00.000Z',
      last: '2026-09-20T10:05:00.000Z',
      stoppedAt: '2026-09-20T10:04:00.000Z',
      stoppedAheadMs: -60_000,
      landedLate: ['Case'],
    };
    await new ForgeRemovalPlanStore(disk.deps).put(plan('forge-1', 2, { writtenBetween }));

    const [kept] = await new ForgeRemovalPlanStore(disk.deps).list();
    expect(kept.writtenBetween).toEqual(writtenBetween);
  });

  it('keeps with a plan what its removals and sweeps counted, and their dates without a count that does not read', async () => {
    const disk = memoryDisk();
    const by = [{ userId: '005000000000002AAA', records: 2, soon: 0, late: 1 }];
    const lastModified = [{ objectApiName: 'Account', records: 3, by }];
    const ran = {
      first: '2026-09-21T08:00:00.000Z',
      last: '2026-09-21T08:00:20.000Z',
      userId: '005000000000001AAA',
    };
    const swept = { sweptAt: ran.last, deleted: 0, keptChanged: 1, refused: 0 };
    await new ForgeRemovalPlanStore(disk.deps).put(
      plan('forge-1', 3, {
        removalSpans: [
          {
            ...ran,
            changedAsItWrote: ['001000000000001AAA'],
            counted: { parts: ['forge-1'], lastModified },
          },
        ],
        sweep: { ...swept, lastModified },
      }),
    );

    const [kept] = await new ForgeRemovalPlanStore(disk.deps).list();
    expect(kept.removalSpans?.[0].changedAsItWrote).toEqual(['001000000000001AAA']);
    expect(kept.removalSpans?.[0].counted).toEqual({ parts: ['forge-1'], lastModified });
    expect(kept.sweep).toEqual({ ...swept, lastModified });

    disk.files.set(FILE, (disk.files.get(FILE) ?? '').replaceAll('"records":3,"by"', '"by"'));
    const [damaged] = await new ForgeRemovalPlanStore(disk.deps).list();
    expect(damaged.removalSpans).toEqual([{ ...ran, changedAsItWrote: ['001000000000001AAA'] }]);
    expect(damaged.sweep).toEqual(swept);
  });

  it('keeps with a plan the relations its run filled of contacts the target held, and how many are left', async () => {
    const store = new ForgeRemovalPlanStore(memoryDisk().deps);
    const filling = plan('forge-1', 0, {
      objects: [],
      relationsFilled: { records: 1, relations: [{ id: id('07k', 1), fields: ['Roles'] }] },
      undo: {
        removedAt: '2026-09-21T10:00:00.000Z',
        deleted: 0,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
        relationsLeft: 1,
      },
    });

    await store.put(filling);

    expect(await store.list()).toEqual([filling]);
  });

  it('keeps plans newest first, one per run, in a file of the extension storage', async () => {
    const disk = memoryDisk();
    const store = new ForgeRemovalPlanStore(disk.deps);

    await store.put(plan('forge-1'));
    await store.put(plan('forge-2'));
    await store.put(plan('forge-1', 3));

    expect((await store.list()).map((p) => [p.forgeId, p.objects[0].ids.length])).toEqual([
      ['forge-1', 3],
      ['forge-2', 2],
    ]);
    expect(disk.files.has(FILE)).toBe(true);
  });

  it('keeps the run a plan retried or resumed, which ties the parts of one run once the history drops them', async () => {
    const store = new ForgeRemovalPlanStore(memoryDisk().deps);

    await store.put(plan('forge-2', 1, { retryOf: 'forge-1', resumed: true }));
    await store.put(plan('forge-3', 1, { retryOf: 'forge-2' }));

    expect(await store.get('forge-2')).toMatchObject({ retryOf: 'forge-1', resumed: true });
    expect((await store.get('forge-3'))?.retryOf).toBe('forge-2');
    expect(await store.get('forge-3')).not.toHaveProperty('resumed');
  });

  it('reads back what the sweeps of a run’s removals did, which a read of the plan dropped', async () => {
    const store = new ForgeRemovalPlanStore(memoryDisk().deps);
    const sweep = { sweptAt: '2026-09-21T08:00:00.000Z', deleted: 4, keptChanged: 1, refused: 0 };

    await store.put(plan('forge-1', 1, { sweep }));

    expect((await store.get('forge-1'))?.sweep).toEqual(sweep);
  });

  it('writes through a file beside it renamed over it, so a stopped write leaves the last whole file', async () => {
    const disk = memoryDisk();
    const store = new ForgeRemovalPlanStore(disk.deps);

    await store.put(plan('forge-1'));

    expect(disk.writes).toEqual([`${FILE}.${process.pid}.tmp`]);
    expect([...disk.files.keys()]).toEqual([FILE]);
  });

  it('keeps a run not yet removed past the bound, and drops the runs already removed first', async () => {
    // A run streamed past the default ceiling writes enough to fill the bound
    // alone: the run before it must stay removable when it ends.
    const disk = memoryDisk();
    const one = JSON.stringify({ version: 1, plans: [plan('forge-0', 50)] }).length;
    const store = new ForgeRemovalPlanStore({ ...disk.deps, maxBytes: one * 2 + 50 });
    const removed = {
      removedAt: '2026-09-21T10:00:00.000Z',
      deleted: 50,
      alreadyGone: 0,
      kept: 0,
      refused: 0,
    };

    await store.put(plan('forge-1', 50, { timestamp: '2026-09-20T10:00:00.000Z' }));
    await store.put(plan('forge-2', 50, { timestamp: '2026-09-20T11:00:00.000Z', undo: removed }));
    await store.put(plan('forge-3', 50, { timestamp: '2026-09-20T12:00:00.000Z' }));
    await store.put(plan('forge-big', 500, { timestamp: '2026-09-20T13:00:00.000Z' }));

    expect((await store.list()).map((p) => p.forgeId)).toEqual(['forge-big', 'forge-3', 'forge-1']);
    expect(REMOVAL_PLANS_HARD_MAX_BYTES).toBe(64 * 1024 * 1024);
  });

  it('keeps the plan of a run whose ids are in its journal, and drops it past the bound only once nothing is left', async () => {
    const disk = memoryDisk();
    const one = JSON.stringify({ version: 1, plans: [plan('forge-0', 50)] }).length;
    const store = new ForgeRemovalPlanStore({ ...disk.deps, maxBytes: one * 2 + 50 });
    const removed = {
      removedAt: '2026-09-21T10:00:00.000Z',
      deleted: 49_000,
      alreadyGone: 0,
      kept: 0,
      refused: 1_000,
    };
    const inJournal = (left: number): Partial<ForgeRemovalPlan> => ({
      objects: [],
      undo: removed,
      inJournal: {
        journalId: 'forge-run-1',
        part: 0,
        left: [{ objectApiName: 'Contact', count: left }],
      },
    });

    await store.put(
      plan('forge-left', 0, { timestamp: '2026-09-20T09:00:00.000Z', ...inJournal(1_000) }),
    );
    await store.put(
      plan('forge-none', 0, { timestamp: '2026-09-20T10:00:00.000Z', ...inJournal(0) }),
    );
    await store.put(plan('forge-big', 500, { timestamp: '2026-09-20T13:00:00.000Z' }));

    const kept = await store.list();
    expect(kept.map((p) => p.forgeId)).toEqual(['forge-big', 'forge-left']);
    expect(kept[1]?.inJournal).toEqual({
      journalId: 'forge-run-1',
      part: 0,
      left: [{ objectApiName: 'Contact', count: 1_000 }],
    });
  });

  it('drops a run left behind once from the bound on bytes it was kept under', async () => {
    const disk = memoryDisk();
    const one = JSON.stringify({ version: 1, plans: [plan('forge-0', 50)] }).length;
    const store = new ForgeRemovalPlanStore({
      ...disk.deps,
      maxBytes: one * 2 + 50,
      // Three plans and what a removal adds to one, never four plans.
      hardMaxBytes: one * 3 + 600,
    });
    const leftOne = {
      removedAt: '2026-09-21T10:00:00.000Z',
      deleted: 49,
      alreadyGone: 0,
      kept: 1,
      refused: 0,
    };

    await store.put(plan('forge-1', 50, { timestamp: '2026-09-20T10:00:00.000Z' }));
    await store.put(
      plan('forge-2', 50, {
        timestamp: '2026-09-20T11:00:00.000Z',
        undo: leftOne,
        removalLeft: [id('001', 7)],
      }),
    );
    await store.put(plan('forge-3', 50, { timestamp: '2026-09-20T12:00:00.000Z' }));
    await store.put(plan('forge-4', 50, { timestamp: '2026-09-20T13:00:00.000Z' }));

    // A removal that left a record is not settled: it goes only past the hard bound, oldest first.
    expect((await store.list()).map((p) => p.forgeId)).toEqual(['forge-4', 'forge-3', 'forge-2']);
  });

  it('drops the oldest plans past the bound on bytes, and keeps the newest whatever its size', async () => {
    const disk = memoryDisk();
    const one = JSON.stringify({ version: 1, plans: [plan('forge-0', 50)] }).length;
    const store = new ForgeRemovalPlanStore({
      ...disk.deps,
      maxBytes: one * 2 + 50,
      hardMaxBytes: one * 2 + 50,
    });

    for (const n of [1, 2, 3]) await store.put(plan(`forge-${n}`, 50));
    expect((await store.list()).map((p) => p.forgeId)).toEqual(['forge-3', 'forge-2']);

    await store.put(plan('forge-big', 500));
    expect((await store.list()).map((p) => p.forgeId)).toEqual(['forge-big']);
    expect(REMOVAL_PLANS_MAX_BYTES).toBe(4 * 1024 * 1024);
  });

  it('changes a plan where it stands, and drops one the change returns nothing for', async () => {
    const disk = memoryDisk();
    const store = new ForgeRemovalPlanStore(disk.deps);
    await store.put(plan('forge-1'));
    await store.put(plan('forge-2'));

    await store.update('forge-1', (p) => ({ ...p, removalLeft: [id('001', 2)] }));
    await store.update('forge-2', () => undefined);
    await store.update('forge-unknown', () => plan('forge-unknown'));

    expect(await store.list()).toEqual([{ ...plan('forge-1'), removalLeft: [id('001', 2)] }]);
  });

  it('keeps a plan put if absent in the order of the runs, and never over one kept already', async () => {
    const disk = memoryDisk();
    const store = new ForgeRemovalPlanStore(disk.deps);
    await store.put(plan('forge-new', 2, { timestamp: '2026-09-22T10:00:00.000Z' }));
    await store.put(plan('forge-kept', 2, { removalLeft: [id('001', 1)] }));

    await store.putIfAbsent(plan('forge-old', 2, { timestamp: '2026-09-01T10:00:00.000Z' }));
    await store.putIfAbsent(plan('forge-kept', 2));

    const plans = await store.list();
    expect(plans.map((p) => p.forgeId)).toEqual(['forge-new', 'forge-kept', 'forge-old']);
    expect(plans[1].removalLeft).toEqual([id('001', 1)]);
  });

  it('runs one change at a time, so two at once lose neither', async () => {
    const disk = memoryDisk();
    const store = new ForgeRemovalPlanStore(disk.deps);

    await Promise.all([store.put(plan('forge-1')), store.put(plan('forge-2'))]);

    expect((await store.list()).map((p) => p.forgeId).sort()).toEqual(['forge-1', 'forge-2']);
  });

  it('reads no plan from a file that is missing or not one, and leaves out a plan that is not what it should be', async () => {
    const disk = memoryDisk();
    const store = new ForgeRemovalPlanStore(disk.deps);
    expect(await store.list()).toEqual([]);

    disk.files.set(FILE, 'not json');
    expect(await store.list()).toEqual([]);

    disk.files.set(
      FILE,
      JSON.stringify({
        version: 1,
        plans: [
          plan('forge-good'),
          {
            ...plan('forge-bad-id'),
            objects: [{ objectApiName: 'Account', ids: ["x' OR Id != '"] }],
          },
          { ...plan('forge-bad-name'), objects: [{ objectApiName: 'Account; DELETE', ids: [] }] },
          'not a plan',
        ],
      }),
    );
    expect((await store.list()).map((p) => p.forgeId)).toEqual(['forge-good']);
    expect(await store.get('forge-good')).toEqual(plan('forge-good'));
    expect(await store.get('forge-bad-id')).toBeUndefined();
  });

  it.each(['put', 'putIfAbsent'] as const)(
    'keeps by %s the plan of a run beside one of it that does not read, which stays in the file',
    async (keep) => {
      const disk = memoryDisk();
      const unread = { ...plan('forge-1', 3), status: 'settled' };
      disk.files.set(FILE, JSON.stringify({ version: 1, plans: [unread, plan('forge-0', 1)] }));
      const store = new ForgeRemovalPlanStore(disk.deps);

      await store[keep](plan('forge-1'));

      expect(await store.get('forge-1')).toEqual(plan('forge-1'));
      expect((await store.list()).map(({ forgeId }) => forgeId).sort()).toEqual([
        'forge-0',
        'forge-1',
      ]);
      const kept = JSON.parse(disk.files.get(FILE) ?? '{}') as { plans: unknown[] };
      expect(kept.plans).toHaveLength(3);
      expect(kept.plans).toContainEqual(unread);
    },
  );

  it('lists a run once, by the plan its removals updated since, when one that did not read then reads', async () => {
    const disk = memoryDisk();
    disk.files.set(
      FILE,
      JSON.stringify({ version: 1, plans: [plan('forge-1'), plan('forge-1', 3)] }),
    );
    const store = new ForgeRemovalPlanStore(disk.deps);
    expect(await store.list()).toEqual([plan('forge-1')]);
  });

  it('does not read whole while a file set aside, whose plans are not known, stands beside the new one', async () => {
    const disk = memoryDisk();
    const store = new ForgeRemovalPlanStore(disk.deps);
    expect(await store.readsWhole()).toBe(true);
    disk.files.set(FILE, JSON.stringify({ version: 2, plans: [plan('forge-0')] }));
    expect(await store.readsWhole()).toBe(false);

    await store.put(plan('forge-1'));

    expect(await store.list()).toEqual([plan('forge-1')]);
    expect(await store.readsWhole()).toBe(false);
    const aside = [...disk.files.keys()].filter((name) => name.startsWith(`${FILE}.unread-`));
    expect(aside).toHaveLength(1);
    disk.files.delete(aside[0] ?? '');
    expect(await store.readsWhole()).toBe(true);
  });

  it('tells what it holds and does not read: each plan by what its entry says of its run, and a file that is none by its name', async () => {
    const disk = memoryDisk();
    const store = new ForgeRemovalPlanStore(disk.deps);
    const later = { ...plan('forge-0'), objects: 'elsewhere' };
    disk.files.set(FILE, JSON.stringify({ version: 1, plans: [plan('forge-1'), later, 7] }));
    const { forgeId, targetOrgId, timestamp } = plan('forge-0');
    expect(await store.unreadPlans()).toEqual([
      { file: FILE, forgeId, targetOrgId, timestamp },
      { file: FILE },
    ]);

    disk.files.set(FILE, 'not JSON');
    expect(await store.unreadPlans()).toEqual([{ file: FILE }]);
    await store.put(plan('forge-2'));
    expect(await store.unreadPlans()).toEqual([
      { file: expect.stringContaining(`${FILE}.unread-`) },
    ]);
  });

  it('reads whole where its folder was never made, and does not say so of a folder it cannot list', async () => {
    const { deps } = memoryDisk();
    const listing = (code: string) =>
      new ForgeRemovalPlanStore({
        ...deps,
        listFiles: async () => {
          throw Object.assign(new Error(code), { code });
        },
      }).readsWhole();
    expect(await listing('ENOENT')).toBe(true);
    await expect(listing('EACCES')).rejects.toThrow('EACCES');
  });
});

describe('what the sweeps of a run found made for it', () => {
  it('keeps the ids a sweep found, adding to what earlier sweeps found, each once', async () => {
    const store = new ForgeRemovalPlanStore(memoryDisk().deps);
    expect(await store.madeOf('run-1')).toEqual([]);

    await store.keepMade('run-1', new Set([id('00T', 1), id('02i', 1)]));
    await store.keepMade('run-1', [id('00T', 1).slice(0, 15), id('00T', 2)]);

    expect(await store.madeOf('run-1')).toEqual([id('00T', 1), id('02i', 1), id('00T', 2)]);
    expect(await store.madeOf('run-2')).toEqual([]);
  });

  it('keeps what a sweep found made late apart, beside what it found made, and a file written before reads as none late', async () => {
    const disk = memoryDisk();
    disk.files.set(
      path.join(STORAGE, SWEEP_MADE_FILE),
      JSON.stringify({ version: 1, runs: [{ forgeId: 'run-1', ids: [id('00T', 1)] }] }),
    );
    const store = new ForgeRemovalPlanStore(disk.deps);
    expect(await store.lateOf('run-1')).toEqual([]);

    await store.keepMade('run-1', [], [id('02i', 1)]);
    await store.keepMade('run-1', [id('00T', 2)], [id('02i', 1).slice(0, 15), id('02i', 2)]);

    expect(await store.madeOf('run-1')).toEqual([id('00T', 1), id('00T', 2)]);
    expect(await store.lateOf('run-1')).toEqual([id('02i', 1), id('02i', 2)]);
    expect(await new ForgeRemovalPlanStore(disk.deps).lateOf('run-1')).toEqual([
      id('02i', 1),
      id('02i', 2),
    ]);
    expect(await store.lateOf('run-2')).toEqual([]);
  });

  it('survives a reload, in a file of its own beside the plans', async () => {
    const disk = memoryDisk();
    await new ForgeRemovalPlanStore(disk.deps).keepMade('run-1', [id('00T', 1)]);

    expect([...disk.files.keys()]).toEqual([path.join(STORAGE, SWEEP_MADE_FILE)]);
    expect(await new ForgeRemovalPlanStore(disk.deps).madeOf('run-1')).toEqual([id('00T', 1)]);
    // The plans are as they were.
    expect(await new ForgeRemovalPlanStore(disk.deps).list()).toEqual([]);
  });

  it('keeps no more of an object than a sweep takes, and leaves out what is no id', async () => {
    const store = new ForgeRemovalPlanStore(memoryDisk().deps);
    const many = Array.from({ length: SWEEP_MADE_PER_OBJECT + 5 }, (_, n) => id('00T', n + 1));

    await store.keepMade('run-1', [...many, id('02i', 1), "' OR Id != null"]);

    const kept = await store.madeOf('run-1');
    expect(kept.filter((recordId) => recordId.startsWith('00T'))).toHaveLength(
      SWEEP_MADE_PER_OBJECT,
    );
    expect(kept).toContain(id('02i', 1));
    expect(kept).toHaveLength(SWEEP_MADE_PER_OBJECT + 1);
  });

  it('keeps the newest runs’ finds at most, the oldest going first', async () => {
    const store = new ForgeRemovalPlanStore(memoryDisk().deps);
    for (let n = 0; n <= SWEEP_MADE_RUNS_KEPT; n++) {
      await store.keepMade(`run-${n}`, [id('00T', n + 1)]);
    }

    expect(await store.madeOf('run-0')).toEqual([]);
    expect(await store.madeOf(`run-${SWEEP_MADE_RUNS_KEPT}`)).toEqual([
      id('00T', SWEEP_MADE_RUNS_KEPT + 1),
    ]);
  });

  it('reads a file that is not one as holding nothing', async () => {
    const disk = memoryDisk();
    disk.files.set(path.join(STORAGE, SWEEP_MADE_FILE), 'not json');

    expect(await new ForgeRemovalPlanStore(disk.deps).madeOf('run-1')).toEqual([]);
  });
});
