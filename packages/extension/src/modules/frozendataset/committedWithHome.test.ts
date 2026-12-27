import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { committedWithHome, committedWithHomeNote, ignoreLineOf } from './committedWithHome.js';

/*
 * The folder SandForge keeps the files of its runs in, in a home folder kept
 * in git: said while git would commit it, and no longer once the line the
 * message gives is added.
 */

let dir: string;
let home: string;
let journal: string;

beforeEach(() => {
  // Followed, as the repositories are named: macOS keeps its temporary folder behind a link.
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'sandforge-home-in-git-')));
  home = join(dir, 'home');
  journal = join(home, '.sandforge');
  mkdirSync(home);
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('committedWithHome', () => {
  it('names the repository a home folder kept in git is, for any folder of it', () => {
    mkdirSync(join(home, '.git'));

    expect(committedWithHome(journal)).toBe(home);
    expect(committedWithHome(join(journal, 'users', 'an-org'))).toBe(home);
    expect(committedWithHome(join(home, 'state'))).toBe(home);
  });

  it('says nothing of a home folder git does not keep, nor of a folder outside it', () => {
    expect(committedWithHome(journal)).toBeUndefined();

    // The root of a workspace is no repository: git commits nothing of it.
    writeFileSync(join(home, 'pnpm-workspace.yaml'), 'packages: []\n');
    expect(committedWithHome(journal)).toBeUndefined();

    mkdirSync(join(dir, 'project', '.git'), { recursive: true });
    expect(committedWithHome(join(dir, 'project', 'state'))).toBeUndefined();
  });

  it('names the repository of the dotfiles a folder of the home is linked into', () => {
    const dotfiles = join(home, 'dotfiles');
    mkdirSync(join(dotfiles, '.git'), { recursive: true });
    mkdirSync(join(dotfiles, 'sandforge'));
    symlinkSync(join(dotfiles, 'sandforge'), journal, 'junction');

    expect(committedWithHome(journal)).toBe(dotfiles);
  });

  it('says nothing of a folder a person made a repository itself', () => {
    mkdirSync(join(home, '.git'));
    mkdirSync(join(journal, '.git'), { recursive: true });

    expect(committedWithHome(journal)).toBeUndefined();
  });

  it.each(['.sandforge/', '/.sandforge/', '.sandforge', '.*', '/*'])(
    'says nothing once the .gitignore holds %s',
    (line) => {
      mkdirSync(join(home, '.git'));
      writeFileSync(join(home, '.gitignore'), `node_modules\n${line}\n`);

      expect(committedWithHome(journal)).toBeUndefined();
    },
  );

  it('still names it when the line leaves out the working folder of a Frozen Dataset alone', () => {
    mkdirSync(join(home, '.git'));
    writeFileSync(join(home, '.gitignore'), '.sandforge-sas/\n');

    expect(committedWithHome(journal)).toBe(home);
  });
});

describe('committedWithHomeNote', () => {
  it('names the shared folder, the repository and the line, whichever folder of it a run made', () => {
    mkdirSync(join(home, '.git'));
    const note = committedWithHomeNote(join(journal, 'replays'), journal);

    expect(note).toMatchObject({ folder: journal, root: home });
    expect(note?.message).toContain(`what SandForge keeps in ${journal} `);
    expect(note?.message).toContain(`Add /.sandforge/ to ${join(home, '.gitignore')}`);
    expect(committedWithHomeNote(join(journal, 'users'), journal)).toEqual(note);
  });

  it.each([
    '.sandforge',
    // An asterisk names no folder on Windows.
    process.platform === 'win32' ? 'my [state]' : 'my [state] *',
    join('notes', 'sandforge'),
  ])('gives a line that ends it, for a folder named %s', (name) => {
    const folder = join(home, name);
    mkdirSync(join(home, '.git'));
    expect(committedWithHomeNote(folder, folder)?.root).toBe(home);

    appendFileSync(join(home, '.gitignore'), `${ignoreLineOf(home, folder)}\n`);
    expect(committedWithHomeNote(folder, folder)).toBeUndefined();
  });

  it('names a store of its own a person gave, outside the shared folder', () => {
    mkdirSync(join(home, '.git'));

    expect(committedWithHomeNote(join(home, 'store'), journal)?.folder).toBe(join(home, 'store'));
  });
});
