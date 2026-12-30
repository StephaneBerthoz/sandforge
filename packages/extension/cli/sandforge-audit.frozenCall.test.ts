import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { referenceIdMappingFileName } from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import { main } from './sandforge-audit.js';
import { takenBackLoad } from '../src/modules/audit/orgInventory.fixtures.js';
import { typedWord } from './invocation.js';

/**
 * `audit --left` of a Frozen load killed during a call: the call is named on
 * the line a Seed or a Sync run killed during one is named on. Run for real,
 * the load's 150 contacts were in the org, and the inventory said nothing of
 * them.
 */

const TARGET = '00D000000000001AAA';
/** A process that is not running: the window whose load was killed. */
const GONE = 2_147_483_646;
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`exit ${code}`);
  }
}

let dir: string;
let sas: string;
let out: string;
const before = process.env['SANDFORGE_JOURNAL_DIR'];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-audit-frozen-call-'));
  sas = join(dir, 'sas');
  mkdirSync(sas, { recursive: true });
  process.env['SANDFORGE_JOURNAL_DIR'] = join(dir, 'journal');
  out = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
    out += chunk;
    return true;
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation((() => true) as never);
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Exited(code);
  }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  if (before === undefined) delete process.env['SANDFORGE_JOURNAL_DIR'];
  else process.env['SANDFORGE_JOURNAL_DIR'] = before;
  rmSync(dir, { recursive: true, force: true });
});

/** The journal a load into the target killed during `calls` left in the sas. */
function killedLoad(lines: readonly unknown[]): void {
  const startedAt = '2026-12-01T10:00:00.000Z';
  const file = join(
    sas,
    referenceIdMappingFileName(TARGET).replace(/\.json$/, `.load-${Date.parse(startedAt)}.ndjson`),
  );
  const head = { journal: { startedAt, pid: GONE } };
  writeFileSync(file, [head, ...lines].map((line) => `${JSON.stringify(line)}\n`).join(''));
}

const deps = () => ({
  organizationIdOf: () => Promise.resolve(TARGET),
  sessionOf: () => Promise.reject(new Error('nothing is recounted here')),
  sasDirs: () => [sas],
  muteLeasesDir: () => join(dir, 'mute-leases'),
});

