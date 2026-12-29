/**
 * Two commands on one store, as two real processes: each keeps a snapshot
 * after another in `snapshots.json`, and adds a line to a list kept under one
 * key. Read by one as the other put its own change in place, the file was
 * written back without it: of 300 snapshots kept so, 260 were listed, and the
 * files of the others were in no list a restore reads.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fileConfigStore } from './fileConfigStore.js';

/** The extension's folder: where `tsx` resolves for the children. */
const EXTENSION = resolve(__dirname, '..');

/** The modules the children run, as file URLs. */
const MODULES = {
  store: pathToFileURL(join(__dirname, 'fileConfigStore.ts')).href,
  lock: pathToFileURL(join(EXTENSION, 'src', 'core', 'storage', 'fileLock.ts')).href,
};

/** What each child writes. */
const EACH = 120;

/** One child: a command that keeps snapshots, or one killed as it holds the store. */
const CHILD = `
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [modules, dir, role] = [JSON.parse(process.argv[2]), process.argv[3], process.argv[4]];
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const path = join(dir, 'snapshots.json');
if (role === 'killed') {
  const { withFileHeld } = await import(modules.lock);
  withFileHeld(path, () => {
    writeFileSync(join(dir, 'holds'), '');
    for (;;) pause(1000);
  });
}
const { fileConfigStore } = await import(modules.store);
const store = fileConfigStore(path);
writeFileSync(join(dir, 'ready-' + role), '');
while (!existsSync(join(dir, 'go'))) pause(5);
for (let n = 0; n < ${EACH}; n++) {
  store.set('backup:' + role + '-' + n, { operationId: role + '-' + n }, 'backups');
  store.exclusively(() => store.set('lines', [...(store.get('lines') ?? []), role + '-' + n]));
}
`;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-two-commands-'));
  writeFileSync(join(dir, 'child.mts'), CHILD);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Start a child in `role`; the promise of its exit code and what it said. */
function child(role: string) {
  const started = spawn(
    process.execPath,
    ['--import', 'tsx', join(dir, 'child.mts'), JSON.stringify(MODULES), dir, role],
    { cwd: EXTENSION, stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let said = '';
  started.stderr.setEncoding('utf8').on('data', (chunk: string) => (said += chunk));
  const ended = new Promise<{ code: number | null; said: string }>((done) =>
    started.once('exit', (code) => done({ code, said })),
  );
  return { process: started, ended };
}

/** Wait for a file to appear, polling. */
async function appears(name: string): Promise<void> {
  const end = Date.now() + 60_000;
  while (!existsSync(join(dir, name))) {
    if (Date.now() > end) throw new Error(`${name} never appeared`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

describe('a store two commands write at once', () => {
  it('lists every snapshot of both, and every line of a list they share', async () => {
    const commands = [child('a'), child('b')];
    await appears('ready-a');
    await appears('ready-b');
    writeFileSync(join(dir, 'go'), '');
    for (const { ended } of commands) expect(await ended).toMatchObject({ code: 0 });

    const store = fileConfigStore(join(dir, 'snapshots.json'));
    expect(store.getKeysByPrefix('backup:')).toHaveLength(2 * EACH);
    expect(new Set(store.get<string[]>('lines')).size).toBe(2 * EACH);
    // Nothing is left beside it: no hold, no file half put in place.
    expect(readdirSync(dir).filter((name) => name.startsWith('snapshots.json'))).toEqual([
      'snapshots.json',
    ]);
  }, 120_000);

  it('is written at once after a command was killed as it held it', async () => {
    const killed = child('killed');
    await appears('holds');
    killed.process.kill('SIGKILL');
    await killed.ended;
    expect(existsSync(join(dir, 'snapshots.json.lock'))).toBe(true);

    const waits = vi.spyOn(Atomics, 'wait');
    const store = fileConfigStore(join(dir, 'snapshots.json'));
    store.set('backup:after', { operationId: 'after' }, 'backups');

    // What the write asked to wait for: a pause between two tries, never its turn.
    const waited = waits.mock.calls.reduce((sum, given) => sum + Number(given[3]), 0);
    waits.mockRestore();
    expect(waited).toBeLessThan(100);
    expect(store.getKeysByPrefix('backup:')).toEqual(['backup:after']);
    expect(existsSync(join(dir, 'snapshots.json.lock'))).toBe(false);
  }, 120_000);
});
