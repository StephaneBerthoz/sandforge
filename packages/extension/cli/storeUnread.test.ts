import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fileConfigStore } from './fileConfigStore.js';
import { StoreUnread } from './storeUnread.js';

/** The code the system refuses the read of a file with: none, as for a file of one's own. */
const system = vi.hoisted(() => ({
  refuses: undefined as ((path: string) => string | undefined) | undefined,
}));

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    readFileSync: (...given: Parameters<typeof fs.readFileSync>) => {
      const code = system.refuses?.(String(given[0]));
      if (code !== undefined) throw Object.assign(new Error(`${code}: refused`), { code });
      return fs.readFileSync(...given);
    },
  };
});

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-unread-'));
});

afterEach(() => {
  system.refuses = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** What opening the store at `path` throws. */
function thrownBy(path: string): StoreUnread {
  try {
    fileConfigStore(path);
  } catch (err: unknown) {
    return err as StoreUnread;
  }
  throw new Error('the store opened');
}

describe('a store file that does not read', () => {
  it.each([
    ['cut short', '{"backup:op-1": {"value": "{\\"totalRec'],
    ['empty', ''],
    ['a list', '[]'],
    ['null', 'null'],
  ])('is named, with both ways out, when it is %s', (_how, text) => {
    const path = join(dir, 'snapshots.json');
    writeFileSync(path, text);

    const thrown = thrownBy(path);

    expect(thrown).toBeInstanceOf(StoreUnread);
    expect(thrown.message).toBe(
      `The list of the snapshots of this machine, ${path}, could not be read (it is not whole ` +
        'JSON). Put back a copy of it, or move it aside to start a new one: SandForge then no ' +
        'longer lists, restores or deletes the snapshots of the old one, whose records stay in ' +
        `${join(dir, 'backups')}; a masking stopped part-way cannot be resumed, and a template ` +
        'saved there is no longer known.',
    );
    // Not written over: a copy put back is read as it was.
    expect(readFileSync(path, 'utf8')).toBe(text);

    // Moved aside, as it says, a new one starts.
    renameSync(path, `${path}.aside`);
    fileConfigStore(path).set('backup:op-2', { operationId: 'op-2' }, 'backups');
    expect(fileConfigStore(path).getKeysByPrefix('backup:')).toEqual(['backup:op-2']);
  });

  it('never quotes what the file holds, which the parser does', () => {
    const path = join(dir, 'configStore.json');
    writeFileSync(path, '{"name": someone@example.com}');

    const { message } = thrownBy(path);

    expect(message).toContain(`${path}, which SandForge keeps between two runs, could not be read`);
    expect(message).toContain('the configurations saved there, and the runs recorded there');
    expect(message).not.toContain('someone');
  });

  it('says why the system would not read it, in its code', () => {
    const path = join(dir, 'snapshots.json');
    mkdirSync(path);
    expect(thrownBy(path).reason).toBe('EISDIR');
  });

  it.each(['EACCES', 'EPERM', 'EBUSY'])(
    'is left where it is when the system refuses to open it (%s): the access is to give back, or the line to run again',
    (code) => {
      const path = join(dir, 'snapshots.json');
      fileConfigStore(path).set('backup:op-1', { operationId: 'op-1' }, 'backups');
      system.refuses = (asked) => (asked === path ? code : undefined);

      const thrown = thrownBy(path);

      expect(thrown.reason).toBe(code);
      expect(thrown.message).toBe(
        `The list of the snapshots of this machine, ${path}, could not be read (${code}): the ` +
          'system did not let it be opened, which says nothing against what it holds. Give the ' +
          'user who runs this line read and write access to it and to its folder, or run the ' +
          'line again once the program that has it open ends. Leave the file where it is.',
      );
      system.refuses = undefined;
      expect(fileConfigStore(path).getKeysByPrefix('backup:')).toEqual(['backup:op-1']);
    },
  );

  it('is read all the same, on Windows, once the program that replaces it lets it go', () => {
    const path = join(dir, 'snapshots.json');
    fileConfigStore(path).set('backup:op-1', { operationId: 'op-1' }, 'backups');
    let refused = 0;
    system.refuses = (asked) => {
      if (asked !== path || refused === 3) return undefined;
      refused += 1;
      return 'EPERM';
    };
    const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    try {
      expect(fileConfigStore(path).getKeysByPrefix('backup:')).toEqual(['backup:op-1']);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
    expect(refused).toBe(3);
  });

  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)(
    'is not taken for a store not made yet when its folder may not be entered',
    () => {
      const path = join(dir, 'snapshots.json');
      fileConfigStore(path).set('backup:op-1', { operationId: 'op-1' }, 'backups');
      chmodSync(dir, 0o000);
      try {
        expect(thrownBy(path).reason).toBe('EACCES');
      } finally {
        chmodSync(dir, 0o700);
      }
    },
  );
});
