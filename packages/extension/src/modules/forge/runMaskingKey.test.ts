import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { addressesFile } from '../../core/common/keptAddresses.js';
import { nodeRunJournal } from './ForgeRunJournal.js';
import { addressesPathOf, maskingKeyBeside, maskingKeyPathOf } from './runMaskingKey.js';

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

describe('the key a run makes names up with', () => {
  it('is made once, in a file only its owner reads, and read back by the part that takes the run up', () => {
    const journal = path.join(folder(), 'run-1.ndjson');

    const key = maskingKeyBeside(journal);

    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(maskingKeyPathOf(journal)).toBe(journal.replace('.ndjson', '.key'));
    // Windows keeps no permission bits: Node reads 0o666 there, whatever was asked.
    if (process.platform !== 'win32') {
      expect(statSync(maskingKeyPathOf(journal)).mode & 0o777).toBe(0o600);
    }
    expect(maskingKeyBeside(journal)).toBe(key);
    expect(maskingKeyBeside(path.join(folder(), 'run-1.ndjson'))).not.toBe(key);
  });

  it('is made again where the file holds none, and is this part’s alone where the disk takes no file', () => {
    const journal = path.join(folder(), 'run-1.ndjson');
    writeFileSync(maskingKeyPathOf(journal), 'cut part w');
    const key = maskingKeyBeside(journal);
    expect(maskingKeyBeside(journal)).toBe(key);

    const nowhere = path.join(folder(), 'none', 'run-1.ndjson');
    expect(maskingKeyBeside(nowhere)).toMatch(/^[0-9a-f]{64}$/);
    expect(existsSync(maskingKeyPathOf(nowhere))).toBe(false);
  });

  it('stays while the run may be taken up, out of its journal, and goes once it ended or was let go', async () => {
    const journals = nodeRunJournal(folder());
    const begun = async (id: string): Promise<{ key: string; file: string }> => {
      await journals.begin(id, 'tgt-org', new Date());
      const store = journals.open(id);
      const key = store.maskingKey()!;
      store.close();
      return { key, file: maskingKeyPathOf(journals.pathOf(id)) };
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
    const addressesOf = (id: string) => addressesFile(addressesPathOf(journals.pathOf(id)));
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
    expect(readdirSync(path.dirname(journals.pathOf('run-2'))).join()).not.toContain('retry');
    journals.drawAs({ forgeId: 'forge-1' }, 'run-3');
    expect(keyOf('run-3')).not.toBe(key);
    expect(addressesOf('run-3').read()).toEqual([]);
  });

  it('is taken from the journal of a run stopped before its end, and goes with the history of its run', async () => {
    const journals = nodeRunJournal(folder());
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
    const left = (): string[] =>
      readdirSync(path.dirname(journals.pathOf('run-1'))).filter((name) => /retry/.test(name));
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
