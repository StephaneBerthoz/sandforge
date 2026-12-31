import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { logger } from '../../logger.js';
import { ForgeRunJournal, nodeRunJournal } from './ForgeRunJournal.js';
import { nodeRunFile } from './ForgeRunStore.js';
import { RunDraws } from './runMaskingKey.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const folders: string[] = [];
const folder = (): string => {
  const made = mkdtempSync(path.join(tmpdir(), 'sandforge-masking-key-'));
  folders.push(made);
  return made;
};
afterEach(() => {
  for (const one of folders.splice(0)) rmSync(one, { recursive: true, force: true });
});

/** What a store holds under `dir`, by path from it. */
const heldIn = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).sort() : [];

describe('the key a run makes names up with', () => {
  it('is made once, in a file only its owner reads, and read back by the part that takes the run up', () => {
    const storage = folder();
    const draws = new RunDraws(storage);
    const journal = path.join(storage, 'forge-runs', 'run-1.ndjson');

    const key = draws.keyOf(journal);

    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(draws.keyPathOf(journal)).toBe(path.join(storage, 'keys', 'run-1.masking-key'));
    // Windows keeps no permission bits: Node reads 0o666 there, whatever was asked.
    if (process.platform !== 'win32') {
      expect(statSync(draws.keyPathOf(journal)).mode & 0o777).toBe(0o600);
      expect(statSync(path.join(storage, 'keys')).mode & 0o777).toBe(0o700);
    }
    expect(draws.keyOf(journal)).toBe(key);
    expect(new RunDraws(folder()).keyOf(journal)).not.toBe(key);
  });

  it('is made again where the disk cut it, and is this part’s alone where the disk takes no file', () => {
    const storage = folder();
    const draws = new RunDraws(storage);
    const journal = path.join(storage, 'forge-runs', 'run-1.ndjson');
    mkdirSync(path.join(storage, 'keys'));
    writeFileSync(draws.keyPathOf(journal), '0a1b2c');
    const key = draws.keyOf(journal);
    expect(draws.keyOf(journal)).toBe(key);

    const file = path.join(folder(), 'a-file');
    writeFileSync(file, '');
    const nowhere = new RunDraws(file);
    expect(nowhere.keyOf(journal)).toMatch(/^[0-9a-f]{64}$/);
    expect(existsSync(nowhere.keyPathOf(journal))).toBe(false);
  });

  it('is not written over a file that holds something else', () => {
    const storage = folder();
    const draws = new RunDraws(storage);
    const journal = path.join(storage, 'forge-runs', 'run-1.ndjson');
    mkdirSync(path.join(storage, 'keys'));
    writeFileSync(draws.keyPathOf(journal), 'what someone else put here');

    expect(draws.keyOf(journal)).toMatch(/^[0-9a-f]{64}$/);

    expect(readFileSync(draws.keyPathOf(journal), 'utf8')).toBe('what someone else put here');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('was not kept'));
  });

  it('is kept nowhere in the folder of the journals, which a job publishes with its report, whatever the run came to', async () => {
    const storage = folder();
    const journals = nodeRunJournal(storage);
    const keys: string[] = [];
    for (const status of ['partial', 'failure', 'cancelled', undefined] as const) {
      const id = `forge-run-${status ?? 'killed'}`;
      await journals.begin(id, 'tgt-org', new Date());
      const store = journals.open(id);
      keys.push(store.maskingKey()!);
      new RunDraws(storage)
        .addressesOf(journals.pathOf(id))!
        .append([{ at: '00112233aabbccdd', made: 'emery@example.invalid' }]);
      store.close();
      if (status !== undefined) {
        await journals.leaveKeyToRetry(id, { forgeId: `forge-${status}`, status });
        await journals.stop(id, status === 'partial' ? 'failure' : status, `forge-${status}`);
      }
    }

    const published = path.dirname(journals.pathOf('forge-run-killed'));
    expect(path.basename(published)).toBe('forge-runs');
    const names = heldIn(published);
    expect(names.filter((name) => !/\.(?:ndjson|end\.json)$/.test(name))).toEqual([]);
    const text = names.map((name) => readFileSync(path.join(published, name), 'utf8')).join('');
    expect(text).toContain('"run"');
    for (const key of keys) expect(text).not.toContain(key);
    expect(text).not.toContain('emery@example.invalid');
    // Kept all the same, for what takes each run up.
    expect(journals.open('forge-run-partial').maskingKey()).toBe(keys[0]);
  });

  it('leaves the files beside a journal kept elsewhere as they are, a private key of its name among them', async () => {
    const storage = folder();
    const elsewhere = folder();
    const journals = nodeRunJournal(storage);
    await journals.begin('run-1', 'tgt-org', new Date());
    const copy = path.join(elsewhere, 'uat.ndjson');
    writeFileSync(copy, readFileSync(journals.pathOf('run-1')));
    writeFileSync(path.join(elsewhere, 'uat.key'), 'a private key');
    writeFileSync(path.join(elsewhere, 'uat.addresses'), 'an address book');

    const store = journals.openAt(copy);
    const key = store.maskingKey();
    store.close();
    const again = journals.openAt(copy);
    expect(again.maskingKey()).toBe(key);
    again.close();
    await journals.stopAt(copy, 'success', 'forge-1');

    expect(readFileSync(path.join(elsewhere, 'uat.key'), 'utf8')).toBe('a private key');
    expect(readFileSync(path.join(elsewhere, 'uat.addresses'), 'utf8')).toBe('an address book');
    expect(heldIn(elsewhere)).toEqual(['uat.addresses', 'uat.end.json', 'uat.key', 'uat.ndjson']);
    expect(heldIn(path.join(storage, 'keys'))).toEqual([]);
  });

  it('is kept nowhere on a CI runner, whose job may cache the whole storage', async () => {
    vi.stubEnv('CI', 'true');
    try {
      const storage = folder();
      const journals = nodeRunJournal(storage);
      await journals.begin('run-1', 'tgt-org', new Date());
      const store = journals.open('run-1');
      expect(store.maskingKey()).toMatch(/^[0-9a-f]{64}$/);
      store.close();
      await journals.leaveKeyToRetry('run-1', { forgeId: 'forge-1', status: 'partial' });
      await journals.stop('run-1', 'failure', 'forge-1');

      expect(new RunDraws(storage).addressesOf(journals.pathOf('run-1'))).toBeUndefined();
      expect(heldIn(storage).filter((name) => !name.startsWith('forge-runs'))).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('is not shared by two journals of one name in two folders', () => {
    const draws = new RunDraws(folder());
    const [one, other] = [folder(), folder()].map((dir) => path.join(dir, 'uat.ndjson'));
    expect(draws.keyOf(one!)).not.toBe(draws.keyOf(other!));
  });

  it('left behind by a disk that will not delete it changes nothing of how its run ends', async () => {
    const storage = folder();
    const real = nodeRunJournal(storage);
    const held = (file: string): boolean => /keys/.test(path.relative(storage, file));
    const journals = new ForgeRunJournal({
      storagePath: storage,
      appendFile: (file, content) => appendFile(file, content),
      readLines: (file) => real.linesAt(file),
      mkdir: async (dir) => void mkdirSync(dir, { recursive: true }),
      // As Windows answers of a file another program holds open.
      rm: async (file) => {
        if (held(file)) throw Object.assign(new Error(`EBUSY: ${file}`), { code: 'EBUSY' });
        rmSync(file, { force: true });
      },
      listFiles: async (dir) => heldIn(dir),
      openRunFile: (file) => nodeRunFile(file, { draws: new RunDraws(storage) }),
    });
    for (const id of ['run-1', 'run-2']) {
      await journals.begin(id, 'tgt-org', new Date());
      const store = journals.open(id);
      store.maskingKey();
      store.close();
    }
    await journals.leaveKeyToRetry('run-1', { forgeId: 'forge-1', status: 'partial' });

    const retry = { forgeId: 'forge-2', status: 'success', retryOf: 'forge-1' };
    await expect(journals.leaveKeyToRetry('run-2', retry)).resolves.toBeUndefined();
    await expect(journals.stop('run-2', 'success', 'forge-2')).resolves.toBeUndefined();
    await expect(journals.end('run-1')).resolves.toBeUndefined();
    await expect(journals.dropKeysToRetry([])).resolves.toBeUndefined();

    expect(existsSync(real.pathOf('run-1'))).toBe(false);
    expect((await real.lastEnd('run-2'))?.status).toBe('success');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/was not deleted \(EBUSY/));
  });

  it('stays while the run may be taken up, out of its journal, and goes once it ended or was let go', async () => {
    const storage = folder();
    const journals = nodeRunJournal(storage);
    const begun = async (id: string): Promise<{ key: string; file: string }> => {
      await journals.begin(id, 'tgt-org', new Date());
      const store = journals.open(id);
      const key = store.maskingKey()!;
      store.close();
      return { key, file: new RunDraws(storage).keyPathOf(journals.pathOf(id)) };
    };
    const { key, file } = await begun('run-1');

    await journals.stop('run-1', 'failure', 'forge-1');
    const again = journals.open('run-1');
    expect(again.maskingKey()).toBe(key);
    again.close();
    expect(readFileSync(journals.pathOf('run-1'), 'utf8')).not.toContain(key);

    await journals.stop('run-1', 'success', 'forge-1');
    expect(existsSync(file)).toBe(false);
    expect(existsSync(journals.pathOf('run-1'))).toBe(true);

    const dropped = await begun('run-2');
    expect(existsSync(dropped.file)).toBe(true);
    await journals.end('run-2');
    expect(existsSync(dropped.file)).toBe(false);

    const forgotten = await begun('run-3');
    await journals.forgetFile(journals.fileNameOf('run-3'));
    expect(existsSync(forgotten.file)).toBe(false);
  });

  it('is the one of the run whose failures a run writes again, while it is kept', async () => {
    const storage = folder();
    const journals = nodeRunJournal(storage);
    const keyOf = (id: string): string | undefined => {
      const store = journals.open(id);
      const key = store.maskingKey();
      store.close();
      return key;
    };
    for (const id of ['run-1', 'run-2', 'run-3']) await journals.begin(id, 'tgt-org', new Date());
    const key = keyOf('run-1');
    const addressesOf = (id: string) => new RunDraws(storage).addressesOf(journals.pathOf(id))!;
    const given = { at: '00112233aabbccdd', made: 'emery@example.invalid' };
    addressesOf('run-1').append([given]);

    // A run of the panel that ended with failures drops its journal.
    await journals.leaveKeyToRetry('run-1', { forgeId: 'forge-1', status: 'partial' });
    await journals.end('run-1');
    journals.drawAs({ forgeId: 'forge-1' }, 'run-2');
    expect(keyOf('run-2')).toBe(key);
    expect(addressesOf('run-1').read()).toEqual([]);
    expect(addressesOf('run-2').read()).toEqual([given]);

    // Its failures all written, nothing draws with it again.
    const retry = { forgeId: 'forge-2', status: 'success', retryOf: 'forge-1' };
    await journals.leaveKeyToRetry('run-2', retry);
    expect(heldIn(storage).join()).not.toContain('retry');
    journals.drawAs({ forgeId: 'forge-1' }, 'run-3');
    expect(keyOf('run-3')).not.toBe(key);
    expect(addressesOf('run-3').read()).toEqual([]);
  });

  it('is taken from the journal of a run stopped before its end, and goes with the history of its run', async () => {
    const storage = folder();
    const journals = nodeRunJournal(storage);
    for (const id of ['run-1', 'run-2']) await journals.begin(id, 'tgt-org', new Date());
    const store = journals.open('run-1');
    const key = store.maskingKey();
    store.close();
    await journals.stop('run-1', 'cancelled', 'forge-1');
    journals.drawAs({ forgeId: 'forge-1', journalId: 'run-1' }, 'run-2');
    const retried = journals.open('run-2');
    expect(retried.maskingKey()).toBe(key);
    retried.close();

    await journals.leaveKeyToRetry('run-2', { forgeId: 'forge-2', status: 'partial' });
    const left = (): string[] => heldIn(storage).filter((name) => /retry/.test(name));
    await journals.dropKeysToRetry(['forge-1', 'forge-2']);
    expect(left()).toHaveLength(1);
    await journals.dropKeysToRetry(['forge-1']);
    expect(left()).toEqual([]);
  });

  it('is made by no one who only reads the journals', async () => {
    const storage = folder();
    await nodeRunJournal(storage).begin('run-1', 'tgt-org', new Date());
    const store = nodeRunJournal(storage, { readOnly: true }).open('run-1');
    expect(store.maskingKey()).toBeUndefined();
    store.close();
  });
});
