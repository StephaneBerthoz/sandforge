import { describe, expect, it, vi } from 'vitest';

import type { ForgeRunLockHolder } from './ForgeRunLock.js';
import { heldBy, journalBusyOf, takenUpWhileHeld } from './journalBusy.js';

const PATH = '/storage/forge-runs/run-1.ndjson';

/** A run of the command line, its lock's file not known. */
const UNFILED = {
  journalId: 'run-1',
  ranFrom: 'commandLine',
  target: 'DEV',
  pid: 4242,
  host: 'laptop',
  hostStartedAt: '2026-11-14T08:00:00.000Z',
  acquiredAt: '2026-11-14T14:02:00.000Z',
} as ForgeRunLockHolder;
const HOLDER: ForgeRunLockHolder = { ...UNFILED, lockFile: '/storage/forge-runs/run-1.lock' };

describe('journalBusyOf', () => {
  it('is nothing while no run holds the journal, or none is kept', () => {
    expect(journalBusyOf('remove', false, PATH, () => undefined)).toBeUndefined();
    const holder = vi.fn(() => HOLDER);
    expect(journalBusyOf('remove', false, undefined, holder)).toBeUndefined();
    expect(holder).not.toHaveBeenCalled();
  });

  it('names a run of this window first, without reading the lock it holds', () => {
    const holder = vi.fn(() => HOLDER);

    const busy = journalBusyOf('resume', true, PATH, holder);

    expect(busy?.writing).toEqual({ by: 'thisWindow' });
    expect(busy?.said).toMatch(/^A run of this window still writes this run's journal/);
    expect(busy?.said).toContain('two runs would write the same journal');
    expect(holder).not.toHaveBeenCalled();
  });

  it('names the run that holds it, in English and by what a page says it with', () => {
    const busy = journalBusyOf('remove', false, PATH, () => HOLDER);

    expect(busy?.said).toMatch(
      /^The run run-1 still writes this journal: .* A removal now would delete .* Stop it with Ctrl-C .* Nothing was read or written\.$/,
    );
    expect(busy?.writing).toEqual({
      by: 'commandLine',
      since: '2026-11-14T14:02:00.000Z',
      pid: 4242,
      host: 'laptop',
      lockFile: '/storage/forge-runs/run-1.lock',
    });
  });

  it('tells a removal of the run from the run', () => {
    const busy = journalBusyOf('remove', false, PATH, () => ({
      ...UNFILED,
      ranFrom: 'editor',
      removes: true,
    }));

    expect(busy?.writing).toEqual({
      by: 'editor',
      removes: true,
      since: '2026-11-14T14:02:00.000Z',
      pid: 4242,
      host: 'laptop',
    });
  });

  it('refuses when the lock does not read: whether a run writes is not known', () => {
    const busy = journalBusyOf('remove', false, PATH, () => {
      throw new Error('EACCES: permission denied');
    });

    expect(busy?.writing).toEqual({
      by: 'unread',
      folder: '/storage/forge-runs',
      said: 'EACCES: permission denied',
    });
    expect(busy?.said).toContain('whether a run still writes it is not known');
  });
});

describe('heldBy', () => {
  const NAMED = {
    by: 'commandLine',
    since: '2026-11-14T14:02:00.000Z',
    pid: 4242,
    host: 'laptop',
    lockFile: '/storage/forge-runs/run-1.lock',
  };

  it('says of a lock another run took what the reading of that lock says', () => {
    expect(heldBy('remove', HOLDER)).toEqual(journalBusyOf('remove', false, PATH, () => HOLDER));
  });

  it('says what a retry would do under it, and names it to the page', () => {
    const busy = heldBy('retry', HOLDER);

    expect(busy.said).toContain('Retried now, two runs would write the same records');
    expect(busy.writing).toEqual(NAMED);
  });

  it('refuses the part that would write the journal itself, the same run named', () => {
    const busy = takenUpWhileHeld(HOLDER);

    expect(busy.said).toMatch(
      /^The run run-1 still writes this journal: .*: taken up now, two runs would write it; stop it .*, then resume it\. Nothing was written\.$/,
    );
    expect(busy.writing).toEqual(NAMED);
  });
});
