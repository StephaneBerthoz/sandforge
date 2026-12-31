import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { onlyRead, printKeyFile } from './printKeyFile.js';

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'print-key-'));
  path = join(dir, 'a.key.json');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('the file of a key of prints', () => {
  it('holds none until one is made, then the same one, for whoever opens it next', () => {
    const key = printKeyFile(path);
    expect(key.path).toBe(path);
    expect(key.read()).toBeUndefined();

    const made = key.make();
    expect(made).toMatch(/^[\w-]{43}$/);
    expect(key.read()).toBe(made);
    expect(printKeyFile(path).read()).toBe(made);
  });

  it.runIf(process.platform !== 'win32')('is its owner’s alone', () => {
    printKeyFile(path).make();

    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('keeps the one another process made meanwhile, and puts one over what does not read', () => {
    const other = printKeyFile(path).make();
    expect(printKeyFile(path).make()).toBe(other);

    writeFileSync(path, '{"version":1,"ke');
    expect(printKeyFile(path).read()).toBeUndefined();
    const made = printKeyFile(path).make();
    expect(made).not.toBe(other);
    expect(printKeyFile(path).read()).toBe(made);
  });

  it('goes when it is let go, once or twice', () => {
    const key = printKeyFile(path);
    key.make();
    key.forget();
    key.forget();
    expect(existsSync(path)).toBe(false);
    expect(key.read()).toBeUndefined();
  });

  it('is made by no reading that writes nothing, which leaves the one there', () => {
    const made = printKeyFile(path).make();
    for (const key of [printKeyFile(path, { readOnly: true }), onlyRead(printKeyFile(path))]) {
      expect(key.path).toBe(path);
      expect(key.read()).toBe(made);
      expect(() => key.make()).toThrow('a file opened to be read keeps no key');
      key.forget();
      expect(key.read()).toBe(made);
    }
  });

  it('says what the disk says when it keeps none', () => {
    const nowhere = printKeyFile(join(dir, 'no', 'such', 'folder.key.json'));
    expect(() => nowhere.make()).toThrow(/ENOENT/);
  });

  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)(
    'says that one there cannot be opened, and draws none over it',
    () => {
      const made = printKeyFile(path).make();
      chmodSync(path, 0o000);
      expect(() => printKeyFile(path).read()).toThrow(/EACCES/);
      expect(() => printKeyFile(path).make()).toThrow(/EACCES/);
      chmodSync(path, 0o600);
      expect(printKeyFile(path).read()).toBe(made);
    },
  );
});
