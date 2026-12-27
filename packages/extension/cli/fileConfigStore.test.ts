import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileConfigStore } from './fileConfigStore.js';

describe('fileConfigStore', () => {
  it('keeps what it was given across two openings of the same file', () => {
    // A handler writes through it and reads it back on the next run — a
    // snapshot to restore, a selection to extract — so a map in memory
    // would lose everything between one run of a script and the next.
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-cli-test-'));
    const path = join(dir, 'snapshots.json');
    try {
      const first = fileConfigStore(path);
      first.set('backup:op-1', { operationId: 'op-1', totalRecords: 3 }, 'backups');

      const second = fileConfigStore(path);
      expect(second.get('backup:op-1')).toEqual({ operationId: 'op-1', totalRecords: 3 });
      expect(second.getKeysByPrefix('backup:')).toEqual(['backup:op-1']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('holds what a dry run sets and deletes in memory, its file left as it is', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-cli-test-'));
    const path = join(dir, 'snapshots.json');
    try {
      fileConfigStore(path).set('backup:op-1', { operationId: 'op-1' }, 'backups');
      const before = readFileSync(path, 'utf8');

      const dry = fileConfigStore(path, { readOnly: true });
      dry.set('backup:op-2', { operationId: 'op-2' }, 'backups');
      expect(dry.delete('backup:op-1')).toBe(true);

      expect(dry.getKeysByPrefix('backup:')).toEqual(['backup:op-2']);
      expect(readFileSync(path, 'utf8')).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('starts empty on a file that is not there yet', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-cli-test-'));
    try {
      const store = fileConfigStore(join(dir, 'nothing-here.json'));
      expect(store.getKeysByPrefix('backup:')).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.runIf(process.platform !== 'win32')('writes a file its owner alone can read', () => {
    // A store keeps what a run kept of an org: a masking run's snapshot
    // metadata, its checkpoints, the templates it saved.
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-cli-test-'));
    try {
      const path = join(dir, 'snapshots.json');
      fileConfigStore(path).set('backup:op-1', { operationId: 'op-1' }, 'backups');
      expect(statSync(path).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes beside the store under a name of its own process, which another process does not stand in the way of', () => {
    // Two commands on one store each write beside it before putting their
    // file in place: under one name for both, one wrote over the other's.
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-cli-test-'));
    const path = join(dir, 'snapshots.json');
    try {
      mkdirSync(`${path}.next`);
      const store = fileConfigStore(path);
      store.set('backup:op-1', { operationId: 'op-1' }, 'backups');
      expect(fileConfigStore(path).get('backup:op-1')).toEqual({ operationId: 'op-1' });
      expect(readdirSync(dir).sort()).toEqual(['snapshots.json', 'snapshots.json.next']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
