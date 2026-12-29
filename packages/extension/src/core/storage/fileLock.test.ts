import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FILE_HELD, putInPlace, withFileHeld, withFileHeldAsync } from './fileLock.js';

/** The names a folder refuses to make a file under, and how: none, as a folder of one's own. */
const folder = vi.hoisted(() => ({
  refuses: undefined as ((name: string) => string | undefined) | undefined,
}));

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    writeFileSync: (...given: Parameters<typeof fs.writeFileSync>): void => {
      const code = folder.refuses?.(String(given[0]));
      if (code !== undefined) {
        throw Object.assign(
          new Error(`${code}: operation not permitted, open '${String(given[0])}'`),
          {
            code,
          },
        );
      }
      fs.writeFileSync(...given);
    },
  };
});

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-hold-'));
  file = join(dir, 'store.json');
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** A hold another process has on the file, as it is written. */
function heldBy(pid: number, host = hostname(), token = 'another'): void {
  writeFileSync(`${file}.lock`, JSON.stringify({ pid, host, token }));
}

/**
 * Give the test a clock of its own, which a wait moves on by what it waits for
 * and nothing else does, and answer what was waited since, in milliseconds. By
 * the machine's clock, a busy one made a change done at once look waited for.
 */
function clockOfItsOwn(): () => number {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.spyOn(Atomics, 'wait').mockImplementation((_array, _index, _value, ms) => {
    vi.advanceTimersByTime(Math.ceil(Number(ms)));
    return 'timed-out';
  });
  const began = Date.now();
  return () => Date.now() - began;
}

