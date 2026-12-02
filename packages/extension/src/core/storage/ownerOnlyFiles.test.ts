import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  OWNER_ONLY_DIR_MODE,
  OWNER_ONLY_FILE_MODE,
  makeOwnerOnlyDir,
  makeOwnerOnlyDirSync,
  shutOwnerOnly,
  shutOwnerOnlySync,
} from './ownerOnlyFiles';

const modeOf = (target: string): number => statSync(target).mode & 0o777;

describe('the folders and files SandForge keeps its owner’s alone', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'sandforge-owner-only-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it.skipIf(process.platform === 'win32')(
    'makes a folder, and those above it that are not there, its owner’s alone',
    async () => {
      const dir = join(root, 'journal', 'sync-runs');

      await makeOwnerOnlyDir(dir);

      expect(modeOf(join(root, 'journal'))).toBe(OWNER_ONLY_DIR_MODE);
      expect(modeOf(dir)).toBe(OWNER_ONLY_DIR_MODE);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'shuts a folder an earlier version made open, and leaves the folder above it as it is',
    async () => {
      const dir = join(root, 'sync-runs');
      mkdirSync(dir, { mode: 0o755 });
      chmodSync(dir, 0o755);
      chmodSync(root, 0o755);

      await makeOwnerOnlyDir(dir);
      expect(modeOf(dir)).toBe(0o700);
      expect(modeOf(root)).toBe(0o755);

      chmodSync(dir, 0o755);
      makeOwnerOnlyDirSync(dir);
      expect(modeOf(dir)).toBe(0o700);
      expect(modeOf(root)).toBe(0o755);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'shuts a file an earlier version made readable by every user, and passes over one that is not there',
    async () => {
      const file = join(root, 'frozen-loads.ndjson');
      writeFileSync(file, '{}\n', { mode: 0o644 });
      chmodSync(file, 0o644);

      await shutOwnerOnly(file, OWNER_ONLY_FILE_MODE);
      expect(modeOf(file)).toBe(0o600);

      chmodSync(file, 0o644);
      shutOwnerOnlySync(file, OWNER_ONLY_FILE_MODE);
      expect(modeOf(file)).toBe(0o600);

      await expect(
        shutOwnerOnly(join(root, 'gone.ndjson'), OWNER_ONLY_FILE_MODE),
      ).resolves.toBeUndefined();
      expect(() =>
        shutOwnerOnlySync(join(root, 'gone.ndjson'), OWNER_ONLY_FILE_MODE),
      ).not.toThrow();
    },
  );

  it('throws when the folder cannot be made at all: what would be kept in it could not be', async () => {
    const file = join(root, 'a-file');
    writeFileSync(file, '');

    await expect(makeOwnerOnlyDir(join(file, 'sync-runs'))).rejects.toThrow();
    expect(() => makeOwnerOnlyDirSync(join(file, 'sync-runs'))).toThrow();
  });
});
