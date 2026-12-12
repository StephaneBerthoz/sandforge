import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { referenceIdMappingFileName } from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import { main } from './sandforge-audit.js';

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
      'stopped during a call of 150 Contact row(s), 2026-12-01 10:02: what the org took of it is ' +
        "in no file; --sweep-list of its removal shows what the run's user created then, and " +
        '--sweep takes what it ties to the run',
    );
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
