import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_SAS_FOLDER_NAME,
  SAS_FILE_WRITE,
  makeFolderOf,
  makeSasFolder,
  makeSasFolderSync,
} from './sasFolder.js';

const modeOf = (target: string): number => statSync(target).mode & 0o777;

/** A folder made as the umask of an earlier version left it: every local user's to read. */
function openFolder(dir: string): string {
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o755);
  return dir;
}

describe('the folders of the sas', () => {
  let root: string;
  /** A home folder of the test's own, with its default sas. */
  let home: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'sandforge-sas-folder-'));
    home = openFolder(join(root, 'home'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it.skipIf(process.platform === 'win32')(
    'makes a sas that is not there, and the folders above it that are not, its owner’s alone',
    async () => {
      const sas = join(root, 'runner', 'work', 'sas');

      await makeSasFolder(sas, home);
      makeSasFolderSync(join(root, 'other', 'sas'), home);

      expect(modeOf(join(root, 'runner'))).toBe(0o700);
      expect(modeOf(sas)).toBe(0o700);
      expect(modeOf(join(root, 'other', 'sas'))).toBe(0o700);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'leaves a sas it is given that is there with its mode, and makes a folder in it its owner’s alone',
    async () => {
      const shared = openFolder(join(root, 'team-sas'));

      await makeSasFolder(shared, home);
      await makeSasFolder(join(shared, 'dataset', 'data'), home);
      makeSasFolderSync(shared, home);

      expect(modeOf(shared)).toBe(0o755);
      expect(modeOf(join(shared, 'dataset'))).toBe(0o700);
      expect(modeOf(join(shared, 'dataset', 'data'))).toBe(0o700);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'shuts the default sas an earlier version made open when it, or a folder in it, is opened, the home folder left as it is',
    async () => {
      const sas = openFolder(join(home, DEFAULT_SAS_FOLDER_NAME));
      const dataset = openFolder(join(sas, 'dataset'));

      await makeSasFolder(join(dataset, 'data'), home);
      expect(modeOf(sas)).toBe(0o700);
      expect(modeOf(home)).toBe(0o755);

      chmodSync(sas, 0o755);
      makeSasFolderSync(sas, home);
      expect(modeOf(sas)).toBe(0o700);
      expect(modeOf(home)).toBe(0o755);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'takes a folder beside the default sas, whose name only begins like it, for one it is given, and leaves the default sas as it is',
    async () => {
      const sas = openFolder(join(home, DEFAULT_SAS_FOLDER_NAME));
      const beside = openFolder(join(home, `${DEFAULT_SAS_FOLDER_NAME}-old`));

      await makeSasFolder(beside, home);
      makeSasFolderSync(join(beside, 'dataset'), home);

      expect(modeOf(beside)).toBe(0o755);
      expect(modeOf(sas)).toBe(0o755);
    },
  );

  // The rules file may be kept in the workspace, beside the project it rules:
  // a folder made there is the project's, as the umask makes one.
  it.skipIf(process.platform === 'win32')(
    'makes the folder of a file kept outside the sas as the umask makes a folder, and of one in the sas its owner’s alone',
    async () => {
      const reference = join(root, 'reference');
      mkdirSync(reference);
      const sas = join(root, 'sas');

      await makeFolderOf(join(root, 'project', 'rules', 'pseudonyms.json'), sas, home);
      await makeFolderOf(join(sas, 'rules.json'), sas, home);
      await makeFolderOf(join(sas, 'drafts', 'rules.json'), sas, home);

      expect(modeOf(join(root, 'project'))).toBe(modeOf(reference));
      expect(modeOf(join(root, 'project', 'rules'))).toBe(modeOf(reference));
      expect(modeOf(sas)).toBe(0o700);
      expect(modeOf(join(sas, 'drafts'))).toBe(0o700);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'writes a file of the sas its owner’s alone',
    async () => {
      const file = join(root, 'selection.json');

      await writeFile(file, '{}\n', SAS_FILE_WRITE);

      expect(modeOf(file)).toBe(0o600);
    },
  );
});
