import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { nodeRunJournal } from './ForgeRunJournal.js';
import { maskingKeyBeside, maskingKeyPathOf } from './runMaskingKey.js';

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

  it('is made by no one who only reads the journals', async () => {
    const storage = folder();
    await nodeRunJournal(storage).begin('run-1', 'tgt-org', new Date());
    const store = nodeRunJournal(storage, { readOnly: true }).open('run-1');
    expect(store.maskingKey()).toBeUndefined();
    store.close();
  });
});
