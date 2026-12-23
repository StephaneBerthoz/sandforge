import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { leftOutByGit } from './gitIgnored.js';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sandforge-git-ignored-'));
  mkdirSync(join(root, '.git', 'info'), { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('leftOutByGit', () => {
  it.each([
    '.sandforge-sas',
    '.sandforge-sas/',
    '/.sandforge-sas/',
    '.sandforge*',
    '.sandforge-???',
    '.sandforge-[r-t]as/',
    '.sandforge-[]s]as',
    '**/.sandforge-sas',
    '.sandforge-sas/*',
    '.sandforge-sas/**',
    '\\.sandforge-sas',
    '.*',
    '*',
    '/*',
    '.sandforge-sas/   ',
  ])('leaves the folder out by %j', (line) => {
    writeFileSync(join(root, '.gitignore'), `node_modules/\r\n${line}\r\n`);

    expect(leftOutByGit(root, join(root, '.sandforge-sas'))).toBe(true);
  });

  it.each([
    '# .sandforge-sas/',
    '.sandforge-sas-old',
    '.sandforge',
    'sandforge-sas',
    'dotfiles/.sandforge-sas',
    '.sandforge-sas/*.json',
    '*/.sandforge-sas',
    '[',
  ])('does not by %j', (line) => {
    writeFileSync(join(root, '.gitignore'), `${line}\n`);

    expect(leftOutByGit(root, join(root, '.sandforge-sas'))).toBe(false);
  });

  it('lets the last line decide', () => {
    writeFileSync(join(root, '.gitignore'), '/*\n!.sandforge-sas/\n');
    expect(leftOutByGit(root, join(root, '.sandforge-sas'))).toBe(false);

    // Every file at any depth: the folder put back, what it holds is not.
    writeFileSync(join(root, '.gitignore'), '/**\n!.sandforge-sas/\n');
    expect(leftOutByGit(root, join(root, '.sandforge-sas'))).toBe(true);

    writeFileSync(join(root, '.gitignore'), '!.sandforge-sas/\n/*\n');
    expect(leftOutByGit(root, join(root, '.sandforge-sas'))).toBe(true);
  });

  it('puts back nothing of a folder left out whole', () => {
    mkdirSync(join(root, 'home', 'sas'), { recursive: true });
    writeFileSync(join(root, '.gitignore'), 'home/\n');
    writeFileSync(join(root, 'home', '.gitignore'), '!sas/\n');

    expect(leftOutByGit(root, join(root, 'home', 'sas'))).toBe(true);
  });

  it('reads the file of each folder down to its own, and what the repository excludes', () => {
    const sas = join(root, 'home', 'sas');
    mkdirSync(sas, { recursive: true });
    expect(leftOutByGit(root, sas)).toBe(false);

    writeFileSync(join(root, 'home', '.gitignore'), '/sas\n');
    expect(leftOutByGit(root, sas)).toBe(true);
    rmSync(join(root, 'home', '.gitignore'));

    writeFileSync(join(sas, '.gitignore'), '*\n');
    expect(leftOutByGit(root, sas)).toBe(true);
    rmSync(join(sas, '.gitignore'));

    writeFileSync(join(root, '.git', 'info', 'exclude'), 'sas/\n');
    expect(leftOutByGit(root, sas)).toBe(true);
  });

  it('says nothing of a folder the repository does not hold, nor of the repository itself', () => {
    writeFileSync(join(root, '.gitignore'), '*\n');

    expect(leftOutByGit(join(root, 'project'), join(root, 'sas'))).toBe(false);
    expect(leftOutByGit(root, root)).toBe(false);
  });
});
