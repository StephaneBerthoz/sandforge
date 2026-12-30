/**
 * What a run that left records out says last on stderr: the lines, and a
 * clone the target refuses part of, with `--json` and without.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));

import { DONE_EXIT, FAILED_EXIT, PARTIAL_EXIT } from './exitCodes.js';
import { partialRunLines } from './partialRun.js';
import { main } from './sandforge-clone.js';
import { RELAYED_BY_VARIABLE } from './scriptRunner.js';
import { loadOrg, makeConn } from './sfSession.js';
import { rootsSource, sourceConn, targetConn } from './testing/cloneRootsWorld.js';
import { runInProcess } from './testing/envWorld.js';

const REFUSED = {
  objectApiName: 'OrderItem',
  count: 1,
  lines: ['  OrderItem: 1 processed, 0 succeeded, 1 failed', '      FIELD_INTEGRITY_EXCEPTION: no'],
};
const WHOLE = { objectApiName: 'Order', count: 0, lines: [] };

describe('partialRunLines', () => {
  it('says how many records were left out, why, the code, and the flag that makes it 3', () => {
    const end = { status: 'partial' as const, leftOut: [WHOLE, REFUSED] };

    expect(partialRunLines({ ...end, exit: DONE_EXIT })).toEqual([
      '',
      'Partial run: 1 record in 1 object (OrderItem 1) refused or held back:',
      ...REFUSED.lines,
      'Exit 0: the run did part of its work. --fail-on-partial makes it exit 3.',
    ]);
    expect(partialRunLines({ ...end, exit: PARTIAL_EXIT }).at(-1)).toBe(
      'Exit 3: the run did part of its work.',
    );
  });

  it('says a run that produced only failures, and nothing of one that did all of its work', () => {
    const lines = partialRunLines({ status: 'failure', exit: FAILED_EXIT, leftOut: [REFUSED] });
    expect(lines[1]).toBe('Failed run: 1 record in 1 object (OrderItem 1) refused or held back:');
    expect(lines.at(-1)).toBe('Exit 1: the run ended in failure.');
    expect(partialRunLines({ status: 'success', exit: DONE_EXIT, leftOut: [WHOLE] })).toEqual([]);
  });

  it('never says a partial run refused nothing without saying that something is missing', () => {
    const partial = { status: 'partial' as const, exit: DONE_EXIT };
    expect(partialRunLines({ ...partial, leftOut: [WHOLE] })[1]).toBe(
      'Partial run: no record refused, and its summary says what is missing.',
    );
    const lookups = { ...WHOLE, lines: ['  lookups left empty: 2'] };
    expect(partialRunLines({ ...partial, leftOut: [lookups] }).slice(1, 3)).toEqual([
      'Partial run: no record refused, and something is missing:',
      '  lookups left empty: 2',
    ]);
  });

  it('names ten objects, and counts the others', () => {
    const many = Array.from({ length: 12 }, (_, n) => ({
      objectApiName: `O${n}__c`,
      count: 1,
      lines: [`  O${n}__c: 1 not written`],
    }));
    const lines = partialRunLines({ status: 'partial', exit: DONE_EXIT, leftOut: many });
    expect(lines.filter((line) => line.endsWith('not written'))).toHaveLength(10);
    expect(lines.at(-2)).toBe('  and 2 more object(s), which its summary names');
  });

  it('says what is lost for good of an object past the tenth, and counts the others', () => {
    // A Sync over fourteen objects, ten of them refused a record: that the
    // products of the last one were gone for good stood in its summary alone.
    const many = Array.from({ length: 14 }, (_, n) => ({
      objectApiName: `O${n}__c`,
      count: 1,
      lines: [`  O${n}__c: 1 not written`],
      ...(n > 11 ? { lostForGood: true as const } : {}),
    }));
    const lines = partialRunLines({ status: 'partial', exit: DONE_EXIT, leftOut: many });
    expect(lines.slice(-4)).toEqual([
      '  O12__c: 1 not written',
      '  O13__c: 1 not written',
      '  and 2 more object(s), which its summary names',
      'Exit 0: the run did part of its work. --fail-on-partial makes it exit 3.',
    ]);
  });
});

describe('a clone the target refuses part of', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-partial-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
    vi.stubEnv('PATH', dir);
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: '',
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
      accessToken: 'token',
    }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  const clone = async (...extra: string[]) => {
    let refused = 0;
    const target = targetConn(undefined, {
      refuses: (name) =>
        name === 'Contact' && refused++ === 0 ? 'the contact is not wanted here' : undefined,
    }).conn;
    const source = sourceConn(rootsSource());
    vi.mocked(makeConn).mockImplementation((org) => (org.alias === 'SRC' ? source : target));
    const query = "SELECT Id FROM Account WHERE Industry = 'Energy'";
    const line = ['--query', query, '--source', 'SRC', '--target', 'TGT', '--skip-preflight'];
    return runInProcess(() => main(['node', 'sandforge-clone.ts', ...line, ...extra]));
  };

  it.each([[[]], [['--json']]])(
    'says on stderr, last, what was refused and why: %j',
    async (extra) => {
      const ran = await clone(...extra);

      const last = ran.stderr.trimEnd().split('\n').slice(-4);
      expect(last).toEqual([
        'Partial run: 1 record in 1 object (Contact 1) refused or held back:',
        '  Contact: 1 not written',
        expect.stringContaining('the contact is not wanted here'),
        'Exit 0: the run did part of its work. --fail-on-partial makes it exit 3.',
      ]);
      expect(ran.code).toBe(DONE_EXIT);
    },
  );

  it('ends on the exit it says with --fail-on-partial', async () => {
    const ran = await clone('--json', '--fail-on-partial');
    expect(ran.stderr.trimEnd().split('\n').at(-1)).toBe('Exit 3: the run did part of its work.');
    expect(ran.code).toBe(PARTIAL_EXIT);
  });

  it('leaves it to the command that relays its lines, which takes no flag of this one', async () => {
    vi.stubEnv(RELAYED_BY_VARIABLE, 'sandforge env apply');
    expect((await clone('--json')).stderr).not.toContain('Partial run');
  });
});
