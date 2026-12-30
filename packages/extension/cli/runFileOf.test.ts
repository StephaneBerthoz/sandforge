import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runFileOf } from './runFileOf.js';

describe('runFileOf', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'run-file-'));
    mkdirSync(join(dir, 'sync-runs'));
    file = join(dir, 'sync-runs', 'sandforge-sync-1.ndjson');
    writeFileSync(file, `${JSON.stringify({ run: { runId: 'sandforge-sync-1' } })}\n`);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('tells a run file, and a run id, from a summary', () => {
    const summary = join(dir, 'run.json');
    writeFileSync(summary, JSON.stringify({ tool: 'sandforge-sync' }, null, 2));

    expect(runFileOf(file, dir)).toBe(file);
    expect(runFileOf('sandforge-sync-1', dir)).toBe(file);
    expect(runFileOf(summary, dir)).toBeUndefined();
    expect(runFileOf('sandforge-sync-unknown', dir)).toBeUndefined();
    expect(runFileOf('../sandforge-sync-1', dir)).toBeUndefined();
  });

  it("looks for a seed's run under its own folder", () => {
    mkdirSync(join(dir, 'seed-runs'));
    const seed = join(dir, 'seed-runs', 'seed-1.ndjson');
    writeFileSync(seed, `${JSON.stringify({ run: { runId: 'seed-1' } })}\n`);

    expect(runFileOf('seed-1', dir, 'seed-runs')).toBe(seed);
    expect(runFileOf('seed-1', dir)).toBeUndefined();
  });
});
