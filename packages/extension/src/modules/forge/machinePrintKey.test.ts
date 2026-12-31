import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { keyPrintedUnder, keyToPrintUnder, MACHINE_KEY_FILE } from './machinePrintKey.js';

const before = process.env['SANDFORGE_JOURNAL_DIR'];
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'machine-key-'));
  process.env['SANDFORGE_JOURNAL_DIR'] = join(home, 'journals');
});
afterEach(() => {
  process.env['SANDFORGE_JOURNAL_DIR'] = before;
  rmSync(home, { recursive: true, force: true });
});

describe('the key of the prints one process keeps and another reads', () => {
  it('is made the first time a value is printed, beside the folders the editor and the command lines share', () => {
    expect(keyPrintedUnder()).toBeUndefined();
    expect(existsSync(join(home, 'journals'))).toBe(false);

    const made = keyToPrintUnder();

    expect(made).toBeDefined();
    expect(keyToPrintUnder()).toBe(made);
    expect(keyPrintedUnder()).toBe(made);
    const file = join(home, 'journals', MACHINE_KEY_FILE);
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(join(home, 'journals')).mode & 0o777).toBe(0o700);
    }
  });

  it('is none where the disk keeps none, and stops nothing', () => {
    writeFileSync(join(home, 'journals'), 'a file in the place of the folder');

    expect(keyToPrintUnder()).toBeUndefined();
    expect(keyPrintedUnder()).toBeUndefined();
  });
});
