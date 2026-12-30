import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { cpuTimer } from '../../test/cpuTime.js';
import {
  SYNC_LINKS_DIR,
  SyncIdMap,
  nodeSyncIdMap,
  savedConfigIdMap,
  type SyncIdMapDeps,
} from './SyncIdMap.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORGS = { sourceOrgId: 'src-org', targetOrgId: 'tgt-org' };
const OTHER_TARGET = { sourceOrgId: 'src-org', targetOrgId: 'other-org' };

describe('SyncIdMap', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-links-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('gives a later run what earlier runs wrote between the same orgs, the last copy of each record', async () => {
    const map = nodeSyncIdMap(dir);
    await map.record('cfg-1', ORGS, 'Account', [
      [fakeId('001', 1), fakeId('001', 901)],
      [fakeId('001', 2), fakeId('001', 902)],
    ]);
    // A later run wrote the first again: its newer copy is the one named.
    await map.record('cfg-1', ORGS, 'Account', [[fakeId('001', 1), fakeId('001', 911)]]);
    await map.record('cfg-1', OTHER_TARGET, 'Account', [[fakeId('001', 3), fakeId('001', 903)]]);

    const read = await nodeSyncIdMap(dir).load('cfg-1', ORGS);

    expect([...read]).toEqual([
      [fakeId('001', 2).slice(0, 15), fakeId('001', 902)],
      [fakeId('001', 1).slice(0, 15), fakeId('001', 911)],
    ]);
    expect([...(await map.load('cfg-1', OTHER_TARGET))]).toEqual([
      [fakeId('001', 3).slice(0, 15), fakeId('001', 903)],
    ]);
    expect([...(await map.load('cfg-2', ORGS))]).toEqual([]);
  });

  it('forgets the records a removal took, between the orgs it took them from alone', async () => {
    const map = nodeSyncIdMap(dir);
    await map.record('cfg-1', ORGS, 'Account', [
      [fakeId('001', 1), fakeId('001', 901)],
      [fakeId('001', 2), fakeId('001', 902)],
    ]);
    await map.record('cfg-1', OTHER_TARGET, 'Account', [[fakeId('001', 1), fakeId('001', 901)]]);

    // Named by its fifteen characters, as an org may name it.
    const forgotten = await map.forget('cfg-1', ORGS, [fakeId('001', 901).slice(0, 15)]);

    expect(forgotten).toBe(1);
    expect([...(await map.load('cfg-1', ORGS)).keys()]).toEqual([fakeId('001', 2).slice(0, 15)]);
    expect((await map.load('cfg-1', OTHER_TARGET)).size).toBe(1);
    // Nothing kept of what it names: nothing written.
    const size = statSync(join(dir, SYNC_LINKS_DIR, 'cfg-1.ndjson')).size;
    expect(await map.forget('cfg-1', ORGS, [fakeId('001', 999)])).toBe(0);
    expect(statSync(join(dir, SYNC_LINKS_DIR, 'cfg-1.ndjson')).size).toBe(size);
  });

  it('points a source record at the copy another stood for once a removal brings it back', async () => {
    const map = new SyncIdMap({
      ...(nodeSyncIdMap(dir) as unknown as { deps: SyncIdMapDeps }).deps,
      compactBytes: 600,
    });
    const [source, was, now] = [fakeId('00T', 1), fakeId('00T', 901), fakeId('00T', 911)];
    const other = [fakeId('00T', 2), fakeId('00T', 902)] as const;
    const later = Array.from({ length: 10 }, (_, n) => {
      return [fakeId('003', n), fakeId('003', 900 + n)] as const;
    });
    for (const orgs of [ORGS, OTHER_TARGET]) {
      await map.record('cfg-1', orgs, 'Task', [[source, was], other]);
      // The platform deleted it, and wrote another in its place.
      await map.forget('cfg-1', orgs, [was]);
      await map.record('cfg-1', orgs, 'Task', [[source, now]]);
      await map.replaced('cfg-1', orgs, 'Task', [[source, was, now]]);
    }
    // Written again whole since.
    await map.record('cfg-1', ORGS, 'Contact', later);
    expect((await map.load('cfg-1', ORGS)).get(source.slice(0, 15))).toBe(now);

    expect(await map.broughtBack('cfg-1', ORGS, [other[1]])).toBe(0);
    expect(await map.broughtBack('cfg-1', ORGS, [was])).toBe(1);
    expect(await map.forget('cfg-1', ORGS, [now])).toBe(0);

    const read = await map.load('cfg-1', ORGS);
    expect(read.get(source.slice(0, 15))).toBe(was);
    expect(read.size).toBe(12);
    expect((await map.load('cfg-1', OTHER_TARGET)).get(source.slice(0, 15))).toBe(now);
  });

  it('says of a copy replaced nothing once its source record has another still', async () => {
    const map = nodeSyncIdMap(dir);
    const [source, was, now] = [fakeId('00T', 1), fakeId('00T', 901), fakeId('00T', 911)];
    await map.record('cfg-1', ORGS, 'Task', [[source, now]]);
    await map.replaced('cfg-1', ORGS, 'Task', [
      [source, was, now],
      ['not an id', was, now],
    ]);
    await map.record('cfg-1', ORGS, 'Task', [[source, fakeId('00T', 921)]]);

    expect(await map.broughtBack('cfg-1', ORGS, [was])).toBe(0);
    expect((await map.load('cfg-1', ORGS)).get(source.slice(0, 15))).toBe(fakeId('00T', 921));
  });

  it('reads past a line a closed window cut short, and keeps no pair that is not of ids', async () => {
    const map = nodeSyncIdMap(dir);
    await map.record('cfg-1', ORGS, 'Account', [
      [fakeId('001', 1), fakeId('001', 901)],
      ['not an id', fakeId('001', 902)],
    ]);
    const file = join(dir, SYNC_LINKS_DIR, 'cfg-1.ndjson');
    writeFileSync(file, `${readFileSync(file, 'utf8')}{"s":"src-org","t":"tgt-org","o":"Acc`);

    expect([...(await map.load('cfg-1', ORGS)).values()]).toEqual([fakeId('001', 901)]);
  });

  it('keeps a whole line it does not know as it writes a file past its size again', async () => {
    const map = new SyncIdMap({
      ...(nodeSyncIdMap(dir) as unknown as { deps: SyncIdMapDeps }).deps,
      compactBytes: 400,
    });
    const file = join(dir, SYNC_LINKS_DIR, 'cfg-1.ndjson');
    await map.record('cfg-1', ORGS, 'Account', [[fakeId('001', 1), fakeId('001', 901)]]);
    const unread = '{"s":"src-org","t":"tgt-org","merged":["one","two"]}';
    writeFileSync(file, `${readFileSync(file, 'utf8')}${unread}\n{"s":"src-org","t":"tg\n`);
    for (let n = 1; n <= 8; n++) {
      await map.record('cfg-1', ORGS, 'Account', [[fakeId('001', n), fakeId('001', 910 + n)]]);
    }

    const written = readFileSync(file, 'utf8').split('\n');
    // Written again: the line cut short is gone, and the other stands first.
    expect(written.some((line) => line.endsWith('"tg'))).toBe(false);
    expect(written.filter((line) => line === unread)).toHaveLength(1);
    expect(written[0]).toBe(unread);
    expect((await map.load('cfg-1', ORGS)).get(fakeId('001', 1).slice(0, 15))).toBe(
      fakeId('001', 911),
    );
  });

  it('says a file it cannot read, rather than take it for empty', async () => {
    const map = new SyncIdMap({
      ...memoryDeps(),
      readFile: async () => {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      },
    });

    await expect(map.load('cfg-1', ORGS)).rejects.toThrow('EACCES');
  });

  it('writes a file past its size again whole, the oldest pairs past the most it keeps gone', async () => {
    const deps = memoryDeps({ maxPairs: 3, compactBytes: 400 });
    const map = new SyncIdMap(deps);
    for (let n = 1; n <= 6; n++) {
      await map.record('cfg-1', ORGS, 'Account', [[fakeId('001', n), fakeId('001', 900 + n)]]);
    }
    await map.forget('cfg-1', ORGS, [fakeId('001', 906)]);

    // Past 400 bytes at the fifth pair, the file kept the last three of them.
    expect([...(await map.load('cfg-1', ORGS)).values()]).toEqual([
      fakeId('001', 903),
      fakeId('001', 904),
      fakeId('001', 905),
    ]);
    expect(deps.files.get(join('/store', SYNC_LINKS_DIR, 'cfg-1.ndjson'))?.length).toBeLessThan(
      400,
    );
    expect(deps.rename).toHaveBeenCalled();
  });

  it('keeps the pair another run adds as the file is written again whole', async () => {
    const deps = memoryDeps({ compactBytes: 120 });
    // The files take one change at a time, whichever run it is of.
    let turn: Promise<unknown> = Promise.resolve();
    const held = <T>(_file: string, change: () => Promise<T>): Promise<T> => {
      const next = turn.then(change);
      turn = next;
      return next;
    };
    let theirs: Promise<void> | undefined;
    const other = new SyncIdMap({ ...deps, held });
    const map = new SyncIdMap({
      ...deps,
      held,
      writeFile: async (filePath, content) => {
        await deps.writeFile(filePath, content);
        // Written beside, not yet in its place: the other run keeps its pair.
        theirs = other.record('cfg-1', ORGS, 'Account', [[fakeId('001', 9), fakeId('001', 909)]]);
        await new Promise((done) => setTimeout(done, 10));
      },
    });
    for (let n = 1; n <= 2; n++) {
      await map.record('cfg-1', ORGS, 'Account', [[fakeId('001', n), fakeId('001', 900 + n)]]);
    }
    await theirs;

    expect(deps.rename).toHaveBeenCalled();
    expect([...(await map.load('cfg-1', ORGS)).values()]).toEqual([
      fakeId('001', 901),
      fakeId('001', 902),
      fakeId('001', 909),
    ]);
  });

  it('holds the file of a configuration for every change it makes to it', async () => {
    const files: string[] = [];
    const map = new SyncIdMap({
      ...memoryDeps(),
      held: (file, change) => {
        files.push(file);
        return change();
      },
    });
    const [target, parent] = [fakeId('500', 901), fakeId('003', 1)];
    const owed = [{ target, field: 'ContactId', parent }];
    const changes: Array<() => Promise<unknown>> = [
      () => map.record('cfg-1', ORGS, 'Case', [[fakeId('500', 1), target]], false, owed),
      () => map.settleOwed('cfg-1', ORGS, 'Case', owed, 'run-2'),
      () => map.reopenOwed('cfg-1', ORGS, 'run-2', [target]),
      () => map.notePersonsLooked('cfg-1', ORGS, ['Case']),
      () => map.forget('cfg-1', ORGS, [target]),
      () => map.delete('cfg-1'),
    ];
    for (const change of changes) await change();

    expect(files).toHaveLength(changes.length);
    expect(new Set(files).size).toBe(1);
    expect(files[0]).toContain('cfg-1');
  });

  it('keeps which records a run linked to one the target held, through a later copy and a compaction', async () => {
    // A second run said "already copied by an earlier run" of an account the
    // first had linked: the pairs kept no word of how each was made.
    const deps = memoryDeps({ maxPairs: 10, compactBytes: 300 });
    const map = new SyncIdMap(deps);
    await map.record('cfg-1', ORGS, 'Account', [[fakeId('001', 1), fakeId('001', 800)]], true);
    await map.record('cfg-1', ORGS, 'Account', [[fakeId('001', 2), fakeId('001', 902)]]);
    await map.record(
      'cfg-1',
      OTHER_TARGET,
      'Account',
      [[fakeId('001', 3), fakeId('001', 803)]],
      true,
    );
    expect([...(await map.linked('cfg-1', ORGS))]).toEqual([fakeId('001', 1).slice(0, 15)]);

    // Copied since by a run: no longer a link.
    await map.record('cfg-1', ORGS, 'Account', [[fakeId('001', 1), fakeId('001', 911)]]);
    for (let n = 4; n <= 6; n++) {
      await map.record(
        'cfg-1',
        ORGS,
        'Account',
        [[fakeId('001', n), fakeId('001', 800 + n)]],
        true,
      );
    }

    expect(deps.rename).toHaveBeenCalled();
    expect([...(await map.linked('cfg-1', ORGS))]).toEqual(
      [4, 5, 6].map((n) => fakeId('001', n).slice(0, 15)),
    );
    expect((await map.load('cfg-1', ORGS)).get(fakeId('001', 1).slice(0, 15))).toBe(
      fakeId('001', 911),
    );
  });

  describe('the lookups a record a run created is owed', () => {
    const PRIMARY = 'Primary_Contact__c';
    /** Account `n`'s pair, and the lookup at contact `n` it is owed. */
    const owedOf = (n: number) => ({
      target: fakeId('001', 900 + n),
      field: PRIMARY,
      parent: fakeId('003', n),
    });
    /** The same, as the store gives it back: with the source record of the account. */
    const readOf = (n: number) => ({ ...owedOf(n), source: fakeId('001', n) });

    it('keeps them in the line of the pair, and owes them until a run says them paid', async () => {
      const map = nodeSyncIdMap(dir);
      await map.record(
        'cfg-1',
        ORGS,
        'Account',
        [
          [fakeId('001', 1), fakeId('001', 901)],
          [fakeId('001', 2), fakeId('001', 902)],
        ],
        false,
        [owedOf(1), owedOf(2)],
      );

      // One line: a window closed after it keeps both, or neither.
      const lines = readFileSync(join(dir, SYNC_LINKS_DIR, 'cfg-1.ndjson'), 'utf8')
        .trim()
        .split('\n');
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0])).toMatchObject({
        o: 'Account',
        d: [
          [fakeId('001', 901), PRIMARY, fakeId('003', 1)],
          [fakeId('001', 902), PRIMARY, fakeId('003', 2)],
        ],
      });
      expect([...(await nodeSyncIdMap(dir).owed('cfg-1', ORGS))]).toEqual([
        ['Account', [readOf(1), readOf(2)]],
      ]);
      expect((await map.owed('cfg-1', OTHER_TARGET)).size).toBe(0);

      // Named by its fifteen characters and its field in another case, as the org may name them.
      await map.settleOwed('cfg-1', ORGS, 'Account', [
        { target: fakeId('001', 901).slice(0, 15), field: PRIMARY.toLowerCase() },
      ]);

      expect([...(await nodeSyncIdMap(dir).owed('cfg-1', ORGS))]).toEqual([
        ['Account', [readOf(2)]],
      ]);
    });

    it('owes again what a run set once a removal of that run gives it back, and nothing found set', async () => {
      const map = nodeSyncIdMap(dir);
      await map.record(
        'cfg-1',
        ORGS,
        'Account',
        [1, 2, 3].map((n) => [fakeId('001', n), fakeId('001', 900 + n)] as const),
        false,
        [owedOf(1), owedOf(2), owedOf(3)],
      );
      // Run 2 set the first two; the third held a value, set by hand.
      await map.settleOwed('cfg-1', ORGS, 'Account', [owedOf(1), owedOf(2)], 'run-2');
      await map.settleOwed('cfg-1', ORGS, 'Account', [owedOf(3)]);
      expect((await map.owed('cfg-1', ORGS)).size).toBe(0);

      // Another run's removal, or one that gave nothing of them back, owes nothing.
      expect(await map.reopenOwed('cfg-1', ORGS, 'run-9', [fakeId('001', 901)])).toBe(0);
      expect(await map.reopenOwed('cfg-1', OTHER_TARGET, 'run-2', [fakeId('001', 901)])).toBe(0);
      // Run 2's removal gave back the first and the third.
      expect(
        await map.reopenOwed('cfg-1', ORGS, 'run-2', [fakeId('001', 901), fakeId('001', 903)]),
      ).toBe(1);

      expect([...(await nodeSyncIdMap(dir).owed('cfg-1', ORGS))]).toEqual([
        ['Account', [readOf(1)]],
      ]);
    });

    it('keeps through a compaction which run set a lookup, for its removal to owe it again', async () => {
      const deps = memoryDeps({ compactBytes: 400 });
      const map = new SyncIdMap(deps);
      await map.record('cfg-1', ORGS, 'Account', [[fakeId('001', 1), fakeId('001', 901)]], false, [
        owedOf(1),
      ]);
      await map.settleOwed('cfg-1', ORGS, 'Account', [owedOf(1)], 'run-2');
      for (let n = 2; n <= 5; n++) {
        await map.record('cfg-1', ORGS, 'Account', [[fakeId('001', n), fakeId('001', 900 + n)]]);
      }
      expect(deps.rename).toHaveBeenCalled();
      expect((await map.owed('cfg-1', ORGS)).size).toBe(0);

      expect(await map.reopenOwed('cfg-1', ORGS, 'run-2', [fakeId('001', 901)])).toBe(1);
      expect([...(await map.owed('cfg-1', ORGS))]).toEqual([['Account', [readOf(1)]]]);
    });

    it('keeps none of a link, nor of a record the line does not pair, nor one that is not of ids', async () => {
      const map = nodeSyncIdMap(dir);
      await map.record('cfg-1', ORGS, 'Account', [[fakeId('001', 1), fakeId('001', 901)]], true, [
        owedOf(1),
      ]);
      await map.record('cfg-1', ORGS, 'Account', [[fakeId('001', 2), fakeId('001', 902)]], false, [
        owedOf(3),
        { ...owedOf(2), field: 'not a field' },
        { ...owedOf(2), parent: 'not an id' },
      ]);

      expect((await map.owed('cfg-1', ORGS)).size).toBe(0);
      expect(readFileSync(join(dir, SYNC_LINKS_DIR, 'cfg-1.ndjson'), 'utf8')).not.toContain('"d"');
    });

    it('owes nothing of a record a removal took, or whose source record has another copy since', async () => {
      const map = nodeSyncIdMap(dir);
      await map.record(
        'cfg-1',
        ORGS,
        'Account',
        [1, 2, 3].map((n) => [fakeId('001', n), fakeId('001', 900 + n)] as const),
        false,
        [owedOf(1), owedOf(2), owedOf(3)],
      );

      await map.forget('cfg-1', ORGS, [fakeId('001', 901)]);
      // Copied again by a later run, or linked to a record the target held.
      await map.record('cfg-1', ORGS, 'Account', [[fakeId('001', 2), fakeId('001', 912)]]);
      await map.record('cfg-1', ORGS, 'Account', [[fakeId('001', 3), fakeId('001', 903)]], true);

      expect((await map.owed('cfg-1', ORGS)).size).toBe(0);
    });

    it('keeps what is owed through a compaction, the debts of the oldest pairs gone with them', async () => {
      const deps = memoryDeps({ maxPairs: 3, compactBytes: 700 });
      const map = new SyncIdMap(deps);
      for (let n = 1; n <= 6; n++) {
        await map.record(
          'cfg-1',
          ORGS,
          'Account',
          [[fakeId('001', n), fakeId('001', 900 + n)]],
          false,
          [owedOf(n)],
        );
      }
      await map.settleOwed('cfg-1', ORGS, 'Account', [
        { target: fakeId('001', 905), field: PRIMARY },
      ]);

      // Written again whole once or more: the oldest pairs gone, the newest kept.
      expect(deps.rename).toHaveBeenCalled();
      const kept = [...(await map.load('cfg-1', ORGS)).values()];
      expect(kept.length).toBeLessThan(6);
      expect(kept.slice(-3)).toEqual([fakeId('001', 904), fakeId('001', 905), fakeId('001', 906)]);
      // Each pair kept with its debt, the one paid but.
      const numbers = kept.map((target) => Number(target.slice(3, 15)) - 900);
      expect([...(await map.owed('cfg-1', ORGS))]).toEqual([
        ['Account', numbers.filter((n) => n !== 5).map(readOf)],
      ]);
    });

    it('loses the pair and its debt together with a line a closed window cut short', async () => {
      const map = nodeSyncIdMap(dir);
      await map.record('cfg-1', ORGS, 'Account', [[fakeId('001', 1), fakeId('001', 901)]], false, [
        owedOf(1),
      ]);
      const file = join(dir, SYNC_LINKS_DIR, 'cfg-1.ndjson');
      const whole = JSON.stringify({
        s: 'src-org',
        t: 'tgt-org',
        o: 'Account',
        p: [[fakeId('001', 2), fakeId('001', 902)]],
        d: [[fakeId('001', 902), PRIMARY, fakeId('003', 2)]],
      });
      writeFileSync(file, `${readFileSync(file, 'utf8')}${whole.slice(0, -3)}`);

      expect((await map.load('cfg-1', ORGS)).size).toBe(1);
      expect([...(await map.owed('cfg-1', ORGS))]).toEqual([['Account', [readOf(1)]]]);
    });

    it('keeps, reads and pays a hundred thousand of them in linear time', async () => {
      const count = 100_000;
      const map = nodeSyncIdMap(dir);
      const pairs = Array.from(
        { length: count },
        (_, n) => [fakeId('001', n), fakeId('001', 200_000 + n)] as const,
      );
      const owed = pairs.map(([, target], n) => ({
        target,
        field: PRIMARY,
        parent: fakeId('003', n),
      }));
      const worked = cpuTimer();

      await map.record('cfg-1', ORGS, 'Account', pairs, false, owed);
      expect((await map.owed('cfg-1', ORGS)).get('Account')).toHaveLength(count);
      await map.settleOwed('cfg-1', ORGS, 'Account', owed);

      expect((await map.owed('cfg-1', ORGS)).size).toBe(0);
      expect(worked()).toBeLessThan(10_000);
    });

    it('writes again whole once, not at every slice paid, a file whose content is itself past its size', async () => {
      // Forty records and their debts: some four times the size it is held to.
      const count = 40;
      const deps = memoryDeps({ compactBytes: 1024 });
      const map = new SyncIdMap(deps);
      const pairs = Array.from(
        { length: count },
        (_, n) => [fakeId('001', n), fakeId('001', 900 + n)] as const,
      );
      await map.record(
        'cfg-1',
        ORGS,
        'Account',
        pairs,
        false,
        pairs.map((_, n) => owedOf(n)),
      );
      expect(deps.rename).toHaveBeenCalledTimes(1);

      for (let n = 0; n < 10; n++) {
        await map.settleOwed('cfg-1', ORGS, 'Account', [owedOf(n)], 'run-2');
      }

      expect(deps.rename).toHaveBeenCalledTimes(1);
      expect((await map.load('cfg-1', ORGS)).size).toBe(count);
      expect([...(await map.owed('cfg-1', ORGS))]).toEqual([
        ['Account', pairs.slice(10).map((_, n) => readOf(n + 10))],
      ]);

      // Twice as large since, it goes again; and another process reads the same.
      const later = Array.from(
        { length: count + 10 },
        (_, n) => [fakeId('001', 500 + n), fakeId('001', 1400 + n)] as const,
      );
      for (const pair of later) await map.record('cfg-1', ORGS, 'Account', [pair]);
      expect(deps.rename).toHaveBeenCalledTimes(2);
      expect((await new SyncIdMap(deps).load('cfg-1', ORGS)).size).toBe(count + later.length);
    });

    it('writes a hundred thousand of them again whole, in linear time, once the file is past its size', async () => {
      const count = 100_000;
      // Past its size at once: the one write is compacted, with its debts.
      const deps = memoryDeps({ compactBytes: 1024 });
      const map = new SyncIdMap(deps);
      const pairs = Array.from(
        { length: count },
        (_, n) => [fakeId('001', n), fakeId('001', 200_000 + n)] as const,
      );
      const owed = pairs.map(([, target], n) => ({
        target,
        field: PRIMARY,
        parent: fakeId('003', n),
      }));
      const worked = cpuTimer();

      await map.record('cfg-1', ORGS, 'Account', pairs, false, owed);

      expect(deps.rename).toHaveBeenCalled();
      expect((await map.owed('cfg-1', ORGS)).get('Account')).toHaveLength(count);
      expect(worked()).toBeLessThan(10_000);
    });

    it('is read by a version that knows nothing of them as the pairs it wrote', () => {
      // The pairs of a line with debts, as a schema without them reads it:
      // zod drops a key it does not know.
      const map = nodeSyncIdMap(dir);
      return map
        .record('cfg-1', ORGS, 'Account', [[fakeId('001', 1), fakeId('001', 901)]], false, [
          owedOf(1),
        ])
        .then(async () => {
          await map.settleOwed('cfg-1', ORGS, 'Account', [
            { target: fakeId('001', 901), field: PRIMARY },
          ]);
          const lines = readFileSync(join(dir, SYNC_LINKS_DIR, 'cfg-1.ndjson'), 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as Record<string, unknown>);
          // The pairs' line keeps its keys; the payment's carries neither `p` nor `f`.
          expect(Object.keys(lines[0]).sort()).toEqual(['d', 'o', 'p', 's', 't']);
          expect(lines[1]).not.toHaveProperty('p');
          expect(lines[1]).not.toHaveProperty('f');
        });
    });
  });

  it('keeps which objects were looked at for the contacts of person accounts, through a compaction', async () => {
    const deps = memoryDeps({ compactBytes: 200 });
    const map = new SyncIdMap(deps);
    expect((await map.personsLooked('cfg-1', ORGS)).size).toBe(0);
    await map.notePersonsLooked('cfg-1', ORGS, ['Case']);
    await map.notePersonsLooked('cfg-1', ORGS, ['Task', 'not a name']);
    for (let n = 1; n <= 3; n++) {
      await map.record('cfg-1', ORGS, 'Case', [[fakeId('500', n), fakeId('500', 900 + n)]]);
    }

    expect(deps.rename).toHaveBeenCalled();
    expect([...(await map.personsLooked('cfg-1', ORGS))]).toEqual(['case', 'task']);
    expect((await map.personsLooked('cfg-1', OTHER_TARGET)).size).toBe(0);
    expect((await map.load('cfg-1', ORGS)).size).toBe(3);
  });

  it('forgets the contact of a person account with the account it is tied by, through a compaction', async () => {
    const [ada, bob] = [fakeId('003', 1), fakeId('003', 2)];
    const [adas, bobs] = [fakeId('003', 901), fakeId('003', 902)];
    const accounts = [fakeId('001', 901), fakeId('001', 902)] as const;
    const deps = memoryDeps({ compactBytes: 1 });
    const map = new SyncIdMap(deps);
    await map.record(
      'cfg-1',
      ORGS,
      'Contact',
      [
        [ada, adas, { account: accounts[0] }],
        [bob, bobs, { account: accounts[1] }],
      ],
      true,
    );
    expect(deps.rename).toHaveBeenCalled();

    // Neither account is paired here: another configuration may have written them.
    expect(await map.personsOf('cfg-1', ORGS, [accounts[0].slice(0, 15)])).toEqual([
      [ada, adas, { account: accounts[0] }],
    ]);
    expect(await map.personsOf('cfg-1', OTHER_TARGET, accounts)).toEqual([]);
    expect(await map.forget('cfg-1', ORGS, [accounts[0]])).toBe(1);

    expect([...(await map.load('cfg-1', ORGS)).values()]).toEqual([bobs]);
    // A later link that names no account is of a contact like any other.
    await map.record('cfg-1', ORGS, 'Contact', [[bob, bobs]], true);
    expect(await map.forget('cfg-1', ORGS, [accounts[1]])).toBe(0);
  });

  it('forgets everything of a configuration that is deleted', async () => {
    const map = nodeSyncIdMap(dir);
    await map.record('cfg-1', ORGS, 'Account', [[fakeId('001', 1), fakeId('001', 901)]]);

    await map.delete('cfg-1');

    expect((await map.load('cfg-1', ORGS)).size).toBe(0);
  });

  // The pairs name records of both orgs: made as the umask left them, 755
  // and 644, every local user read them.
  it.skipIf(process.platform === 'win32')(
    'keeps its folder and each file its owner’s alone, a folder an earlier version left open shut as it is written to',
    async () => {
      const links = join(dir, SYNC_LINKS_DIR);
      mkdirSync(links);
      chmodSync(links, 0o755);

      await nodeSyncIdMap(dir).record('cfg-1', ORGS, 'Account', [
        [fakeId('001', 1), fakeId('001', 901)],
      ]);

      expect(statSync(links).mode & 0o777).toBe(0o700);
      expect(statSync(join(links, 'cfg-1.ndjson')).mode & 0o777).toBe(0o600);
    },
  );
});

