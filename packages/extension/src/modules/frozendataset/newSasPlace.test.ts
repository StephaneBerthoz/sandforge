import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { newDatasetRefusal, newSasRefusal, sasCommittedWithHome } from './newSasPlace.js';

/*
 * Where a selection, an extraction or a load may keep source record ids: in no
 * repository, whichever SandForge was started from. The default sas is used
 * whatever holds the home folder, and said when git may commit it with the
 * rest of it.
 */

let dir: string;
let home: string;

beforeEach(() => {
  // Followed, as the repositories are named: macOS keeps its temporary folder behind a link.
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'sandforge-new-sas-')));
  home = join(dir, 'home');
  mkdirSync(home);
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

/** A repository in the test's folder. */
function repository(name: string): string {
  const root = join(dir, name);
  mkdirSync(join(root, '.git'), { recursive: true });
  return root;
}

describe('newSasRefusal', () => {
  it('refuses a sas in a repository SandForge was not started from, naming both', () => {
    const project = repository('project');

    expect(newSasRefusal(join(project, 'exports', 'sas'))).toMatchObject({
      resolvedPath: join(project, 'exports', 'sas'),
      repoRoot: project,
    });
  });

  it('refuses one whose folder is a link into a repository', () => {
    const project = repository('project');
    mkdirSync(join(project, 'exports'));
    symlinkSync(join(project, 'exports'), join(dir, 'elsewhere'), 'junction');

    expect(newSasRefusal(join(dir, 'elsewhere', 'sas'))?.repoRoot).toBe(project);
  });

  it('takes one no repository holds, and the default one of a home folder kept in git', () => {
    expect(newSasRefusal(join(dir, 'sas'))).toBeUndefined();

    mkdirSync(join(home, '.git'));
    expect(newSasRefusal(join(home, '.sandforge-sas'))).toBeUndefined();
    expect(newSasRefusal(join(home, 'notes', 'sas'))?.repoRoot).toBe(home);
  });

  it('takes the one an environment keeps in the folder of the command lines, wherever that is', () => {
    const checkout = repository('checkout');
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(checkout, 'state'));

    expect(newSasRefusal(join(checkout, 'state', 'env', 'frozen', 'people'))).toBeUndefined();
    expect(newSasRefusal(join(checkout, 'sas'))?.repoRoot).toBe(checkout);
  });

  it('refuses any other sas named in that folder, which its repository would commit unsaid', () => {
    const checkout = repository('checkout');
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(checkout, 'state'));
    expect(newSasRefusal(join(checkout, 'state', 'my-sas'))?.repoRoot).toBe(checkout);

    vi.stubEnv('SANDFORGE_JOURNAL_DIR', '');
    mkdirSync(join(home, '.git'));
    expect(newSasRefusal(join(home, '.sandforge', 'my-sas'))?.repoRoot).toBe(home);
    expect(
      newSasRefusal(join(home, '.sandforge', 'env', 'org', 'dev', 'frozen', 'people')),
    ).toBeUndefined();
    rmSync(join(home, '.git'), { recursive: true });
    expect(newSasRefusal(join(home, '.sandforge', 'my-sas'))).toBeUndefined();
  });
});

describe('newDatasetRefusal', () => {
  it('refuses a dataset in the repository of a folder open in the window, and in no other', () => {
    const project = repository('project');
    const other = repository('datasets');
    mkdirSync(join(project, 'app'));
    const open = [join(dir, 'notes'), join(project, 'app')];

    expect(newDatasetRefusal(join(project, 'dataset'), open)).toMatchObject({
      resolvedPath: join(project, 'dataset'),
      repoRoot: project,
    });
    expect(newDatasetRefusal(join(other, 'people'), open)).toBeUndefined();
    expect(newDatasetRefusal(join(project, 'dataset'), [])).toBeUndefined();
  });

  it('takes the one of the default sas while the home folder kept in git is open', () => {
    mkdirSync(join(home, '.git'));

    expect(newDatasetRefusal(join(home, '.sandforge-sas', 'dataset'), [home])).toBeUndefined();
  });
});

describe('sasCommittedWithHome', () => {
  it('names the repository a home folder kept in git is, for the default sas in it', () => {
    mkdirSync(join(home, '.git'));

    expect(sasCommittedWithHome(join(home, '.sandforge-sas'))).toBe(home);
  });

  it('says nothing of a home folder no repository holds, nor of a sas elsewhere', () => {
    expect(sasCommittedWithHome(join(home, '.sandforge-sas'))).toBeUndefined();

    mkdirSync(join(home, '.git'));
    expect(sasCommittedWithHome(join(dir, 'sas'))).toBeUndefined();
  });

  it.each([
    '.sandforge-sas/',
    '.sandforge-sas',
    '/.sandforge-sas/',
    '*',
    '/*',
    '.*',
    '.sandforge*',
    '**/.sandforge-sas/',
    '.sandforge-sas/*',
  ])('says nothing once the .gitignore holds %s', (line) => {
    mkdirSync(join(home, '.git'));
    writeFileSync(join(home, '.gitignore'), `node_modules\r\n${line}\r\n`);

    expect(sasCommittedWithHome(join(home, '.sandforge-sas'))).toBeUndefined();
  });

  it('says nothing of a sas whose own .gitignore leaves out what it holds', () => {
    mkdirSync(join(home, '.git'));
    mkdirSync(join(home, '.sandforge-sas'));
    writeFileSync(join(home, '.sandforge-sas', '.gitignore'), '*\n');

    expect(sasCommittedWithHome(join(home, '.sandforge-sas'))).toBeUndefined();
  });

  it('names it when a line after the one that leaves it out puts it back', () => {
    mkdirSync(join(home, '.git'));
    writeFileSync(join(home, '.gitignore'), '/*\n!.sandforge-sas/\n');

    expect(sasCommittedWithHome(join(home, '.sandforge-sas'))).toBe(home);
  });

  it('still names it while the .gitignore leaves the sas out of what it ignores', () => {
    mkdirSync(join(home, '.git'));
    writeFileSync(join(home, '.gitignore'), '# .sandforge-sas/\n.sandforge-sas-old\n');

    expect(sasCommittedWithHome(join(home, '.sandforge-sas'))).toBe(home);
  });
});
