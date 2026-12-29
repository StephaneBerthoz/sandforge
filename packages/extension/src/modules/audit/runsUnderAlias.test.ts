import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuditLogEntry } from '@sandforge/shared';

import {
  aliasesSeen,
  mayBeOfOrg,
  namesNoOrgId,
  namedNow,
  orgOfRun,
  underItsOrg,
  type AliasSeen,
} from './runsUnderAlias.js';

/** The org the alias names now, and the one it named before it was given to it. */
const NOW = '00D000000000001AAA';
const BEFORE = '00D000000000002AAA';

const at = (time: string): number => Date.parse(`2026-12-${time}:00.000Z`);

/** A restore as 1.95 filed it: its org named by the alias alone. */
const restore = (over: Partial<AuditLogEntry> = {}): AuditLogEntry => ({
  id: 'e-restore',
  action: 'backup_restore',
  module: 'dataops',
  orgId: 'UAT',
  orgAlias: 'UAT',
  outcome: 'success',
  objects: [],
  details: {},
  timestamp: '2026-12-10T10:00:00.000Z',
  ...over,
});

const seen = (organizationId: string, time: string, alias = 'UAT'): AliasSeen => ({
  alias,
  organizationId,
  at: at(time),
});

describe('orgOfRun', () => {
  const told = (organizationId: string) => ({ organizationId, deduced: false });
  const deduced = (organizationId: string) => ({ organizationId, deduced: true });

  it('tells the org the alias was last seen to name before the run, when it named no other since', () => {
    expect(orgOfRun(restore(), [seen(NOW, '09T10:00')])).toEqual(told(NOW));
    expect(orgOfRun(restore(), [seen(NOW, '09T10:00'), seen(NOW, '20T10:00')])).toEqual(told(NOW));
    // Of several before it, the last.
    expect(orgOfRun(restore(), [seen(NOW, '09T10:00'), seen(BEFORE, '01T10:00')])).toEqual(
      told(NOW),
    );
  });

  it('only deduces it when the alias was given to another org since: when, nothing says', () => {
    expect(orgOfRun(restore(), [seen(BEFORE, '09T10:00'), seen(NOW, '11T10:00')])).toEqual(
      deduced(BEFORE),
    );
  });

  it('only deduces it from what the alias was first seen to name after the run, past the hour', () => {
    expect(orgOfRun(restore(), [seen(BEFORE, '28T10:00'), seen(NOW, '11T10:00')])).toEqual(
      deduced(NOW),
    );
    // A run that ended beside it says it.
    expect(orgOfRun(restore(), [seen(NOW, '10T10:40')])).toEqual(told(NOW));
  });

  it('tells nothing from what a window names now, a username aside, which is one org’s alone', () => {
    const window = [{ alias: 'UAT', username: 'user@example.com', orgId: NOW }];
    // Ten minutes after the run, or years: the alias may have been given to it since.
    for (const time of ['10T10:10', '28T10:00']) {
      expect(orgOfRun(restore(), namedNow(window, at(time)))).toEqual(deduced(NOW));
      expect(
        orgOfRun(
          restore({ orgId: 'user@example.com', orgAlias: undefined }),
          namedNow(window, at(time)),
        ),
      ).toEqual(told(NOW));
    }
  });

  it('gives none when the alias was seen to name another within the hour after the run', () => {
    expect(orgOfRun(restore(), [seen(BEFORE, '09T10:00'), seen(NOW, '10T10:40')])).toBeUndefined();
    expect(orgOfRun(restore(), [seen(BEFORE, '09T10:00'), seen(BEFORE, '10T10:40')])).toEqual(
      told(BEFORE),
    );
  });

  it('gives none when no run and no snapshot says what the alias named', () => {
    expect(orgOfRun(restore(), [])).toBeUndefined();
    expect(orgOfRun(restore(), [seen(NOW, '09T10:00', 'PREPROD')])).toBeUndefined();
  });

  it('takes the org a masking says answered it, and the one an org named by a username is shown as', () => {
    const others = [seen(BEFORE, '09T10:00')];
    expect(orgOfRun(restore({ details: { organizationId: NOW } }), others)).toEqual(told(NOW));
    expect(orgOfRun(restore({ orgId: 'user@example.com', orgAlias: NOW }), others)).toEqual(
      told(NOW),
    );
  });
});