describe('savedConfigIdMap', () => {
  it('keeps which objects were looked at of a saved configuration alone', async () => {
    const noted: string[] = [];
    const store = savedConfigIdMap(
      {
        load: async () => new Map<string, string>(),
        record: async () => undefined,
        personsLooked: async () => new Set(['case']),
        notePersonsLooked: async (configId) => void noted.push(configId),
      },
      (configId) => configId === 'saved',
    );

    await store.notePersonsLooked?.('saved', ORGS, ['Case']);
    await store.notePersonsLooked?.('other', ORGS, ['Case']);

    expect(noted).toEqual(['saved']);
    expect([...((await store.personsLooked?.('saved', ORGS)) ?? [])]).toEqual(['case']);
    expect([...((await store.personsLooked?.('other', ORGS)) ?? [])]).toEqual([]);
  });

  it('reads and keeps the pairs of a saved configuration alone', async () => {
    const map = new SyncIdMap(memoryDeps());
    const saved = savedConfigIdMap(map, (configId) => configId === 'saved');

    await saved.record('saved', ORGS, 'Account', [[fakeId('001', 1), fakeId('001', 901)]]);
    await saved.record('adhoc', ORGS, 'Account', [[fakeId('001', 2), fakeId('001', 902)]]);

    expect((await saved.load('saved', ORGS))?.size).toBe(1);
    expect(await saved.load('adhoc', ORGS)).toBeNull();
    expect((await map.load('adhoc', ORGS)).size).toBe(0);
  });

  it('keeps, reads and pays the lookups owed of a saved configuration alone', async () => {
    const map = new SyncIdMap(memoryDeps());
    const saved = savedConfigIdMap(map, (configId) => configId === 'saved');
    const owed = {
      target: fakeId('001', 901),
      field: 'Primary_Contact__c',
      parent: fakeId('003', 1),
    };

    for (const configId of ['saved', 'adhoc']) {
      await saved.record(
        configId,
        ORGS,
        'Account',
        [[fakeId('001', 1), fakeId('001', 901)]],
        false,
        [owed],
      );
    }

    expect([...((await saved.owed?.('saved', ORGS)) ?? [])]).toEqual([
      ['Account', [{ ...owed, source: fakeId('001', 1) }]],
    ]);
    expect((await saved.owed?.('adhoc', ORGS))?.size).toBe(0);
    expect((await map.owed('adhoc', ORGS)).size).toBe(0);
    await saved.settleOwed?.('saved', ORGS, 'Account', [owed]);
    expect((await map.owed('saved', ORGS)).size).toBe(0);
  });
});