describe('withFileHeld', () => {
  it('holds the file while the change is made, and leaves nothing beside it', () => {
    const during = withFileHeld(file, () => {
      writeFileSync(file, 'changed');
      return JSON.parse(readFileSync(`${file}.lock`, 'utf8')) as { pid: number };
    });

    expect(during.pid).toBe(process.pid);
    expect(readdirSync(dir)).toEqual(['store.json']);
  });

  it('lets the file go when the change throws, and says what it threw', () => {
    expect(() =>
      withFileHeld(file, () => {
        throw new Error('no room left');
      }),
    ).toThrow('no room left');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('makes a change within a change under the same hold', () => {
    const said = withFileHeld(file, () =>
      withFileHeld(join(dir, '.', 'store.json'), () => 'inner'),
    );
    expect(said).toBe('inner');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('takes over at once the hold of a process of this machine that is gone', () => {
    heldBy(4_000_001);
    const waited = clockOfItsOwn();
    expect(withFileHeld(file, () => 'made', { isRunning: () => false })).toBe('made');
    // The one pause between taking the hold away and taking the file.
    expect(waited()).toBeLessThan(100);
    expect(readdirSync(dir)).toEqual([]);
  });

  it.each([
    ['a process that runs, its number used again', (): void => heldBy(4_000_001)],
    ['a process of another computer', (): void => heldBy(12, 'another-computer')],
    ['nobody it says, half written', (): void => writeFileSync(`${file}.lock`, '')],
  ])('takes over the hold of %s once it stood too long', (_who, hold) => {
    hold();
    const waited = clockOfItsOwn();
    const options = { isRunning: () => true, staleMs: 150 };
    expect(withFileHeld(file, () => 'made', options)).toBe('made');
    expect(waited()).toBeGreaterThanOrEqual(150);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('refuses the change when its turn does not come, naming who holds and the file to delete', () => {
    heldBy(4_000_001);
    let made = false;
    const change = (): void => {
      made = true;
    };
    const options = { isRunning: () => true, waitMs: 100 };

    expect(() => withFileHeld(file, change, options)).toThrow(
      expect.objectContaining({
        code: FILE_HELD,
        message: expect.stringMatching(
          /store\.json was not changed: other commands kept writing it .*process 4000001.*delete .*store\.json\.lock first/,
        ) as string,
      }) as Error,
    );
    expect(made).toBe(false);
    // The way out it names works.
    rmSync(`${file}.lock`);
    withFileHeld(file, change, options);
    expect(made).toBe(true);
  });

  it('makes the change again, from its read, when another process took the file over meanwhile', () => {
    writeFileSync(file, 'as it was');
    let tries = 0;
    withFileHeld(file, (hold) => {
      tries += 1;
      const read = readFileSync(file, 'utf8');
      if (tries === 1) {
        // This process was put to sleep: another took the file over, wrote, and let go.
        rmSync(`${file}.lock`);
        writeFileSync(file, `${read}, and theirs`);
      }
      hold.stillHeld();
      writeFileSync(file, `${read}, and ours`);
    });

    expect(tries).toBe(2);
    expect(readFileSync(file, 'utf8')).toBe('as it was, and theirs, and ours');
    expect(readdirSync(dir)).toEqual(['store.json']);
  });

  it('leaves alone the hold of the process that took it over', () => {
    withFileHeld(file, () => {
      rmSync(`${file}.lock`);
      heldBy(process.pid, hostname(), 'theirs');
    });
    expect(readFileSync(`${file}.lock`, 'utf8')).toContain('theirs');
  });

  it('runs the change where no file can be made beside it: what it writes says why', () => {
    const nowhere = join(dir, 'not-there', 'store.json');
    expect(() => withFileHeld(nowhere, () => writeFileSync(nowhere, 'x'))).toThrow('ENOENT');
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    chmodSync(dir, 0o500);
    try {
      // A change that writes nothing goes through, as it did.
      expect(withFileHeld(file, () => 'nothing to write')).toBe('nothing to write');
    } finally {
      chmodSync(dir, 0o700);
    }
  });
});

/*
 * Windows says a folder that takes no new file in the words it says of a name
 * whose file is being removed, on any computer these tests run on.
 */
describe('a file refused on Windows', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;

  beforeEach(() => Object.defineProperty(process, 'platform', { ...platform, value: 'win32' }));
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform);
    folder.refuses = undefined;
  });

  /** A change that writes the file, as a store does. */
  const change = (): void => writeFileSync(file, 'changed');

  it.each(['EPERM', 'EACCES', 'EBUSY'])(
    'says at once what refuses the change where the folder takes no new file (%s), and blames no other command',
    async (code) => {
      folder.refuses = () => code;
      const options = { waitMs: 3_000 };
      const waited = clockOfItsOwn();

      expect(() => withFileHeld(file, change, options)).toThrow(
        expect.objectContaining({ code }) as Error,
      );
      let ended = false;
      const refused = withFileHeldAsync(file, async () => change(), options).finally(
        () => (ended = true),
      );
      void refused.catch(() => undefined);
      while (!ended) await vi.advanceTimersByTimeAsync(10);
      await expect(refused).rejects.toMatchObject({ code });
      // A change that writes nothing goes through, as elsewhere.
      expect(withFileHeld(file, () => 'nothing to write', options)).toBe('nothing to write');
      expect(waited()).toBeLessThan(options.waitMs);
      expect(readdirSync(dir)).toEqual([]);
    },
  );

  it('waits for the name of a hold being removed, however long that takes, and holds the file then', async () => {
    let refused = 0;
    const until = Date.now() + 600;
    folder.refuses = (name) => {
      if (!name.endsWith('.lock') || Date.now() > until) return undefined;
      refused += 1;
      return 'EPERM';
    };

    const heldThen = withFileHeld(file, () => existsSync(`${file}.lock`));
    expect(refused).toBeGreaterThan(1);
    expect(heldThen).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe('withFileHeldAsync', () => {
  it('makes two changes of this process one after the other, whatever the first ended on', async () => {
    const order: string[] = [];
    const first = withFileHeldAsync(file, async () => {
      order.push('first begins');
      await new Promise((done) => setTimeout(done, 30));
      order.push('first ends');
      throw new Error('refused');
    });
    const second = withFileHeldAsync(file, async () => {
      order.push('second begins');
      return existsSync(`${file}.lock`);
    });

    await expect(first).rejects.toThrow('refused');
    await expect(second).resolves.toBe(true);
    expect(order).toEqual(['first begins', 'first ends', 'second begins']);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('waits for another process, and takes its hold over once it stood too long', async () => {
    heldBy(4_000_001);
    const options = { isRunning: () => true, staleMs: 100 };
    await expect(withFileHeldAsync(file, async () => 'made', options)).resolves.toBe('made');
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe('putInPlace', () => {
  it('puts a file in the place of another, and says why it cannot', () => {
    writeFileSync(file, 'before');
    writeFileSync(join(dir, 'next'), 'after');
    putInPlace(join(dir, 'next'), file);
    expect(readFileSync(file, 'utf8')).toBe('after');

    mkdirSync(join(dir, 'folder'));
    writeFileSync(join(dir, 'folder', 'in'), '');
    expect(() => putInPlace(join(dir, 'not-there'), file)).toThrow('ENOENT');
  });
});