describe('aliasesSeen', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-alias-seen-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const store = (values: Record<string, unknown>): void => {
    mkdirSync(join(dir, 'backups'), { recursive: true });
    const entries = Object.entries(values).map(([key, value]) => [
      key,
      { value: JSON.stringify(value), category: 'backups' },
    ]);
    writeFileSync(
      join(dir, 'backups', 'snapshots.json'),
      JSON.stringify(Object.fromEntries(entries)),
    );
  };

  it('reads what each run of the trail names its orgs by, as it began and as it ended', () => {
    const clone = restore({
      action: 'forge_execute',
      orgId: NOW,
      sourceOrgId: BEFORE,
      sourceOrgAlias: 'PROD',
      details: { startedAt: '2026-12-10T09:30:00.000Z' },
    });

    expect(aliasesSeen([clone, restore()], dir)).toEqual([
      seen(NOW, '10T09:30'),
      seen(NOW, '10T10:00'),
      seen(BEFORE, '10T09:30', 'PROD'),
      seen(BEFORE, '10T10:00', 'PROD'),
    ]);
  });

  it('reads the snapshots and the sets of slices of the command lines’ store', () => {
    store({
      'backup:op-1': { orgId: 'UAT', organizationId: NOW, timestamp: '2026-12-09T10:00:00.000Z' },
      'backup:op-1:Contact': [{ Id: '003000000000001AAA' }],
      'backup-set:s-1': {
        orgId: 'UAT',
        organizationId: BEFORE,
        startedAt: '2026-12-08T10:00:00.000Z',
      },
      // Taken by a version that kept no Organization Id: it tells nothing.
      'backup:op-0': { orgId: 'UAT', timestamp: '2026-12-01T10:00:00.000Z' },
    });

    expect(aliasesSeen([], dir)).toEqual([seen(NOW, '09T10:00'), seen(BEFORE, '08T10:00')]);
  });

  it('reads nothing of a store that is not there, or that does not read', () => {
    expect(aliasesSeen([], dir)).toEqual([]);
    store({});
    writeFileSync(join(dir, 'backups', 'snapshots.json'), '{"half":');
    expect(aliasesSeen([], dir)).toEqual([]);
  });
});

describe('underItsOrg', () => {
  it('gives a run filed under an alias under the Organization Id it is told, the alias beside', () => {
    const entry = restore({ orgAlias: undefined });
    expect(namesNoOrgId(entry)).toBe(true);
    expect(underItsOrg(entry, [seen(NOW, '09T10:00')])).toMatchObject({
      orgId: NOW,
      orgAlias: 'UAT',
    });
  });

  it('leaves as it is one nothing tells, one two orgs may be, and one filed under an id', () => {
    const both = [seen(BEFORE, '09T10:00'), seen(NOW, '10T10:40')];
    const filed = restore({ orgId: BEFORE });
    expect(underItsOrg(restore(), [])).toEqual(restore());
    expect(underItsOrg(restore(), both)).toEqual(restore());
    expect(underItsOrg(filed, [seen(NOW, '09T10:00')])).toBe(filed);
    expect(namesNoOrgId(filed)).toBe(false);
  });

  it('leaves under its alias a run whose org is only deduced, and says which it may be', () => {
    const given = underItsOrg(restore(), [seen(NOW, '20T10:00')]);
    expect(given).toEqual({ ...restore(), likelyOrgId: NOW });
    // Told again from what more is known, and never from what was deduced before.
    expect(underItsOrg(given, [seen(BEFORE, '09T10:00')])).toEqual(restore({ orgId: BEFORE }));
    expect(underItsOrg(given, [])).toEqual(restore());
  });

  it('names no org by a username', () => {
    const entry = restore({
      orgId: 'user@example.com',
      orgAlias: undefined,
      details: { organizationId: NOW },
    });
    const given = underItsOrg(entry, []);
    expect(given.orgId).toBe(NOW);
    expect(given).not.toHaveProperty('orgAlias', 'user@example.com');
  });
});

describe('mayBeOfOrg', () => {
  it('counts a run for the org it is told, for either of two, and for any when nothing tells it', () => {
    const both = [seen(BEFORE, '09T10:00'), seen(NOW, '10T10:40')];
    expect(mayBeOfOrg(restore(), [NOW], [seen(NOW, '09T10:00')])).toBe(true);
    expect(mayBeOfOrg(restore(), [NOW.slice(0, 15)], both)).toBe(true);
    expect(mayBeOfOrg(restore(), [BEFORE], both)).toBe(true);
    expect(mayBeOfOrg(restore(), [NOW], [])).toBe(true);
  });

  it('counts a run for both orgs its alias was seen to name around it, however long after it the second', () => {
    const since = [seen(BEFORE, '09T10:00'), seen(NOW, '20T10:00')];
    expect(mayBeOfOrg(restore(), [NOW], since)).toBe(true);
    expect(mayBeOfOrg(restore(), [BEFORE], since)).toBe(true);
    // Listed under one all the same: the last its alias named before it.
    expect(orgOfRun(restore(), since)?.organizationId).toBe(BEFORE);
  });

  it('counts a run whose alias was seen on one side of it alone, to name another org', () => {
    expect(mayBeOfOrg(restore(), [NOW], [seen(BEFORE, '09T10:00')])).toBe(true);
    expect(mayBeOfOrg(restore(), [NOW], [seen(BEFORE, '11T10:00')])).toBe(true);
  });

  it('leaves out one whose alias named another org before it and still did after', () => {
    const still = [seen(BEFORE, '09T10:00'), seen(BEFORE, '11T10:00'), seen(NOW, '20T10:00')];
    expect(mayBeOfOrg(restore(), [NOW], still)).toBe(false);
    expect(mayBeOfOrg(restore(), [BEFORE], still)).toBe(true);
  });

  it('leaves out one whose entry says another org, and one filed under another id', () => {
    const told = restore({ details: { organizationId: BEFORE } });
    expect(mayBeOfOrg(told, [NOW], [seen(NOW, '09T10:00'), seen(NOW, '11T10:00')])).toBe(false);
    expect(mayBeOfOrg(restore({ orgId: BEFORE }), [NOW], [])).toBe(false);
    expect(mayBeOfOrg(restore({ orgId: undefined }), [NOW], [])).toBe(false);
  });
});
