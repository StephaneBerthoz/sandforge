/**
 * The two orgs the pairs of a configuration are kept between: told by the
 * Organization Id of each where a run knew it, by the names it gave them
 * otherwise, whichever aliases a later run gives the same orgs.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunOrgs } from './runOrganization.js';
import { SYNC_LINKS_DIR, SyncIdMap, nodeSyncIdMap, savedConfigIdMap } from './SyncIdMap.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const org = (n: number): string => fakeId('00D', n);
/** The pair of the `n`th account, and its key once read. */
const pair = (n: number): [string, string] => [fakeId('001', n), fakeId('001', 900 + n)];
const key = (n: number): string => fakeId('001', n).slice(0, 15);

const FIRST = { sourceOrgId: 'prod', targetOrgId: 'uat' };
const IDS = { sourceOrganizationId: org(1), targetOrganizationId: org(2) };
const NAMED: RunOrgs = { ...FIRST, ...IDS };
/** The same two orgs, by other aliases. */
const RENAMED: RunOrgs = { sourceOrgId: 'ci-prod', targetOrgId: 'ci-uat', ...IDS };
/** The same aliases, the sandbox refreshed since. */
const REFRESHED: RunOrgs = { ...NAMED, targetOrganizationId: org(3) };

describe('the orgs the pairs of a configuration are kept between', () => {
  let dir: string;
  const file = () => join(dir, SYNC_LINKS_DIR, 'cfg-1.ndjson');
  const lines = () =>
    readFileSync(file(), 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  /** The lines a version that kept the names alone wrote. */
  const keptByName = (...written: object[]) => {
    mkdirSync(join(dir, SYNC_LINKS_DIR), { recursive: true });
    writeFileSync(file(), written.map((line) => `${JSON.stringify(line)}\n`).join(''));
  };
  const keys = async (orgs: RunOrgs) => [...(await nodeSyncIdMap(dir).load('cfg-1', orgs)).keys()];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-links-orgs-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('are found under other aliases of the same two orgs, and written over under them', async () => {
    const map = nodeSyncIdMap(dir);
    await map.record('cfg-1', NAMED, 'Account', [pair(1), pair(2)]);
    await map.record('cfg-1', RENAMED, 'Account', [[pair(1)[0], fakeId('001', 950)]]);

    for (const orgs of [NAMED, RENAMED]) {
      const read = await map.load('cfg-1', orgs);
      expect([...read]).toEqual([
        [key(2), pair(2)[1]],
        [key(1), fakeId('001', 950)],
      ]);
    }
    // The panel names its orgs by these ids, and keeps neither of them twice.
    const panel = { sourceOrgId: org(1), targetOrgId: org(2) };
    expect(await keys(panel)).toEqual([key(2), key(1)]);
    await map.record('cfg-1', panel, 'Account', [pair(3)]);
    expect(lines().at(-1)).toEqual({ s: org(1), t: org(2), o: 'Account', p: [pair(3)] });
    expect(await keys(RENAMED)).toEqual([key(2), key(1), key(3)]);
  });

  it('are found by an id of fifteen characters too, as a session may say it', async () => {
    await nodeSyncIdMap(dir).record('cfg-1', NAMED, 'Account', [pair(1)]);

    expect(
      await keys({ ...RENAMED, targetOrganizationId: IDS.targetOrganizationId.slice(0, 15) }),
    ).toEqual([key(1)]);
  });

  it('are not those of another org the alias names since, nor of one that had its alias', async () => {
    const map = nodeSyncIdMap(dir);
    await map.record('cfg-1', NAMED, 'Account', [pair(1)]);

    expect(await keys(REFRESHED)).toEqual([]);

    // Its own, once it has some; the first org's are found once an alias names it again.
    await map.record('cfg-1', REFRESHED, 'Account', [[pair(1)[0], fakeId('001', 950)]]);
    expect([...(await map.load('cfg-1', REFRESHED)).values()]).toEqual([fakeId('001', 950)]);
    expect([...(await map.load('cfg-1', RENAMED)).values()]).toEqual([pair(1)[1]]);
  });

  describe('from a source refreshed since, whose records keep their ids', () => {
    const since: RunOrgs = { ...NAMED, sourceOrganizationId: org(4) };
    const sinceRenamed: RunOrgs = { ...since, sourceOrgId: 'ci-prod', targetOrgId: 'ci-uat' };

    it('are found under the alias it keeps, and the last copy of a record stands', async () => {
      const map = nodeSyncIdMap(dir);
      await map.record('cfg-1', NAMED, 'Account', [pair(1), pair(2)]);

      expect(await keys(since)).toEqual([key(1), key(2)]);
      // Not under one it never had, nor into another target.
      expect(await keys({ ...since, sourceOrgId: 'eu' })).toEqual([]);
      expect(await keys({ ...since, targetOrganizationId: org(3) })).toEqual([]);

      await map.record('cfg-1', since, 'Account', [[pair(1)[0], fakeId('001', 950)]]);
      expect([...(await map.load('cfg-1', since))]).toEqual([
        [key(2), pair(2)[1]],
        [key(1), fakeId('001', 950)],
      ]);
    });

    it('are found under its other aliases once a run under the first said which org it named', async () => {
      const map = nodeSyncIdMap(dir);
      await map.record('cfg-1', NAMED, 'Account', [pair(1)]);
      expect(await keys(sinceRenamed)).toEqual([]);

      await map.sayOrgs('cfg-1', since);

      expect(lines().at(-1)).toEqual({ s: 'prod', t: 'uat', si: org(4), ti: org(2), n: true });
      expect(await keys(sinceRenamed)).toEqual([key(1)]);
      expect((await map.withSources('cfg-1', sinceRenamed)).sourcesBefore).toEqual([
        { sourceOrgId: 'prod', sourceOrganizationId: org(4) },
        { sourceOrgId: 'prod', sourceOrganizationId: org(1) },
      ]);
      // Said once.
      await map.sayOrgs('cfg-1', since);
      expect(lines()).toHaveLength(2);
    });

    it('are found when it was refreshed under an alias a run copied nothing under', async () => {
      const map = nodeSyncIdMap(dir);
      await map.record('cfg-1', NAMED, 'Account', [pair(1)]);
      await map.sayOrgs('cfg-1', RENAMED);

      expect(await keys(sinceRenamed)).toEqual([key(1)]);
    });

    it('are found so through a compaction, which writes them once', async () => {
      const map = new SyncIdMap({ ...depsOf(nodeSyncIdMap(dir)), compactBytes: 1 });
      await map.record('cfg-1', NAMED, 'Account', [pair(1)]);
      await map.sayOrgs('cfg-1', since);
      await map.record('cfg-1', sinceRenamed, 'Account', [pair(2)]);

      const written = lines();
      expect(written.map((line) => [line.s, line.si, line.n])).toEqual([
        ['prod', org(4), true],
        ['prod', org(1), undefined],
        ['ci-prod', org(4), undefined],
      ]);
      expect(await keys(sinceRenamed)).toEqual([key(1), key(2)]);
      expect(await keys(NAMED)).toEqual([key(1), key(2)]);
    });

    it('owe it a lookup, paid under another of its aliases, and are forgotten with a run of before', async () => {
      const map = nodeSyncIdMap(dir);
      const owed = { target: pair(1)[1], field: 'ParentId', parent: fakeId('001', 5) };
      await map.record('cfg-1', NAMED, 'Account', [pair(1)], false, [owed]);
      await map.sayOrgs('cfg-1', since);
      const of = async (orgs: RunOrgs) => (await map.owed('cfg-1', orgs)).get('Account') ?? [];
      expect(await of(since)).toHaveLength(1);

      await map.settleOwed('cfg-1', sinceRenamed, 'Account', [owed]);
      expect(await of(NAMED)).toEqual([]);

      await map.record('cfg-1', sinceRenamed, 'Account', [pair(2)]);
      expect(await map.forget('cfg-1', NAMED, [pair(1)[1], pair(2)[1]])).toBe(2);
      expect(await keys(since)).toEqual([]);
    });
  });

  it('are found under their names alone where an earlier version kept no id', async () => {
    keptByName({ s: 'prod', t: 'uat', o: 'Account', p: [pair(1)] });

    expect(await keys(FIRST)).toEqual([key(1)]);
    expect(await keys(NAMED)).toEqual([key(1)]);
    expect(await keys(RENAMED)).toEqual([]);
    expect([...(await nodeSyncIdMap(dir).namesOf('cfg-1'))]).toEqual([
      [expect.objectContaining(FIRST), 1],
    ]);
  });

  it('are found under any alias once a run under the names of an earlier version said their ids', async () => {
    keptByName({ s: 'prod', t: 'uat', o: 'Account', p: [pair(1)] });
    const map = nodeSyncIdMap(dir);

    await map.sayOrgs('cfg-1', NAMED);

    expect(await keys(RENAMED)).toEqual([key(1)]);
    expect(await keys(REFRESHED)).toEqual([]);
    // Said once: the next run adds nothing.
    expect(lines()).toHaveLength(2);
    await map.sayOrgs('cfg-1', NAMED);
    await map.sayOrgs('cfg-1', REFRESHED);
    expect(lines()).toHaveLength(2);
  });

  it('are found under any alias once a run under the names of an earlier version wrote some', async () => {
    keptByName({ s: 'prod', t: 'uat', o: 'Account', p: [pair(1)] });
    await nodeSyncIdMap(dir).record('cfg-1', NAMED, 'Account', [pair(2)]);

    expect(await keys(RENAMED)).toEqual([key(1), key(2)]);
  });

  it('writes nothing to say the orgs of a configuration that kept no pair, or of a run that knows no id', async () => {
    const map = nodeSyncIdMap(dir);
    await map.sayOrgs('cfg-1', NAMED);
    expect((await map.namesOf('cfg-1')).size).toBe(0);
    keptByName({ s: 'prod', t: 'uat', o: 'Account', p: [pair(1)] });
    await map.sayOrgs('cfg-1', FIRST);
    // Nor of another run's orgs.
    await map.sayOrgs('cfg-1', RENAMED);
    expect(lines()).toHaveLength(1);
  });

  it('keep their ids through a compaction, those of an earlier version as said since', async () => {
    keptByName({ s: 'prod', t: 'uat', o: 'Account', p: [pair(1)] });
    const map = new SyncIdMap({ ...depsOf(nodeSyncIdMap(dir)), compactBytes: 1 });
    await map.sayOrgs('cfg-1', NAMED);
    await map.record('cfg-1', RENAMED, 'Account', [pair(2)]);

    expect(lines()).toEqual([
      { s: 'prod', t: 'uat', si: org(1), ti: org(2), o: 'Account', p: [pair(1)] },
      { s: 'ci-prod', t: 'ci-uat', si: org(1), ti: org(2), o: 'Account', p: [pair(2)] },
    ]);
    expect(await keys(NAMED)).toEqual([key(1), key(2)]);
    expect(await keys(REFRESHED)).toEqual([]);
  });

  it('are read of a line whose id is not one by the names it gives', async () => {
    keptByName({ s: 'prod', t: 'uat', si: 'nope', ti: 7, o: 'Account', p: [pair(1)] });

    expect(await keys(NAMED)).toEqual([key(1)]);
    expect(await keys(RENAMED)).toEqual([]);
  });

  it('are read by a version that knows nothing of the ids as the pairs it wrote', async () => {
    const map = nodeSyncIdMap(dir);
    await map.record('cfg-1', NAMED, 'Account', [pair(1)]);

    // What such a version reads of a line, whatever else it holds.
    expect(lines()[0]).toMatchObject({ s: 'prod', t: 'uat', o: 'Account', p: [pair(1)] });
  });

  it('have the pairs of a removal forgotten, whichever alias kept them and whether its run says its source', async () => {
    const map = nodeSyncIdMap(dir);
    await map.record('cfg-1', NAMED, 'Account', [pair(1)]);
    await map.record('cfg-1', RENAMED, 'Account', [pair(2), pair(3)]);
    await map.record('cfg-1', REFRESHED, 'Account', [pair(1)]);

    // The summary of a run of an earlier version: its source by its alias alone.
    const removed = { ...FIRST, targetOrganizationId: org(2) };
    expect(await map.forget('cfg-1', removed, [pair(1)[1], pair(2)[1]])).toBe(2);

    expect(await keys(NAMED)).toEqual([key(3)]);
    // The other org's, of the same ids, stay.
    expect(await keys(REFRESHED)).toEqual([key(1)]);
  });

  it('owe a lookup under any alias, paid and given back under another', async () => {
    const map = nodeSyncIdMap(dir);
    const owed = { target: pair(1)[1], field: 'ParentId', parent: fakeId('001', 5) };
    await map.record('cfg-1', NAMED, 'Account', [pair(1)], false, [
      { ...owed, source: pair(1)[0] },
    ]);
    const of = async (orgs: RunOrgs) => (await map.owed('cfg-1', orgs)).get('Account') ?? [];
    expect(await of(RENAMED)).toEqual([{ ...owed, source: pair(1)[0] }]);
    expect(await of(REFRESHED)).toEqual([]);

    await map.settleOwed('cfg-1', RENAMED, 'Account', [owed], 'run-2');
    expect(await of(NAMED)).toEqual([]);

    expect(await map.reopenOwed('cfg-1', NAMED, 'run-2', [owed.target])).toBe(1);
    expect(await of(NAMED)).toHaveLength(1);
    expect(await of(RENAMED)).toHaveLength(1);
  });

  it('hand the ids of its orgs to each call of a run that names them by aliases', async () => {
    const map = nodeSyncIdMap(dir);
    const run = savedConfigIdMap(map, () => true, { source: org(1), target: org(2) });

    await run.record('cfg-1', FIRST, 'Account', [pair(1)]);
    expect(lines()[0]).toMatchObject({ si: org(1), ti: org(2) });

    const other = savedConfigIdMap(map, () => true, { source: org(1), target: org(2) });
    const aliases = { sourceOrgId: 'ci-prod', targetOrgId: 'ci-uat' };
    expect([...((await other.load('cfg-1', aliases)) ?? [])]).toEqual([[key(1), pair(1)[1]]]);
    expect(await other.linked?.('cfg-1', aliases)).toEqual(new Set());
    await other.notePersonsLooked?.('cfg-1', aliases, ['Contact']);
    expect(await run.personsLooked?.('cfg-1', FIRST)).toEqual(new Set(['contact']));
    await other.replaced?.('cfg-1', aliases, 'Account', [
      [pair(1)[0], fakeId('001', 800), pair(1)[1]],
    ]);
    expect(await map.broughtBack('cfg-1', NAMED, [fakeId('001', 800)])).toBe(1);
    expect(await other.forget?.('cfg-1', aliases, [fakeId('001', 800)])).toBe(1);
    expect(await keys(NAMED)).toEqual([]);
  });
});

/** The file operations `map` was made with. */
function depsOf(map: SyncIdMap): ConstructorParameters<typeof SyncIdMap>[0] {
  return (map as unknown as { deps: ConstructorParameters<typeof SyncIdMap>[0] }).deps;
}
