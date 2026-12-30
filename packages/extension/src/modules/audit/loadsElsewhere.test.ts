import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AuditLogEntry } from '@sandforge/shared';

import { indexLoad, sasMarkOf } from '../frozendataset/otherSasLoads.js';
import { loadsElsewhere, loadsElsewhereWords } from './loadsElsewhere.js';

const ORG = '00D000000000001AAA';
const OTHER = '00D000000000002AAA';

let journalRoot: string;

beforeEach(() => {
  journalRoot = mkdtempSync(join(tmpdir(), 'sandforge-loads-elsewhere-'));
});

afterEach(() => {
  rmSync(journalRoot, { recursive: true, force: true });
});

const trailed = (over: Partial<AuditLogEntry> = {}): AuditLogEntry => ({
  id: 'entry-1',
  action: 'frozen_load',
  module: 'frozen',
  timestamp: '2026-12-02T10:00:00.000Z',
  outcome: 'success',
  details: { sas: sasMarkOf('/sas/panel') },
  ...over,
});

describe('the Frozen loads of a sas the inventory does not read', () => {
  it('are one unread store: how many folders hold them, and when the last ended, never a path', () => {
    for (const [sas, endedAt] of [
      ['/sas/one', '2026-11-20T10:00:00.000Z'],
      ['/sas/one', '2026-12-01T10:00:00.000Z'],
      ['/sas/two', '2026-11-28T10:00:00.000Z'],
    ] as const) {
      indexLoad(journalRoot, { organizationId: ORG, sas: sasMarkOf(sas), endedAt });
    }

    const unread = loadsElsewhere({
      journalRoot,
      organizationId: ORG,
      trail: [trailed()],
      read: new Set(),
    });

    expect(unread).toEqual([
      {
        store: 'sas',
        folder: 'elsewhere',
        reason: '3 other folder(s), the last load on 2026-12-02 UTC',
        loads: { folders: 3, lastAt: '2026-12-02T10:00:00.000Z' },
      },
    ]);
  });

  it('are none when their sas is read, of another org, a replay’s, stopped before it wrote, or recorded with no mark', () => {
    indexLoad(journalRoot, {
      organizationId: ORG,
      sas: sasMarkOf('/sas/read'),
      endedAt: '2026-12-01T10:00:00.000Z',
    });
    indexLoad(journalRoot, {
      organizationId: OTHER,
      sas: sasMarkOf('/sas/of another org'),
      endedAt: '2026-12-01T10:00:00.000Z',
    });

    expect(
      loadsElsewhere({
        journalRoot,
        organizationId: ORG,
        trail: [
          trailed({ action: 'checkpoint_replay' }),
          trailed({ outcome: 'stopped' }),
          trailed({ details: {} }),
        ],
        read: new Set([sasMarkOf('/sas/read')]),
      }),
    ).toEqual([]);
  });

  it('are said by how many folders hold them and their last date, on one line', () => {
    expect(loadsElsewhereWords({ folders: 2, lastAt: 'unused' }, '2026-12-02 10:00')).toBe(
      'Frozen loads into the org are recorded in 2 other sas folder(s), the last on 2026-12-02 ' +
        '10:00, and what they created is not listed',
    );
  });

  it('are those of the trail alone for an org whose Organization Id is not known', () => {
    indexLoad(journalRoot, {
      organizationId: ORG,
      sas: sasMarkOf('/sas/one'),
      endedAt: '2026-12-01T10:00:00.000Z',
    });

    expect(loadsElsewhere({ journalRoot, trail: [], read: new Set() })).toEqual([]);
    expect(loadsElsewhere({ journalRoot, trail: [trailed()], read: new Set() })).toHaveLength(1);
  });
});
