import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { InventoryRow, OrgInventory } from '@sandforge/shared';

import { inventoryMarkdownOf } from './inventoryMarkdown.js';

/*
 * The attestation of what SandForge left in an org: runs, objects, counts and
 * dates, and how each is taken back — never an Id, a path, a username or a
 * value.
 */

const RUN_FILE = join('/home', 'someone', '.sandforge', 'seed-runs', 'seed-1.ndjson');

const seed: InventoryRow = {
  kind: 'seed',
  module: 'seed',
  surface: 'cli',
  runId: 'seed-1',
  startedAt: '2026-12-01T10:00:00.000Z',
  endedAt: '2026-12-01T10:05:00.000Z',
  state: 'ended',
  objects: [{ objectApiName: 'Contact', left: 2, present: 1, notFound: 1 }],
  takeBack: {
    command: { tool: 'seed', words: ['--remove', RUN_FILE, '--target', 'TGT', '--preview'] },
  },
};

const inventory = (over: Partial<OrgInventory> = {}): OrgInventory => ({
  readAt: '2026-12-04T12:00:00.000Z',
  rows: [
    seed,
    {
      kind: 'environment',
      module: 'env',
      surface: 'env',
      runId: 'qa',
      endedAt: '2026-12-02T10:00:00.000Z',
      state: 'ended',
      objects: [{ objectApiName: 'Account', left: 3 }],
      resources: [{ name: 'accounts', kind: 'seed', status: 'applied' }],
      runs: [{ ...seed, runId: 'env-seed', surface: 'env', takeBack: {} }],
      takeBack: { command: { tool: 'env', words: ['destroy', '--org', 'TGT'] } },
    },
    {
      kind: 'seed',
      module: 'seed',
      surface: 'cli',
      runId: 'writing',
      state: 'running',
      objects: [{ objectApiName: 'Case', left: 9 }],
      takeBack: { none: 'running' },
    },
  ],
  localCopies: { checkpoints: 1, rewinds: 0, snapshots: 2, backups: 0, environments: 0 },
  notTracked: [
    {
      module: 'autopilot',
      surface: 'cli',
      at: '2026-12-03T15:00:00.000Z',
      objects: [{ objectApiName: 'Account', created: 3 }],
      hint: { tool: 'cleanup', words: ['--target', 'TGT', '--since', '2026-12-03', '--dry-run'] },
    },
  ],
  unread: [
    { store: 'users', folder: join('/home', 'someone', '.sandforge', 'users'), reason: 'EACCES' },
  ],
  panelRead: false,
  organizationIdKnown: true,
  recount: { requests: 2, maxRequests: 50, at: '2026-12-04T12:01:00.000Z' },
  ...over,
});

describe('inventoryMarkdownOf', () => {
  it('says what is left as this machine keeps it, runs that run now apart from what is left', () => {
    const text = inventoryMarkdownOf(inventory(), 'TGT');

    expect(text).toContain('# What SandForge left in TGT');
    expect(text).toContain('As this machine keeps it on 2026-12-04 12:00 UTC.');
    expect(text).toContain(
      'The runs of the VS Code panel, kept in its own storage, are not read here',
    );
    expect(text).toContain('**Left: 2 run(s), 5 record(s).**');
    expect(text).toContain('Contact 2 (1 present, 1 not found)');
    expect(text).toContain('`sandforge seed --remove`');
    expect(text).toContain('| ↳ seed | env | env-seed |');
    expect(text).toContain('| running now |');
    expect(text).toContain('Read in the org on 2026-12-04 12:01 UTC: 2 request(s), of 50 allowed.');
    expect(text).toContain('- autopilot (cli), 2026-12-03 15:00 UTC: created Account 3');
    expect(text).toContain('1 checkpoint(s)');
    expect(text).toContain('- users: EACCES');
  });

  it('holds no path, no Id, no username and no Organization Id', () => {
    const text = inventoryMarkdownOf(inventory(), 'the org');

    expect(text).not.toContain(RUN_FILE);
    expect(text).not.toContain('.sandforge');
    expect(text).not.toContain('@');
    expect(text).not.toContain('00D');
    expect(text).not.toMatch(/\b[0-9a][0-9A-Za-z]{14}(?:[0-9A-Za-z]{3})?\b/);
  });

  it('says an Autopilot run into a production org is deleted in the org itself', () => {
    const takeBack = { none: 'production' as const };
    const text = inventoryMarkdownOf(
      inventory({ rows: [{ ...seed, module: 'autopilot', takeBack }], notTracked: [], unread: [] }),
      'PROD',
    );

    expect(text).toContain('| hand, in the org itself: a production org |');
  });

  it('keeps a pipe or a final backslash of a run inside its cell', () => {
    const text = inventoryMarkdownOf(
      inventory({ rows: [{ ...seed, runId: 'a|b\\' }], notTracked: [], unread: [] }),
      'TGT',
    );

    expect(text).toContain('| seed | cli | a\\|b\\\\ |');
  });

  it('never says nothing is left while a run runs: nothing found apart from it, known once it ends', () => {
    const text = inventoryMarkdownOf(
      inventory({
        rows: [{ ...seed, state: 'running', takeBack: { none: 'running' } }],
        recount: undefined,
        notTracked: [],
        unread: [],
      }),
      'TGT',
    );

    expect(text).not.toContain('**Nothing left**, as this machine keeps it.');
    expect(text).toContain(
      '**Nothing left was found** apart from 1 run(s) running now: what they leave is known once they end.',
    );
  });

  it('counts what a clone filled of relations it did not make', () => {
    const clone: InventoryRow = { ...seed, kind: 'forge', module: 'forge', objects: [] };
    const text = inventoryMarkdownOf(
      inventory({ rows: [{ ...clone, relationsLeft: 2 }], recount: undefined }),
      'TGT',
    );

    expect(text).toContain(
      '| 2 relation(s) of contacts it did not make, still holding what it filled |',
    );
  });

  it('says of what a run left in a production org that it is deleted there by hand, no command named', () => {
    const text = inventoryMarkdownOf(
      inventory({
        rows: [{ ...seed, takeBack: { page: 'seed', none: 'production' } }],
        recount: undefined,
      }),
      'TGT',
    );

    // Under the column Deleted or given back by.
    expect(text).toContain('| hand, in the org itself: a production org |');
    expect(text).not.toContain('sandforge seed --remove');
    expect(text).not.toContain('Seed page');
  });

  it('says nothing is left when nothing is', () => {
    const text = inventoryMarkdownOf(
      inventory({ rows: [], recount: undefined, notTracked: [], unread: [] }),
      'TGT',
    );

    expect(text).toContain('**Nothing left**, as this machine keeps it.');
    expect(text).not.toContain('| Module |');
  });
});
