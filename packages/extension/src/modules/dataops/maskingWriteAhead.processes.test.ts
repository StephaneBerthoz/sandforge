/**
 * Two runs of one template on one org, from two real processes over the
 * command line's real store and a real journal: run A writes its journal;
 * run B begins while A's process is alive (it keeps no journal then), writes,
 * and says where it got; A goes on, sends one more call, and is killed — a
 * real SIGKILL, which skips what an exception would run. Decided by dates,
 * the next reading destroyed A's journal because B had spoken after A began,
 * and offered B's checkpoint, which masked again what A had masked past it.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

/** The extension's folder: where `tsx` resolves for the children. */
const EXTENSION = resolve(__dirname, '..', '..', '..');

/** The modules the children run, as file URLs. */
const MODULES = {
  store: pathToFileURL(join(EXTENSION, 'cli', 'fileConfigStore.ts')).href,
  checkpoints: pathToFileURL(join(__dirname, 'MaskingCheckpointStore.ts')).href,
  journals: pathToFileURL(join(__dirname, 'maskingWriteAhead.ts')).href,
};

/** One child: run A, run B, or the reading of the next process. */
const CHILD = `
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [modules, dir, role] = [JSON.parse(process.argv[2]), process.argv[3], process.argv[4]];
const { fileConfigStore } = await import(modules.store);
const { MaskingCheckpointStore } = await import(modules.checkpoints);
const { MaskingJournals } = await import(modules.journals);
const FP = 'a'.repeat(64);
const id = (n) => '003' + String(n).padStart(12, '0') + 'AAA';
const rows = (from, to) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ Id: id(from + i), Email: 'x' + (from + i) + '@example.invalid' }));
const store = fileConfigStore(join(dir, 'snapshots.json'));
mkdirSync(join(dir, 'backups'), { recursive: true });
const journals = new MaskingJournals({
  backups: () => join(dir, 'backups'),
  checkpoints: () => new MaskingCheckpointStore(store),
  log: () => undefined,
  snapshots: () => ({ taken: [], has: () => false }),
  setOpen: () => false,
  writtenByOthers: () => [],
});
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const run = { orgId: 'org-1', templateId: 'tpl' };
if (role === 'a') {
  const progress = { objectApiName: 'Contact', done: false, refused: [] };
  const journal = journals.begin({ runId: 'run-A', ...run, fingerprint: FP }, () => ({ objects: [progress] }), { namesGiven: () => '' });
  const first = journals.firstWrite({ runId: 'run-A', ...run }, journal);
  const call = (from, to, answered) => {
    const batch = rows(from, to);
    first.before();
    journal.sent(progress, batch);
    if (!answered) return;
    progress.afterId = id(to);
    journal.answered(progress, batch, []);
  };
  call(1, 200, true);
  call(201, 400, true);
  writeFileSync(join(dir, 'a-ready'), '');
  while (!existsSync(join(dir, 'go'))) pause(20);
  call(401, 600, true);
  call(601, 800, true);
  call(801, 1000, false);
  writeFileSync(join(dir, 'a-sent'), '');
  for (;;) pause(1000);
} else if (role === 'b') {
  journals.reading(run.orgId, run.templateId);
  const progress = { objectApiName: 'Contact', done: false, refused: [], afterId: id(200) };
  const journal = journals.begin({ runId: 'run-B', ...run, fingerprint: FP }, () => ({ objects: [progress] }), { namesGiven: () => '' });
  journals.firstWrite({ runId: 'run-B', ...run }, journal).before();
  // Its first call answered, then stopped: it says where it got as the handler ends a whole run.
  journals.settling('run-B', true).save({ id: 'run-B', ...run, fingerprint: FP, savedAt: new Date().toISOString(), objects: [progress] });
  journal?.end();
  console.log(JSON.stringify({ journal: journal === undefined ? 'none' : 'kept' }));
} else {
  const reading = journals.reading(run.orgId, run.templateId);
  const kept = reading.checkpoints.load(run.orgId, run.templateId, FP);
  const left = existsSync(join(dir, 'masking-journal')) ? 1 : 0;
  console.log(JSON.stringify({
    refusal: reading.refusal ?? null,
    checkpoint: kept ? kept.id : null,
    marks: new MaskingCheckpointStore(store).writingMarks(run.orgId, run.templateId).marks.map((m) => m.runId),
    journals: left,
  }));
}
`;

/** Start a child in `role`; the promise of its exit and what it said. */
function child(script: string, dir: string, role: string) {
  const process_ = spawn(
    process.execPath,
    ['--import', 'tsx', script, JSON.stringify(MODULES), dir, role],
    { cwd: EXTENSION, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let out = '';
  let err = '';
  process_.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
  process_.stderr.setEncoding('utf8').on('data', (chunk: string) => (err += chunk));
  const ended = new Promise<{ out: string; err: string }>((done) =>
    process_.once('exit', () => done({ out, err })),
  );
  return { process: process_, ended };
}

/** Wait for a file to appear, polling. */
async function appears(file: string, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!existsSync(file)) {
    if (Date.now() > end) throw new Error(`${file} never appeared`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

describe('two masking runs of one template on one org, from two processes', () => {
  it('leaves, and names, the journal of the run killed after another said where it got while it wrote', async () => {
    const scripts = mkdtempSync(join(tmpdir(), 'sandforge-two-runs-child-'));
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-two-runs-'));
    const script = join(scripts, 'child.mjs');
    writeFileSync(script, CHILD);
    try {
      const a = child(script, dir, 'a');
      try {
        await appears(join(dir, 'a-ready'));
        const b = await child(script, dir, 'b').ended;
        expect(b.err).toBe('');
        expect(JSON.parse(b.out)).toEqual({ journal: 'none' });
        writeFileSync(join(dir, 'go'), '');
        await appears(join(dir, 'a-sent'));
      } finally {
        a.process.kill('SIGKILL');
        await a.ended;
      }
      const journal = readdirSync(join(dir, 'masking-journal'));
      expect(journal).toHaveLength(1);

      const read = await child(script, dir, 'read').ended;

      expect(read.err).toBe('');
      const file = join(dir, 'masking-journal', journal[0]);
      expect(JSON.parse(read.out)).toEqual({
        refusal:
          'No resume carries on the last masking run of tpl on org-1: its journal, ' +
          `${file}, is of run run-A, which began before run run-B said where it got and whose ` +
          'place run run-B did not take, so neither says where the org stands; the journal is ' +
          'left as it is. The resume masked nothing; Apply masks every record of its objects ' +
          'again.',
        checkpoint: 'run-B',
        marks: ['run-A'],
        journals: 1,
      });
      expect(readdirSync(join(dir, 'masking-journal'))).toEqual(journal);
    } finally {
      rmSync(scripts, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);
});
