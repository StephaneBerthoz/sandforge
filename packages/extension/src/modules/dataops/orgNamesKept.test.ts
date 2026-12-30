import { beforeEach, describe, expect, it } from 'vitest';

import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import {
  nameTakenUnder,
  namesKeptOf,
  orgOfMasking,
  otherNamesOf,
  ranInAnotherOrg,
  setsOfOrg,
} from './orgNamesKept.js';
import { BackupSetStore } from './slices/backupSet.js';

const ORG = '00D000000000001AAA';
const REFRESHED = '00D000000000002AAA';

let store: ConfigStore;

beforeEach(() => {
  store = new ConfigStore(new InMemoryConfigStoreBackend());
  store.initialize();
});

function snapshot(id: string, orgId: string, organizationId?: string): void {
  store.set(`backup:${id}`, { operationId: id, orgId, organizationId }, 'backups');
  store.set(`backup:${id}:Contact`, [{ Id: '003', orgId: 'a record' }], 'backups');
}

function set(setId: string, orgId: string, organizationId?: string): void {
  new BackupSetStore(store).save({
    setId,
    kind: 'masking',
    state: 'open',
    orgId,
    ...(organizationId !== undefined ? { organizationId } : {}),
    templateId: 'tpl-1',
    size: 500,
    startedAt: '2026-12-01T19:00:00.000Z',
    lastActivityAt: '2026-12-01T20:00:00.000Z',
    requestsSpent: 1,
    objects: [],
  });
}

describe('the names a store keeps an org under', () => {
  it('are the alias given, its Organization Id, and each alias a snapshot or a set of it was taken under', () => {
    snapshot('op-1', 'uat', ORG);
    // The 15 characters of the same id.
    snapshot('op-2', 'uat-old', ORG.slice(0, 15));
    set('set-1', 'uat-set', ORG);
    snapshot('op-3', 'qa', REFRESHED);
    snapshot('op-4', 'unsaid');

    expect(namesKeptOf(store, { alias: 'uat', organizationId: ORG })).toEqual([
      'uat',
      ORG,
      'uat-old',
      'uat-set',
    ]);
    expect(namesKeptOf(store, { organizationId: REFRESHED })).toEqual([REFRESHED, 'qa']);
    // An org that did not say which it is is known by its alias alone.
    expect(namesKeptOf(store, { alias: 'uat', organizationId: undefined })).toEqual(['uat']);
  });

  it("give back a snapshot or a set by the name it was taken under, and by no other org's", () => {
    snapshot('op-1', 'uat', ORG);
    set('set-1', 'uat', ORG);
    snapshot('op-2', 'qa');
    const bis = { alias: 'uat-bis', organizationId: ORG };
    expect(nameTakenUnder(store, 'op-1', bis)).toBe('uat');
    expect(nameTakenUnder(store, 'set-1', bis)).toBe('uat');
    // One that does not say its org, one of another, one the store holds nothing of.
    expect(nameTakenUnder(store, 'op-2', bis)).toBe('uat-bis');
    const other = { alias: 'uat-bis', organizationId: REFRESHED };
    expect(nameTakenUnder(store, 'op-1', other)).toBe('uat-bis');
    expect(nameTakenUnder(store, 'gone', bis)).toBe('uat-bis');
    expect(nameTakenUnder(store, 'op-1', { alias: 'x', organizationId: undefined })).toBe('x');
  });

  it('tell a masking of the org by its snapshot, or by its set, whatever alias it was kept under', () => {
    snapshot('run-1-snapshot', 'uat', ORG);
    snapshot('run-2-snapshot', 'uat', REFRESHED);
    expect(orgOfMasking(store, { id: 'run-1' })).toBe(ORG);
    expect(orgOfMasking(store, { id: 'run-1', set: { organizationId: REFRESHED } })).toBe(
      REFRESHED,
    );
    expect(orgOfMasking(store, { id: 'run-3' })).toBeUndefined();

    const { names, holds } = otherNamesOf(store, { alias: 'uat-bis', organizationId: ORG });
    expect(names).toEqual([ORG, 'uat']);
    expect(holds({ id: 'run-1' })).toBe(true);
    expect(holds({ id: 'run-2' })).toBe(false);
    // It says nothing of its org: not taken for this one's under another name.
    expect(holds({ id: 'run-3' })).toBe(false);
    expect(otherNamesOf(store, { alias: 'uat', organizationId: undefined }).names).toEqual([]);
  });

  it('tell a masking of another org than the one that answers now, where both are known', () => {
    snapshot('run-1-snapshot', 'uat', ORG);
    const run = { id: 'run-1' };
    expect(ranInAnotherOrg(store, run, REFRESHED)).toEqual({ was: ORG, now: REFRESHED });
    // The panel knows an org by its 15 characters.
    expect(ranInAnotherOrg(store, run, REFRESHED.slice(0, 15))).toEqual({
      was: ORG.slice(0, 15),
      now: REFRESHED.slice(0, 15),
    });
    expect(ranInAnotherOrg(store, run, ORG.slice(0, 15))).toBeUndefined();
    expect(ranInAnotherOrg(store, run, undefined)).toBeUndefined();
    expect(ranInAnotherOrg(store, { id: 'run-3' }, REFRESHED)).toBeUndefined();
  });

  it('leave out the sets of slices of the org an alias named before', () => {
    set('set-1', 'uat', ORG);
    set('set-2', 'uat', REFRESHED);
    set('set-3', 'uat');
    const listed = setsOfOrg(store, ORG)
      .list('uat')
      .map(({ setId }) => setId);
    expect(listed.sort()).toEqual(['set-1', 'set-3']);
  });
});
