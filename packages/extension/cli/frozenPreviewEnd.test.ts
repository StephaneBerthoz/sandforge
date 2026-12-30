import { describe, expect, it } from 'vitest';
import type { ForgeSweepListing, ForgeSweepWouldEnd } from '@sandforge/shared';
import type { LoadCalls } from './frozenInFlight.js';
import {
  frozenPreviewEnd,
  frozenSweepListEnd,
  listedSweeps,
  previewLeavesCalls,
} from './frozenPreviewEnd.js';

const LOAD = { sweep: false, of: 'load' };
const SUCCESS: ForgeSweepWouldEnd = { status: 'success' };
const OBJECT = {
  objectApiName: 'Account',
  planned: 2,
  toDelete: 2,
  alreadyGone: 0,
  changedSince: 0,
  keptChanged: 0,
  changedBy: {},
  undeletable: 0,
  notVisible: 0,
  unread: 0,
  reasons: [],
};
/** The preview's answer, of `objects`. */
const preview = (...objects: object[]) => ({
  type: 'frozen:remove:preview:response',
  payload: { preview: { objects, refusals: [] } },
});
const LISTING: ForgeSweepListing = { looked: [], found: [], unread: [], handWork: [] };
const listed = (listing: ForgeSweepListing, ...others: ForgeSweepListing[]) => ({
  type: 'frozen:remove:sweep:response',
  payload: {
    listing,
    ...(others.length > 0
      ? { otherLoads: others.map((one) => ({ loadedAt: '2026-10-01', listing: one })) }
      : {}),
  },
});
/** The load, stopped during a call nothing settled. */
const CALLS = {
  own: [{ stopped: { call: { objectApiName: 'Contact' } } }],
  unnamed: [],
} as unknown as LoadCalls;

describe('frozenPreviewEnd', () => {
  it('is done when every record of the load would go, and when nothing was previewed', () => {
    expect(frozenPreviewEnd([preview(OBJECT)], undefined, LOAD)).toEqual({ exit: 0 });
    expect(frozenPreviewEnd([], CALLS, LOAD)).toEqual({ exit: 0 });
  });

  it('is partial, exit 3, for an account someone changed since, and says so', () => {
    const kept = { ...OBJECT, toDelete: 1, changedSince: 1, keptChanged: 1 };

    expect(frozenPreviewEnd([preview(kept)], undefined, LOAD)).toEqual({
      exit: 3,
      line:
        'a removal now would end partial, exit 3: 1 record(s) would stay (Account: 1 kept, ' +
        'changed since the load)',
    });
  });

  it('is partial for a call no answer came for, which a removal without a sweep leaves named', () => {
    expect(frozenPreviewEnd([preview(OBJECT)], CALLS, LOAD)).toEqual({
      exit: 3,
      line: expect.stringContaining('a call of the load no answer came for would stay named'),
    });
    expect(frozenPreviewEnd([preview(OBJECT)], CALLS, { ...LOAD, sweep: true }).exit).toBe(0);
  });

  it('is partial while the org may still be running a call of another load, and says so', () => {
    expect(frozenPreviewEnd([preview(OBJECT)], undefined, { ...LOAD, running: true })).toEqual({
      exit: 3,
      line:
        'a removal now would end partial, exit 3: the org may still be running a call of a ' +
        'load into the target',
    });
  });

  it('leaves out a Bulk API job, which a removal reads back and takes', () => {
    const job = { call: { objectApiName: 'Contact', job: '7505g00000000001AAA' } };
    const calls = { own: [{ stopped: job }], unnamed: [job] } as unknown as LoadCalls;

    expect(frozenPreviewEnd([preview(OBJECT)], calls, LOAD)).toEqual({ exit: 0 });
    expect(previewLeavesCalls(calls)).toBe(false);
  });

  it('is partial when a sweep it is asked would leave some, another load’s included', () => {
    const keeps: ForgeSweepListing = { ...LISTING, wouldEnd: { status: 'partial' } };
    const posted = [preview(OBJECT), listed(LISTING, keeps)];

    expect(listedSweeps(posted)).toEqual([LISTING, keeps]);
    expect(frozenPreviewEnd(posted, undefined, { ...LOAD, sweep: true })).toEqual({
      exit: 3,
      line: 'a removal now would end partial, exit 3: its sweep would not take all it is asked to',
    });
  });
});

describe('frozenPreviewEnd, the load’s own sweep said by its preview', () => {
  const sweepEnd: ForgeSweepWouldEnd = {
    status: 'failure',
    kept: [{ objectApiName: 'Account', keptChanged: 0, keptDependents: 1, heldBy: ['Contact'] }],
  };
  const known = { ...preview(OBJECT), payload: { preview: { objects: [OBJECT], sweepEnd } } };
  const line =
    'a removal now would end partial, exit 3: 1 record(s) its sweep finds would stay (Account: ' +
    '1 kept for records that stay (Contact))';

  it('counts what stays with a record of the load the removal keeps, which its list takes', () => {
    const posted = [listed({ ...LISTING, wouldEnd: { status: 'success' } }), known];

    expect(frozenPreviewEnd(posted, undefined, { ...LOAD, sweep: true })).toEqual({
      exit: 3,
      line,
    });
  });

  it('leaves the sweeps of the other loads to their lists', () => {
    const others: ForgeSweepListing = { ...LISTING, wouldEnd: { status: 'partial' } };
    const all = { ...known, payload: { preview: { objects: [OBJECT], sweepEnd: SUCCESS } } };

    expect(
      frozenPreviewEnd([listed(LISTING, others), all], undefined, { ...LOAD, sweep: true }).line,
    ).toBe('a removal now would end partial, exit 3: its sweep would not take all it is asked to');
  });
});

describe('frozenSweepListEnd', () => {
  it('ends as the sweeps it lists would', () => {
    const keeps: ForgeSweepListing = {
      ...LISTING,
      wouldEnd: { status: 'partial', kept: [{ objectApiName: 'Task', keptChanged: 1 }] },
    };

    expect(frozenSweepListEnd([listed(LISTING)])).toEqual({ exit: 0 });
    expect(frozenSweepListEnd([listed({ ...LISTING, refusal: 'No window.' })])).toEqual({
      exit: 3,
    });
    expect(frozenSweepListEnd([listed(LISTING, keeps)])).toEqual({
      exit: 3,
      line: expect.stringContaining('1 record(s) it finds would stay (Task: 1 kept'),
    });
  });
});

describe('previewLeavesCalls', () => {
  it('is true of a call of a load no removal reads, or of journals that could not be read', () => {
    const stopped = { call: { objectApiName: 'Contact' } };

    expect(previewLeavesCalls(undefined)).toBe(false);
    expect(previewLeavesCalls({ own: [], unnamed: [] })).toBe(false);
    expect(previewLeavesCalls({ own: [], unnamed: [stopped] } as unknown as LoadCalls)).toBe(true);
    expect(
      previewLeavesCalls({ own: [], unnamed: [], others: [stopped] } as unknown as LoadCalls),
    ).toBe(true);
    expect(previewLeavesCalls({ own: [], unnamed: [], unread: 'EACCES' })).toBe(true);
  });
});
