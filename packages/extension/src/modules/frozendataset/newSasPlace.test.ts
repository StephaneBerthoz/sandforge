import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sasCommittedWithHome } from './newSasPlace.js';

/*
 * Where a selection, an extraction or a load may keep source record ids: the
 * default sas is used whatever holds the home folder, and said when git may
 * commit it with the rest of it.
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

  it.each(['.sandforge-sas/', '.sandforge-sas', '/.sandforge-sas/', '*', '/*', '.*'])(
    'says nothing once the .gitignore holds %s',
    (line) => {
      mkdirSync(join(home, '.git'));
      writeFileSync(join(home, '.gitignore'), `node_modules\r\n${line}\r\n`);

      expect(sasCommittedWithHome(join(home, '.sandforge-sas'))).toBeUndefined();
    },
  );

  it('still names it while the .gitignore leaves the sas out of what it ignores', () => {
    mkdirSync(join(home, '.git'));
    writeFileSync(join(home, '.gitignore'), '# .sandforge-sas/\n.sandforge-sas-old\n');

    expect(sasCommittedWithHome(join(home, '.sandforge-sas'))).toBe(home);
  });
});
