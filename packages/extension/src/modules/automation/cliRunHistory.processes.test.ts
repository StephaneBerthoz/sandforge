/**
 * Two runs of one pipeline that end at once, as two real processes: each adds
 * its run to the pipeline's history. Read by one as the other put its own in
 * place, the history was written back without that run.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { cliHistoryFileOf } from './cliRunHistory.js';

/** The extension's folder: where `tsx` resolves for the children. */
const EXTENSION = resolve(__dirname, '..', '..', '..');

const MODULE = pathToFileURL(join(__dirname, 'cliRunHistory.ts')).href;
const PIPELINE = '3f1c2b9e-6a0d-4c8e-9b7a-2d4f6e8a1c3b';

/** The runs each child ends: fewer than a history keeps, both together. */
const EACH = 20;

const CHILD = `
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [module, dir, role] = process.argv.slice(2);
const { recordCliRun } = await import(module);
writeFileSync(join(dir, 'ready-' + role), '');
while (!existsSync(join(dir, 'go'))) await new Promise((done) => setTimeout(done, 5));
for (let n = 0; n < ${EACH}; n++) {
  recordCliRun(dir, '${PIPELINE}', {
    runId: role + '-' + n,
    pipelineId: '${PIPELINE}',
    pipelineName: 'Nightly reset',
    status: 'completed',
    triggeredBy: 'schedule',
    startTime: new Date(Date.UTC(2026, 10, 1, 2, n)).toISOString(),
    duration: 1000,
    stepCount: 1,
    errorCount: 0,
  });
}
`;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-two-runs-'));
  writeFileSync(join(dir, 'child.mts'), CHILD);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the history of a pipeline two runs end at once', () => {
  it('lists every run of both', async () => {
    const ends = ['a', 'b'].map((role) => {
      const child = spawn(
        process.execPath,
        ['--import', 'tsx', join(dir, 'child.mts'), MODULE, dir, role],
        { cwd: EXTENSION, stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let said = '';
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => (said += chunk));
      return new Promise((done) => child.once('exit', (code) => done({ code, said })));
    });
    const end = Date.now() + 60_000;
    while (!['a', 'b'].every((role) => existsSync(join(dir, `ready-${role}`)))) {
      if (Date.now() > end) throw new Error('the children never began');
      await new Promise((done) => setTimeout(done, 10));
    }
    writeFileSync(join(dir, 'go'), '');
    for (const ended of ends) expect(await ended).toMatchObject({ code: 0 });

    const kept = JSON.parse(readFileSync(cliHistoryFileOf(dir, PIPELINE), 'utf8')) as {
      entries: { runId: string }[];
    };
    expect(new Set(kept.entries.map(({ runId }) => runId)).size).toBe(2 * EACH);
  }, 180_000);
});
