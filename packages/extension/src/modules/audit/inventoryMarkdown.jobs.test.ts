import { describe, expect, it } from 'vitest';
import type { OrgInventory } from '@sandforge/shared';

import { inventoryMarkdownOf } from './inventoryMarkdown.js';

/*
 * The attestation beside what may be left that no file counts: the call a
 * run stopped during, the Bulk API jobs it left unanswered, a lease whose
 * count is not known — by count alone, never an Id. Listed as "-", such a
 * row counted among what is left with nothing said of why.
 */

const JOB = '750000000000001AAA';

const inventory: OrgInventory = {
  readAt: '2026-12-04T12:00:00.000Z',
  rows: [
    {
      kind: 'seed',
      module: 'seed',
      surface: 'cli',
      runId: 'seed-cut',
      startedAt: '2026-12-01T10:00:00.000Z',
      state: 'unfinished',
      objects: [],
      inFlightCall: { objectApiName: 'Contact', rows: 20, at: '2026-12-01T10:01:00.000Z' },
      jobsUnanswered: [
        { job: JOB, objectApiName: 'Task', rows: 250, at: '2026-12-01T10:02:00.000Z' },
      ],
      takeBack: { command: { tool: 'seed', words: ['--remove', 'seed-cut', '--target', 'TGT'] } },
    },
    {
      kind: 'mute',
      module: 'mute',
      runId: 'killed-assigning',
      startedAt: '2026-12-01T09:00:00.000Z',
      state: 'unfinished',
      objects: [],
      leftUncounted: ['PermissionSetAssignment'],
      takeBack: {
        command: { tool: 'audit', words: ['--left', '--release-mute', '--org', 'TGT'] },
      },
    },
  ],
  notTracked: [],
  unread: [],
  panelRead: false,
  organizationIdKnown: true,
};

describe('the attestation, of what no file counts', () => {
  it('says the call, the jobs not read back and the uncounted lease by count, never the job’s Id', () => {
    const markdown = inventoryMarkdownOf(inventory, 'TGT');

    expect(markdown).toContain(
      'stopped during a call of 20 Contact row(s); 1 Bulk API job(s) not read back',
    );
    expect(markdown).toContain('PermissionSetAssignment: count unknown');
    expect(markdown).not.toContain(JOB);
  });
});
