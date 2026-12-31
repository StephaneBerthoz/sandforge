import { describe, expect, it } from 'vitest';
import { actNoteKeys } from '@sandforge/shared';
import { callsLookedForNotices } from './callsLookedForNotices.js';
import type { InFlightReconciliation } from './ForgeInFlight.js';

const ORG = 'Maple UAT';
const NONE: InFlightReconciliation = {
  calls: 0,
  found: [],
  notFound: [],
  uncertain: [],
  unread: [],
};
const rows = (objectApiName: string, count: number) => ({ objectApiName, rows: count });
/** A run stopped with calls out, of each kind of end a look for their rows gives. */
const LOOKED: InFlightReconciliation = {
  ...NONE,
  calls: 3,
  heard: [rows('Account', 5)],
  found: [rows('Contact', 12), rows('Case', 3)],
  notFound: [rows('Lead', 2)],
  unread: [{ objectApiName: 'Asset', reason: 'INVALID_TYPE' }],
  keptOutOfJobs: [rows('Contact', 1)],
  alike: [
    { objectApiName: 'Contact', ids: Array.from({ length: 12 }, (_, at) => `0030000000000${at}`) },
  ],
  untold: [rows('Case', 4)],
  unattributed: [rows('Task', 6)],
  keyMissing: '/runs/j1.ndjson.key.json',
};
const said = (reconciled: InFlightReconciliation, before: 'resume' | 'removal') =>
  callsLookedForNotices(reconciled, ORG, before);

describe('callsLookedForNotices', () => {
  it('says nothing of a run that left no call out', () => {
    expect(said(NONE, 'removal')).toEqual([]);
  });

  it('counts each object of what was found, and names ten of the records held alike', () => {
    const notices = said(LOOKED, 'removal');
    const of = (what: string) => notices.find(({ code }) => code === `actNotes.calls.${what}`);
    expect(of('lookedFor')?.params).toEqual({ count: 3, org: ORG });
    expect(of('foundRemoval')?.params).toEqual({ org: ORG, each: '12 Contact, 3 Case' });
    expect(of('alike')?.params).toMatchObject({
      count: 12,
      object: 'Contact',
      ids: expect.stringMatching(/^(?:\d+, ){10}and 2 more$/),
    });
    expect(of('objectUnread')?.params).toEqual({ object: 'Asset', org: ORG, why: 'INVALID_TYPE' });
    expect(of('keyMissingRemoval')?.params).toEqual({ path: '/runs/j1.ndjson.key.json' });
    // No sentence is left with a name in the place of what it holds.
    for (const { message } of notices) expect(message).not.toMatch(/\{\{|undefined/);
  });

  it('says what a resume does with what it found, where a removal deletes it', () => {
    const codes = said(LOOKED, 'resume').map(({ code }) => code);
    expect(codes).toContain('actNotes.calls.foundResume');
    expect(codes.filter((code) => code.endsWith('Removal'))).toEqual([]);
  });

  it('says each thing there is to say of such calls, one act or the other', () => {
    const codes = [...said(LOOKED, 'resume'), ...said(LOOKED, 'removal')].map(({ code }) => code);
    const keys = actNoteKeys().filter((key) => key.startsWith('actNotes.calls.'));
    expect([...new Set(codes)].sort()).toEqual(keys);
  });

  it('leaves the records other runs may have written to what the page says of them', () => {
    const [alike] = LOOKED.alike ?? [];
    const beside = said(
      { ...NONE, calls: 1, alike: [{ ...alike, runs: [{ action: 'sync_execute' }] }] },
      'removal',
    );
    expect(beside.map(({ code }) => code)).toEqual(['actNotes.calls.lookedFor']);
  });
});