/** The store's files in memory, under `/store`. */
function memoryDeps(
  bounds: Pick<SyncIdMapDeps, 'maxPairs' | 'compactBytes'> = {},
): SyncIdMapDeps & { files: Map<string, string>; rename: ReturnType<typeof vi.fn> } {
  const files = new Map<string, string>();
  const missing = (filePath: string) =>
    Object.assign(new Error(`ENOENT: ${filePath}`), { code: 'ENOENT' });
  const rename = vi.fn(async (from: string, to: string) => {
    files.set(to, files.get(from) ?? '');
    files.delete(from);
  });
  return {
    storagePath: '/store',
    files,
    readFile: async (filePath) => {
      const text = files.get(filePath);
      if (text === undefined) throw missing(filePath);
      return text;
    },
    writeFile: async (filePath, content) => {
      files.set(filePath, content);
    },
    appendFile: async (filePath, content) => {
      files.set(filePath, (files.get(filePath) ?? '') + content);
    },
    rename,
    mkdir: async () => undefined,
    rm: async (filePath) => {
      files.delete(filePath);
    },
    // The module joins its paths with the platform's separator, as this does:
    // a `/` here listed nothing on a Windows runner, and nothing was compacted.
    listFiles: async (dirPath) =>
      [...files]
        .filter(([filePath]) => filePath.startsWith(`${dirPath}${sep}`))
        .map(([filePath, text]) => ({
          name: filePath.slice(dirPath.length + 1),
          size: Buffer.byteLength(text),
        })),
    ...bounds,
  };
}
