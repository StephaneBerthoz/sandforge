import { join, resolve, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import { SaveRefusedError, namedRefusal, saveRefusalOf } from './saveRefusal.js';

const FOLDER = resolve(sep, 'home', 'me', 'exports');
const FILE = join(FOLDER, 'users.json');

/** An error of Node's file system, as it throws one. */
const disk = (code: string, message: string, path?: string): Error =>
  Object.assign(new Error(message), { code, ...(path === undefined ? {} : { path }) });

describe('why a file was not written', () => {
  it.each([
    ['EACCES', 'denied'],
    ['EROFS', 'denied'],
    ['ENOSPC', 'full'],
    ['EFBIG', 'full'],
    ['ENOENT', 'missing'],
    ['EBUSY', 'inUse'],
    ['EIO', 'other'],
  ])('reads %s as %s', (code, why) => {
    expect(saveRefusalOf(disk(code, `${code}: refused, open`), FILE)).toEqual({
      status: 'error',
      message: `${code}: refused, open`,
      why,
      path: FILE,
    });
  });

  it('reads the disk’s code in the words VS Code wraps it in, its “Error:” left out', () => {
    const wrapped = Object.assign(
      new Error("Error: EACCES: permission denied, open '/nightly.sh'"),
      { code: 'Unknown' },
    );
    expect(saveRefusalOf(wrapped, '/nightly.sh')).toMatchObject({
      message: "EACCES: permission denied, open '/nightly.sh'",
      why: 'denied',
    });
    expect(saveRefusalOf(Object.assign(new Error('no'), { code: 'NoPermissions' }), FILE).why).toBe(
      'denied',
    );
  });

  it('says no reason of the disk for what is none: a damaged backup, a file read elsewhere', () => {
    expect(saveRefusalOf(new Error('The backup of Contact is damaged'), FILE)).toEqual({
      status: 'error',
      message: 'The backup of Contact is damaged',
    });
    const read = disk('ENOENT', 'ENOENT: gone', join(resolve(sep, 'store'), 'backup.ndjson'));
    expect(saveRefusalOf(read, FILE).why).toBeUndefined();
  });
});

describe('a refusal that names the file alone', () => {
  it('keeps the folder out of the path and of the words', () => {
    const refused = namedRefusal(
      disk('EACCES', `EACCES: permission denied, open '${FILE}'`, FILE),
      FILE,
    );
    expect(refused).toBeInstanceOf(SaveRefusedError);
    expect(refused?.refused).toEqual({
      status: 'error',
      message: "EACCES: permission denied, open 'users.json'",
      why: 'denied',
      path: 'users.json',
    });
  });

  it('is none for an error that is not the disk’s', () => {
    expect(namedRefusal(new Error('not JSON'), FILE)).toBeUndefined();
  });
});
