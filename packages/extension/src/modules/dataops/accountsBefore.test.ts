import { describe, expect, it } from 'vitest';

import { accountsBefore, accountsRenamed } from './accountsBefore.js';
import type { MaskingProgress } from './MaskingCheckpointStore.js';
import type { BackupSet } from './slices/backupSet.js';
import type { SnapshotRows } from './snapshotRows.js';

type Row = Record<string, unknown>;

const account = (n: number): Row => ({
  Id: `001${String(n).padStart(12, '0')}AAA`,
  Name: `Company ${n}`,
});

/** What each backup gives back now, by its id, and how many accounts it kept. */
const rowsOf =
  (backups: Record<string, { rows: Row[]; kept?: number }>) =>
  (snapshotId: string): SnapshotRows => ({
    kept: () => backups[snapshotId]?.kept ?? backups[snapshotId]?.rows.length,
    batches: async () =>
      (async function* () {
        const rows = backups[snapshotId]?.rows ?? [];
        for (let at = 0; at < rows.length; at += 2) yield rows.slice(at, at + 2);
      })(),
  });

const progress = (more: Partial<MaskingProgress> = {}): { objects: MaskingProgress[] } => ({
  objects: [
    { objectApiName: 'Case', done: true, refused: [] },
    { objectApiName: 'Account', done: true, refused: [], ...more },
  ],
});

const setOf = (...slices: Array<{ snapshotId: string; rows: number; state: string }>): BackupSet =>
  ({ objects: [{ objectApiName: 'Account', slices }] }) as unknown as BackupSet;

/** The names a run gives back, and what it says once they end. */
async function read(before: ReturnType<typeof accountsBefore>) {
  const names: unknown[] = [];
  try {
    for await (const batch of before!.kept!()) names.push(...batch.map(({ Name }) => Name));
  } catch (err: unknown) {
    return { names, why: (err as Error).message };
  }
  return { names };
}

describe('the accounts masked before a run that carries another on', () => {
  it('are those of its snapshot, as they were', async () => {
    const rows = rowsOf({ 'run-1-snapshot': { rows: [account(1), account(2), account(3)] } });
    const before = accountsBefore(progress(), { snapshotId: 'run-1-snapshot' }, rows);

    expect(await read(before)).toEqual({ names: ['Company 1', 'Company 2', 'Company 3'] });
  });

  it('are those of each slice of its set, but one it had not begun', async () => {
    const rows = rowsOf({
      's-1': { rows: [account(1), account(2)] },
      's-2': { rows: [account(3)] },
      's-3': { rows: [account(4)] },
    });
    const set = setOf(
      { snapshotId: 's-1', rows: 2, state: 'masked' },
      { snapshotId: 's-2', rows: 1, state: 'masking' },
      { snapshotId: 's-3', rows: 0, state: 'pending' },
    );

    expect(await read(accountsBefore(progress(), { set }, rows))).toEqual({
      names: ['Company 1', 'Company 2', 'Company 3'],
    });
  });

  it('are none of a run that carries none on, or whose accounts were not begun', () => {
    const rows = rowsOf({});
    const kept = { snapshotId: 'run-1-snapshot' };

    expect(accountsBefore(undefined, kept, rows)).toBeUndefined();
    expect(accountsBefore({ objects: [] }, kept, rows)).toBeUndefined();
    expect(accountsBefore(progress({ done: false }), kept, rows)).toBeUndefined();
    expect(accountsBefore(progress(), { set: setOf() }, rows)).toBeUndefined();
    const pending = setOf({ snapshotId: 's-1', rows: 0, state: 'pending' });
    expect(accountsBefore(progress(), { set: pending }, rows)).toBeUndefined();
  });

  it('are masked and not known where the run kept no value, begun or done', () => {
    const rows = rowsOf({});

    expect(accountsBefore(progress(), {}, rows)).toEqual({});
    const begun = progress({ done: false, afterId: String(account(1).Id) });
    expect(accountsBefore(begun, {}, rows)).toEqual({});
  });

  it('give every name that came back, then why the others did not', async () => {
    const rows = rowsOf({
      's-1': { rows: [account(1)], kept: 2 },
      's-2': { rows: [account(3)] },
    });
    const set = setOf(
      { snapshotId: 's-1', rows: 2, state: 'masked' },
      { snapshotId: 's-2', rows: 1, state: 'masked' },
    );

    expect(await read(accountsBefore(progress(), { set }, rows))).toEqual({
      names: ['Company 1', 'Company 3'],
      why: 'its file holds 1 of the 2 Account record(s) it kept',
    });
  });
});

describe('the accounts renamed before they were masked', () => {
  const ACCOUNTS = [{ objectApiName: 'Case' }, { objectApiName: 'Account' }];
  const held: Record<string, ReadonlyMap<string, readonly unknown[]>> = {
    's-1': new Map([['001a', ['Quorvath', 'Brouvelin']]]),
    's-2': new Map([['001b', ['Acme', 'Zenith']]]),
    's-3': new Map([['001c', ['Never', 'Read']]]),
  };
  const heldOf = async (snapshotId: string, objectApiName: string, field: string) => {
    expect([objectApiName, field]).toEqual(['Account', 'Name']);
    return held[snapshotId] ?? new Map();
  };

  it('are given by every name their snapshot holds', async () => {
    const renamed = accountsRenamed(ACCOUNTS, { snapshotId: 's-1' }, heldOf);

    expect(await renamed!()).toEqual(held['s-1']);
  });

  it('are given of each slice begun, a slice more once it is', async () => {
    const pending = { snapshotId: 's-2', rows: 1, state: 'pending' };
    const set = setOf({ snapshotId: 's-1', rows: 1, state: 'masked' }, pending);
    const renamed = accountsRenamed(ACCOUNTS, { set }, heldOf);
    expect(await renamed!()).toEqual(held['s-1']);

    set.objects[0]!.slices[1]!.state = 'masking';

    expect(await renamed!()).toEqual(new Map([...held['s-1']!, ...held['s-2']!]));
  });

  it('are not asked for of a run that kept no value, or that masks no account', () => {
    expect(accountsRenamed(ACCOUNTS, {}, heldOf)).toBeUndefined();
    expect(accountsRenamed([{ objectApiName: 'Case' }], { snapshotId: 's-1' }, heldOf)).toBe(
      undefined,
    );
  });
});