describe('--left: a Frozen load stopped during a call', () => {
  it('names the call beside what the load created, with the line of a Seed or a Sync run', async () => {
    killedLoad([
      { at: '2026-12-01T10:01:00.000Z', object: 'Account', sending: 1 },
      { at: '2026-12-01T10:01:01.000Z', object: 'Account', created: [['A-1', fakeId('001', 1)]] },
      { at: '2026-12-01T10:02:00.000Z', object: 'Contact', sending: 150 },
    ]);

    await main(['node', 'sandforge-audit.ts', '--org', 'TGT', '--left'], deps()).catch(
      (err: unknown) => {
        if (!(err instanceof Exited)) throw err;
      },
    );

    expect(out).toContain('left: Account 1');
    expect(out).toContain(
      'stopped during a call of 150 Contact row(s), 2026-12-01 10:02 UTC: what the org took of it is ' +
        "in no file; --sweep-list of its removal shows what the run's user created then, and " +
        '--sweep deletes what it ties to the run',
    );
  });

  it('names the call of a load killed during its first, which no sweep can check, and leaves the exit at 1', async () => {
    // Its journal names the call alone. Left out, the inventory said nothing
    // was left in the org, exit 0, the call's 150 contacts there.
    killedLoad([{ at: '2026-12-01T10:02:00.000Z', object: 'Contact', sending: 150 }]);

    await main(['node', 'sandforge-audit.ts', '--org', 'TGT', '--left'], deps()).catch(
      (err: unknown) => {
        if (!(err instanceof Exited)) throw err;
      },
    );

    expect(out).toContain('2026-12-01T10:00:00.000Z  2026-12-01 10:00 UTC  stopped as it wrote');
    expect(out).toContain(
      'stopped during a call of 150 Contact row(s), 2026-12-01 10:02 UTC, before it named a record ' +
        'it created: what the org took of it is named nowhere, and nothing of the load dates ' +
        "the call's window, which no sweep can check; look for it among the Contact records " +
        "the load's user created from then and in the ten minutes after, the longest a call " +
        'runs, and once that is done, its removal with ' +
        '--accept-unread-call Contact@2026-12-01T10:02:00.000Z settles it at your word, deleting ' +
        'nothing',
    );
    // Not the line of a call a removal's --sweep-list shows.
    expect(out).not.toContain('--sweep-list');
    expect(out).toContain(`--sas-dir ${typedWord(sas)} --target TGT --preview`);
    expect(out).toContain('Left: 1 run(s), 0 record(s).');
    expect(out).not.toContain('Nothing left in TGT');
    expect(process.exitCode).toBe(1);
  });

  it('names, of a load killed during its first call that kept the target’s clock, the sweep that takes what it wrote', async () => {
    // Its window is dated: sent to look by hand, the person found the call's
    // 150 contacts among everyone's, and the word deletes none of them.
    killedLoad([
      { clock: { at: '2026-12-01T10:01:59.000Z', ahead: 0 } },
      { at: '2026-12-01T10:02:00.000Z', object: 'Contact', sending: 150 },
    ]);

    await main(['node', 'sandforge-audit.ts', '--org', 'TGT', '--left'], deps()).catch(
      (err: unknown) => {
        if (!(err instanceof Exited)) throw err;
      },
    );

    expect(out).toContain(
      'stopped during a call of 150 Contact row(s), 2026-12-01 10:02 UTC, before it named a record ' +
        'it created: what the org took of it is in no file; its removal with --loaded-at ' +
        "2026-12-01T10:02:00.000Z --sweep-list lists what the load's user created in the call's " +
        "window, and with --sweep in its place deletes what is the call's and settles the call " +
        'once nothing of it is left there',
    );
    expect(out).not.toContain('--accept-unread-call');
    expect(process.exitCode).toBe(1);
  });

  it('names the call of a load taken back whole that nothing settled, in the same words, where it named nothing', async () => {
    // A load of the sas is refused while that call is open: left out for
    // leaving no record, the call went unsaid here while the refusal named it.
    takenBackLoad(sas, TARGET, {
      objectApiName: 'Contact',
      rows: 150,
      at: '2026-12-03T07:59:30.000Z',
    });

    await main(['node', 'sandforge-audit.ts', '--org', 'TGT', '--left'], deps()).catch(
      (err: unknown) => {
        if (!(err instanceof Exited)) throw err;
      },
    );

    expect(out).toContain(
      '2026-12-03T08:00:00.000Z  2026-12-03 07:59 UTC → 2026-12-03 08:00 UTC  ended',
    );
    expect(out).toContain(
      'stopped during a call of 150 Contact row(s), 2026-12-03 07:59 UTC, and no record the load ' +
        'named is left in the org since: what the org took of it is named nowhere',
    );
    expect(out).toContain('--accept-unread-call Contact@2026-12-03T07:59:30.000Z');
    expect(out).not.toContain('--sweep-list');
    expect(out).toContain('Left: 1 run(s), 0 record(s).');
    expect(process.exitCode).toBe(1);
  });

  it('names a Bulk API job of the load by its id, with what reads it back and the word that settles it', async () => {
    killedLoad([
      { at: '2026-12-01T10:01:00.000Z', object: 'Account', sending: 1 },
      { at: '2026-12-01T10:01:01.000Z', object: 'Account', created: [['A-1', fakeId('001', 1)]] },
      {
        at: '2026-12-01T10:02:00.000Z',
        object: 'Contact',
        sending: 900,
        job: '750000000000001AAA',
      },
    ]);

    await main(['node', 'sandforge-audit.ts', '--org', 'TGT', '--left'], deps()).catch(
      (err: unknown) => {
        if (!(err instanceof Exited)) throw err;
      },
    );

    expect(out).toContain(
      'Bulk API job 750000000000001AAA of 900 Contact row(s), 2026-12-01 10:02 UTC, not read back: ' +
        'what it wrote is in no file; its removal reads it back by its id first, and deletes ' +
        'what it created; one the org can no longer be asked about is settled by ' +
        '--accept-unread-job 750000000000001AAA of the removal, once you are sure nothing of it ' +
        'is left\n',
    );
    expect(out).not.toContain('stopped during a call');
  });

  it('names no call of a load whose every call answered', async () => {
    killedLoad([
      { at: '2026-12-01T10:01:00.000Z', object: 'Account', sending: 1 },
      { at: '2026-12-01T10:01:01.000Z', object: 'Account', created: [['A-1', fakeId('001', 1)]] },
    ]);

    await main(['node', 'sandforge-audit.ts', '--org', 'TGT', '--left'], deps()).catch(
      (err: unknown) => {
        if (!(err instanceof Exited)) throw err;
      },
    );

    expect(out).toContain('left: Account 1');
    expect(out).not.toContain('stopped during a call');
  });
});
