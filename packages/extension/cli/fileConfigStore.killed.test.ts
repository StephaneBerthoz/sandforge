/**
 * The command line's store, written by a real process killed as it writes:
 * the file must still read. A run in slices keeps where it got after each
 * write, which rewrites the store twice per 200 records; written in place, a
 * process killed during one of those writes left a store that no longer read
 * (`Unterminated string in JSON`), and with it every set and snapshot it
 * listed. The kill is a real SIGKILL of a child process, as the brief of the
 * suite asks: an exception would run what the kill skips.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

/** The extension's folder: where `tsx` resolves for the child, as for the scripts' own tests. */
const EXTENSION = resolve(__dirname, '..');

/** A store of some age: what it holds beside a run's position, in kilobytes. */
const STORE_KB = 16 * 1024;

/** How long the child is let write before it is killed, if no write in place is seen first. */
const WRITES_FOR_MS = 3_000;

/**
 * The child: opens the store, fills it, says it began, and keeps a position
 * in it again and again until it is killed.
 */
const CHILD = `
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [module, dir, kb] = process.argv.slice(2);
const { fileConfigStore } = await import(module);
const store = fileConfigStore(join(dir, 'snapshots.json'));
store.set('filler', 'x'.repeat(Number(kb) * 1024));
writeFileSync(join(dir, 'go'), '');
for (let n = 1; ; n++) store.set('position', n);
`;

/** Wait for `test` to hold, polling, or for `ms` to pass: whether it held. */
async function until(test: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (test()) return true;
    await new Promise((done) => setImmediate(done));
  }
  return false;
}

/**
 * Run the child over a store in `dir` and kill it: as soon as the store is
 * seen shorter than it was, the moment a write in place has emptied it and
 * not finished, or after {@link WRITES_FOR_MS}.
 */
async function killedWhileWriting(dir: string, child: string): Promise<void> {
  const file = join(dir, 'snapshots.json');
  const writer = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      child,
      pathToFileURL(join(__dirname, 'fileConfigStore.ts')).href,
      dir,
      String(STORE_KB),
    ],
    { cwd: EXTENSION, stdio: 'ignore' },
  );
  const exited = new Promise<void>((done) => writer.once('exit', () => done()));
  try {
    expect(await until(() => existsSync(join(dir, 'go')), 60_000)).toBe(true);
    const full = statSync(file).size;
    await until(() => (statSync(file, { throwIfNoEntry: false })?.size ?? 0) < full, WRITES_FOR_MS);
  } finally {
    writer.kill('SIGKILL');
    await exited;
  }
}

describe('fileConfigStore, its process killed as it writes', () => {
  it('leaves a store that reads, the one before the write or the one after', async () => {
    const scripts = mkdtempSync(join(tmpdir(), 'sandforge-store-child-'));
    const child = join(scripts, 'child.mjs');
    writeFileSync(child, CHILD);
    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const dir = mkdtempSync(join(tmpdir(), 'sandforge-store-killed-'));
        try {
          await killedWhileWriting(dir, child);
          const text = readFileSync(join(dir, 'snapshots.json'), 'utf8');
          const read = JSON.parse(text) as Record<string, { value: string }>;
          expect(JSON.parse(read.filler.value)).toHaveLength(STORE_KB * 1024);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    } finally {
      rmSync(scripts, { recursive: true, force: true });
    }
  }, 180_000);
});
